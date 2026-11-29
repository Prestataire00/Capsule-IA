'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAction } from 'next-safe-action/hooks';
import { RotateCcw, XCircle } from 'lucide-react';
import { marquerDemandePerdue, rouvrirDemande } from './actions';
import { MOTIFS_PERTE } from './perdue-schema';

const ERREURS: Record<string, string> = {
  forbidden: 'Votre rôle ne permet pas de modifier cette demande.',
  not_found: 'Demande introuvable.',
  already_converted: 'Cette demande est déjà devenue un dossier.',
};

const BOUTON =
  'inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border text-[13px] font-medium transition disabled:opacity-50';

function messageErreur(res: { data?: { ok: boolean; error?: string }; serverError?: string } | undefined): string | null {
  if (res?.data?.ok) return null;
  const code = res?.data && 'error' in res.data ? res.data.error : undefined;
  return ERREURS[code ?? ''] ?? res?.serverError ?? 'L’opération a échoué.';
}

export function PerdueControls({ prospectId, perdue }: { prospectId: string; perdue: boolean }) {
  const router = useRouter();
  const [ouvert, setOuvert] = useState(false);
  const [motif, setMotif] = useState('');
  const [erreur, setErreur] = useState<string | null>(null);
  const marquer = useAction(marquerDemandePerdue);
  const rouvrir = useAction(rouvrirDemande);
  const pending = marquer.isPending || rouvrir.isPending;

  if (perdue) {
    return (
      <span className="flex flex-col items-end gap-1">
        <button
          type="button"
          disabled={pending}
          onClick={async () => {
            setErreur(null);
            const res = await rouvrir.executeAsync({ prospectId });
            const e = messageErreur(res);
            if (e) setErreur(e);
            else router.refresh();
          }}
          className={`${BOUTON} border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800`}
        >
          <RotateCcw className="w-3.5 h-3.5" /> {rouvrir.isPending ? 'Réouverture…' : 'Rouvrir la demande'}
        </button>
        {erreur && <span className="text-[11px] text-red-600">{erreur}</span>}
      </span>
    );
  }

  return (
    <span className="relative">
      <button
        type="button"
        onClick={() => setOuvert((v) => !v)}
        className={`${BOUTON} border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-red-50 hover:text-red-700 hover:border-red-200 dark:hover:bg-red-950/40 dark:hover:text-red-300`}
      >
        <XCircle className="w-3.5 h-3.5" /> Marquer perdue
      </button>
      {ouvert && (
        <div className="absolute right-0 top-11 z-30 w-80 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-md p-4 space-y-3">
          <div>
            <p className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">Le prospect ne donne pas suite ?</p>
            <p className="text-[12px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              La demande sort du suivi. Elle reste consultable et peut être rouverte.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {MOTIFS_PERTE.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMotif(m)}
                className={`h-7 px-2.5 rounded-full text-[12px] border transition ${
                  motif === m
                    ? 'bg-red-50 border-red-200 text-red-700 dark:bg-red-950/40 dark:border-red-900 dark:text-red-300'
                    : 'border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <textarea
            value={motif}
            onChange={(e) => setMotif(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder="Motif (facultatif)"
            className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-[13px] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
          />
          {erreur && <p className="text-[12px] text-red-600">{erreur}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setOuvert(false)}
              className="h-8 px-3 rounded-lg text-[13px] text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
            >
              Annuler
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={async () => {
                setErreur(null);
                const res = await marquer.executeAsync({ prospectId, reason: motif || undefined });
                const e = messageErreur(res);
                if (e) {
                  setErreur(e);
                  return;
                }
                setOuvert(false);
                router.refresh();
              }}
              className="h-8 px-3 rounded-lg text-[13px] font-medium bg-red-600 hover:bg-red-700 text-white shadow-sm transition disabled:opacity-50"
            >
              {marquer.isPending ? 'Enregistrement…' : 'Marquer perdue'}
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
