import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resultatDe, type Resultat } from '@/features/dossier/resultat/resultat';
import { acquisDeLApprenant, acquisDesObjectifs, type NiveauAcquis } from '@/features/documents/acquis-objectifs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, any, any>;

export type EvaluationsStagiaires = {
  resultat: (learnerId: string, dossierId: string | null) => Resultat | null;
  acquis: (learnerId: string, dossierId: string | null) => Array<{ objectif: string; niveau: NiveauAcquis }>;
};

/**
 * Réussite / échec (0235) et acquis par objectif (0236) des stagiaires de ces
 * dossiers, en une lecture. Partagé par l'onglet Participants du CRM et la
 * séance de l'espace formateur, pour qu'ils montrent la même chose.
 * L'appelant a vérifié l'accès à la séance.
 */
export async function chargerEvaluations(admin: Admin, dossierIds: readonly string[]): Promise<EvaluationsStagiaires> {
  const ids = [...new Set(dossierIds.filter(Boolean))];
  const { data } = ids.length
    ? await admin
        .schema('app')
        .from('dossiers')
        .select('id, resultats, acquis_objectifs, acquis_par_apprenant, formation:formations(objectives)' as never)
        .in('id', ids)
    : { data: [] };
  type Ligne = {
    id: string;
    resultats: unknown;
    acquis_objectifs: unknown;
    acquis_par_apprenant: unknown;
    formation: { objectives: string[] | null } | Array<{ objectives: string[] | null }> | null;
  };
  const parDossier = new Map(((data ?? []) as unknown as Ligne[]).map((r) => [r.id, r]));
  return {
    resultat: (learnerId, dossierId) => (dossierId ? resultatDe(parDossier.get(dossierId)?.resultats, learnerId) : null),
    acquis: (learnerId, dossierId) => {
      const e = dossierId ? parDossier.get(dossierId) : undefined;
      if (!e) return [];
      const f = Array.isArray(e.formation) ? e.formation[0] : e.formation;
      return acquisDesObjectifs(f?.objectives ?? [], e.acquis_objectifs, acquisDeLApprenant(e.acquis_par_apprenant, learnerId));
    },
  };
}
