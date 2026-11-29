'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Pencil, X } from 'lucide-react';
import { chargerBrouillon, modifierBrouillon, type BrouillonEditable } from './brouillon-actions';

const champ =
  'w-full h-9 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[13px] text-zinc-900 dark:text-zinc-100';

/**
 * Corriger un brouillon avant de l'envoyer au client : payeur (financeur ou
 * reste à charge), libellé, montant, TVA, échéance.
 */
export function ModifierBrouillonButton({ invoiceId }: { invoiceId: string }) {
  const router = useRouter();
  const [b, setB] = useState<BrouillonEditable | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const ouvrir = () =>
    start(async () => {
      setErreur(null);
      const r = await chargerBrouillon(invoiceId);
      if (r.ok) setB(r.brouillon);
      else window.alert(r.error);
    });

  const enregistrer = () =>
    b &&
    start(async () => {
      setErreur(null);
      const r = await modifierBrouillon({
        invoiceId: b.invoiceId,
        funderId: b.payeur,
        description: b.description,
        unitAmountEuros: b.unitAmountEuros,
        quantity: b.quantity,
        vatRate: b.vatRate,
        dueAt: b.dueAt,
      });
      if (!r.ok) return setErreur(r.error);
      setB(null);
      router.refresh();
    });

  return (
    <>
      <button
        type="button"
        onClick={ouvrir}
        disabled={pending}
        title="Modifier le brouillon (payeur, montant…)"
        className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-violet-600 dark:hover:text-violet-400 transition px-1.5 py-1 rounded-md hover:bg-zinc-50 dark:hover:bg-zinc-900 disabled:opacity-40"
      >
        {pending && !b ? <Loader2 className="w-3 h-3 animate-spin" /> : <Pencil className="w-3 h-3" />}
      </button>
      {b && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={() => !pending && setB(null)}>
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-xl p-5 space-y-3 text-left"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-zinc-900 dark:text-zinc-100">Modifier le brouillon</h3>
              <button type="button" onClick={() => setB(null)} className="text-zinc-400 hover:text-zinc-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            {b.plusieursLignes && (
              <p className="text-[12px] text-amber-700 dark:text-amber-400">
                Ce brouillon a plusieurs lignes : supprimez-le et recréez-le pour le modifier.
              </p>
            )}
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-500">Payeur</span>
              <select className={champ} value={b.payeur} onChange={(e) => setB({ ...b, payeur: e.target.value })}>
                {b.payeurs.map((p) => (
                  <option key={p.id || 'reste'} value={p.id} disabled={p.refuse}>
                    {p.label}
                    {p.refuse ? ' (refusé)' : ''}
                  </option>
                ))}
              </select>
              <span className="block text-[11px] text-zinc-400">
                Le bon financeur n’est pas dans la liste ? Ajoutez-le d’abord dans{' '}
                <a href={`/dossiers/${b.dossierId}/facturation`} className="underline hover:text-violet-600">
                  l’onglet Facturation du dossier
                </a>
                .
              </span>
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-500">Libellé</span>
              <input className={champ} value={b.description} onChange={(e) => setB({ ...b, description: e.target.value })} />
            </label>
            <div className="grid grid-cols-3 gap-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-zinc-500">Prix unitaire HT (€)</span>
                <input type="number" step="0.01" min="0" className={champ} value={b.unitAmountEuros}
                  onChange={(e) => setB({ ...b, unitAmountEuros: Number(e.target.value) })} />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-zinc-500">Quantité</span>
                <input type="number" step="0.01" min="0.01" className={champ} value={b.quantity}
                  onChange={(e) => setB({ ...b, quantity: Number(e.target.value) })} />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-zinc-500">TVA (%)</span>
                <input type="number" step="0.1" min="0" max="100" className={champ} value={b.vatRate}
                  onChange={(e) => setB({ ...b, vatRate: Number(e.target.value) })} />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-500">Échéance</span>
              <input type="date" className={champ} value={b.dueAt} onChange={(e) => setB({ ...b, dueAt: e.target.value })} />
            </label>
            {erreur && <p className="text-[12px] text-rose-600 dark:text-rose-400">{erreur}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setB(null)} className="h-9 px-3 rounded-lg text-[13px] text-zinc-600 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                Annuler
              </button>
              <button
                type="button"
                onClick={enregistrer}
                disabled={pending || b.plusieursLignes}
                className="h-9 px-4 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 text-[13px] font-semibold disabled:opacity-40 inline-flex items-center gap-1.5"
              >
                {pending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Enregistrer
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
