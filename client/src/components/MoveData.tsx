// Moving work between versions of the dashboard: a browser-only page exports
// its saved changes (with card photos kept in the device) to a file; the server
// version (server/replay.ts) or another browser-only page, e.g. joosons.com
// after the old Safari link (standalone/local-api.ts), imports that file.

import { useState } from 'react';
import { Upload } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { errorMessage } from '../lib/errors.ts';
import { useConfirm } from '../lib/app-context.tsx';
import { Modal } from './ui.tsx';
import { devicePhotosFor, saveImportedPhotos } from '../cards/photos.ts';
import { STANDALONE } from '../lib/env.ts';

/** Downloads this page's saved changes. Returns how many there were. */
export async function exportSavedChanges(): Promise<number> {
  const { localExport } = await import('../standalone/local-api.ts');
  const exp = await localExport();
  const refs = [...JSON.stringify(exp.changes).matchAll(/"(idb:[A-Za-z0-9-]{8,64})"/g)].map((m) => m[1]);
  const images = await devicePhotosFor(refs);
  const file = { app: 'joosonsmsb', kind: 'changes', version: 1, exported_at: new Date().toISOString(), ...exp, images };
  const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `joosons-perubahan-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return exp.changes.length;
}

interface ImportResult {
  applied: number;
  failed: number;
  images: number;
  errors: string[];
}

/** Imports a file of saved changes from another browser-only page (into the server, or into this browser). */
export function ImportChangesModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const run = async () => {
    if (!file) return;
    if (!(await confirm({ message: t(STANDALONE ? 'move.importConfirmPage' : 'move.importConfirm'), confirmLabel: t('move.importAction'), danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      const body: unknown = JSON.parse(await file.text());
      if (STANDALONE) (await import('../standalone/local-api.ts')).setDevicePhotoSaver(saveImportedPhotos);
      try {
        setResult(await api.post<ImportResult>('/admin/import-changes', body));
      } catch (e) {
        if (e instanceof ApiError && e.code === 'already_imported' && (await confirm({ message: t('move.importAgain'), confirmLabel: t('move.importAction'), danger: true }))) {
          setResult(await api.post<ImportResult>('/admin/import-changes?force=1', body));
        } else throw e;
      }
    } catch (e) {
      setError(e instanceof SyntaxError ? t('move.notAFile') : e instanceof ApiError && e.code ? t(`move.err.${e.code}`) : errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t('move.importTitle')}
      onClose={result ? () => window.location.reload() : onClose}
      end={
        result ? (
          <button type="button" className="btn plain strong" onClick={() => window.location.reload()}>
            {t('common.done')}
          </button>
        ) : undefined
      }
    >
      {result ? (
        <div className="stack">
          <p>{t('move.importDone', { applied: result.applied, images: result.images })}</p>
          {result.failed > 0 && (
            <div className="notice warn">
              <div>
                <strong>{t('move.importSkipped', { n: result.failed })}</strong>
                <ul className="small">
                  {result.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="stack">
          <p>{t(STANDALONE ? 'move.importHelpPage' : 'move.importHelp')}</p>
          <ol className="small move-steps">
            <li>{t('move.step1')}</li>
            <li>{t('move.step2')}</li>
            <li>{t(STANDALONE ? 'move.step3Page' : 'move.step3')}</li>
          </ol>
          <label className="field">
            <span className="field-label">{t('move.file')}</span>
            <input className="input" type="file" accept="application/json,.json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
          <button type="button" className="btn primary" disabled={!file || busy} onClick={() => void run()}>
            <Upload aria-hidden />
            {busy ? t('move.importing') : t('move.importAction')}
          </button>
        </div>
      )}
    </Modal>
  );
}
