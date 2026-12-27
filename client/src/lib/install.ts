// "Install as an app" hint for phones: Android/Chrome offers an install prompt;
// iPhone/iPad Safari needs Share -> Add to Home Screen.

import { useEffect, useState } from 'react';
import { IN_CLAUDE_VIEWER } from './env.ts';
import { load, save } from './storage.ts';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    for (const fn of listeners) fn();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    for (const fn of listeners) fn();
  });
}

const KEY = 'joosons.installHint';

export function useInstall() {
  const [, setTick] = useState(0);
  const [hidden, setHidden] = useState(() => load(KEY) === 'hidden');
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, []);
  const standalone =
    typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
  const phone = ios || /Android/.test(ua);
  const ev = deferred;
  return {
    canShow: !IN_CLAUDE_VIEWER && !standalone && !hidden && (phone || !!ev),
    ios,
    phone,
    prompt: ev
      ? async () => {
          await ev.prompt();
          deferred = null;
          setTick((n) => n + 1);
        }
      : null,
    dismiss: () => {
      save(KEY, 'hidden');
      setHidden(true);
    },
  };
}
