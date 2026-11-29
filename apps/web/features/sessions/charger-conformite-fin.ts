import 'server-only';
import { supabaseAdmin } from '@/shared/lib/supabase/admin';
import { loadSessionEmargement } from '@/features/attendance/queries/load-session-emargement';
import { stagiairesDeLaSeance } from '@/features/questionnaire/stagiaires-de-seance';
import { bornesDuGroupe } from './bornes-du-groupe';
import { loadSuiviStagiaires } from './suivi-stagiaires';
import { chargerEvaluations } from './evaluations-stagiaires';
import { conformiteFin, type ConformiteFin } from './conformite-fin';

const PRESENT = new Set(['present', 'late', 'remote']);
const REGLE = new Set(['present', 'late', 'remote', 'absent', 'absent_justified']);

/**
 * La conformité de fin d'une séance, si c'est la dernière du groupe ;
 * `null` pour les autres séances, qui se clôturent librement.
 * Lecture en service role : l'appelant a vérifié l'accès à la séance.
 */
export async function chargerConformiteFin(sessionId: string): Promise<(ConformiteFin & { derniere: true }) | null> {
  const admin = supabaseAdmin();
  if (!(await bornesDuGroupe(admin as never, sessionId)).estLaDerniere) return null;

  const stagiaires = await stagiairesDeLaSeance(admin as never, sessionId);
  const [vue, suivi] = await Promise.all([
    loadSessionEmargement(admin as never, sessionId),
    loadSuiviStagiaires(sessionId, stagiaires.map((x) => ({ id: x.id, dossierId: x.dossierId })), admin as never),
  ]);
  const evaluations = await chargerEvaluations(admin as never, [...suivi.parStagiaire.values()].map((x) => x.dossierId).filter((d): d is string => Boolean(d)));
  const feuilles = vue?.sheets ?? [];

  const lignes = stagiaires.map((st) => {
    const siennes = feuilles.map((f) => f.participants.find((p) => p.kind === 'learner' && p.id === st.id)).filter((p): p is NonNullable<typeof p> => Boolean(p && p.expected));
    const regle = siennes.every((p) => Boolean(p.entryAt || p.attestedAt) || (p.status !== null && REGLE.has(p.status)));
    const present = siennes.some((p) => Boolean(p.entryAt || p.attestedAt) || (p.status !== null && PRESENT.has(p.status)));
    const x = suivi.parStagiaire.get(st.id);
    const dossierId = x?.dossierId ?? st.dossierId;
    return {
      nom: `${st.prenom} ${st.nom}`.trim(),
      present,
      emargementRegle: siennes.length === 0 || regle,
      satisfaction: x?.questionnaires.satisfaction_chaud ?? 'aucun',
      resultatSaisi: Boolean(evaluations.resultat(st.id, dossierId)),
    };
  });
  const formateurASigne =
    feuilles.length === 0 ||
    feuilles.every((f) => {
      const formateurs = f.participants.filter((p) => p.kind === 'trainer' && p.expected);
      return formateurs.length === 0 || formateurs.some((p) => Boolean(p.entryAt || p.attestedAt));
    });
  return { ...conformiteFin({ stagiaires: lignes, formateurASigne }), derniere: true };
}
