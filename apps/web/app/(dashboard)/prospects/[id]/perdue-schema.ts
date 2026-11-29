import { z } from 'zod';

export const MOTIFS_PERTE = [
  'Sans réponse',
  'Pas de budget',
  'Financement refusé',
  'Parti chez un autre organisme',
  'Projet abandonné ou reporté',
] as const;

export const marquerPerdueSchema = z.object({
  prospectId: z.string().uuid(),
  reason: z.string().trim().max(500).optional(),
});

export const rouvrirSchema = z.object({ prospectId: z.string().uuid() });
