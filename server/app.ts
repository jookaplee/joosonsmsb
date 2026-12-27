import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Query } from './http.ts';
import { createRouter, type RouterOptions } from './routes.ts';
import { HttpError } from './http.ts';
import type { WaLive } from './wa-live.ts';
import { clearedCookie, createLimiter, createSessions, loginPage, readCookie, safeNext, SESSION_COOKIE, sessionCookie, type Credentials } from './auth.ts';
import { getImage, imageId, MAX_IMAGE_BYTES, putImage, sniffImage } from './images-store.ts';
import type { CardImage, CardReading, CategoryHint } from '../shared/cards.ts';
import type { CardDetail } from '../shared/types.ts';

/** Reads business card photos on the server (Anthropic key set on the server). */
export interface CardReader {
  read(input: { images: CardImage[]; categories: CategoryHint[] }): Promise<CardReading>;
}

export interface AppOptions extends RouterOptions {
  staticDir?: string;
  /** WhatsApp Business Platform webhook, sending and the server-side WhatsApp agent. */
  waLive?: WaLive;
  /** Sign-in for the dashboard and API (sign-in page + session cookie, or HTTP Basic). The WhatsApp webhook stays open: Meta signs it. */
  auth?: Credentials;
  /** URL path the dashboard is served under, e.g. "/joosonssalesmarketing/" (default "/"). */
  basePath?: string;
  /** Business cards are read on the server. */
  cardReader?: CardReader;
  /** Moves the saved changes of an old browser-only page onto this server (POST /api/admin/import-changes). */
  changeImport?: (file: unknown, opts: { force: boolean }) => unknown;
}

/** "/joosonssalesmarketing" -> "/joosonssalesmarketing/" ("/" when empty). */
export function normalizeBase(p?: string): string {
  let b = (p ?? '/').trim() || '/';
  if (!b.startsWith('/')) b = `/${b}`;
  if (!b.endsWith('/')) b += '/';
  return b.replace(/\/{2,}/g, '/');
}

const fail = (res: Response, e: unknown) => {
  if (e instanceof HttpError) {
    res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.details ? { details: e.details } : {}) });
  } else {
    console.error(e);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/** Pages and files anyone may load: sign-in, the app shell's static files, health, and Meta's signed webhook. */
const isPublic = (path: string) =>
  path === '/login' ||
  path === '/api/health' ||
  path === '/webhooks/whatsapp' ||
  path === '/manifest.webmanifest' ||
  path === '/favicon.svg' ||
  path.startsWith('/icons/') ||
  path.startsWith('/assets/');

export function createApp(opts: AppOptions) {
  const base = normalizeBase(opts.basePath);
  // Saved changes moved from an old page replay with their own dates.
  const { handle } = createRouter(opts);
  const app = express();
  app.disable('x-powered-by');
  // Behind nginx/Apache (same machine or a Docker bridge): trust its X-Forwarded-* headers.
  app.set('trust proxy', process.env.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal');

  const site: Router = express.Router();
  const user = (res: Response): string | undefined => res.locals.user as string | undefined;

  const wa = opts.waLive;
  if (wa) {
    // Meta's webhook: GET to verify the URL, POST (raw body, signed) for messages and delivery reports.
    site.get('/webhooks/whatsapp', (req: Request, res: Response) => {
      const challenge = wa.verify(req.query as Record<string, unknown>);
      if (challenge === null) res.sendStatus(403);
      else res.type('text/plain').send(challenge);
    });
    site.post('/webhooks/whatsapp', express.raw({ type: '*/*', limit: '2mb' }), (req: Request, res: Response) => {
      wa.handleWebhook(req.body as Buffer, req.get('x-hub-signature-256')).then(
        (status) => res.sendStatus(status),
        (e) => fail(res, e),
      );
    });
  }

  if (opts.auth) {
    const sessions = createSessions(opts.auth);
    const limiter = createLimiter();
    const appName = opts.appName ?? 'JOOSONS';
    const cookieOpts = (req: Request) => ({ path: base, secure: req.secure });

    site.get('/login', (req: Request, res: Response) => {
      const next = safeNext(req.query.next, base);
      if (sessions.verify(readCookie(req.get('cookie'), SESSION_COOKIE))) return void res.redirect(302, next);
      res.set('Cache-Control', 'no-store').type('html').send(loginPage({ base, appName, next }));
    });
    site.post('/login', express.urlencoded({ extended: false, limit: '10kb' }), (req: Request, res: Response) => {
      const b = (req.body ?? {}) as { user?: unknown; password?: unknown; next?: unknown };
      const next = safeNext(b.next, base);
      const name = typeof b.user === 'string' ? b.user : '';
      const ip = req.ip ?? 'unknown';
      res.set('Cache-Control', 'no-store');
      if (limiter.blocked(ip)) return void res.status(429).type('html').send(loginPage({ base, appName, next, error: 'blocked', user: name }));
      if (!sessions.checkPassword(name, typeof b.password === 'string' ? b.password : '')) {
        limiter.fail(ip);
        return void res.status(401).type('html').send(loginPage({ base, appName, next, error: 'wrong', user: name }));
      }
      limiter.reset(ip);
      res.set('Set-Cookie', sessionCookie(sessions.issue(name.trim()), cookieOpts(req)));
      res.redirect(303, next);
    });
    site.post('/logout', (req: Request, res: Response) => {
      res.set('Set-Cookie', clearedCookie(cookieOpts(req)));
      res.redirect(303, `${base}login`);
    });

    site.use((req: Request, res: Response, next: NextFunction) => {
      const who = sessions.verify(readCookie(req.get('cookie'), SESSION_COOKIE)) ?? sessions.checkBasic(req.get('authorization'));
      if (who) {
        res.locals.user = who;
        return next();
      }
      if (isPublic(req.path)) return next();
      if (req.path.startsWith('/api/')) return void res.status(401).json({ error: 'Sign in required', code: 'auth_required' });
      if (req.method === 'GET' && req.accepts('html')) return void res.redirect(302, `${base}login?next=${encodeURIComponent(req.originalUrl)}`);
      res.status(401).send('Sign in required');
    });
  }

  // The session (or none) for this browser; the dashboard shows "Sign out" when signed in.
  site.get('/api/session', (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store').json({ auth: !!opts.auth, user: user(res) ?? null });
  });

  // Saved changes moved from an old browser-only page (can be large: up to 50 MB with card photos).
  site.post('/api/admin/import-changes', express.json({ limit: '50mb' }), (req: Request, res: Response) => {
    if (!opts.changeImport) return void res.status(404).json({ error: 'Not found' });
    try {
      res.json(opts.changeImport(req.body, { force: req.query.force === '1' }));
    } catch (e) {
      fail(res, e);
    }
  });

  // Photos (business cards): the browser sends the resized JPEG as is.
  site.post('/api/images', express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }), (req: Request, res: Response) => {
    const buf = Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : new Uint8Array();
    const mime = sniffImage(buf);
    if (!mime) return void res.status(415).json({ error: 'Send a JPEG, PNG or WebP photo', code: 'bad_image' });
    const id = putImage(opts.db, buf, mime, new Date().toISOString());
    res.status(201).json({ ref: `img:${id}`, id, bytes: buf.length });
  });
  site.get('/api/images/:id', (req: Request, res: Response) => {
    const img = getImage(opts.db, Number(req.params.id));
    if (!img) return void res.status(404).json({ error: 'Not found' });
    // Photos never change once stored; only signed-in users can load them.
    res.set({ 'Content-Type': img.mime, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(img.data));
  });

  site.use(express.json({ limit: '1mb' }));

  // Read a business card with the server's Anthropic key.
  site.post('/api/cards/:id/read', (req: Request, res: Response) => {
    const reader = opts.cardReader;
    if (!reader) return void res.status(409).json({ error: 'Business cards are read in the browser on this server', code: 'no_server_reader' });
    const id = Number(req.params.id);
    const got = handle('GET', `/cards/${id}`, {}, undefined);
    if (got.status !== 200) return void res.status(got.status).json(got.body);
    const card = (got.body as CardDetail).card;
    const images: CardImage[] = [];
    for (const ref of [card.front, card.back]) {
      const imgId = imageId(ref);
      const img = imgId ? getImage(opts.db, imgId) : null;
      if (img) images.push({ media_type: img.mime, data: Buffer.from(img.data).toString('base64') });
    }
    if (!images.length) return void res.status(409).json({ error: 'This card has no photo on the server', code: 'no_photo' });
    const categories = handle('GET', '/cards/categories', {}, undefined).body as CategoryHint[];
    handle('PATCH', `/cards/${id}`, {}, { status: 'reading' });
    reader.read({ images, categories }).then(
      (reading) => {
        const out = handle('PATCH', `/cards/${id}`, {}, { reading });
        res.status(out.status).json(out.body);
      },
      (e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        handle('PATCH', `/cards/${id}`, {}, { status: 'failed', error: message.slice(0, 300) });
        fail(res, e instanceof HttpError ? e : new HttpError(502, message, undefined, 'read_failed'));
      },
    );
  });

  if (wa) {
    // Send through the Business API (a new message, or an approved draft).
    site.post('/api/wa/send', (req: Request, res: Response) => {
      const b = (req.body ?? {}) as { lead_id?: unknown; body?: unknown; message_id?: unknown; template_id?: unknown };
      wa.send(Number(b.lead_id), String(b.body ?? ''), {
        draftId: Number(b.message_id) || undefined,
        templateId: Number(b.template_id) || null,
      }).then((m) => res.status(201).json(m), (e) => fail(res, e));
    });
    // Run the WhatsApp agent on one conversation now (server key).
    site.post('/api/wa/agent/run', (req: Request, res: Response) => {
      if (!wa.agentServer) return void res.status(409).json({ error: 'The WhatsApp agent runs in the browser on this server' });
      wa.runAgent(Number((req.body as { lead_id?: unknown })?.lead_id)).then((out) => res.json(out ?? { busy: true }), (e) => fail(res, e));
    });
  }

  site.use('/api', (req: Request, res: Response) => {
    const result = handle(req.method, req.path, req.query as Query, req.body, { user: user(res) });
    if (result.body === undefined) res.status(result.status).end();
    else res.status(result.status).json(result.body);
  });

  // Production: serve the built single-page app, told where it lives (<base href>).
  if (opts.staticDir && existsSync(opts.staticDir)) {
    const indexHtml = readFileSync(resolve(opts.staticDir, 'index.html'), 'utf8').replace(/<base href="[^"]*"\s*\/?>/, `<base href="${base}">`);
    // The page itself is always served with its <base href>, never as the raw file.
    site.get('/index.html', (_req: Request, res: Response) => res.redirect(301, base));
    site.use(
      express.static(opts.staticDir, {
        index: false,
        maxAge: '1h',
        setHeaders: (res, path) => {
          // File names under assets/ change with their content.
          if (/[\\/]assets[\\/]/.test(path)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
          if (path.endsWith('.webmanifest')) res.set('Content-Type', 'application/manifest+json');
        },
      }),
    );
    site.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || !req.accepts('html')) return next();
      res.set('Cache-Control', 'no-cache').type('html').send(indexHtml);
    });
  }

  if (base !== '/') {
    const bare = base.slice(0, -1);
    // "/joosonssalesmarketing" -> "/joosonssalesmarketing/" so relative links resolve.
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.path === bare) {
        const q = req.originalUrl.slice(req.originalUrl.indexOf(bare) + bare.length);
        return void res.redirect(301, `${base}${q.startsWith('?') ? q : ''}`);
      }
      next();
    });
    app.use(bare, site);
  } else {
    app.use(site);
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err) {
      if (err.type === 'entity.parse.failed') return void res.status(400).json({ error: 'Malformed JSON body' });
      if (err.type === 'entity.too.large') return void res.status(413).json({ error: 'The upload is too large', code: 'too_large' });
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
