// The scan screen: take a photo of a business card (or pick photos from the
// gallery), keep it, let Claude read it, then review and save it as a lead.

import { useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Camera, Images, RotateCcw, ScanLine, Trash2 } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { useToast } from '../lib/app-context.tsx';
import { load, save } from '../lib/storage.ts';
import { Modal } from '../components/ui.tsx';
import { cardsChanged, closeScan, readCardNow, readerWhere, useScan } from './reader.ts';
import { preparePhoto, storePhoto, type PreparedPhoto } from './photos.ts';
import { CardReview } from './CardReview.tsx';
import { PhoneQr } from './PhoneQr.tsx';
import type { CardRow, CardSummary } from '../../../shared/types.ts';

const SOURCE_KEY = 'joosons.cardSource';

export function ScanSheet() {
  const { open, nonce } = useScan();
  if (!open) return null;
  return <ScanFlow key={nonce} />;
}

type Step = { kind: 'capture' } | { kind: 'review'; id: number } | { kind: 'batch'; done: number; total: number; failed: number };

function ScanFlow() {
  const { t } = useI18n();
  const [step, setStep] = useState<Step>({ kind: 'capture' });
  return (
    <Modal title={step.kind === 'review' ? t('card.reviewTitle') : t('card.scanTitle')} onClose={closeScan} width={620}>
      {step.kind === 'capture' && <Capture onCard={(id) => setStep({ kind: 'review', id })} onBatch={(s) => setStep(s)} />}
      {step.kind === 'review' && <CardReview id={step.id} onClose={closeScan} onAnother={() => setStep({ kind: 'capture' })} />}
      {step.kind === 'batch' && (
        <div className="scan-batch" role="status">
          <div className="spinner" aria-hidden />
          <p>{t('card.batchProgress', { done: step.done, total: step.total })}</p>
          {step.failed > 0 && <p className="muted small">{t('card.batchFailed', { n: step.failed })}</p>}
        </div>
      )}
    </Modal>
  );
}

function PhotoTile({ label, hint, photo, onPick, onClear, primary }: { label: string; hint: string; photo: PreparedPhoto | null; onPick: (f: File) => void; onClear: () => void; primary?: boolean }) {
  const { t } = useI18n();
  const camera = useRef<HTMLInputElement>(null);
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) onPick(f);
  };
  return (
    <div className={`scan-tile ${photo ? 'has-photo' : ''} ${primary ? 'primary' : ''}`}>
      {photo ? (
        <>
          <img src={photo.preview} alt={label} />
          <div className="scan-tile-actions">
            <button type="button" className="btn sm" onClick={() => camera.current?.click()}>
              <RotateCcw aria-hidden />
              {t('card.retake')}
            </button>
            <button type="button" className="btn sm ghost icon" onClick={onClear} aria-label={`${t('common.delete')}: ${label}`}>
              <Trash2 aria-hidden />
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="scan-tile-empty" onClick={() => camera.current?.click()}>
          <Camera aria-hidden />
          <strong>{label}</strong>
          <span>{hint}</span>
        </button>
      )}
      {/* capture="environment": the phone opens its back camera; on a computer this is a file chooser. */}
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={onFile} />
    </div>
  );
}

function Capture({ onCard, onBatch }: { onCard: (id: number) => void; onBatch: (s: Step) => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const gallery = useRef<HTMLInputElement>(null);
  const [front, setFront] = useState<PreparedPhoto | null>(null);
  const [back, setBack] = useState<PreparedPhoto | null>(null);
  const [source, setSource] = useState(() => load(SOURCE_KEY) ?? '');
  const [busy, setBusy] = useState(false);

  const prepare = async (f: File, set: (p: PreparedPhoto) => void) => {
    try {
      set(await preparePhoto(f));
    } catch {
      toast(t('card.photoUnreadable'), 'bad');
    }
  };

  /** Keeps the photos and makes the card. */
  const create = async (photo: PreparedPhoto, backPhoto: PreparedPhoto | null): Promise<CardRow> => {
    const [f, th, b] = await Promise.all([storePhoto(photo.full), storePhoto(photo.thumb), backPhoto ? storePhoto(backPhoto.full) : Promise.resolve(null)]);
    const card = await api.post<CardRow>('/cards', { front: f, thumb: th, back: b, source: source.trim() || null });
    cardsChanged();
    return card;
  };

  const go = async () => {
    if (!front) return;
    setBusy(true);
    save(SOURCE_KEY, source.trim());
    try {
      onCard((await create(front, back)).id);
    } catch (e) {
      toast((e as Error).message || t('error.generic'), 'bad');
      setBusy(false);
    }
  };

  // Several photos from the gallery: one card each, read one after another.
  const batch = async (files: File[]) => {
    save(SOURCE_KEY, source.trim());
    const summary = await api.get<CardSummary>('/cards/summary').catch(() => undefined);
    const canRead = !!readerWhere(summary);
    let done = 0;
    let failed = 0;
    onBatch({ kind: 'batch', done, total: files.length, failed });
    for (const f of files) {
      try {
        const card = await create(await preparePhoto(f), null);
        if (canRead) await readCardNow(card, summary).catch(() => (failed += 1));
      } catch {
        failed += 1;
      }
      done += 1;
      onBatch({ kind: 'batch', done, total: files.length, failed });
    }
    closeScan();
    toast(t('card.batchDone', { n: files.length - failed }));
    navigate('/cards?status=open');
  };

  return (
    <div className="scan">
      {!front && <PhoneQr compact />}
      <div className="scan-tiles">
        <PhotoTile primary label={t('card.front')} hint={t('card.frontHint')} photo={front} onPick={(f) => void prepare(f, setFront)} onClear={() => setFront(null)} />
        {front && <PhotoTile label={t('card.back')} hint={t('card.backHint')} photo={back} onPick={(f) => void prepare(f, setBack)} onClear={() => setBack(null)} />}
      </div>
      {!front && (
        <button type="button" className="btn scan-gallery" onClick={() => gallery.current?.click()}>
          <Images aria-hidden />
          {t('card.fromGallery')}
        </button>
      )}
      <input
        ref={gallery}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length === 1) void prepare(files[0], setFront);
          else if (files.length > 1) void batch(files.slice(0, 50));
        }}
      />
      <label className="field">
        <span className="field-label">{t('card.source')}</span>
        <input className="input" value={source} onChange={(e) => setSource(e.target.value)} placeholder={t('card.sourcePlaceholder')} maxLength={120} />
      </label>
      <p className="muted small scan-tip">{t('card.tip')}</p>
      <div className="scan-go">
        <button type="button" className="btn primary block" disabled={!front || busy} onClick={go}>
          <ScanLine aria-hidden />
          {busy ? t('card.saving') : t('card.read')}
        </button>
      </div>
    </div>
  );
}
