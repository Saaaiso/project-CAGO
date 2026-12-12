import { ReactNode } from 'react';
import Login from '../pages/Login';
import { useAuth } from '../state/AuthContext';
import { Loading } from './Ui';

// Показывает страницу входа, пока нет действующей сессии. Всё приложение (и загрузка данных) — внутри.
export default function AuthGate({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  if (status === 'checking') return <Loading />;
  if (status === 'anon') return <Login />;
  return <>{children}</>;
}
