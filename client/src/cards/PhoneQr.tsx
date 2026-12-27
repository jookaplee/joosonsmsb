// A QR code that a phone camera turns into a link to this page's card
// scanner ("?scan=1" opens the camera screen, after signing in if needed).
// Shown on computers only: on a phone, the camera is already at hand.

import { useMemo } from 'react';
import { Copy, Smartphone } from 'lucide-react';
import { encode } from 'uqr';
import { useI18n } from '../lib/i18n.tsx';
import { useToast } from '../lib/app-context.tsx';
import { IN_CLAUDE_VIEWER } from '../lib/env.ts';
import { isPhone, scanLinkFrom } from './scan-link.ts';

/** The address a phone should open to land on the scanner, or null where no phone could open it. */
export function scanLink(): string | null {
  if (typeof window === 'undefined' || IN_CLAUDE_VIEWER) return null;
  return scanLinkFrom(document.baseURI);
}

/** True on phones and tablets, which have a camera of their own. */
export function onPhone(): boolean {
  return typeof navigator !== 'undefined' && isPhone(navigator.userAgent, navigator.maxTouchPoints);
}

/** The QR code as SVG: dark modules on white with a quiet zone, whatever the theme. */
export function QrCode({ text, size, label }: { text: string; size: number; label: string }) {
  const { path, n } = useMemo(() => {
    const qr = encode(text, { ecc: 'M', border: 3 });
    let d = '';
    qr.data.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (!row[x]) continue;
        let run = 1;
        while (x + run < row.length && row[x + run]) run++;
        d += `M${x} ${y}h${run}v1h-${run}z`;
        x += run - 1;
      }
    });
    return { path: d, n: qr.size };
  }, [text]);
  return (
    <svg className="qr-code" width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" role="img" aria-label={label}>
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** "Scan cards with your phone": the QR code with short steps (or a compact line in the scan screen). */
export function PhoneQr({ compact, deviceOnly, signIn }: { compact?: boolean; deviceOnly?: boolean; signIn?: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const link = useMemo(scanLink, []);
  if (!link || onPhone()) return null;

  const copy = () =>
    navigator.clipboard?.writeText(link).then(
      () => toast(t('card.linkCopied')),
      () => toast(link),
    );

  if (compact) {
    return (
      <div className="phone-qr compact">
        <QrCode text={link} size={104} label={t('card.qrAlt')} />
        <div>
          <strong>{t('card.phoneTitle')}</strong>
          <p className="muted small">{t('card.phoneCompact')}</p>
        </div>
      </div>
    );
  }
  return (
    <section className="card phone-qr" aria-labelledby="phone-qr-title">
      <QrCode text={link} size={148} label={t('card.qrAlt')} />
      <div className="phone-qr-text">
        <h2 id="phone-qr-title">
          <Smartphone aria-hidden />
          {t('card.phoneTitle')}
        </h2>
        <ol>
          <li>{t('card.phoneStep1')}</li>
          <li>{t('card.phoneStep2')}</li>
          {signIn && <li>{t('card.phoneSignIn')}</li>}
        </ol>
        {deviceOnly && <p className="muted small">{t('card.phoneDevice')}</p>}
        <button type="button" className="btn sm" onClick={() => void copy()}>
          <Copy aria-hidden />
          {t('card.copyLink')}
        </button>
      </div>
    </section>
  );
}
