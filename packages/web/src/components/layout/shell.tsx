import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { useLocation } from 'wouter';
import { motion, AnimatePresence, useMotionValue, useTransform, animate } from 'framer-motion';
import { MessageSquare, X, Menu, Maximize2, ChevronLeft } from 'lucide-react';
import { Sidebar } from './sidebar';
import { MobileNav, drawerWidth } from './mobile-nav';
import { hapticLight } from '../../lib/haptics';
import { isScrollLocked } from '../../lib/hooks/use-body-scroll-lock';
import { MobileTabBar } from './mobile-tab-bar';
import { AppHeader } from './app-header';
import { PullToRefresh } from './pull-to-refresh';
import { useIsMobile } from '../../lib/hooks/use-mobile';
import { isNativeApp } from '../../lib/native';
import { useChatStore, getChatExpanded, setChatExpanded } from '../../lib/chat-store';
import { titleForPath } from '../../lib/page-titles';
import { GlobalChatSidebar } from '../chat/global-chat-sidebar';
import { api } from '../../lib/api';
import { setInAppDepth } from '../../lib/in-app-history';
import { useMobileHeaderConfig } from '../../lib/mobile-header';
import { useAmountsHidden } from '../../lib/hide-amounts';
import { MOBILE_HEADER_STRIP } from '../uikit/PrivacyToggle';
import { AssistantMark } from '../design/AssistantMark';

// Native-only, lazy so the Capacitor plugins stay out of the web bundle.
const FaceIdSetupPrompt = lazy(() => import('../native/FaceIdSetupPrompt'));
const PushRegistration = lazy(() => import('../native/PushRegistration'));

// What the page keeps clear at the bottom: the tab bar, or the keyboard while
// it is up (`--kb`, set by native-shell.ts), whichever is taller. The keyboard
// covers the app rather than shrinking it, so this is what lets the last field
// on a page scroll up above it.
const CLEAR_BOTTOM = 'max(calc(env(safe-area-inset-bottom) + 68px), var(--kb, 0px))';

interface ShellProps {
  children: React.ReactNode;
}

export function Shell({ children }: ShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // How far the drawer has pushed the app to the right, 0 when closed and the
  // drawer's width when open. The drawer does not cover the app: the header,
  // the page and the tab bar all slide over by this much, so the screen you
  // left stays in view beside the menu. One value drives every layer, and an
  // edge swipe writes it directly so the push follows the finger.
  // Gesture offsets ride MotionValues, not state: a touchmove at 60Hz would
  // otherwise re-render the whole Shell every frame, which is exactly what makes
  // a drag feel steppy. Only the mount/commit flags stay in state.
  const navX = useMotionValue(0);
  const backSwipeMV = useMotionValue(0);
  const pageX = useTransform(() => navX.get() + backSwipeMV.get());
  const [drawerDragging, setDrawerDragging] = useState(false);
  const [swiping, setSwiping] = useState(false);
  useEffect(() => {
    if (drawerDragging) return;
    const run = animate(navX, mobileMenuOpen ? drawerWidth() : 0, { type: 'spring', damping: 34, stiffness: 340 });
    return () => run.stop();
  }, [mobileMenuOpen, drawerDragging, navX]);

  const [desktopChatOpen, setDesktopChatOpen] = useState(false);
  // Bumped by pull-to-refresh to remount (and so refetch) the current page.
  const [refreshKey, setRefreshKey] = useState(0);
  const isMobile = useIsMobile();
  const amountsHidden = useAmountsHidden();
  const [location, setLocation] = useLocation();
  // One page view per route shown, for "since Monday of last week" on home.
  // Fire and forget: a failed write must never touch the page.
  useEffect(() => {
    void api.recordPageView(location).catch(() => {});
  }, [location]);
  // Push vs pop, so a route change slides the way the navigation actually went.
  // Derived during render: with mode="wait" the outgoing page animates before
  // effects flush, so an effect would hand it the previous direction.
  const navStack = useRef<string[]>([]);
  const navDirRef = useRef<1 | -1>(1);
  if (navStack.current[navStack.current.length - 1] !== location) {
    const st = navStack.current;
    if (st[st.length - 2] === location) { st.pop(); navDirRef.current = -1; }
    else { st.push(location); navDirRef.current = 1; }
    setInAppDepth(st.length - 1);
  }
  const navDir = navDirRef.current;
  // Transitions are for the app shell. On the web the browser owns navigation
  // feel, and animating there fights the back/forward buttons.
  const animateRoutes = isMobile && isNativeApp();
  const { chatOpen, closeChat, unreadCount, setChatReturnPath } = useChatStore();

  // On mobile the DOCUMENT owns vertical scroll (so iOS Safari's toolbars
  // collapse away and status-bar tap-to-top works) — except /chat, whose
  // composer layout needs the height-constrained shell.
  const mobileDocScroll = isMobile && location !== '/chat';

  // Top-level destinations keep the hamburger; everything deeper (account
  // detail, plan detail/new, quick import, admin) swaps it for a back button —
  // pages don't render their own Back on mobile.
  const MAIN_PAGES = new Set([
    '/', '/insights', '/goals', '/chat', '/retirement', '/portfolio',
    '/spending', '/debt', '/tax', '/financial-level', '/accounts', '/profile', '/scenarios',
  ]);
  // A page can supply its own back step (a chat thread, step 2 of a form).
  // Wherever the bar shows Back, the edge swipe means Back too, never the menu.
  const pageBack = useMobileHeaderConfig()?.onBack;
  const pageBackRef = useRef(pageBack);
  pageBackRef.current = pageBack;
  const isSubPage = !MAIN_PAGES.has(location);
  const hasBack = isSubPage || !!pageBack;
  const handleBack = () => {
    if (pageBackRef.current) { pageBackRef.current(); return; }
    if (window.history.length > 1) window.history.back();
    else setLocation('/');
  };

  // On main pages a swipe in from the left edge opens the drawer — the hamburger
  // is the leading control there, so there's nothing to go "back" to. Runs in
  // the native shell too now (WKWebView's own back-gesture is disabled in
  // MainViewController, so this owns the left edge and can't send you to login).
  useEffect(() => {
    if (!isMobile || hasBack) return;
    let startX: number | null = null;
    let startY = 0;
    let engaged = false;
    let lastDx = 0;
    let draggingFlag = false;
    const onStart = (e: TouchEvent) => {
      if (isScrollLocked()) return;   // the drawer, or a sheet, is already up
      const t = e.touches[0];
      startX = t.clientX <= 24 ? t.clientX : null;
      startY = t.clientY;
      engaged = false;
    };
    const onMove = (e: TouchEvent) => {
      if (startX === null) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = Math.abs(t.clientY - startY);
      if (!engaged && dx > 12 && dx > dy * 1.5) engaged = true;
      if (!engaged) return;
      e.preventDefault();
      // Feed the live offset to the drawer so it tracks the finger, rather than
      // flipping a boolean and letting a spring run on its own clock.
      lastDx = Math.max(0, Math.min(drawerWidth(), dx));
      navX.set(lastDx);
      if (!draggingFlag) { draggingFlag = true; setDrawerDragging(true); }
    };
    const onEnd = () => {
      if (engaged) {
        // Past the midpoint, or a decisive flick, commits to open.
        const w = drawerWidth();
        setMobileMenuOpen(lastDx > w * 0.4);
      }
      // The open/close spring takes over from wherever the finger let go.
      setDrawerDragging(false);
      draggingFlag = false;
      startX = null; engaged = false; lastDx = 0;
    };
    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
    document.addEventListener('touchcancel', onEnd);
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', onEnd);
    };
  }, [isMobile, hasBack]);

  // Sub-pages (account detail, plan detail, etc.) in the native shell: a
  // left-edge swipe navigates back, since those show a back chevron, not the
  // hamburger. The WKWebView back-gesture is off, so JS owns it; on web the OS
  // provides this natively.
  useEffect(() => {
    if (!isMobile || !hasBack || !isNativeApp()) return;
    let startX: number | null = null;
    let startY = 0;
    let engaged = false;
    let lastDx = 0;
    let lastT = 0;
    let velocity = 0;
    let swipeFlag = false;
    const onStart = (e: TouchEvent) => {
      if (isScrollLocked()) return;   // a sheet or drawer already owns the screen
      const t = e.touches[0];
      startX = t.clientX <= 24 ? t.clientX : null;
      startY = t.clientY;
      engaged = false; lastDx = 0; velocity = 0; lastT = e.timeStamp;
    };
    const onMove = (e: TouchEvent) => {
      if (startX === null) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = Math.abs(t.clientY - startY);
      if (!engaged && dx > 12 && dx > dy) engaged = true;
      if (!engaged) return;
      e.preventDefault();
      const dt = Math.max(1, e.timeStamp - lastT);
      velocity = (dx - lastDx) / dt;          // px per ms
      lastT = e.timeStamp;
      // The page follows the finger, so the gesture is reversible: let go short
      // of the commit point and it springs back instead of navigating.
      lastDx = Math.max(0, dx);
      backSwipeMV.set(lastDx);
      if (!swipeFlag) { swipeFlag = true; setSwiping(true); }
    };
    const onEnd = () => {
      if (engaged) {
        const commit = lastDx > window.innerWidth * 0.35 || velocity > 0.5;
        if (commit) { hapticLight(); handleBack(); }
      }
      backSwipeMV.set(0);
      if (swipeFlag) { swipeFlag = false; setSwiping(false); }
      startX = null; engaged = false; lastDx = 0; velocity = 0;
    };
    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
    document.addEventListener('touchcancel', onEnd);
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', onEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobile, hasBack]);

  // The tab, the window and the iOS app switcher all read document.title, and
  // it used to say "LasagnaFi" on every route. It lives here rather than in
  // AppHeader because the bar only mounts below 768px, and a desktop tab needs
  // the route name just as much. Routes the bar leaves unnamed fall back to the
  // bare brand, so going home restores it.
  useEffect(() => {
    const name = titleForPath(location);
    document.title = name ? `${name} - LasagnaFi` : 'LasagnaFi';
  }, [location]);

  // The document scroller persists across routes, so reset it per navigation.
  useEffect(() => {
    if (mobileDocScroll) window.scrollTo(0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  // Expand the sidebar chat into the full-page /chat route, remembering where to
  // return when the user collapses it back. Persist the preference so chat
  // reopens expanded next time (until they collapse back to the sidebar).
  const handleExpandChat = () => {
    setChatExpanded(true);
    setChatReturnPath(location);
    setDesktopChatOpen(false);
    closeChat();
    setLocation('/chat');
  };

  // Sync context chatOpen → desktop view. Chat opens in the sidebar by default;
  // if the user last expanded it, honor that and open the full /chat page.
  useEffect(() => {
    if (!chatOpen || isMobile) return;
    if (getChatExpanded() && location !== '/chat') {
      setChatReturnPath(location);
      closeChat();
      setLocation('/chat');
    } else {
      setDesktopChatOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatOpen, isMobile]);

  // Mobile has no chat overlay — the canonical chat is the full /chat page (the
  // same target as the bottom-tab and hamburger). Any openChat() call routes
  // there; if it carried a prompt, openChat set pendingMessage, which the /chat
  // page's hook consumes to start the conversation.
  useEffect(() => {
    if (!chatOpen || !isMobile) return;
    closeChat();
    if (location !== '/chat') setLocation('/chat');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatOpen, isMobile]);

  return (
    <div
      className={`w-full max-w-full bg-canvas app-wash flex flex-col ${mobileDocScroll ? 'min-h-dvh' : 'h-dvh overflow-hidden'}`}
      // The fixed phone header's height under the notch: a 48px row, its 1px
      // rule, and the "Amounts hidden" strip while that is on. Content and
      // sticky bars read it so nothing slides under the header.
      style={{ '--mobile-header-h': `${49 + (amountsHidden ? MOBILE_HEADER_STRIP : 0)}px` } as React.CSSProperties}
    >
      {/* Shared top bar — same component the Simple shell uses, so the
          Simple/Advanced toggle and overall chrome are consistent across
          modes. Hidden when the mobile chat overlay is up. */}
      {isMobile && !chatOpen && (
        <>
          <AppHeader
            style={{ x: navX }}
            leadingSlot={
              isSubPage ? (
                <button
                  onClick={handleBack}
                  aria-label="Back"
                  className="ui-focus w-11 h-11 grid place-items-center rounded-[10px] text-content-secondary [@media(hover:hover)]:hover:bg-canvas-sunken [@media(hover:hover)]:hover:text-content active:bg-canvas-sunken transition-colors"
                >
                  <ChevronLeft size={20} />
                </button>
              ) : (
                <button
                  onClick={() => setMobileMenuOpen(true)}
                  aria-label="Open menu"
                  className="ui-focus w-11 h-11 grid place-items-center rounded-[10px] text-content-secondary [@media(hover:hover)]:hover:bg-canvas-sunken [@media(hover:hover)]:hover:text-content active:bg-canvas-sunken transition-colors"
                >
                  <Menu size={18} />
                </button>
              )
            }
          />
          <MobileNav
            dragging={drawerDragging}
            x={navX}
            isOpen={mobileMenuOpen}
            onClose={() => setMobileMenuOpen(false)}
          />
        </>
      )}

      {/* Main layout */}
      {isMobile ? (
        mobileDocScroll ? (
          /* Mobile pages: document scroll — fixed header/tab-bar space is
             reserved with padding; no nested scroll container. */
          <PullToRefresh
            topOffset="calc(env(safe-area-inset-top) + var(--mobile-header-h) - 1px)"
            onRefresh={() => setRefreshKey((k) => k + 1)}
          >
            {/* key remounts just the routed page — every page refetches its
                data on mount, while the shell (header/tab bar) stays put. */}
            {/* Two layers on purpose: the outer one owns the route enter/exit,
                the inner one carries the live swipe transform. Sharing a single
                `x` would make the gesture and the transition fight each other. */}
            <motion.div style={{ x: pageX }} className="w-full max-w-full">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.main
                  key={`${location}:${refreshKey}`}
                  initial={animateRoutes ? { x: navDir * 28, opacity: 0 } : false}
                  animate={{ x: 0, opacity: 1 }}
                  exit={animateRoutes ? { x: navDir * -28, opacity: 0 } : undefined}
                  transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                  className="w-full max-w-full pt-[calc(env(safe-area-inset-top)+var(--mobile-header-h))]"
                  style={{ paddingBottom: CLEAR_BOTTOM }}
                >
                  {children}
                </motion.main>
              </AnimatePresence>
            </motion.div>
          </PullToRefresh>
        ) : (
          /* Mobile /chat: height-constrained shell so the thread + composer
             own the viewport. pt offset = notch + 44px header. */
          <motion.div style={{ x: navX }} className="flex-1 flex overflow-hidden relative">
            {/* The composer sits above the tab bar, and above the keyboard
                while it is up, eased to roughly the keyboard's own slide. */}
            <main
              className="w-full max-w-full flex flex-col overflow-hidden pt-[calc(env(safe-area-inset-top)+var(--mobile-header-h))] transition-[padding] duration-[250ms] ease-out"
              style={{ paddingBottom: CLEAR_BOTTOM }}
            >
              <div className="flex-1 overflow-y-auto">
                {children}
              </div>
            </main>

            {/* Mobile has no chat overlay — openChat routes to /chat (see effect above). */}
          </motion.div>
        )
      ) : (
        /* Desktop: standard flex layout */
        <div className="flex-1 flex overflow-hidden">
          {/* Desktop sidebar */}
          <aside data-sidebar className="w-[268px] flex-shrink-0 border-r border-line overflow-y-auto">
            <Sidebar />
          </aside>

          {/* Main content area */}
          <main className="flex-1 flex flex-col overflow-hidden">
            <div className="flex-1 overflow-y-auto">
              {children}
            </div>
          </main>

          {/* Desktop chat sidebar — closable. Hidden on the full-page /chat
              route, which already shows the conversation + history rail. */}
          {location !== '/chat' && desktopChatOpen && (
            <aside className="w-[340px] flex-shrink-0 border-l border-line flex flex-col overflow-hidden bg-canvas">
              <div className="flex items-center justify-between px-3 py-2.5 border-b border-line flex-shrink-0">
                <div className="flex items-center gap-2">
                  <AssistantMark tileClassName="w-6 h-6 rounded-full bg-[var(--ui-accent-soft)] grid place-items-center" iconClassName="w-3.5 h-3.5 text-[rgb(var(--ui-accent-ink))]" />
                  <span className="text-sm font-semibold text-content">Assistant</span>
                </div>
                <div className="flex items-center gap-0.5">
                  <button
                    onClick={handleExpandChat}
                    className="p-1.5 rounded-ui-md text-content-secondary hover:bg-canvas-sunken hover:text-content transition-colors"
                    title="Expand to full page"
                    aria-label="Expand chat"
                  >
                    <Maximize2 className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => { setDesktopChatOpen(false); closeChat(); }}
                    className="p-1.5 rounded-ui-md text-content-secondary hover:bg-canvas-sunken hover:text-content transition-colors"
                    aria-label="Close chat"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="flex-1 flex flex-col overflow-hidden min-h-0">
                <GlobalChatSidebar />
              </div>
            </aside>
          )}
          {/* Collapsed chat toggle — also hidden on /chat (full page is open). */}
          {location !== '/chat' && !desktopChatOpen && (
            <div className="print:hidden flex-shrink-0 border-l border-line flex flex-col items-center pt-3 px-1.5 bg-canvas">
              <button
                onClick={() => setDesktopChatOpen(true)}
                className="relative p-2.5 rounded-ui-md bg-panel hover:bg-canvas-sunken border border-line transition-colors text-content-secondary hover:text-brand"
                title="Open chat"
              >
                <MessageSquare className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-brand border-2 border-canvas" />
                )}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Mobile tab bar, on every page including a chat thread: a native app
          keeps its tabs in place, and the composer sits above them. */}
      {isMobile && !chatOpen && <MobileTabBar style={{ x: navX }} />}

      {isNativeApp() && (
        <Suspense fallback={null}>
          <FaceIdSetupPrompt />
          <PushRegistration />
        </Suspense>
      )}
    </div>
  );
}
