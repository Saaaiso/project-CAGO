// Единая точка для HTTP. Все запросы идут на /api/*, в dev проксируются Vite на C#-бэкенд,
// в prod — через Nginx. Авторизация: JWT в заголовке Authorization: Bearer.

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const TOKEN_KEY = 'cago.token';
export const getToken = (): string | null => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
export const setToken = (v: string | null) => {
  try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); } catch { /* приватный режим */ }
};
// AuthContext подписывается сюда, чтобы разлогинить пользователя при 401
export const authEvents = { onUnauthorized: () => {} };

export async function http<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    // Ошибки бэкенда — Problem Details (title / detail)
    let msg = `HTTP ${res.status} ${res.statusText}`;
    try { const p = await res.json(); msg = p.detail || p.title || msg; } catch { /* не JSON */ }
    if (res.status === 401 && token) authEvents.onUnauthorized();
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const USE_MOCK: boolean = (import.meta.env.VITE_USE_MOCK ?? 'true') !== 'false';
export const DEMO_ADMIN: boolean = import.meta.env.DEV
  && USE_MOCK
  && typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('demoAdmin') === '1';
