import { lazy, Suspense, useEffect } from 'react';
import { Route, Switch, Redirect, useLocation, useSearch } from 'wouter';
import { AuthProvider, useAuth, hasAuthHint } from './lib/auth';
import { isNativeApp } from './lib/native';
import { isLockEnabled } from './lib/biometric-lock';
import { BootCover } from './components/common/BootCover';
import { BootBoundary } from './components/common/BootBoundary';
import { ChatStoreProvider } from './lib/chat-store';
import { PageContextProvider } from './lib/page-context';
import { TaxonomyProvider } from './lib/taxonomy';
import { BillingProvider } from './lib/billing';
import { ThemeProvider } from './lib/theme';
import { Login } from './pages/Login';
import { DemoBanner } from './components/common/DemoBanner';
import { ConfirmProvider } from './components/ds';
import { ToastProvider, TooltipProvider } from './components/uikit';
import { useAmountsHidden } from './lib/hide-amounts';
import { ScenarioWatcher } from './lib/scenario-watcher';
import { scenarioRedirect } from './lib/scenarios';
import { featureAccess } from './lib/feature-access';

// Shell pulls framer-motion + mobile/desktop chat panels. Lazy so the initial
// bundle stays small for first paint; its Suspense falls back to BootCover,
// because the native splash is already dismissed by the time it mounts.
const Shell = lazy(() => import('./components/layout/shell').then(m => ({ default: m.Shell })));

// Lazy-load all authenticated pages
const TaxStrategy = lazy(() => import('./pages/tax-strategy').then(m => ({ default: m.TaxStrategy })));
const RetirementV2 = lazy(() => import('./pages/retirement-v2').then(m => ({ default: m.RetirementV2 })));
const SavingsGoal = lazy(() => import('./pages/savings-goal').then(m => ({ default: m.SavingsGoal })));
const PortfolioComposition = lazy(() => import('./pages/portfolio-composition'));
const Settings = lazy(() => import('./pages/Settings').then(m => ({ default: m.Settings })));
const Debt = lazy(() => import('./pages/debt').then(m => ({ default: m.Debt })));
const Spending = lazy(() => import('./pages/spending').then(m => ({ default: m.Spending })));
const Transactions = lazy(() => import('./pages/transactions').then(m => ({ default: m.Transactions })));
const Goals = lazy(() => import('./pages/goals').then(m => ({ default: m.Goals })));
const NewGoal = lazy(() => import('./pages/goal-new').then(m => ({ default: m.NewGoal })));
const FinancialLevel = lazy(() => import('./pages/financial-level').then(m => ({ default: m.FinancialLevel })));
const SuggestionsPage = lazy(() => import('./pages/suggestions').then(m => ({ default: m.SuggestionsPage })));
const ScenariosPage = lazy(() => import('./pages/scenarios-page').then(m => ({ default: m.ScenariosPage })));
const ScenarioDetailPage = lazy(() => import('./pages/scenario-detail').then(m => ({ default: m.ScenarioDetailPage })));
const Insights = lazy(() => import('./pages/insights').then(m => ({ default: m.Insights })));
const Onboarding = lazy(() => import('./pages/onboarding').then(m => ({ default: m.Onboarding })));
const QuickImport = lazy(() => import('./pages/quick-import').then(m => ({ default: m.QuickImport })));
const AccountDetail = lazy(() => import('./pages/account-detail').then(m => ({ default: m.AccountDetail })));
const Admin = lazy(() => import('./pages/admin').then(m => ({ default: m.Admin })));
const AdminSpend = lazy(() => import('./pages/admin-spend').then(m => ({ default: m.AdminSpend })));
const AdminFlags = lazy(() => import('./pages/admin-flags').then(m => ({ default: m.AdminFlags })));
const AdminUser = lazy(() => import('./pages/admin-user').then(m => ({ default: m.AdminUser })));

// Design system styleguide — renders OUTSIDE the auth shell (no login required).
const Styleguide = lazy(() => import('./pages/_styleguide').then(m => ({ default: m.Styleguide })));

// Auth pages — verify-email/forgot/reset render logged-out (public); welcome-consent
// gates logged-in-but-not-yet-consented users.
const VerifyEmail = lazy(() => import('./pages/verify-email').then(m => ({ default: m.VerifyEmail })));
const ForgotPassword = lazy(() => import('./pages/forgot-password').then(m => ({ default: m.ForgotPassword })));
const ResetPassword = lazy(() => import('./pages/reset-password').then(m => ({ default: m.ResetPassword })));
// Household invite acceptance — reachable logged-out (shows the invite summary,
// then the sign-up/login form that joins the household by email match).
const AcceptInvite = lazy(() => import('./pages/accept-invite').then(m => ({ default: m.AcceptInvite })));
// Stripe checkout return page for the native app — public, works signed out
// (a browser that didn't universal-link back into the app lands here).
const BillingSuccess = lazy(() => import('./pages/billing-success'));
const WelcomeConsent = lazy(() => import('./pages/welcome-consent').then(m => ({ default: m.WelcomeConsent })));

// Biometric app-lock — native shell only; lazy so the Capacitor plugin stays
// out of the web bundle.
const BiometricLock = lazy(() => import('./components/native/BiometricLock'));

// Unified pages
const SimpleHome = lazy(() => import('./pages/simple-home').then(m => ({ default: m.SimpleHome })));
const SimpleMoney = lazy(() => import('./pages/simple-money').then(m => ({ default: m.SimpleMoney })));
const ChatFullPage = lazy(() => import('./components/chat/chat-full-page').then(m => ({ default: m.ChatFullPage })));

// The Retirement page's old plans tab (/retirement?tab=plans) is Financial
// scenarios now.
function RetirementRoute() {
  const to = scenarioRedirect('/retirement', useSearch());
  return to ? <Redirect to={to} replace /> : <RetirementV2 />;
}

// An old report link (/financial-plans/:id): the report is a scenario now, with the same id.
function ReportRedirect() {
  const [location] = useLocation();
  return <Redirect to={scenarioRedirect(location, '') ?? '/scenarios'} replace />;
}

// Where a gated page sends someone it is hidden from (lib/feature-access).
const ToRetirement = () => <Redirect to="/retirement" replace />;
const ToActions = () => <Redirect to="/insights" replace />;

function AppRoutes() {
  const { user, loading } = useAuth();
  const [location, navigate] = useLocation();
  const access = featureAccess(user);

  // Money is masked inside plain module-level formatters, which React cannot
  // see. This single subscription is what repaints the app when the privacy
  // toggle flips: AppRoutes builds every route element inline, so re-rendering
  // HERE re-creates the whole authenticated tree without remounting it — no
  // refetch, no skeleton flash, no lost scroll or filter state. Subscribing in
  // Shell instead does NOT work: `children` arrives as a stable prop reference
  // and React bails out of the subtree.
  //
  // INVARIANT: there is no React.memo anywhere in packages/web/src, which is
  // what lets the re-render reach every money render. A memo introduced between
  // here and a formatter would silently stop masking that subtree.
  const amountsHidden = useAmountsHidden();

  // Capacitor shell bootstrap — dynamic import so none of it ships in the web
  // bundle; initNativeShell's own `initialized` flag makes StrictMode
  // double-mount safe.
  useEffect(() => {
    if (!isNativeApp()) return;
    import('./lib/native-shell').then((m) => m.initNativeShell(navigate)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Public design-system styleguide — no auth shell, no session required.
  if (location.startsWith('/_styleguide')) {
    return (
      <Suspense fallback={null}>
        <Styleguide />
      </Suspense>
    );
  }

  // Public auth pages — render logged out (email verification + password reset +
  // household invite acceptance flows).
  if (location.startsWith('/verify-email') || location.startsWith('/forgot-password') || location.startsWith('/reset-password') || location.startsWith('/billing/success') || location.startsWith('/accept-invite')) {
    return (
      <Suspense fallback={null}>
        <Switch>
          <Route path="/verify-email" component={VerifyEmail} />
          <Route path="/forgot-password" component={ForgotPassword} />
          <Route path="/reset-password" component={ResetPassword} />
          <Route path="/billing/success" component={BillingSuccess} />
          <Route path="/accept-invite" component={AcceptInvite} />
        </Switch>
      </Suspense>
    );
  }

  // Without a localStorage hint `user` stays null until /me answers, which was
  // long enough to flash the login screen at someone who is signed in — on
  // native that reads as splash, login, cover, shell. Hinted users (the common
  // case) skip this entirely.
  if (isNativeApp() && loading && !user) {
    return <BootCover />;
  }

  // /signup opens the create-account form directly. Every "Get started" on the
  // marketing site points here, so arriving strangers must not land on a form
  // that greets them as returning users.
  if (!user) {
    return <Login defaultSignup={location.startsWith('/signup')} />;
  }

  // Consent gate — relies on hasAcceptedTerms from /me (AuthProvider), not the
  // optimistic post-login commit. A brand-new Google user has hasAcceptedTerms
  // === false until they accept here. Strict === false so an undefined value from
  // an optimistic commit never wrongly gates; a returning user with true passes.
  if (user.hasAcceptedTerms === false) {
    return <Suspense fallback={<BootCover />}><WelcomeConsent /></Suspense>;
  }

  // Redirect to onboarding if not complete (unless demo mode, or the user chose
  // "Finish later", in which case the app shows a progress card to resume).
  // /quick-import and /accounts stay reachable: the final onboarding screen's
  // "Connect accounts" hands off to /accounts (auto-opens Plaid), and /accounts
  // is allowed so that handoff never races the onboarding-complete state update.
  if (
    user.onboardingStage !== null &&
    !user.onboardingDeferred &&
    import.meta.env.VITE_DEMO_MODE !== "true" &&
    !location.startsWith('/quick-import') &&
    !location.startsWith('/accounts')
  ) {
    return (
      <Suspense fallback={<BootCover />}>
        <Onboarding />
      </Suspense>
    );
  }

  return (
    <>
      {/* Toggling is a whole-screen change with no toast, so this is the only
          confirmation a screen reader gets. */}
      <span role="status" className="sr-only">
        {amountsHidden ? 'Amounts hidden' : 'Amounts shown'}
      </span>
    <Switch>
      <Route path="/onboarding">
        <Redirect to="/" />
      </Route>
      <Route>
        {() => (
          <TooltipProvider delayDuration={200}>
          <ChatStoreProvider>
          <PageContextProvider>
          <TaxonomyProvider>
          {/* One /billing/status for the whole session: the sidebar, the drawer
              and the plan card all read this. */}
          <BillingProvider>
            {/* The native splash is dismissed as soon as this tree mounts, so a
                null fallback would hand off to a blank screen while the Shell
                chunk loads. The cover matches the splash lockup instead. */}
            <BootBoundary>
            <Suspense fallback={<BootCover />}>
              <Shell>
                {import.meta.env.VITE_DEMO_MODE === "true" && <DemoBanner />}
                <Suspense fallback={null}>
                  <Switch>
                    <Route path="/" component={SimpleHome} />
                    {/* Money became Accounts. Old links keep working. */}
                    <Route path="/money"><Redirect to="/accounts" /></Route>
                    <Route path="/chat" component={ChatFullPage} />

                    {/* Standard pages */}
                    <Route path="/spending" component={Spending} />
                    {/* "Ways to spend less" is one section of /spending now.
                        A bookmark, and a stale installed bundle, must not 404. */}
                    <Route path="/spending/cuts"><Redirect to="/spending" /></Route>
                    <Route path="/transactions" component={Transactions} />
                    <Route path="/goals/new" component={NewGoal} />
                    <Route path="/goals" component={Goals} />
                    <Route path="/debt" component={Debt} />
                    <Route path="/portfolio" component={PortfolioComposition} />
                    <Route path="/tax" component={TaxStrategy} />
                    {/* Financial scenarios: the list and one scenario. The old
                        Plans and report pages land there (ids are kept). The
                        legacy plan pages ran their own projection and
                        contradicted /retirement, so their routes still go
                        there. */}
                    <Route path="/scenarios" component={access.canSeeScenarios ? ScenariosPage : ToRetirement} />
                    <Route path="/scenarios/:id" component={access.canSeeScenarios ? ScenarioDetailPage : ToRetirement} />
                    <Route path="/plans"><Redirect to="/scenarios" replace /></Route>
                    <Route path="/plans/new"><Redirect to="/retirement" /></Route>
                    <Route path="/plans/retirement"><Redirect to="/retirement" /></Route>
                    <Route path="/plans/savings/:id" component={SavingsGoal} />
                    <Route path="/plans/:id"><Redirect to="/retirement" /></Route>
                    <Route path="/financial-plans"><Redirect to="/scenarios" replace /></Route>
                    <Route path="/financial-plans/:id" component={ReportRedirect} />
                    <Route path="/financial-level" component={FinancialLevel} />
                    <Route path="/insights" component={Insights} />
                    <Route path="/suggestions" component={access.canSeeSuggestions ? SuggestionsPage : ToActions} />
                    <Route path="/retirement" component={RetirementRoute} />
                    <Route path="/retirement-v2"><Redirect to="/retirement" /></Route>
                    <Route path="/probability"><Redirect to="/retirement" /></Route>
                    <Route path="/profile" component={Settings} />
                    {/* One component, keyed per route: entering or leaving the
                        edit page mounts a fresh copy, so Cancel discards edits. */}
                    <Route path="/accounts/:id/edit"><AccountDetail key="edit" /></Route>
                    <Route path="/accounts/:id"><AccountDetail key="view" /></Route>
                    <Route path="/accounts" component={SimpleMoney} />
                    <Route path="/quick-import" component={QuickImport} />
                    {/* Operator-only; the pages themselves redirect non-admins */}
                    <Route path="/admin" component={Admin} />
                    <Route path="/admin/spend" component={AdminSpend} />
                    <Route path="/admin/flags" component={AdminFlags} />
                    <Route path="/admin/users/:tenantId" component={AdminUser} />

                    {/* Legacy /s/* redirects */}
                    <Route path="/s"><Redirect to="/" /></Route>
                    <Route path="/s/money"><Redirect to="/accounts" /></Route>
                    <Route path="/s/goals"><Redirect to="/goals" /></Route>
                    <Route path="/s/chat"><Redirect to="/chat" /></Route>
                    <Route path="/s/action"><Redirect to="/insights" /></Route>
                    <Route path="/s/you"><Redirect to="/profile" /></Route>

                    {/* Other redirects */}
                    <Route path="/actions"><Redirect to="/insights" /></Route>
                    <Route path="/login"><Redirect to="/" /></Route>
                    {/* Signed in already, so the marketing site's entry point
                        has nothing left to do. */}
                    <Route path="/signup"><Redirect to="/" /></Route>
                    <Route path="/priorities"><Redirect to="/financial-level" /></Route>
                    <Route path="/tax-history"><Redirect to="/tax" /></Route>
                    <Route path="/settings"><Redirect to="/profile" /></Route>

                    <Route>
                      <div className="flex-1 flex items-center justify-center text-content-secondary">
                        Page not found
                      </div>
                    </Route>
                  </Switch>
                </Suspense>
              </Shell>
            </Suspense>
            </BootBoundary>
          </BillingProvider>
          </TaxonomyProvider>
          </PageContextProvider>
          </ChatStoreProvider>
          </TooltipProvider>
        )}
      </Route>
    </Switch>
    </>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ConfirmProvider>
          <ToastProvider>
          <AppRoutes />
          {/* Background-report watcher: polls generating advisor reports and
              toasts when one finishes while the user is browsing elsewhere. */}
          <ScenarioWatcher />
          {/* Sibling of the routes so the lock covers every auth state, login
              included. BiometricLock is lazy so the plugin stays out of the web
              bundle, which left the app rendered and readable until its chunk
              landed — the one thing the lock exists to prevent. Cover
              synchronously when the lock is on; isLockEnabled is a plain
              storage read, no Capacitor import. */}
          {isNativeApp() && (
            <Suspense fallback={isLockEnabled() && hasAuthHint() ? <BootCover /> : null}>
              <BiometricLock />
            </Suspense>
          )}
          </ToastProvider>
        </ConfirmProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
