import 'server-only';
import { requireMyTrainerDossier } from '@/features/trainer-space/my-dossiers';
import { requireMyTrainerSession } from '@/features/trainer-space/guard';
import { supabaseAdmin } from '@/shared/lib/supabase/admin';

/**
 * Le formateur connecté peut-il évaluer les stagiaires de ce dossier ? Oui
 * s'il est désigné sur le dossier, ou s'il anime une séance rattachée à ce
 * dossier (29/11/2026 : l'évaluation se fait en séance, depuis son espace).
 */
export async function formateurPeutEvaluer(dossierId: string, sessionId?: string | null): Promise<boolean> {
  if ((await requireMyTrainerDossier(dossierId)).ok) return true;
  if (!sessionId || !(await requireMyTrainerSession(sessionId)).ok) return false;
  const admin = supabaseAdmin();
  const [{ data: s }, { data: lien }] = await Promise.all([
    admin.schema('app').from('sessions').select('dossier_id').eq('id', sessionId).maybeSingle(),
    admin.schema('app').from('session_dossiers' as never).select('dossier_id').eq('session_id' as never, sessionId as never).eq('dossier_id' as never, dossierId as never).maybeSingle(),
  ]);
  return (s as { dossier_id: string | null } | null)?.dossier_id === dossierId || Boolean(lien);
}
