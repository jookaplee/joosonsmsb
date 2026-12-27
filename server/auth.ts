// Sign-in for a server on the internet (DASHBOARD_PASSWORD): a sign-in page
// that sets a signed session cookie, so the dashboard also works as an app on
// a phone's home screen (where the browser's own password box is unreliable).
// HTTP Basic credentials are still accepted for scripts.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'joosons_session';
/** Sessions last 60 days on a device. */
export const SESSION_DAYS = 60;

export interface Credentials {
  user: string;
  password: string;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const unb64url = (s: string) => Buffer.from(s, 'base64url').toString('utf8');

/**
 * Signs and checks session cookies. The key comes from the credentials, so
 * changing the password signs everyone out.
 */
export function createSessions(creds: Credentials) {
  const key = createHmac('sha256', 'joosons-session-v1').update(`${creds.user}\n${creds.password}`).digest();
  const mac = (payload: string) => createHmac('sha256', key).update(payload).digest('base64url');
  return {
    checkPassword: (user: string, password: string) => same(user.trim(), creds.user) && same(password, creds.password),
    /** Credentials from an `Authorization: Basic` header. */
    checkBasic(header: string | undefined): string | null {
      const [scheme, encoded] = (header ?? '').split(' ');
      if (scheme !== 'Basic' || !encoded) return null;
      const [u, ...rest] = Buffer.from(encoded, 'base64').toString('utf8').split(':');
      return same(u, creds.user) && same(rest.join(':'), creds.password) ? u : null;
    },
    issue(user: string, now = Date.now()): string {
      const payload = `${b64url(user)}.${Math.floor(now / 1000) + SESSION_DAYS * 86400}`;
      return `${payload}.${mac(payload)}`;
    },
    /** The signed-in user, or null for a missing, forged or expired cookie. */
    verify(value: string | undefined, now = Date.now()): string | null {
      const parts = (value ?? '').split('.');
      if (parts.length !== 3) return null;
      const [u, exp, sig] = parts;
      if (!same(sig, mac(`${u}.${exp}`)) || !(Number(exp) * 1000 > now)) return null;
      const user = unb64url(u);
      return same(user, creds.user) ? user : null;
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;

/** One cookie from a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function sessionCookie(value: string, opts: { path: string; secure: boolean }): string {
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    `Path=${opts.path}`,
    `Max-Age=${SESSION_DAYS * 86400}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(opts.secure ? ['Secure'] : []),
  ].join('; ');
}

export function clearedCookie(opts: { path: string; secure: boolean }): string {
  return [`${SESSION_COOKIE}=`, `Path=${opts.path}`, 'Max-Age=0', 'HttpOnly', 'SameSite=Lax', ...(opts.secure ? ['Secure'] : [])].join('; ');
}

/** Slows down password guessing: at most `max` failures per address per window. */
export function createLimiter(max = 10, windowMs = 15 * 60_000) {
  const hits = new Map<string, { n: number; until: number }>();
  return {
    blocked(ip: string, now = Date.now()): boolean {
      const h = hits.get(ip);
      return !!h && h.until > now && h.n >= max;
    },
    fail(ip: string, now = Date.now()): void {
      const h = hits.get(ip);
      if (!h || h.until <= now) hits.set(ip, { n: 1, until: now + windowMs });
      else h.n += 1;
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
    },
    reset(ip: string): void {
      hits.delete(ip);
    },
  };
}

/** Where to go after signing in: only a page of this app. */
export function safeNext(next: unknown, base: string): string {
  const s = typeof next === 'string' ? next : '';
  return s.startsWith(base) && !s.startsWith('//') && !s.includes('\\') && !/[\r\n]/.test(s) ? s : base;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The sign-in page (plain HTML, no script), in Bahasa Malaysia with English beneath. */
export function loginPage(o: { base: string; appName: string; next: string; error?: 'wrong' | 'blocked'; user?: string }): string {
  const err =
    o.error === 'blocked'
      ? 'Terlalu banyak cubaan. Cuba lagi selepas 15 minit. <span>Too many attempts. Try again in 15 minutes.</span>'
      : o.error === 'wrong'
        ? 'Nama pengguna atau kata laluan salah. <span>Wrong user name or password.</span>'
        : '';
  return `<!doctype html>
<html lang="ms">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#0a66d9">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(o.appName)}">
<link rel="manifest" href="${esc(o.base)}manifest.webmanifest">
<link rel="icon" type="image/svg+xml" href="${esc(o.base)}favicon.svg">
<link rel="apple-touch-icon" href="${esc(o.base)}icons/apple-touch-icon.png">
<title>Log masuk · ${esc(o.appName)}</title>
<style>
:root{--bg:#f2f2f7;--card:#fff;--text:#1c1c1e;--muted:#6e6e73;--line:rgba(60,60,67,.18);--field:#f2f2f7;--accent:#0a66d9;--bad:#c62828}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--text:#f5f5f7;--muted:#98989d;--line:rgba(84,84,88,.6);--field:#2c2c2e;--accent:#0a84ff;--bad:#ff6b6b}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;padding:24px 16px}
main{width:100%;max-width:380px}
.logo{width:64px;height:64px;border-radius:16px;margin:0 auto 14px;display:block}
h1{font-size:26px;text-align:center;margin:0 0 4px;letter-spacing:-.02em}
p.sub{text-align:center;color:var(--muted);margin:0 0 22px;font-size:15px}
form{background:var(--card);border-radius:14px;padding:18px;display:grid;gap:12px;box-shadow:0 1px 3px rgba(0,0,0,.06)}
label{font-size:13px;font-weight:600;color:var(--muted);display:grid;gap:6px}
label span,.err span{font-weight:400}
input{font:inherit;font-size:17px;padding:12px 14px;border-radius:10px;border:1px solid transparent;background:var(--field);color:var(--text);width:100%}
input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 25%,transparent)}
button{font:inherit;font-weight:600;font-size:17px;padding:13px;border:0;border-radius:12px;background:var(--accent);color:#fff;cursor:pointer;margin-top:4px}
.err{color:var(--bad);font-size:14px;margin:0}
.err span{display:block;color:var(--muted);font-size:13px}
footer{text-align:center;color:var(--muted);font-size:12px;margin-top:16px}
</style>
</head>
<body>
<main>
<img class="logo" src="${esc(o.base)}icons/icon-192.png" alt="">
<h1>${esc(o.appName)}</h1>
<p class="sub">Jualan &amp; Pemasaran B2B · Sales &amp; Marketing</p>
<form method="post" action="${esc(o.base)}login">
${err ? `<p class="err" role="alert">${err}</p>` : ''}
<input type="hidden" name="next" value="${esc(o.next)}">
<label>Nama pengguna <span>User name</span><input name="user" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${esc(o.user ?? '')}"></label>
<label>Kata laluan <span>Password</span><input name="password" type="password" autocomplete="current-password" required${o.error ? ' autofocus' : ''}></label>
<button type="submit">Log masuk</button>
</form>
<footer>Kekal log masuk pada peranti ini selama ${SESSION_DAYS} hari.</footer>
</main>
</body>
</html>`;
}
