import { useId } from 'react';

/** The JOOSONS app mark: three rising bars. "white" is a white tile for coloured backgrounds. */
export function BrandMark({ className = 'brand-mark', tone = 'color' }: { className?: string; tone?: 'color' | 'white' }) {
  const id = `brand-grad-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const bar = tone === 'white' ? '#0a6cff' : '#fff';
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3a95ff" />
          <stop offset="1" stopColor="#0062e0" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={tone === 'white' ? '#fff' : `url(#${id})`} />
      <rect x="7" y="17" width="4" height="8" rx="2" fill={bar} />
      <rect x="14" y="12" width="4" height="13" rx="2" fill={bar} />
      <rect x="21" y="7" width="4" height="18" rx="2" fill={bar} />
    </svg>
  );
}
