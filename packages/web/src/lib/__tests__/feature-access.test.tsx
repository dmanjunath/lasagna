import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import { motionValue } from 'framer-motion';
import { featureAccess } from '../feature-access';
import { TooltipProvider } from '../../components/uikit/Tooltip';

let isAdmin = false;
vi.mock('../auth', () => ({
  useAuth: () => ({ user: { id: 'u1', isAdmin }, tenant: { id: 't1', name: 'Test', plan: 'pro' }, logout: () => {} }),
}));
vi.mock('../chat-store', () => ({ useChatStore: () => ({ openChat: () => {}, chatOpen: false, closeChat: () => {} }) }));
vi.mock('../../components/layout/plan-usage', () => ({ PlanUsage: () => null }));
vi.mock('../../components/layout/onboarding-progress', () => ({ OnboardingProgress: () => null }));
const { Sidebar } = await import('../../components/layout/sidebar');
const { MobileNav } = await import('../../components/layout/mobile-nav');

const mobileNav = () => renderToStaticMarkup(<Router ssrPath="/"><MobileNav isOpen onClose={() => {}} x={motionValue(320)} /></Router>);
const sidebar = () => renderToStaticMarkup(<TooltipProvider><Router ssrPath="/"><Sidebar /></Router></TooltipProvider>);

describe('featureAccess', () => {
  it('hides scenarios and suggestions from a non-admin', () => {
    expect(featureAccess({ isAdmin: false })).toEqual({ canSeeScenarios: false, canSeeSuggestions: false });
    expect(featureAccess(null)).toEqual({ canSeeScenarios: false, canSeeSuggestions: false });
  });

  it('shows both to an admin', () => {
    expect(featureAccess({ isAdmin: true })).toEqual({ canSeeScenarios: true, canSeeSuggestions: true });
  });
});

describe.each([['Sidebar', sidebar], ['MobileNav', mobileNav]] as const)('%s', (_, render) => {
  beforeEach(() => { isAdmin = false; });

  it('has no Suggestions or Financial scenarios entry for a non-admin', () => {
    const html = render();
    expect(html).toContain('Financial journey');
    expect(html).not.toContain('Suggestions');
    expect(html).not.toContain('Financial scenarios');
  });

  it('keeps both entries for an admin', () => {
    isAdmin = true;
    const html = render();
    expect(html).toContain('Suggestions');
    expect(html).toContain('Financial scenarios');
  });
});
