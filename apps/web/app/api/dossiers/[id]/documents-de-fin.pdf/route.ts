import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { env } from '@/env.mjs';
import { canAccessDossier } from '@/features/documents/guard-dossier-access';
import { genererDocumentsDeFin, stagiairesDuDossier } from '@/features/documents/documents-de-fin';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const admin = () =>
  createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

/**
 * En un clic : l'attestation de fin de formation et le certificat de
 * réalisation de chaque stagiaire du dossier, archivés et déposés dans
 * l'espace entreprise, rendus en un seul PDF.
 */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canAccessDossier(params.id))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const sb = admin();
  const stagiaires = await stagiairesDuDossier(sb, params.id);
  if (stagiaires.length === 0) return NextResponse.json({ error: 'aucun_stagiaire' }, { status: 404 });
  const res = await genererDocumentsDeFin(sb, stagiaires);
  if (res.generes === 0) return NextResponse.json({ error: 'aucun_document', details: res.erreurs }, { status: 422 });
  if (res.erreurs.length) console.error('[documents de fin]', params.id, res.erreurs);
  return new NextResponse(new Uint8Array(res.pdf), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="documents-de-fin-${params.id.slice(0, 8)}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
