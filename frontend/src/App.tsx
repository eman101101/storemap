import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Routes, Route, Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FEATURES } from './lib/features';
import { api, ApiError, PLAN_LIMIT_MET } from './api';
import type { AuthInfo } from './types';
import { AuthContext, LoginModalContext, PlanModalContext, useLoginModal } from './contexts';
import { ThemeProvider } from './theme';
import { BlockText } from './components/GridHero';
import Landing from './components/Landing';
import LoginModal from './components/Login';
import ViewerPage from './components/ViewerPage';
import AccountMenu from './components/AccountMenu';
import PricingModal from './components/PricingModal';
import ErrorBoundary from './components/ErrorBoundary';

// The owner's pages load on demand. A shopper never opens them, and together
// they were a third of the code in the main bundle. The storefront (Landing)
// and the store view stay in the main bundle: they are the first paint.
const EditorPage = lazy(() => import('./components/EditorPage'));
const TryEditor = lazy(() => import('./components/TryEditor'));
const Dashboard = lazy(() => import('./components/Dashboard'));
const StockPage = lazy(() => import('./components/StockPage'));
const PrintPage = lazy(() => import('./components/PrintPage'));
const StoreDirectory = lazy(() => import('./components/StoreDirectory'));
const ExamplesPage = lazy(() => import('./components/ExamplesPage'));
const InviteAcceptPage = lazy(() => import('./components/Team'));
// the two pages a mailed link opens, where the instance keeps its own email sign-in
const ConfirmEmailPage = lazy(() => import('./components/EmailLinkPage').then((m) => ({ default: m.ConfirmEmailPage })));
const SetPasswordPage = lazy(() => import('./components/EmailLinkPage').then((m) => ({ default: m.SetPasswordPage })));

/** A14: the stock pages' address leads to the store's map while the stock
 *  features are off for now — an old bookmark lands somewhere useful. */
function StockOff() {
  const { storeId } = useParams<{ storeId: string }>();
  return <Navigate to={`/dashboard/stores/${storeId ?? ''}`} replace />;
}

export default function App() {
  const [auth, setAuth] = useState<AuthInfo>({ user: null, providers: { hanko: false } });
  const [loading, setLoading] = useState(true);
  const [login, setLogin] = useState<{ open: boolean; next?: string; error?: string }>({ open: false });
  const openLogin = (next?: string, error?: string) => setLogin({ open: true, next, error });
  const location = useLocation();
  const navigate = useNavigate();
  // the shopper viewer is a full-bleed experience — no site chrome
  const isViewer = location.pathname.startsWith('/s/');
  // the map editors keep the site nav above the workspace, but the workspace
  // must fit the viewport BELOW it (the shell caps and the editor flexes — see
  // .app-shell.has-editor) or the map pokes out above the bars when scrolling
  const isEditorRoute =
    location.pathname.startsWith('/try/') ||
    /^\/dashboard\/stores\/[^/]+$/.test(location.pathname);

  const refresh = useCallback(async () => {
    try {
      setAuth(await api.me());
    } catch {
      /* offline / server restarting */
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  // OAuth sign-ins round-trip through the provider and land back here — the
  // login modal parks the `next` destination in sessionStorage on those clicks
  // (see Login.tsx); finish that navigation once the user actually appears.
  const hadUser = useRef(false);
  useEffect(() => {
    const signedIn = !!auth.user;
    if (signedIn && !hadUser.current) {
      try {
        const raw = sessionStorage.getItem('storemap:oauth-next');
        if (raw) {
          sessionStorage.removeItem('storemap:oauth-next');
          const { next, ts } = JSON.parse(raw) as { next?: string; ts?: number };
          if (typeof next === 'string' && next.startsWith('/') && Date.now() - (ts ?? 0) < 10 * 60 * 1000) {
            navigate(next);
          }
        }
      } catch {
        /* storage unavailable or a corrupt entry */
      }
    }
    hadUser.current = signedIn;
  }, [auth.user, navigate]);

  // The membership's Stripe Checkout return (?plan=success&session_id=… or
  // ?plan=cancel): confirm the subscription idempotently, refresh the account,
  // strip the query params, and open the plans with the outcome.
  const [planModal, setPlanModal] = useState<{ open: boolean; notice?: string; error?: string }>({ open: false });
  const openPlan = useCallback((error?: string) => setPlanModal({ open: true, error }), []);
  const planCtrl = useMemo(() => ({ openPlan }), [openPlan]);
  const confirmedRef = useRef<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const status = params.get('plan');
    if (status !== 'success' && status !== 'cancel') return;
    const sessionId = params.get('session_id') || '';
    const cleanUrl = () => {
      params.delete('plan');
      params.delete('session_id');
      const qs = params.toString();
      navigate(location.pathname + (qs ? `?${qs}` : ''), { replace: true });
    };
    if (status === 'cancel') {
      cleanUrl();
      setPlanModal({ open: true, notice: 'Checkout cancelled — you were not charged.' });
      return;
    }
    if (loading) return;
    // the subscription belongs to an account: without one there is nothing to confirm
    if (!auth.user || !sessionId) {
      cleanUrl();
      setPlanModal({ open: true, error: 'Sign in to see whether your membership is active.' });
      return;
    }
    if (confirmedRef.current === sessionId) return;
    confirmedRef.current = sessionId;
    api
      .planConfirm(sessionId)
      .then(async (r) => {
        await refresh();
        cleanUrl();
        const m = r.membership;
        const date = (iso: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'long' }) : '');
        setPlanModal({
          open: true,
          // a trial has just begun, or a membership has just been paid for: say which
          notice:
            m.state === 'trial'
              ? `Your free trial has started — everything is yours until ${date(m.trial_ends_at)}. No card is needed until then.`
              : `You're a member — ${m.gb} GB of photo storage${m.renews_at ? `, renews on ${date(m.renews_at)}` : ''}.`,
        });
      })
      .catch((e: unknown) => {
        cleanUrl();
        const message = e instanceof Error ? e.message : 'Could not confirm the subscription with Stripe';
        // a payment still on its way is not a failure: Stripe says when it clears, and the account follows then
        const processing = e instanceof ApiError && e.status === 409 && /being processed/.test(message);
        setPlanModal(processing ? { open: true, notice: message } : { open: true, error: message });
      });
  }, [location.pathname, location.search, loading, auth.user, navigate, refresh]);

  // What is the membership's, asked for anywhere (api.ts fires this on a 402
  // that carries `upgrade`): the plans are the answer, so they open — with
  // the server's own sentence — on whichever page made the call.
  useEffect(() => {
    const onLimit = (e: Event) => setPlanModal({ open: true, error: (e as CustomEvent<string>).detail });
    window.addEventListener(PLAN_LIMIT_MET, onLimit);
    return () => window.removeEventListener(PLAN_LIMIT_MET, onLimit);
  }, []);

  // the context value must be referentially stable, or every useAuth consumer
  // re-renders on each navigation
  const authValue = useMemo(() => ({ ...auth, loading, refresh }), [auth, loading, refresh]);

  return (
    <AuthContext.Provider value={authValue}>
      <PlanModalContext.Provider value={planCtrl}>
      <LoginModalContext.Provider value={{ openLogin }}>
      <ThemeProvider>
        <div className={'app-shell' + (isEditorRoute ? ' has-editor' : '')}>
          {!isViewer && <TopNav editing={isEditorRoute} />}
          <ErrorBoundary>
            <Suspense fallback={<div className="route-loading" role="status">Loading…</div>}>
              <Routes>
                <Route path="/" element={<Landing />} />
                <Route path="/login" element={<LoginEntry />} />
                <Route path="/invite/:token" element={<InviteAcceptPage />} />
                <Route path="/verify" element={<ConfirmEmailPage />} />
                <Route path="/reset" element={<SetPasswordPage />} />
                <Route path="/examples" element={<ExamplesPage />} />
                <Route path="/stores" element={<StoreDirectory />} />
                {/* the case for mapping a shop is off the homepage altogether now (A25): an old link
                    to the page it used to have lands at the top of the homepage */}
                <Route path="/why" element={<Navigate to="/" replace />} />
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/try/:slug" element={<TryEditor />} />
                <Route path="/dashboard/stores/:storeId" element={<EditorPage />} />
                {/* A14: the stock pages wait with the stock features, off for now — their address leads to the map */}
                <Route path="/dashboard/stores/:storeId/stock" element={FEATURES.stock ? <StockPage /> : <StockOff />} />
                <Route path="/dashboard/stores/:storeId/prints" element={<PrintPage />} />
                <Route path="/s/:slug" element={<ViewerPage />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </div>
        <LoginModal
          open={login.open}
          onClose={() => setLogin({ open: false })}
          next={login.next}
          error={login.error}
        />
        {planModal.open && (
          <PricingModal
            onClose={() => setPlanModal({ open: false })}
            initialNotice={planModal.notice}
            initialError={planModal.error}
          />
        )}
      </ThemeProvider>
      </LoginModalContext.Provider>
      </PlanModalContext.Provider>
    </AuthContext.Provider>
  );
}

/** The site's top bar: the brand on the left, the Account menu on the right
 *  (theme, sign-in, FAQ and Settings all live inside it — see AccountMenu).
 *  Over an editor (`editing`) it is those two alone: the site's way on — the
 *  store finder — is a visitor's, and above a map being drawn it took room
 *  from the map. */
export function TopNav({ editing = false }: { editing?: boolean }) {
  return (
    <nav className="topnav">
      <Link to="/" className="brand" aria-label="item.place — home">
        <BlockText text="item.place" cell={2.4} />
      </Link>
      <div className="spacer" />
      {!editing && (
        <>
          <Link to="/stores" className="topnav-link">Find a store</Link>
        </>
      )}
      <AccountMenu />
    </nav>
  );
}

/** /login now pops the sign-in modal over the homepage (params preserved). */
function LoginEntry() {
  const { openLogin } = useLoginModal();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  // Once, on arrival: this route only opens the modal and steps aside. A
  // second render before the redirect lands must not open it twice.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    openLogin(params.get('next') ?? undefined, params.get('error') ?? undefined);
    navigate('/', { replace: true });
  }, [openLogin, params, navigate]);
  return null;
}

function NotFound() {
  return (
    <div className="container">
      <div className="empty-state card">
        <div className="empty-art" aria-hidden>🧭</div>
        <h2 style={{ margin: '0 0 6px' }}>You're off the map</h2>
        <p style={{ margin: '0 0 16px' }}>The page you're after doesn't exist — but every store is one tap away.</p>
        <div className="hero-actions" style={{ justifyContent: 'center' }}>
          <Link to="/stores" className="btn primary">Browse stores</Link>
          <Link to="/s/walmart-example" className="btn">See the demo</Link>
        </div>
      </div>
    </div>
  );
}
