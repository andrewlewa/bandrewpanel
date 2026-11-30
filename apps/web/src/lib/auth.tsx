import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionInfo } from '@bpanel/shared';
import { api, ApiClientError } from './api';
import { apiErrorMessage as message } from './api';

interface LoginResult {
  two_factor_required?: boolean;
  challenge?: string;
}

interface AuthValue {
  session: SessionInfo | null;
  loading: boolean;
  error: string | null;
  login: (email: string, password: string, remember: boolean) => Promise<void>;
  verifyTwoFactor: (challenge: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  setSession: (session: SessionInfo) => void;
  impersonatedBy: string | null;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSessionState] = useState<SessionInfo | null>(null);
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [impersonatedBy, setImpersonatedBy] = useState<string | null>(null);

  const sessionQuery = useQuery({
    queryKey: ['session'],
    queryFn: async () => {
      try {
        return await api<SessionInfo & { impersonated_by?: string | null }>('/auth/session', { silent401: true });
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) return null;
        throw err;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  useEffect(() => {
    setBooting(sessionQuery.isLoading);
    if (sessionQuery.data) {
      setSessionState(sessionQuery.data);
      setImpersonatedBy(sessionQuery.data.impersonated_by ?? null);
    } else if (sessionQuery.isSuccess && !sessionQuery.data) {
      setSessionState(null);
    }
  }, [sessionQuery.isLoading, sessionQuery.isSuccess, sessionQuery.data]);

  const setSession = useCallback((next: SessionInfo) => {
    setSessionState(next);
    queryClient.setQueryData(['session'], next);
  }, [queryClient]);

  const refresh = useCallback(async () => {
    try {
      const data = await api<SessionInfo & { impersonated_by?: string | null }>('/auth/session', { silent401: true });
      setSession(data);
      setImpersonatedBy(data.impersonated_by ?? null);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        setSessionState(null);
        setImpersonatedBy(null);
      }
    }
  }, [setSession]);

  const login = useCallback(async (email: string, password: string, remember: boolean) => {
    setError(null);
    const result = await api<SessionInfo & LoginResult>('/auth/login', { json: { email, password, remember } });
    if (result.two_factor_required && result.challenge) {
      sessionStorage.setItem('bpa_challenge', result.challenge);
      throw new TwoFactorRequired(result.challenge);
    }
    setSession(result);
    setImpersonatedBy(null);
    await queryClient.invalidateQueries();
  }, [queryClient, setSession]);

  const verifyTwoFactor = useCallback(async (challenge: string, code: string) => {
    setError(null);
    const result = await api<SessionInfo>('/auth/2fa/verify', { json: { challenge, code } });
    sessionStorage.removeItem('bpa_challenge');
    setSession(result);
    await queryClient.invalidateQueries();
  }, [queryClient, setSession]);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST', silent401: true });
    } finally {
      setSessionState(null);
      setImpersonatedBy(null);
      queryClient.clear();
    }
  }, [queryClient]);

  useEffect(() => {
    const onUnauthorized = () => {
      setSessionState(null);
      setImpersonatedBy(null);
      queryClient.setQueryData(['session'], null);
    };
    window.addEventListener('bpa:unauthorized', onUnauthorized);
    return () => window.removeEventListener('bpa:unauthorized', onUnauthorized);
  }, [queryClient]);

  useEffect(() => {
    if (session?.branding.accent) {
      const root = document.documentElement;
      root.style.setProperty('--primary', session.branding.accent);
    }
    if (session?.branding.panel_name) document.title = session.branding.panel_name;
  }, [session]);

  const value = useMemo<AuthValue>(() => ({
    session,
    loading: booting,
    error,
    login: async (email, password, remember) => {
      try {
        await login(email, password, remember);
      } catch (err) {
        if (err instanceof TwoFactorRequired) throw err;
        setError(message(err));
        throw err;
      }
    },
    verifyTwoFactor: async (challenge, code) => {
      try {
        await verifyTwoFactor(challenge, code);
      } catch (err) {
        setError(message(err));
        throw err;
      }
    },
    logout,
    refresh,
    setSession,
    impersonatedBy,
  }), [session, booting, error, login, verifyTwoFactor, logout, refresh, setSession, impersonatedBy]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export class TwoFactorRequired extends Error {
  readonly challenge: string;
  constructor(challenge: string) {
    super('Two-factor verification required');
    this.challenge = challenge;
  }
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export { apiErrorMessage } from './api';
