export class ApiError extends Error {
  status: number;
  fields: Record<string, string>;
  /** Machine-readable reason, e.g. "read_only" or "persist_failed". */
  code?: string;
  constructor(status: number, message: string, fields: Record<string, string> = {}, code?: string) {
    super(message);
    this.status = status;
    this.fields = fields;
    this.code = code;
  }
}

export type Params = Record<string, string | number | boolean | null | undefined>;

export function withParams(path: string, params?: Params): string {
  if (!params) return path;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `${path}?${qs}` : path;
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  if (import.meta.env.VITE_STANDALONE === 'true') {
    const { localRequest } = await import('../standalone/local-api.ts');
    const res = await localRequest(method, path, body);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const data = (res.body ?? {}) as { error?: string; code?: string; details?: { fields?: Record<string, string> } };
    if (res.status >= 400) throw new ApiError(res.status, data.error ?? 'Error', data.details?.fields ?? {}, data.code);
    return res.body as T;
  }
  // Relative to <base href>, so the dashboard works under any path (e.g. /joosonssalesmarketing/).
  const res = await fetch(`api${path}`, {
    method,
    signal,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return answer<T>(res);
}

/** The sign-in page of this server, coming back to the current page afterwards. */
export function signInUrl(): string {
  return new URL(`login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`, document.baseURI).toString();
}

async function answer<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // The session ended (or never started): to the sign-in page.
    if (res.status === 401 && data.code === 'auth_required') window.location.assign(signInUrl());
    throw new ApiError(res.status, data.error ?? res.statusText, data.details?.fields ?? {}, data.code);
  }
  return data as T;
}

/** Sends a file (a photo) as the request body. Server only. */
async function upload<T>(path: string, blob: Blob): Promise<T> {
  const res = await fetch(`api${path}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
  return answer<T>(res);
}

export const api = {
  get: <T>(path: string, params?: Params, signal?: AbortSignal) => request<T>('GET', withParams(path, params), undefined, signal),
  post: <T>(path: string, body: unknown) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  del: (path: string) => request<void>('DELETE', path),
  upload,
};
