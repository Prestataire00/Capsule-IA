import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { env } from '@/env.mjs';
import { rappelFinFormateurEmail } from '@/shared/lib/email/templates';
import { loadReglesParOrganisme } from '@/features/emails/programmation-store';
import { organisationsQuiOntCoupe } from '@/features/emails/programmation-envois';
import { bornesDuGroupe } from './bornes-du-groupe';
import { chargerConformiteFin } from './charger-conformite-fin';
import { emailsFormateursDeSeance, envoyerDepuisLOrganisme, seancePourEmail } from './visio';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = SupabaseClient<any, any, any>;

/**
 * Au début du dernier cours d'un groupe (dans l'heure qui précède, ou
 * pendant), un e-mail au formateur : satisfaction à chaud, émargement et
 * évaluation des acquis à boucler, avec ce qui manque encore pour chacun
 * (demande du 29/11/2026). Une fois par séance et par formateur.
 */
export async function envoyerRappelsFinFormateur(sb: Sb, maintenant = new Date()): Promise<{ seances: number; sent: number; errors: string[] }> {
  const { data, error } = await sb
    .schema('app')
    .from('sessions')
    .select('id, organization_id')
    .in('status', ['planned', 'in_progress'])
    .lte('starts_at', new Date(maintenant.getTime() + 60 * 60_000).toISOString())
    .gt('ends_at', maintenant.toISOString());
  if (error) return { seances: 0, sent: 0, errors: [`lecture des séances : ${error.message}`] };
  const seances = (data ?? []) as Array<{ id: string; organization_id: string }>;
  if (seances.length === 0) return { seances: 0, sent: 0, errors: [] };

  const coupe = organisationsQuiOntCoupe('rappel_fin_formateur', await loadReglesParOrganisme(sb, 'rappel_fin_formateur'));
  const appUrl = (env.PUBLIC_APP_URL ?? '').replace(/\/$/, '');
  let compte = 0;
  let sent = 0;
  const errors: string[] = [];
  for (const s of seances) {
    if (coupe.has(s.organization_id)) continue;
    if (!(await bornesDuGroupe(sb, s.id)).estLaDerniere) continue;
    const [donnees, formateurs, conformite] = await Promise.all([seancePourEmail(sb, s.id), emailsFormateursDeSeance(sb, s.id), chargerConformiteFin(s.id)]);
    if (!donnees || formateurs.length === 0) continue;
    compte += 1;
    const { subject, html } = rappelFinFormateurEmail({
      orgName: donnees.donnees.orgName,
      formationTitle: donnees.donnees.formationTitle,
      quand: donnees.donnees.quand,
      aFaire: conformite?.parStagiaire ?? [],
      lienEspace: appUrl ? `${appUrl}/seance/${s.id}` : null,
    });
    for (const email of formateurs) {
      const r = await envoyerDepuisLOrganisme(sb, s.organization_id, {
        to: email,
        subject,
        html,
        kind: 'rappel_fin_formateur',
        idempotencyKey: `rappel_fin_formateur:${s.id}:${email.toLowerCase()}`,
        metadata: { session_id: s.id },
      });
      if (r.ok) sent += 1;
      else if (r.reason !== 'duplicate' && r.reason !== 'no_api_key') errors.push(`${s.id} → formateur : ${r.reason}`);
    }
  }
  return { seances: compte, sent, errors };
}
