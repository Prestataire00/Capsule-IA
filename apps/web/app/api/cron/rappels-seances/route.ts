import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/shared/lib/supabase/admin';
import { verifierSecretMachine } from '@/shared/lib/http/cron-auth';
import { reponseCron } from '@/shared/lib/http/cron-response';
import { envoyerRappelsSeances } from '@/features/sessions/rappels-seances';
import { envoyerFichesALInscription, envoyerFichesAvantSeance } from '@/features/questionnaire/positionnement-avant-seance';
import { relancerReferentsSatisfaction } from '@/features/questionnaire/relance-satisfaction-referent';
import { alerterDirectionDossiersRecents } from '@/features/dossier/alerte-nouveau-dossier';
import { avancerLesDossiers } from '@/features/dossier/avancer-les-dossiers';
import { creerLesVisiosManquantes } from '@/features/sessions/visios-manquantes';
import { envoyerEvaluationsAuxStagiaires, envoyerSatisfactionEntreprises, lancerEvaluationsDeFin } from '@/features/questionnaire/evaluations-de-fin';
import { envoyerRappelsFinFormateur } from '@/features/sessions/rappel-fin-formateur';

/**
 * Le statut des dossiers suit leurs séances (en cours, terminé). Les séances
 * à distance sans lien Meet en reçoivent un (boîte générique). Rappels de séance 48 h et 2 h avant le début, à l'entreprise et au
 * formateur ; fiche de positionnement 24 h avant aux stagiaires qui ne l'ont
 * pas remplie ; 24 h après la dernière séance, relance de satisfaction au
 * référent pour ses stagiaires sans réponse ; alerte de la direction pour
 * chaque nouveau dossier (filet de sécurité) ; 30 min avant la fin de la
 * dernière séance, les évaluations de fin (le QR au formateur, les liens des
 * stagiaires sans adresse à leur entreprise) ; à la fin, à chaque stagiaire
 * qui a une adresse, les siens ; 24 h après, la satisfaction de l'entreprise. Appelée toutes les 15 minutes par la base (0203) : le rappel
 * « 2 h » ne tient pas dans le passage quotidien des autres envois.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

async function tick() {
  const sb = supabaseAdmin() as never;
  // D'abord les statuts : les envois de fin de formation lisent « terminé ».
  const avancement = await avancerLesDossiers(sb);
  // Puis les liens Meet manquants : le rappel 48 h doit pouvoir les porter.
  const visios = await creerLesVisiosManquantes(sb);
  // La fiche besoin dès l'inscription (la veille, la relance ci-dessous).
  const fichesInscription = await envoyerFichesALInscription(sb);
  const [rappels, fiches, satisfaction, nouveauxDossiers, evaluationsFin, evaluationsStagiaires, satisfactionEntreprise, finFormateur] = await Promise.all([
    envoyerRappelsSeances(sb),
    envoyerFichesAvantSeance(sb),
    relancerReferentsSatisfaction(sb),
    alerterDirectionDossiersRecents(sb),
    lancerEvaluationsDeFin(sb),
    envoyerEvaluationsAuxStagiaires(sb),
    envoyerSatisfactionEntreprises(sb),
    envoyerRappelsFinFormateur(sb),
  ]);
  return { avancement, visios, fichesInscription, rappels, fiches, satisfaction, nouveauxDossiers, evaluationsFin, evaluationsStagiaires, satisfactionEntreprise, finFormateur };
}

export async function POST(req: Request) {
  if (!verifierSecretMachine(req)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  return reponseCron('rappels-seances', await tick());
}

export async function GET(req: Request) {
  if (!verifierSecretMachine(req)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  return reponseCron('rappels-seances', await tick());
}
