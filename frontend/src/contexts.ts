/**
 * The three app-wide contexts: who is signed in, the sign-in popup and the
 * Photo-plan popup. They live apart from the router (App.tsx) — the pages the
 * router renders read them, so defining them there had every reader importing
 * the router and the router importing every reader.
 */
import { createContext, useContext } from 'react';
import type { AuthInfo } from './types';

export interface AuthCtx extends AuthInfo {
  loading: boolean;
  refresh: () => Promise<void>;
}

export const AuthContext = createContext<AuthCtx>({ user: null, providers: { hanko: false }, loading: true, refresh: async () => {} });
export const useAuth = () => useContext(AuthContext);

interface LoginModalCtrl {
  /** Open the sign-in popup; `next` is where to land after signing in. */
  openLogin: (next?: string, error?: string) => void;
}
export const LoginModalContext = createContext<LoginModalCtrl>({ openLogin: () => {} });
export const useLoginModal = () => useContext(LoginModalContext);

interface PlanModalCtrl {
  /** Open the Photo plan — from wherever the server refused a photo for lack of space. */
  openPlan: (error?: string) => void;
}
export const PlanModalContext = createContext<PlanModalCtrl>({ openPlan: () => {} });
export const usePlanModal = () => useContext(PlanModalContext);
