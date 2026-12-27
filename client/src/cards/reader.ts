// Reading cards: on the server when it has its own Anthropic key, otherwise in
// this browser with the key from the AI agent page. Also the small shared state
// of the scan screen (open / closed) and of cards being read.

import { useSyncExternalStore } from 'react';
import { api } from '../lib/api.ts';
import { IN_CLAUDE_VIEWER } from '../lib/env.ts';
import { getApiKey } from '../agent/engine.ts';
import { photoForReading } from './photos.ts';
import type { CardRow, CardSummary } from '../../../shared/types.ts';
import type { CategoryHint } from '../../../shared/cards.ts';

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const fn of listeners) fn();
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

// ---------- The scan screen ----------

const scan = store<{ open: boolean; nonce: number }>({ open: false, nonce: 0 });
export const openScan = () => scan.set({ open: true, nonce: scan.get().nonce + 1 });
export const closeScan = () => scan.set({ ...scan.get(), open: false });
export const useScan = () => useSyncExternalStore(scan.subscribe, scan.get);

/** Bumped whenever cards change, so lists and badges refresh. */
const version = store(0);
export const cardsChanged = () => version.set(version.get() + 1);
export const useCardsVersion = () => useSyncExternalStore(version.subscribe, version.get);

// ---------- Reading ----------

const reading = store<ReadonlySet<number>>(new Set());
export const useReading = () => useSyncExternalStore(reading.subscribe, reading.get);

/** Where cards can be read for this page, if anywhere. */
export function readerWhere(s: CardSummary | undefined): 'server' | 'browser' | null {
  if (s?.server) return 'server';
  if (!IN_CLAUDE_VIEWER && getApiKey()) return 'browser';
  return null;
}

/** Reads one card with Claude and stores the result on it. Returns the updated card. */
export async function readCardNow(card: Pick<CardRow, 'id' | 'front' | 'back'>, s: CardSummary | undefined): Promise<CardRow> {
  const where = readerWhere(s);
  if (!where) throw new Error('no_reader');
  reading.set(new Set([...reading.get(), card.id]));
  try {
    if (where === 'server') return await api.post<CardRow>(`/cards/${card.id}/read`, {});
    const images = (await Promise.all([card.front, card.back].filter((r): r is string => !!r).map(photoForReading))).filter((x) => x !== null);
    if (!images.length) throw new Error('photo_missing');
    try {
      const [{ default: Anthropic }, { readCard }, categories] = await Promise.all([
        import('@anthropic-ai/sdk'),
        import('../../../shared/card-reader.ts'),
        api.get<CategoryHint[]>('/cards/categories'),
      ]);
      const client = new Anthropic({ apiKey: getApiKey(), dangerouslyAllowBrowser: true, maxRetries: 2 });
      const result = await readCard({ client, images, categories });
      return await api.patch<CardRow>(`/cards/${card.id}`, { reading: result });
    } catch (e) {
      await api.patch(`/cards/${card.id}`, { status: 'failed', error: (e as Error).message?.slice(0, 300) || 'Could not read the card' }).catch(() => {});
      throw e;
    }
  } finally {
    const next = new Set(reading.get());
    next.delete(card.id);
    reading.set(next);
    cardsChanged();
  }
}
