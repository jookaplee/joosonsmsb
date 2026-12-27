// Where a phone should go to land on the card scanner, and whether this is a phone.
// Pure functions, so they can be tested without a browser.

/** The page's own address with "?scan=1" (which opens the camera screen), or null for pages a phone cannot open. */
export function scanLinkFrom(baseURI: string): string | null {
  let url: URL;
  try {
    url = new URL('./', baseURI);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  url.search = 'scan=1';
  url.hash = '';
  return url.href;
}

/** Phones and tablets (which have a camera of their own); iPadOS reports itself as a Mac with touch. */
export function isPhone(userAgent: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod|Android/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}
