import 'server-only';
import { supabaseAdmin } from '@/shared/lib/supabase/admin';
import { loadOrgIdentity } from '@/features/documents/load-org-identity';
import { orgIdentityLines } from '@/features/documents/legal/org-identity';
import { renderAttendancePdf, type PdfSignatureLine } from './pdf-render';
import type { SessionEmargementView, SheetView } from './queries/load-session-emargement';
import { appareil, canal, changements, horodatage } from './export/tracabilite';
import type { PdfJournalLine } from './pdf-render';

/**
 * Le PDF d'une feuille d'émargement, tel qu'elle est à cet instant : celui de
 * la clôture, celui d'une correction après clôture, et le PDF à jour d'une
 * feuille encore ouverte. Une seule fabrique, pour qu'ils soient identiques.
 */
export async function rendrePdfFeuille(args: {
  sheetId: string;
  organizationId: string;
  feuille: SheetView;
  vue: NonNullable<SessionEmargementView>;
}): Promise<{ pdf: Buffer; reference: string | null }> {
  const sb = supabaseAdmin();
  const { feuille, vue } = args;
  const [{ data: ctxData }, { data: sigsData }] = await Promise.all([
    sb
      .schema('app')
      .from('attendance_sheets')
      .select('finalized_at, dossiers(reference, formations(title)), sessions(title, formation:formations(title)), organizations(name, logo_url)')
      .eq('id', args.sheetId)
      .maybeSingle(),
    sb
      .schema('app')
      .from('attendance_signatures')
      .select(
        'id, participant_kind, learner_id, trainer_id, evidence_source, capture_mode, signature_image_path, exit_image_path, signed_at, exit_signed_at, signer_ip, signer_country, signer_user_agent, signature_hash, exit_signer_ip, marked_by, exit_attested_by',
      )
      .eq('attendance_sheet_id', args.sheetId),
  ]);
  const ctx = ctxData as unknown as {
    finalized_at: string | null;
    dossiers: { reference: string; formations: { title: string } | null } | null;
    sessions: { title: string | null; formation: { title: string } | null } | null;
    organizations: { name: string; logo_url: string | null } | null;
  } | null;
  type Sig = {
    id: string;
    capture_mode: string | null;
    signed_at: string | null;
    exit_signed_at: string | null;
    signer_ip: string | null;
    signer_country: string | null;
    signer_user_agent: string | null;
    signature_hash: string | null;
    exit_signer_ip: string | null;
    marked_by: string | null;
    exit_attested_by: string | null;
    participant_kind: 'learner' | 'trainer';
    learner_id: string | null;
    trainer_id: string | null;
    evidence_source: PdfSignatureLine['evidenceSource'] | null;
    signature_image_path: string | null;
    exit_image_path: string | null;
  };
  const sigs = new Map<string, Sig>();
  for (const g of (sigsData ?? []) as unknown as Sig[]) sigs.set(`${g.participant_kind}:${g.learner_id ?? g.trainer_id}`, g);
  const signer = async (chemin: string | null | undefined) =>
    chemin ? ((await sb.storage.from('signatures').createSignedUrl(chemin, 300)).data?.signedUrl ?? null) : null;

  const lines: PdfSignatureLine[] = [];
  for (const p of feuille.participants) {
    const g = sigs.get(`${p.kind}:${p.id}`);
    lines.push({
      participantKind: p.kind,
      fullName: p.fullName,
      status: p.status === 'absent_justified' ? 'excused' : p.status === 'remote' ? 'present' : (p.status ?? 'absent'),
      signedAt: p.entryAt ?? p.attestedAt,
      signerIp: g?.signer_ip ?? null,
      signerCountry: g?.signer_country ?? null,
      evidenceSource: g?.evidence_source ?? 'manual',
      signatureSignedUrl: await signer(g?.signature_image_path),
      exitAt: p.exitAt,
      exitSignatureUrl: await signer(g?.exit_image_path),
      exitAttested: p.exitAttested,
      lateArrival: p.lateArrival,
      earlyDeparture: p.earlyDeparture,
      absenceReason: p.absenceReason,
      captureMode: p.captureMode,
    });
  }

  // Journal de traçabilité : la preuve de chaque signature, et ses corrections.
  const toutes = [...sigs.values()];
  const { data: audit } = toutes.length
    ? await sb
        .schema('audit')
        .from('audit_log')
        .select('row_id, actor_user_id, before, after, occurred_at')
        .eq('table_name', 'attendance_signatures')
        .eq('action', 'update')
        .in('row_id', toutes.map((g) => g.id))
        .order('occurred_at', { ascending: true })
    : { data: [] };
  const lignesAudit = (audit ?? []) as Array<{ row_id: string; actor_user_id: string | null; before: unknown; after: unknown; occurred_at: string }>;
  const membres = [...new Set([...toutes.flatMap((g) => [g.marked_by, g.exit_attested_by]), ...lignesAudit.map((a) => a.actor_user_id)].filter((x): x is string => Boolean(x)))];
  const { data: profils } = membres.length ? await sb.schema('app').from('profiles').select('user_id, full_name, email').in('user_id', membres) : { data: [] };
  const nomMembre = new Map(
    ((profils ?? []) as Array<{ user_id: string; full_name: string | null; email: string | null }>).map((x) => [x.user_id, x.full_name?.trim() || x.email || 'Membre de l’équipe']),
  );
  const journal: PdfJournalLine[] = feuille.participants
    .map((p) => ({ p, g: sigs.get(`${p.kind}:${p.id}`) }))
    .filter((x) => x.g)
    .map(({ p, g }) => ({
      participant: p.fullName,
      role: p.kind === 'trainer' ? 'Formateur' : 'Stagiaire',
      entree: horodatage(g!.signed_at),
      canal: canal(g!.capture_mode, g!.evidence_source),
      attestePar: g!.marked_by ? (nomMembre.get(g!.marked_by) ?? 'Membre de l’équipe') : '',
      ip: [g!.signer_ip, g!.signer_country].filter(Boolean).join(' · '),
      appareil: appareil(g!.signer_user_agent),
      empreinte: g!.signature_hash ?? '',
      sortie: g!.exit_signed_at
        ? `${horodatage(g!.exit_signed_at)}${g!.exit_signer_ip ? ` · ${g!.exit_signer_ip}` : ''}`
        : g!.exit_attested_by
          ? `attestée par ${nomMembre.get(g!.exit_attested_by) ?? 'l’équipe'}`
          : '',
      corrections: lignesAudit
        .filter((a) => a.row_id === g!.id)
        .map((a) => ({ a, quoi: changements(a.before, a.after) }))
        .filter((x) => x.quoi.length > 0)
        .map((x) => `${horodatage(x.a.occurred_at)} · ${x.a.actor_user_id ? (nomMembre.get(x.a.actor_user_id) ?? 'Membre') : 'Système'} · ${x.quoi.join(', ')}`),
    }));

  const pdf = await renderAttendancePdf({
    sheetId: args.sheetId,
    journal,
    clotureeLe: ctx?.finalized_at ?? null,
    halfDay: feuille.halfDay,
    dossierReference: ctx?.dossiers?.reference ?? 'Session de groupe',
    formationTitle: ctx?.dossiers?.formations?.title ?? ctx?.sessions?.formation?.title ?? ctx?.sessions?.title ?? '—',
    organizationName: ctx?.organizations?.name ?? '—',
    // Même bloc d'identité que sur les autres documents (SIRET, NDA, agréments).
    organizationLines: orgIdentityLines(await loadOrgIdentity(sb as never, args.organizationId)).slice(1),
    organizationLogoUrl: ctx?.organizations?.logo_url ?? null,
    sessionStartsAt: new Date(feuille.windowStart),
    sessionEndsAt: new Date(feuille.windowEnd),
    modality: vue.session.modality,
    location: vue.session.location,
    lines,
  });
  return { pdf, reference: ctx?.dossiers?.reference ?? null };
}
