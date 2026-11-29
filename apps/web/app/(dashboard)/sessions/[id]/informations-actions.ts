'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getCurrentMember } from '@/shared/lib/auth/current-member';
import { can } from '@/shared/lib/auth/permissions';
import { supabaseServer } from '@/shared/lib/supabase/server';
import { supabaseAdmin } from '@/shared/lib/supabase/admin';
import { eurosEnCentimes } from '@/features/trainer-space/billing-rules';
import { parisIso } from '@/features/import/paris-time';
import { sendConvocationsRecap } from '@/features/sessions/send-convocations-recap';
import { loadReglesParOrganisme } from '@/features/emails/programmation-store';
import { organisationsQuiOntCoupe } from '@/features/emails/programmation-envois';
import { convoquerSeance, stagiairesDejaConvoques, type SeanceAConvoquer } from '@/features/sessions/convoquer-seance';
import { moveEvent } from '@/shared/lib/integrations/google-calendar-client';
import { agendaDeLEvenement, type ZoomMetadataMeet } from '@/features/sessions/visio';
import { chargerConformiteFin } from '@/features/sessions/charger-conformite-fin';

/**
 * Modification d'une séance depuis sa fiche (statut, capacité, tarif, notes).
 * Réservé aux rôles qui gèrent les dossiers, pour une séance visible sous RLS
 * et de l'organisme du membre ; l'écriture se fait ensuite en service role.
 */

type Result = { ok: true; message?: string } | { ok: false; error: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function garde(sessionId: string): Promise<{ ok: true; organizationId: string; userId: string } | { ok: false; error: string }> {
  if (!UUID.test(sessionId)) return { ok: false, error: 'Séance introuvable.' };
  const membre = await getCurrentMember();
  if (!membre) return { ok: false, error: 'Session expirée — reconnectez-vous.' };
  if (can(membre.role, 'dossiers') !== 'manage') return { ok: false, error: 'Votre rôle ne permet pas de modifier une séance.' };
  const { data } = await supabaseServer().schema('app').from('sessions').select('id, organization_id').eq('id', sessionId).maybeSingle();
  const s = data as { id: string; organization_id: string } | null;
  if (!s || s.organization_id !== membre.organizationId) return { ok: false, error: 'Séance introuvable.' };
  return { ok: true, organizationId: s.organization_id, userId: membre.userId };
}

const statutSchema = z.enum(['planned', 'in_progress', 'done', 'cancelled']);

export type StatutResult = Result | { ok: false; error: string; manques: readonly string[]; peutForcer: boolean };

/**
 * La dernière séance d'un groupe ne passe en « Terminée » qu'une fois tout
 * conforme — émargement réglé, satisfaction à chaud reçue, acquis évalués
 * (29/11/2026). La direction peut passer outre, avec un motif écrit dans les
 * notes de la séance.
 */
export async function updateSessionStatus(input: { sessionId: string; status: string; forcerMotif?: string }): Promise<StatutResult> {
  const statut = statutSchema.safeParse(input?.status);
  if (!statut.success) return { ok: false, error: 'Statut inconnu.' };
  const g = await garde(input.sessionId);
  if (!g.ok) return g;

  let notesForcees: string | null = null;
  if (statut.data === 'done') {
    const c = await chargerConformiteFin(input.sessionId);
    if (c && !c.conforme) {
      const membre = await getCurrentMember();
      const peutForcer = membre?.role === 'owner' || membre?.role === 'admin';
      const motif = input.forcerMotif?.trim();
      if (!peutForcer || !motif) {
        return {
          ok: false,
          error: 'Dernière séance du groupe : tout n’est pas encore conforme pour la clôturer.',
          manques: c.manques,
          peutForcer,
        };
      }
      const { data: avant } = await supabaseAdmin().schema('app').from('sessions').select('notes').eq('id', input.sessionId).maybeSingle();
      const date = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }).format(new Date());
      notesForcees = [
        (avant as { notes: string | null } | null)?.notes?.trim() || null,
        `Clôturée le ${date} par ${membre?.fullName ?? 'la direction'} malgré : ${c.manques.join(' ')} Motif : ${motif.slice(0, 500)}`,
      ]
        .filter(Boolean)
        .join('\n\n');
    }
  }
  const { error } = await supabaseAdmin()
    .schema('app')
    .from('sessions')
    .update({ status: statut.data, ...(notesForcees ? { notes: notesForcees } : {}) } as never)
    .eq('id', input.sessionId)
    .eq('organization_id', g.organizationId);
  if (error) {
    console.error('[séance] statut non enregistré', error.message);
    return { ok: false, error: 'Le statut n’a pas pu être enregistré.' };
  }
  revalidatePath(`/sessions/${input.sessionId}`, 'layout');
  return { ok: true };
}

const JOUR = /^\d{4}-\d{2}-\d{2}$/;
const HEURE = /^\d{2}:\d{2}$/;

const infoSchema = z.object({
  sessionId: z.string().uuid(),
  /** Horaires saisis à l'heure de Paris, convertis en instants à l'écriture. */
  dateDebut: z.string().regex(JOUR, 'Date de début invalide'),
  heureDebut: z.string().regex(HEURE, 'Heure de début invalide'),
  dateFin: z.string().regex(JOUR, 'Date de fin invalide'),
  heureFin: z.string().regex(HEURE, 'Heure de fin invalide'),
  capacityMax: z
    .string()
    .trim()
    .refine((v) => v === '' || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 1000), 'Capacité : un nombre entre 1 et 1000'),
  priceEuros: z
    .string()
    .trim()
    .refine((v) => v === '' || eurosEnCentimes(v) !== null, 'Tarif invalide (ex. 1800 ou 1 800,00)'),
  notes: z.string().trim().max(2000, 'Notes : 2 000 caractères au plus'),
  /** Groupe visé (0194) ; chaîne vide = tout le dossier. */
  groupeId: z.string().trim().optional().default(''),
});

export type SessionInfoInput = z.input<typeof infoSchema>;

/**
 * Remet les participants d'accord avec le groupe choisi.
 *
 * Changer le groupe ne suffit pas : la dérivation ne retire que les lignes
 * qu'elle a posées (`derived`). Celles écrites à la main au rattachement d'un
 * stagiaire — `manual_add` — survivraient, et la séance continuerait d'attendre
 * tout le dossier alors qu'elle affiche « Groupe A ». Le filtre n'aurait servi
 * à rien, et cela ne se serait vu qu'en salle, feuille d'émargement en main.
 *
 * Les exclusions explicites (`manual_remove`) sont conservées : quelqu'un
 * qu'on a retiré à la main reste retiré, groupe ou pas.
 */
async function accorderParticipantsAuGroupe(sessionId: string, groupeId: string | null): Promise<void> {
  const sb = supabaseAdmin();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (sb as any).schema('app').rpc('materialize_session_participants', { p_session_id: sessionId });
  if (!groupeId) return;

  const { data: membresRows } = await sb
    .schema('app')
    .from('dossier_groupe_membres' as never)
    .select('learner_id')
    .eq('groupe_id', groupeId);
  const duGroupe = ((membresRows ?? []) as unknown as Array<{ learner_id: string }>).map((m) => m.learner_id);

  // Les membres du groupe sont attendus : une séance libre n'a pas de dossier
  // dont les dériver, ils y sont donc inscrits. Ceux qu'on a retirés à la main,
  // ou déjà là, ne changent pas.
  if (duGroupe.length > 0) {
    const { data: s } = await sb.schema('app').from('sessions').select('organization_id').eq('id', sessionId).maybeSingle();
    const organizationId = (s as { organization_id: string } | null)?.organization_id;
    if (organizationId) {
      const { error: ajout } = await sb
        .schema('app')
        .from('session_participants')
        .upsert(
          duGroupe.map((learnerId) => ({
            session_id: sessionId,
            organization_id: organizationId,
            participant_kind: 'learner',
            learner_id: learnerId,
            source: 'manual_add',
          })) as never,
          { onConflict: 'session_id,participant_kind,participant_id', ignoreDuplicates: true },
        );
      if (ajout) console.error('[séance] membres du groupe non inscrits', sessionId, ajout.message);
    }
  }

  let suppression = sb
    .schema('app')
    .from('session_participants')
    .delete()
    .eq('session_id', sessionId)
    .eq('participant_kind', 'learner')
    .neq('source', 'manual_remove');
  // Un groupe vide retire tout le monde : c'est cohérent, la séance n'attend
  // alors personne — et l'écran affiche « 0 stagiaire », ce qui se voit.
  if (duGroupe.length > 0) suppression = suppression.not('learner_id', 'in', `(${duGroupe.join(',')})`);
  const { error } = await suppression;
  if (error) console.error('[séance] participants hors groupe non retirés', sessionId, error.message);
}

export async function updateSessionInfo(input: SessionInfoInput): Promise<Result> {
  const p = infoSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'Saisie invalide.' };
  const g = await garde(p.data.sessionId);
  if (!g.ok) return g;

  const startsAt = parisIso(p.data.dateDebut, p.data.heureDebut);
  const endsAt = parisIso(p.data.dateFin, p.data.heureFin);
  if (!startsAt || !endsAt) return { ok: false, error: 'Dates ou horaires invalides.' };
  if (new Date(endsAt) <= new Date(startsAt)) return { ok: false, error: 'La fin doit être après le début.' };

  // Le groupe d'avant : la réconciliation des participants ne doit se
  // déclencher que s'il change. Sinon, enregistrer une simple note retirerait
  // un stagiaire ajouté exprès à la main — un geste sans rapport, aux
  // conséquences invisibles.
  const { data: avant } = await supabaseAdmin()
    .schema('app')
    .from('sessions')
    .select('groupe_id, starts_at, ends_at')
    .eq('id', p.data.sessionId)
    .maybeSingle();
  const ancien = avant as { groupe_id?: string | null; starts_at: string; ends_at: string } | null;
  const groupeAvant = ancien?.groupe_id ?? null;
  const horairesChanges =
    !!ancien &&
    (new Date(ancien.starts_at).getTime() !== new Date(startsAt).getTime() ||
      new Date(ancien.ends_at).getTime() !== new Date(endsAt).getTime());
  const groupeApres = p.data.groupeId || null;
  if (groupeApres) {
    const { data: gr } = await supabaseAdmin().schema('app').from('dossier_groupes' as never).select('organization_id').eq('id', groupeApres).maybeSingle();
    if ((gr as { organization_id: string } | null)?.organization_id !== g.organizationId) return { ok: false, error: 'Groupe introuvable.' };
  }

  const { error } = await supabaseAdmin()
    .schema('app')
    .from('sessions')
    .update({
      starts_at: startsAt,
      ends_at: endsAt,
      capacity_max: p.data.capacityMax ? Number(p.data.capacityMax) : null,
      price_cents: p.data.priceEuros ? eurosEnCentimes(p.data.priceEuros) : null,
      notes: p.data.notes || null,
      groupe_id: groupeApres,
    } as never)
    .eq('id', p.data.sessionId)
    .eq('organization_id', g.organizationId);
  if (error) {
    console.error('[séance] informations non enregistrées', error.message);
    return { ok: false, error: 'Les informations n’ont pas pu être enregistrées.' };
  }

  if (groupeAvant !== groupeApres) await accorderParticipantsAuGroupe(p.data.sessionId, groupeApres);

  const message = horairesChanges ? await repercuterHoraires(p.data.sessionId, g.userId) : undefined;

  revalidatePath(`/sessions/${p.data.sessionId}`, 'layout');
  revalidatePath(`/dossiers`, 'layout');
  revalidatePath('/sessions');
  revalidatePath('/planning');
  return { ok: true, message };
}

/**
 * Un changement d'horaires qui reste dans la base ne prévient personne : les
 * stagiaires déjà convoqués viendraient à l'ancienne heure, et l'invitation
 * Google garderait l'ancien créneau. On déplace l'une et on renvoie l'autre.
 */
async function repercuterHoraires(sessionId: string, userId: string): Promise<string> {
  const sb = supabaseAdmin();
  const { data } = await sb
    .schema('app')
    .from('sessions')
    .select('id, starts_at, ends_at, modality, location, remote_url, dossier_id, organization_id, formation_id, status, zoom_metadata')
    .eq('id', sessionId)
    .maybeSingle();
  const s = data as (SeanceAConvoquer & { status: string; zoom_metadata: ZoomMetadataMeet }) | null;
  if (!s) return 'Horaires enregistrés.';
  const bilan: string[] = ['Horaires enregistrés.'];

  const eventId = s.zoom_metadata?.calendar_event_id;
  if (eventId) {
    // L'évènement vit dans l'agenda qui l'a créé : celui de l'organisme, ou
    // celui du membre ; avant qu'on le note, on tente celui de qui modifie.
    const creds = await agendaDeLEvenement(sb as never, s.organization_id, s.zoom_metadata, userId);
    const r = creds ? await moveEvent(creds, eventId, { startsAt: s.starts_at, endsAt: s.ends_at }) : null;
    if (r?.ok) bilan.push('Évènement Google Agenda déplacé, invités prévenus.');
    else {
      console.error('[séance] évènement Google non déplacé', sessionId, r && !r.ok ? r.error : 'agenda non connecté');
      bilan.push('L’évènement Google Agenda n’a pas pu être déplacé : à faire depuis l’agenda de son créateur.');
    }
  }

  if (s.status === 'planned' && new Date(s.starts_at) > new Date()) {
    // Seuls ceux qui ont reçu l'ancienne convocation la reçoivent à nouveau ;
    // les autres la recevront à la date prévue, déjà à jour.
    const deja = await stagiairesDejaConvoques(sb as never, sessionId);
    if (deja.size > 0) {
      const groupeCoupe = organisationsQuiOntCoupe(
        'convocation_recap_entreprise',
        await loadReglesParOrganisme(sb as never, 'convocation_recap_entreprise'),
      ).has(s.organization_id);
      const r = await convoquerSeance(sb as never, s, {
        modification: true,
        seulement: deja,
        copieEntreprise: groupeCoupe ? 'toujours' : 'si_sans_adresse',
      });
      if (r.errors.length) console.error('[séance] convocations mises à jour', sessionId, r.errors);
      bilan.push(
        r.sent > 0
          ? `Convocation mise à jour renvoyée à ${r.sent} stagiaire${r.sent > 1 ? 's' : ''}.`
          : 'La convocation mise à jour n’a pas pu partir : vérifiez le journal des e-mails.',
      );
      // L'entreprise reçoit la convocation de groupe à jour, déposée aussi dans son espace.
      if (!groupeCoupe) {
        const g = await sendConvocationsRecap(sessionId);
        if (g.erreurs.length) console.error('[séance] convocation de groupe mise à jour', sessionId, g.erreurs);
        if (g.envoyes > 0) bilan.push(`Convocation de groupe mise à jour envoyée à ${g.envoyes} entreprise${g.envoyes > 1 ? 's' : ''}.`);
      }
    }
  }
  return bilan.join(' ');
}
