import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { generateCertificatPDF, type CertificatInput } from './generate-certificat-pdf';
import { loadOrgBranding } from './load-org-branding';
import { persistGeneratedDocument } from './persist-document';
import { computeDossierAttendanceRate } from '@/features/attendance/attendance-rate';

// Certificat de réalisation d'un dossier (arrêté du 21/12/2020), partagé par
// le téléchargement et l'envoi à l'entreprise cliente en fin de formation.
// Client service_role : l'appelant a vérifié l'accès au dossier.

type AddressJson = { line1?: string; line2?: string; city?: string; postal_code?: string; country?: string };

function composeAddress(addr: AddressJson | null | undefined): string | null {
  if (!addr || typeof addr !== 'object') return null;
  const parts = [
    [addr.line1, addr.line2].filter(Boolean).join(' '),
    [addr.postal_code, addr.city].filter(Boolean).join(' '),
    addr.country,
  ].filter((p) => p && p.trim().length > 0);
  return parts.length ? parts.join(', ') : null;
}

export type BuiltCertificat = {
  bytes: Uint8Array;
  reference: string;
  organizationId: string;
  learnerName: string;
  formationTitle: string;
};

export async function buildCertificatPdf(
  sb: SupabaseClient,
  dossierId: string,
  /** `learnerId` : un stagiaire d'un dossier de groupe (29/11/2026) ; sans lui, le titulaire. */
  opts: { persist?: boolean; learnerId?: string | null } = {},
): Promise<BuiltCertificat | null> {
  const { data: dossierData } = await sb
    .schema('app')
    .from('dossiers')
    .select(`
      reference, start_date, end_date, total_hours, modality,
      organization_id, learner_id,
      learner:learners!dossiers_learner_id_fkey(first_name, last_name, email, birth_date),
      formation:formations(title)
    `)
    .eq('id', dossierId)
    .maybeSingle();
  if (!dossierData) return null;

  const d = dossierData as unknown as {
    reference: string;
    start_date: string;
    end_date: string;
    total_hours: number;
    modality: string;
    organization_id: string;
    learner_id: string | null;
    learner: { first_name: string; last_name: string; email: string; birth_date: string | null } | null;
    formation: { title: string } | null;
  };

  // Un membre du dossier de groupe : son identité et ses propres heures.
  const cible = opts.learnerId && opts.learnerId !== d.learner_id ? opts.learnerId : null;
  let personne = d.learner;
  let heuresMembre: { dispensees: number; suivies: number; taux: number } | null = null;
  if (cible) {
    const [{ data: membre }, { data: lien }, { data: a }] = await Promise.all([
      sb.schema('app').from('learners').select('first_name, last_name, email, birth_date').eq('id', cible).maybeSingle(),
      sb.schema('app').from('dossier_learners' as never).select('learner_id').eq('dossier_id' as never, dossierId as never).eq('learner_id' as never, cible as never).maybeSingle(),
      sb.schema('app').rpc('assiduite_apprenant' as never, { p_dossier_id: dossierId, p_learner_id: cible } as never),
    ]);
    if (!membre || !lien) return null;
    personne = membre as typeof d.learner;
    const ligne = (Array.isArray(a) ? a[0] : a) as { heures_dispensees: number | string; heures_suivies: number | string; taux: number | string } | null;
    heuresMembre = ligne ? { dispensees: Number(ligne.heures_dispensees), suivies: Number(ligne.heures_suivies), taux: Number(ligne.taux) } : null;
  }

  const { data: orgData } = await sb
    .schema('app')
    .from('organizations')
    .select('name, siret, declaration_activite, address, contact_email, contact_phone, certifications')
    .eq('id', d.organization_id)
    .maybeSingle();
  const org = (orgData as {
    name: string;
    siret: string | null;
    declaration_activite: string | null;
    address: AddressJson | null;
    contact_email: string | null;
  } | null) ?? null;

  // Heures réalisées = heures SUIVIES par l'apprenant (retards, départs anticipés
  // et absences déduits), recalculées à la demande (0146, 0147). Le certificat
  // reprenait les heures dispensées : un absent y figurait pour la durée complète.
  await sb.schema('app').rpc('recompute_dossier_hours' as never, { p_dossier_id: dossierId } as never);
  const { data: hoursRow } = await sb
    .schema('app')
    .from('dossier_hours_tracking')
    .select('hours_planned, hours_delivered, hours_attended, attendance_rate')
    .eq('dossier_id', dossierId)
    .maybeSingle();
  const hours = hoursRow as { hours_planned: number; hours_delivered: number; hours_attended: number; attendance_rate: number } | null;

  const plannedHours = hours?.hours_planned ?? d.total_hours;
  // Sans aucune séance dispensée (organisme qui n'émarge pas dans Capsule), la durée prévue.
  const deliveredHours = heuresMembre
    ? heuresMembre.dispensees > 0
      ? heuresMembre.suivies
      : d.total_hours
    : hours && Number(hours.hours_delivered) > 0
      ? Number(hours.hours_attended)
      : d.total_hours;
  const attendanceRate = heuresMembre ? heuresMembre.taux : (hours?.attendance_rate ?? (await computeDossierAttendanceRate(sb, dossierId)));

  const branding = await loadOrgBranding(sb as never, d.organization_id);

  const input: CertificatInput = {
    organization: {
      name: org?.name ?? 'Organisme de formation',
      siret: org?.siret ?? null,
      nda: org?.declaration_activite ?? null,
      address: composeAddress(org?.address),
      contactEmail: org?.contact_email ?? null,
      contactPhone: (org as { contact_phone?: string | null } | null)?.contact_phone ?? null,
      certifications: (org as { certifications?: string | null } | null)?.certifications ?? null,
      // Pas d'e-mail en repli : voir build-convention-input.
      representativeName: branding.representativeName ?? null,
    },
    signaturePng: branding.signaturePng,
    stampPng: branding.stampPng,
    logoPng: branding.logoPng,
    representativeTitle: branding.representativeTitle,
    place: org?.address?.city ?? null,
    learner: {
      firstName: personne?.first_name ?? '—',
      lastName: personne?.last_name ?? '—',
      email: personne?.email ?? '—',
      birthDate: personne?.birth_date ?? null,
    },
    formation: {
      title: d.formation?.title ?? '—',
    },
    dossier: {
      reference: d.reference,
      startDate: d.start_date,
      endDate: d.end_date,
      plannedHours,
      deliveredHours,
      modality: d.modality,
      attendanceRate,
    },
    generatedAt: new Date(),
  };

  const bytes = await generateCertificatPDF(input);

  if (opts.persist) {
    try {
      await persistGeneratedDocument(sb as never, {
        organizationId: d.organization_id,
        dossierId,
        kind: 'certificat_realisation',
        title: cible ? `Certificat de réalisation — ${`${personne?.first_name ?? ''} ${personne?.last_name ?? ''}`.trim()}` : 'Certificat de réalisation',
        bytes,
        generationInput: input,
        // Document vivant : les heures réalisées évoluent jusqu'à la clôture.
        sourceKey: cible ? `certificat:${dossierId}:${cible}` : `certificat:${dossierId}`,
        sourceUrl: `/api/dossiers/${dossierId}/certificat.pdf${cible ? `?learnerId=${cible}` : ''}`,
      });
    } catch (e) {
      console.error('[certificat] persist failed', e);
    }
  }

  return {
    bytes,
    reference: d.reference,
    organizationId: d.organization_id,
    learnerName: `${personne?.first_name ?? ''} ${personne?.last_name ?? ''}`.trim(),
    formationTitle: d.formation?.title ?? 'Formation',
  };
}
