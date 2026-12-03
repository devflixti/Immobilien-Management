import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isStaff, type Me } from '@hauslotse/shared';
import { api, ApiError, setCsrf } from './api';

interface AuthState {
  me: Me | null;
  loading: boolean;
  staff: boolean;
  canManage: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const me = await api.get<Me>('/api/me');
        setCsrf(me.csrfToken);
        return me;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const me = q.data ?? null;
  const value: AuthState = {
    me,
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
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('AuthProvider fehlt');
  return v;
}
