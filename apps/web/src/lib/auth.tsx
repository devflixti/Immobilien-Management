import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isStaff, type Me, type Session } from '@hauslotse/shared';
import { api, ApiError, setCsrf } from './api';

interface AuthState {
  /** Sitzung mit Verwaltungskontext (Mieter:in oder Mitarbeiter:in) */
  me: Me | null;
  /** Jede gültige Sitzung – auch Betreiber:innen ohne Verwaltungskontext */
  session: Session | null;
  operatorOnly: boolean;
  isOperator: boolean;
  loading: boolean;
  staff: boolean;
  canManage: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  /** Verwaltung wechseln (null = Betreiber-Konsole) */
  switchOrg: (orgId: string | null) => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const s = await api.get<Session>('/api/me');
        setCsrf(s.csrfToken);
        return s;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const session = q.data ?? null;
  const me = session && !session.operatorOnly ? session : null;
  const value: AuthState = {
    me,
    session,
    operatorOnly: !!session?.operatorOnly,
    isOperator: !!session?.isOperator,
    loading: q.isLoading,
    staff: isStaff(me?.role),
    canManage: me?.role === 'admin' || me?.role === 'manager',
    refresh: async () => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      await q.refetch();
    },
    logout: async () => {
      await api.post('/api/auth/logout').catch(() => {});
      setCsrf('');
      qc.clear();
      qc.setQueryData(['me'], null);
    },
    switchOrg: async (orgId) => {
      await api.post('/api/auth/switch-org', { orgId });
      // alle Daten der vorherigen Verwaltung verwerfen – nichts darf "hinüberlecken"
      qc.removeQueries({ predicate: (x) => x.queryKey[0] !== 'me' });
      await q.refetch();
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('AuthProvider fehlt');
  return v;
}
