import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode } from 'uqr';
import { isPhone, scanLinkFrom } from '../../client/src/cards/scan-link.ts';

test('the phone QR code points at the scanner of this same page', () => {
  assert.equal(scanLinkFrom('https://joosons.com/joosonssalesmarketing/'), 'https://joosons.com/joosonssalesmarketing/?scan=1');
  // whatever page and query the computer is on, the phone lands on the scanner
  assert.equal(scanLinkFrom('https://joosons.com/joosonssalesmarketing/cards?status=open#x'), 'https://joosons.com/joosonssalesmarketing/?scan=1');
  assert.equal(scanLinkFrom('https://jookaplee.github.io/joosonsmsb/index.html?a=1'), 'https://jookaplee.github.io/joosonsmsb/?scan=1');
  assert.equal(scanLinkFrom('http://192.168.1.20:3000/'), 'http://192.168.1.20:3000/?scan=1');
  // a saved file or a viewer's internal page cannot be opened by a phone
  assert.equal(scanLinkFrom('file:///Users/me/joosons.html'), null);
  assert.equal(scanLinkFrom('about:srcdoc'), null);
  assert.equal(scanLinkFrom('not a url'), null);
});

test('phones and tablets get no QR code; computers do', () => {
  assert.equal(isPhone('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5), true);
  assert.equal(isPhone('Mozilla/5.0 (Linux; Android 15; Pixel 9)', 5), true);
  assert.equal(isPhone('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true, 'iPad reports itself as a Mac with touch');
  assert.equal(isPhone('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), false);
  assert.equal(isPhone('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0), false);
});

test('the link fits a small, easy-to-scan QR code', () => {
  const qr = encode(scanLinkFrom('https://joosons.com/joosonssalesmarketing/')!, { ecc: 'M', border: 3 });
  assert.ok(qr.version <= 4, `version ${qr.version}`);
  assert.equal(qr.size, qr.data.length);
});
