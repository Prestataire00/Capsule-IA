'use server';

import { revalidatePath } from 'next/cache';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { supabaseAdmin } from '@/shared/lib/supabase/admin';
import { getCurrentMember } from '@/shared/lib/auth/current-member';
import { can } from '@/shared/lib/auth/permissions';
import {
  buildBillingPlan,
  canBill,
  type FunderAllocationInput,
  type InvoiceInput,
} from '@/features/billing/domain/billing-plan';

/**
 * Corriger un brouillon de facture avant de l'envoyer (29/11/2026, Serra
 * Paysage) : mauvais financeur, libellé, montant, TVA ou échéance. Sans cela,
 * le seul recours était d'en créer une seconde, que la garde
 * anti-double-facturation refusait à juste titre puisque le brouillon occupe
 * déjà le montant. Une facture émise ne se modifie jamais : elle s'annule par
 * un avoir.
 */

const admin = () => supabaseAdmin() as unknown as SupabaseClient;

async function billingManager(): Promise<{ organizationId: string } | null> {
  const me = await getCurrentMember();
  if (!me || can(me.role, 'billing') !== 'manage') return null;
  return { organizationId: me.organizationId };
}

export type PayeurPossible = { id: string; label: string; refuse: boolean };
export type BrouillonEditable = {
  invoiceId: string;
  dossierId: string;
  payeur: string; // funderId, ou '' pour le reste à charge
  payeurs: PayeurPossible[];
  description: string;
  unitAmountEuros: number;
  quantity: number;
  vatRate: number;
  dueAt: string;
  plusieursLignes: boolean;
};

type Contexte = {
  inv: { id: string; dossier_id: string; funder_id: string | null; status: string; kind: string; due_at: string | null };
  lignes: Array<{ id: string; description: string; quantity: number; unit_amount_cents: number; vat_rate: number }>;
  dossierTotal: number;
  allocations: FunderAllocationInput[];
  autres: InvoiceInput[];
};

async function charger(sb: SupabaseClient, organizationId: string, invoiceId: string): Promise<Contexte | null> {
  const { data: row } = await sb
    .schema('app')
    .from('invoices')
    .select('id, dossier_id, funder_id, status, kind, due_at')
    .eq('id', invoiceId)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .maybeSingle();
  const inv = row as Contexte['inv'] | null;
  if (!inv || !inv.dossier_id) return null;
  const [{ data: l }, { data: d }, { data: f }, { data: i }] = await Promise.all([
    sb.schema('app').from('invoice_lines').select('id, description, quantity, unit_amount_cents, vat_rate').eq('invoice_id', inv.id).order('position'),
    sb.schema('app').from('dossiers').select('total_amount_cents').eq('id', inv.dossier_id).eq('organization_id', organizationId).maybeSingle(),
    sb.schema('app').from('dossier_funders').select('funder_id, amount_cents, status, funder:funders(name, kind)').eq('dossier_id', inv.dossier_id),
    sb.schema('app').from('invoices').select('id, funder_id, subtotal_cents, status, kind').eq('dossier_id', inv.dossier_id).is('deleted_at', null),
  ]);
  if (!d) return null;
  return {
    inv,
    lignes: (l ?? []) as Contexte['lignes'],
    dossierTotal: Number((d as { total_amount_cents: number | null }).total_amount_cents ?? 0),
    allocations: ((f ?? []) as unknown as Array<{ funder_id: string; amount_cents: number; status: string; funder: { name: string; kind: string } | null }>).map((x) => ({
      funderId: x.funder_id,
      name: x.funder?.name ?? 'Financeur',
      kind: x.funder?.kind ?? 'autre',
      allocatedHtCents: x.amount_cents,
      status: (x.status as FunderAllocationInput['status']) ?? 'pending',
    })),
    // Le brouillon lui-même ne compte pas : c'est lui qu'on remplace.
    autres: ((i ?? []) as Array<{ id: string; funder_id: string | null; subtotal_cents: number; status: string; kind: string }>)
      .filter((x) => x.id !== inv.id)
      .map((x) => ({ funderId: x.funder_id, subtotalHtCents: x.subtotal_cents, status: x.status, kind: x.kind })),
  };
}

export async function chargerBrouillon(invoiceId: string): Promise<{ ok: true; brouillon: BrouillonEditable } | { ok: false; error: string }> {
  const me = await billingManager();
  if (!me) return { ok: false, error: 'Droits insuffisants.' };
  if (!z.string().uuid().safeParse(invoiceId).success) return { ok: false, error: 'Facture introuvable.' };
  const ctx = await charger(admin(), me.organizationId, invoiceId);
  if (!ctx) return { ok: false, error: 'Facture introuvable ou sans dossier.' };
  if (ctx.inv.status !== 'draft') return { ok: false, error: 'Une facture émise ne se modifie pas : annulez-la par un avoir.' };
  const l = ctx.lignes[0];
  return {
    ok: true,
    brouillon: {
      invoiceId,
      dossierId: ctx.inv.dossier_id,
      payeur: ctx.inv.funder_id ?? '',
      payeurs: [
        ...ctx.allocations.map((a) => ({ id: a.funderId, label: a.name, refuse: a.status === 'refused' })),
        { id: '', label: 'Reste à charge (entreprise / stagiaire)', refuse: false },
      ],
      description: l?.description ?? '',
      unitAmountEuros: l ? Number(l.unit_amount_cents) / 100 : 0,
      quantity: l ? Number(l.quantity) : 1,
      vatRate: l ? Number(l.vat_rate) : 20,
      dueAt: ctx.inv.due_at ?? '',
      plusieursLignes: ctx.lignes.length > 1,
    },
  };
}

const schema = z.object({
  invoiceId: z.string().uuid(),
  funderId: z.string().uuid().or(z.literal('')),
  description: z.string().trim().min(3).max(200),
  unitAmountEuros: z.number().min(0).max(10_000_000),
  quantity: z.number().min(0.01).max(100_000),
  vatRate: z.number().min(0).max(100),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')),
});

const ERREURS: Record<string, string> = {
  amount_not_positive: 'Le montant doit être strictement positif.',
  unknown_payer: 'Ce payeur n’est pas rattaché au dossier : ajoutez-le dans l’onglet Facturation du dossier.',
  funder_refused: 'Ce financeur a refusé la prise en charge.',
  exceeds_payer_allocation: 'Le montant dépasse ce qu’il reste à facturer à ce payeur (prise en charge du dossier).',
  exceeds_dossier_total: 'Le montant ferait dépasser le total du dossier, compte tenu des autres factures.',
};

export async function modifierBrouillon(input: z.infer<typeof schema>): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await billingManager();
  if (!me) return { ok: false, error: 'Droits insuffisants.' };
  const p = schema.safeParse(input);
  if (!p.success) return { ok: false, error: 'Certains champs sont invalides.' };
  const sb = admin();
  const ctx = await charger(sb, me.organizationId, p.data.invoiceId);
  if (!ctx) return { ok: false, error: 'Facture introuvable.' };
  if (ctx.inv.status !== 'draft') return { ok: false, error: 'Une facture émise ne se modifie pas : annulez-la par un avoir.' };
  if (ctx.lignes.length > 1) return { ok: false, error: 'Ce brouillon a plusieurs lignes : supprimez-le et recréez-le.' };

  const unit = Math.round(p.data.unitAmountEuros * 100);
  const subtotal = Math.round(unit * p.data.quantity);
  const vat = Math.round(subtotal * (p.data.vatRate / 100));
  const payeur = p.data.funderId || null;

  if (ctx.inv.kind !== 'credit_note') {
    const plan = buildBillingPlan(ctx.dossierTotal, ctx.allocations, ctx.autres);
    const garde = canBill(plan, payeur, subtotal);
    if (!garde.ok) return { ok: false, error: ERREURS[garde.error] ?? garde.error };
  }

  const maintenant = new Date().toISOString();
  const ligne = ctx.lignes[0];
  const { error: eL } = ligne
    ? await sb
        .schema('app')
        .from('invoice_lines')
        .update({ description: p.data.description, quantity: p.data.quantity, unit_amount_cents: unit, vat_rate: p.data.vatRate } as never)
        .eq('id', ligne.id)
    : await sb.schema('app').from('invoice_lines').insert({
        organization_id: me.organizationId,
        invoice_id: ctx.inv.id,
        position: 0,
        description: p.data.description,
        quantity: p.data.quantity,
        unit_amount_cents: unit,
        vat_rate: p.data.vatRate,
      } as never);
  if (eL) return { ok: false, error: 'La ligne n’a pas pu être enregistrée.' };

  const { error } = await sb
    .schema('app')
    .from('invoices')
    .update({
      funder_id: payeur,
      subtotal_cents: subtotal,
      vat_cents: vat,
      total_cents: subtotal + vat,
      due_at: p.data.dueAt || null,
      updated_at: maintenant,
    } as never)
    .eq('id', ctx.inv.id)
    .eq('organization_id', me.organizationId)
    .eq('status', 'draft');
  if (error) return { ok: false, error: 'Le brouillon n’a pas pu être enregistré.' };

  // Le PDF archivé d'un brouillon reflétait l'ancien payeur : on le retire, il se régénère.
  await sb
    .schema('app')
    .from('documents')
    .update({ deleted_at: maintenant, updated_at: maintenant } as never)
    .eq('organization_id', me.organizationId)
    .eq('source_key', `invoice:${ctx.inv.id}`)
    .is('deleted_at', null);

  revalidatePath('/factures');
  revalidatePath(`/dossiers/${ctx.inv.dossier_id}/facturation`);
  return { ok: true };
}
