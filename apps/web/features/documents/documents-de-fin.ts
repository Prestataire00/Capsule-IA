import 'server-only';
import { PDFDocument } from 'pdf-lib';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildLearnerDocument } from './learner-documents';
import { buildCertificatPdf } from './build-certificat-pdf';
import { persistGeneratedDocument } from './persist-document';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = SupabaseClient<any, any, any>;

export type StagiaireDeFin = { readonly dossierId: string; readonly learnerId: string };

export type DocumentsDeFin = {
  /** Toutes les attestations et tous les certificats, en un seul PDF. */
  readonly pdf: Uint8Array;
  readonly generes: number;
  readonly erreurs: string[];
};

/**
 * Les documents de fin de chaque stagiaire, en une fois (29/11/2026, Serra
 * Paysage) : son attestation de fin de formation et son certificat de
 * réalisation. Chacun est archivé dans son dossier et rendu visible dans
 * l'espace entreprise ; l'ensemble revient en un seul PDF à imprimer ou
 * envoyer. Lecture en service role : l'appelant a vérifié l'accès.
 */
export async function genererDocumentsDeFin(sb: Sb, stagiaires: readonly StagiaireDeFin[]): Promise<DocumentsDeFin> {
  const assemblage = await PDFDocument.create();
  const erreurs: string[] = [];
  let generes = 0;

  const ajouter = async (bytes: Uint8Array) => {
    const source = await PDFDocument.load(bytes);
    const pages = await assemblage.copyPages(source, source.getPageIndices());
    for (const page of pages) assemblage.addPage(page);
  };
  const rendreVisible = async (documentId: string) => {
    const { error } = await sb.schema('app').from('documents').update({ visible_entreprise: true } as never).eq('id', documentId);
    if (error) console.error('[documents de fin] non rendu visible', documentId, error.message);
  };

  for (const s of stagiaires) {
    const attestation = await buildLearnerDocument(sb, { type: 'attestation_fin', dossierId: s.dossierId, sessionId: '', learnerId: s.learnerId });
    if (!attestation) erreurs.push(`attestation ${s.learnerId} : non constructible`);
    else {
      const doc = await persistGeneratedDocument(sb as never, {
        organizationId: attestation.organizationId,
        dossierId: s.dossierId,
        kind: attestation.kind,
        title: attestation.title,
        bytes: attestation.bytes,
        generationInput: attestation.generationInput,
        sourceKey: `attestation_fin:${s.dossierId}::${s.learnerId}`,
        sourceUrl: `/api/dossiers/${s.dossierId}/attestation.pdf?learnerId=${s.learnerId}`,
        metadata: { learner_id: s.learnerId },
      });
      await rendreVisible(doc.documentId);
      await ajouter(attestation.bytes);
      generes += 1;
    }

    const certificat = await buildCertificatPdf(sb as never, s.dossierId, { persist: false, learnerId: s.learnerId });
    if (!certificat) erreurs.push(`certificat ${s.learnerId} : non constructible`);
    else {
      const doc = await persistGeneratedDocument(sb as never, {
        organizationId: certificat.organizationId,
        dossierId: s.dossierId,
        kind: 'certificat_realisation',
        title: `Certificat de réalisation — ${certificat.learnerName}`,
        bytes: certificat.bytes,
        generationInput: { dossier_id: s.dossierId, learner_id: s.learnerId },
        sourceKey: `certificat:${s.dossierId}:${s.learnerId}`,
        sourceUrl: `/api/dossiers/${s.dossierId}/certificat.pdf?learnerId=${s.learnerId}`,
        metadata: { learner_id: s.learnerId },
      });
      await rendreVisible(doc.documentId);
      await ajouter(certificat.bytes);
      generes += 1;
    }
  }
  return { pdf: await assemblage.save(), generes, erreurs };
}

/** Les stagiaires d'un dossier : le titulaire, puis les membres d'un dossier de groupe. */
export async function stagiairesDuDossier(sb: Sb, dossierId: string): Promise<StagiaireDeFin[]> {
  const [{ data: d }, { data: membres }] = await Promise.all([
    sb.schema('app').from('dossiers').select('learner_id').eq('id', dossierId).maybeSingle(),
    sb.schema('app').from('dossier_learners' as never).select('learner_id').eq('dossier_id' as never, dossierId as never),
  ]);
  const ids = [
    (d as { learner_id: string | null } | null)?.learner_id ?? null,
    ...((membres ?? []) as unknown as Array<{ learner_id: string }>).map((m) => m.learner_id),
  ].filter((x): x is string => Boolean(x));
  return [...new Set(ids)].map((learnerId) => ({ dossierId, learnerId }));
}
