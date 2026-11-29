// Ce qui doit être fait avant de clôturer la dernière séance d'un groupe
// (demande du 29/11/2026 : « la session ne puisse pas être clôturée sans que
// tout soit conforme, bien envoyé, reçu »). Pur.

export type StagiaireFin = {
  readonly nom: string;
  /** Présent (ou en retard, ou à distance) sur au moins une demi-journée de cette séance. */
  readonly present: boolean;
  /** Toutes ses demi-journées de la séance sont réglées : signée, attestée, absent ou excusé. */
  readonly emargementRegle: boolean;
  readonly satisfaction: 'rempli' | 'envoye' | 'aucun';
  readonly resultatSaisi: boolean;
};

export type ConformiteFin = {
  readonly conforme: boolean;
  /** Une phrase par manque, prête à afficher ou à envoyer. */
  readonly manques: readonly string[];
  readonly parStagiaire: ReadonlyArray<{ nom: string; aFaire: string[] }>;
};

const liste = (noms: readonly string[]) => (noms.length <= 4 ? noms.join(', ') : `${noms.slice(0, 4).join(', ')} et ${noms.length - 4} autre${noms.length - 4 > 1 ? 's' : ''}`);

export function conformiteFin(input: { stagiaires: readonly StagiaireFin[]; formateurASigne: boolean }): ConformiteFin {
  const manques: string[] = [];
  const parStagiaire = input.stagiaires.map((s) => {
    const aFaire: string[] = [];
    if (!s.emargementRegle) aFaire.push('émargement');
    if (s.present && s.satisfaction !== 'rempli') aFaire.push(s.satisfaction === 'envoye' ? 'satisfaction à chaud (envoyée, pas de réponse)' : 'satisfaction à chaud (pas envoyée)');
    if (s.present && !s.resultatSaisi) aFaire.push('évaluation des acquis (Réussite / Échec)');
    return { nom: s.nom, aFaire };
  });

  const sansEmargement = input.stagiaires.filter((s) => !s.emargementRegle).map((s) => s.nom);
  if (sansEmargement.length) manques.push(`Émargement à régler (signature, présent ou absent) : ${liste(sansEmargement)}.`);
  if (!input.formateurASigne) manques.push('Le formateur n’a pas signé la feuille d’émargement.');
  const sansSatisfaction = input.stagiaires.filter((s) => s.present && s.satisfaction !== 'rempli').map((s) => s.nom);
  if (sansSatisfaction.length) manques.push(`Satisfaction à chaud non reçue : ${liste(sansSatisfaction)}.`);
  const sansResultat = input.stagiaires.filter((s) => s.present && !s.resultatSaisi).map((s) => s.nom);
  if (sansResultat.length) manques.push(`Évaluation des acquis (Réussite / Échec) à cocher : ${liste(sansResultat)}.`);

  return { conforme: manques.length === 0, manques, parStagiaire: parStagiaire.filter((p) => p.aFaire.length > 0) };
}
