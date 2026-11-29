import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { env } from '@/env.mjs';
import { generateAttestationPDF, type AttestationInput } from '@/features/documents/generate-attestation-pdf';
import { loadOrgBranding } from '@/features/documents/load-org-branding';
import { persistGeneratedDocument } from '@/features/documents/persist-document';

import { canAccessDossier } from '@/features/documents/guard-dossier-access';
import { computeDossierAttendanceRate } from '@/features/attendance/attendance-rate';
import { acquisDeLApprenant, acquisDesObjectifs } from '@/features/documents/acquis-objectifs';
import { resultatDe } from '@/features/dossier/resultat/resultat';
import { buildLearnerDocument } from '@/features/documents/learner-documents';
import { archiverDocument } from '@/features/documents/archiver-automatiquement';

export const dynamic = 'force-dynamic';

const admin = () =>
  createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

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

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canAccessDossier(params.id))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const sb = admin();

  // Un stagiaire précis d'un dossier de groupe (29/11/2026) : sa propre
  // attestation, archivée à part.
  const learnerId = req.nextUrl.searchParams.get('learnerId');
  if (learnerId && /^[0-9a-f-]{36}$/i.test(learnerId)) {
    const built = await buildLearnerDocument(sb as never, { type: 'attestation_fin', dossierId: params.id, sessionId: '', learnerId });
    if (!built) return NextResponse.json({ error: 'learner_not_in_dossier' }, { status: 404 });
    const archive = await archiverDocument(sb as never, { type: 'attestation_fin', dossierId: params.id, sessionId: '', learnerId });
    if (!archive.ok) console.error('[attestation] archivage impossible', params.id, learnerId, archive.raison);
    return new NextResponse(Buffer.from(built.bytes), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${built.filename}"`, 'Cache-Control': 'no-store' },
    });
  }

  const { data: dossierData, error: dossierErr } = await sb
    .schema('app')
    .from('dossiers')
    .select(`
      reference, start_date, end_date, total_hours, modality,
      organization_id, learner_id,
      learner:learners!dossiers_learner_id_fkey(first_name, last_name, email, birth_date),
      formation:formations(title, objectives)
    `)
    .eq('id', params.id)
    .maybeSingle();

  if (dossierErr || !dossierData) {
    return NextResponse.json({ error: 'dossier_not_found', details: dossierErr?.message }, { status: 404 });
  }

  const d = dossierData as unknown as {
    reference: string;
    start_date: string;
    end_date: string;
    total_hours: number;
    modality: string;
    organization_id: string;
    learner_id: string | null;
    learner: { first_name: string; last_name: string; email: string; birth_date: string | null } | null;
    formation: { title: string; objectives: string[] | null } | null;
  };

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

  const attendanceRate = await computeDossierAttendanceRate(sb, params.id);
  // Acquis par objectif (0234), lus à part : la colonne peut manquer avant la migration.
  const { data: acquisRow } = await sb.schema('app').from('dossiers').select('acquis_objectifs, acquis_par_apprenant, resultats' as never).eq('id', params.id).maybeSingle();
  const resultat = d.learner_id ? resultatDe((acquisRow as { resultats?: unknown } | null)?.resultats, d.learner_id) : null;
  const acquis = acquisDesObjectifs(
    d.formation?.objectives ?? [],
    (acquisRow as { acquis_objectifs?: unknown } | null)?.acquis_objectifs,
    acquisDeLApprenant((acquisRow as { acquis_par_apprenant?: unknown } | null)?.acquis_par_apprenant, d.learner_id),
  );

  const orgId = d.organization_id;
  const branding = await loadOrgBranding(sb as never, orgId);

  const input: AttestationInput = {
    organization: {
      name: org?.name ?? 'Organisme de formation',
      siret: org?.siret ?? null,
      nda: org?.declaration_activite ?? null,
      address: composeAddress(org?.address),
      contactEmail: org?.contact_email ?? null,
      contactPhone: (org as { contact_phone?: string | null } | null)?.contact_phone ?? null,
      certifications: (org as { certifications?: string | null } | null)?.certifications ?? null,
      representativeName: branding.representativeName ?? org?.contact_email ?? null,
    },
    signaturePng: branding.signaturePng,
    stampPng: branding.stampPng,
    logoPng: branding.logoPng,
    representativeTitle: branding.representativeTitle,
    place: org?.address?.city ?? null,
    learner: {
      firstName: d.learner?.first_name ?? '—',
      lastName: d.learner?.last_name ?? '—',
      email: d.learner?.email ?? '—',
      birthDate: d.learner?.birth_date ?? null,
    },
    formation: {
      title: d.formation?.title ?? '—',
      objectives: d.formation?.objectives ?? [],
    },
    acquis,
    resultat,
    dossier: {
      reference: d.reference,
      startDate: d.start_date,
      endDate: d.end_date,
      totalHours: d.total_hours,
      modality: d.modality,
      attendanceRate,
    },
    generatedAt: new Date(),
  };

  const pdfBytes = await generateAttestationPDF(input);

  try {
    await persistGeneratedDocument(sb as never, {
      organizationId: orgId,
      dossierId: params.id,
      kind: 'attestation_fin',
      title: 'Attestation de fin de formation',
      bytes: pdfBytes,
      generationInput: input,
      // Document vivant : heures suivies et résultats évoluent jusqu'à la clôture.
      sourceKey: `attestation_fin:${params.id}`,
      sourceUrl: `/api/dossiers/${params.id}/attestation.pdf`,
    });
  } catch (e) {
    console.error('[attestation] persist failed', e);
  }

  const filename = `attestation-${d.reference}.pdf`;

  try {
    const { error: auditErr } = await sb.schema('app').from('resource_access_log' as never).insert({
      organization_id: d.organization_id,
      target_kind: 'document', target_id: params.id, dossier_id: params.id,
      learner_id: d.learner_id ?? null, actor_kind: 'system', action: 'download',
    } as never);
    if (auditErr) console.error('resource_access_log insert failed (non-bloquant)', auditErr);
  } catch (err) {
    console.error('resource_access_log insert failed (non-bloquant)', err);
  }

  return new NextResponse(new Uint8Array(pdfBytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${filename}"`,
      'Cache-Control': 'private, no-cache, no-store, max-age=0, must-revalidate',
    },
  });
}
