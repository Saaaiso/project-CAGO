import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { fetchMe, login as apiLogin, logout as apiLogout, Me } from '../api/auth';
import { authEvents, DEMO_ADMIN, getToken, USE_MOCK } from '../api/client';

type Status = 'checking' | 'anon' | 'authed';
interface Ctx { status: Status; user: Me | null; login: (l: string, p: string) => Promise<void>; logout: () => void }
const AuthCtx = createContext<Ctx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  // В режиме моков вход не нужен
  const [status, setStatus] = useState<Status>(USE_MOCK ? 'authed' : getToken() ? 'checking' : 'anon');
  const [user, setUser] = useState<Me | null>(DEMO_ADMIN ? {
    name: 'Demo Administrator',
    roles: ['system_admin'],
    unitName: 'Кыргызстан',
    raw: { demo: true },
  } : null);

  const logout = useCallback(() => { apiLogout(); setUser(null); setStatus('anon'); }, []);

  useEffect(() => { authEvents.onUnauthorized = logout; }, [logout]);

  useEffect(() => {
    if (status !== 'checking') return;
    fetchMe().then(me => { setUser(me); setStatus('authed'); }).catch(() => logout());
  }, [status, logout]);

  const login = useCallback(async (l: string, p: string) => {
    await apiLogin(l, p);
    setUser(await fetchMe());
    setStatus('authed');
  }, []);

  const value = useMemo(() => ({ status, user, login, logout }), [status, user, login, logout]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  const c = useContext(AuthCtx);
  if (!c) throw new Error('useAuth must be used inside AuthProvider');
  return c;
}
