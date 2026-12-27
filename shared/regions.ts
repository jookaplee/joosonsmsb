// Malaysian places -> the dashboard's regions (used by imports and by business cards).

import type { Region } from './constants.ts';

const REGION_WORDS: [Region, string[]][] = [
  ['sabah', ['sabah', 'kota kinabalu', 'labuan', 'sandakan', 'tawau']],
  ['sarawak', ['sarawak', 'kuching', 'miri', 'sibu', 'bintulu']],
  ['northern', ['pulau pinang', 'penang', 'perak', 'kedah', 'perlis', 'ipoh', 'alor setar', 'langkawi', 'butterworth', 'taiping']],
  ['southern', ['johor', 'melaka', 'malacca', 'sembilan', 'seremban', 'nilai', 'muar', 'batu pahat', 'kluang']],
  ['east_coast', ['pahang', 'kelantan', 'terengganu', 'kuantan', 'kota bharu', 'temerloh']],
  [
    'klang_valley',
    [
      'kuala lumpur', 'lembah klang', 'selangor', 'putrajaya', 'cyberjaya', 'klang', 'bangi', 'kajang', 'ttdi', 'subang',
      'bangsar', 'tropicana', 'wangsa maju', 'puchong', 'ampang', 'petaling', 'kelana jaya', 'keramat', 'shah alam',
      'setia alam', 'damansara', 'cheras', 'gombak', 'rawang', 'sepang', 'serdang', 'semenyih', 'mont kiara', 'sentul',
    ],
  ],
];

/** Maps a state/town to one of the dashboard's regions; unknown places default to the Klang Valley. */
export function regionOf(primary: string | undefined, full?: string): Region {
  const p = ` ${String(primary ?? '').toLowerCase()} `;
  if (/\bkl\b/.test(p)) return 'klang_valley';
  for (const text of [p, String(full ?? '').toLowerCase()]) {
    for (const [region, words] of REGION_WORDS) if (words.some((w) => text.includes(w))) return region;
  }
  return 'klang_valley';
}
