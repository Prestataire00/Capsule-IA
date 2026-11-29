import { describe, expect, it } from 'vitest';
import { conformiteFin, type StagiaireFin } from './conformite-fin';

const s = (nom: string, o: Partial<StagiaireFin> = {}): StagiaireFin => ({ nom, present: true, emargementRegle: true, satisfaction: 'rempli', resultatSaisi: true, ...o });

describe('conformité de fin de formation', () => {
  it('tout est fait : conforme', () => {
    expect(conformiteFin({ stagiaires: [s('Léa'), s('Paul')], formateurASigne: true })).toEqual({ conforme: true, manques: [], parStagiaire: [] });
  });
  it('liste ce qui manque, stagiaire par stagiaire', () => {
    const r = conformiteFin({
      stagiaires: [s('Léa', { satisfaction: 'envoye' }), s('Paul', { resultatSaisi: false }), s('Ana', { emargementRegle: false })],
      formateurASigne: false,
    });
    expect(r.conforme).toBe(false);
    expect(r.manques).toEqual([
      'Émargement à régler (signature, présent ou absent) : Ana.',
      'Le formateur n’a pas signé la feuille d’émargement.',
      'Satisfaction à chaud non reçue : Léa.',
      'Évaluation des acquis (Réussite / Échec) à cocher : Paul.',
    ]);
    expect(r.parStagiaire.map((p) => p.nom)).toEqual(['Léa', 'Paul', 'Ana']);
  });
  it('un absent ne doit ni satisfaction ni évaluation', () => {
    expect(conformiteFin({ stagiaires: [s('Léa', { present: false, satisfaction: 'aucun', resultatSaisi: false })], formateurASigne: true }).conforme).toBe(true);
  });
});
