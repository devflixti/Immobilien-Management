/**
 * API-Client: Cookies (httpOnly) übernimmt der Browser, den CSRF-Token hängen wir an jede
 * schreibende Anfrage. Fehler kommen als ApiError mit verständlicher Meldung zurück.
 */
let csrfToken = '';
export const setCsrf = (t: string) => {
  csrfToken = t;
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network', 'Keine Verbindung. Bitte Internet prüfen.');
  }
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) {
    const msg = (data && typeof data === 'object' && 'message' in data && (data as { message: string }).message) || `Fehler ${res.status}`;
    throw new ApiError(res.status, (data as { error?: string })?.error ?? 'error', msg, (data as { details?: unknown })?.details);
  }
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
  del: <T>(url: string, body?: unknown) => request<T>('DELETE', url, body),
  upload: <T>(url: string, files: Blob[]) => {
    const fd = new FormData();
    files.forEach((f, i) => fd.append('file', f, (f as File).name ?? `foto-${i + 1}.jpg`));
    return request<T>('POST', url, fd);
  },
};

export function qs(params: Record<string, string | number | boolean | undefined | null>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Validierungsfehler aus zod → { feld: meldung } */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'validation') return {};
  const d = e.details as { fieldErrors?: Record<string, string[]> } | undefined;
  return Object.fromEntries(Object.entries(d?.fieldErrors ?? {}).map(([k, v]) => [k, v[0] ?? 'Ungültig']));
}
