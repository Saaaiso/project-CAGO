import { http, setToken } from './client';

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Me { name: string; roles: string[]; unitName: string; raw: any }

// ВНИМАНИЕ: тело запроса и имя поля токена угаданы по README бэкенда ("login или email и пароль").
// Если Swagger (http://localhost:5000/swagger) показывает другие имена — поправить здесь.
export async function login(loginOrEmail: string, password: string): Promise<void> {
  const r: any = await http('POST', '/api/v1/auth/login', { login: loginOrEmail, password });
  const token = r?.accessToken ?? r?.token ?? r?.jwt ?? r?.access_token ?? r?.data?.accessToken ?? r?.data?.token;
  if (typeof token !== 'string' || !token) throw new Error('Login response has no token field. Check /dev/api');
  setToken(token);
}

export const logout = () => setToken(null);

export async function fetchMe(): Promise<Me> {
  const m: any = await http('GET', '/api/v1/auth/me');
  const roles: string[] = (m?.roles ?? m?.roleCodes ?? []).map((r: any) => (typeof r === 'string' ? r : r?.code ?? r?.name)).filter(Boolean);
  const scope = (m?.scopes ?? m?.scope ?? m?.territories ?? [])[0];
  const unitName = roles.includes('system_admin') ? 'Кыргызстан'
    : scope?.unitName ?? scope?.adminUnitName ?? scope?.name ?? scope?.unit?.name ?? '';
  return { name: m?.fullName ?? m?.full_name ?? m?.name ?? m?.login ?? '', roles, unitName, raw: m };
}
