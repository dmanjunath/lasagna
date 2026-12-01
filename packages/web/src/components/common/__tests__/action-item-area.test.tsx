import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import { ChatStoreProvider } from '../../../lib/chat-store';
import { actionArea } from '../../../lib/action-destination';
import { ActionItem } from '../action-item';

// The list is not grouped by page, so an action names the page it belongs to.
// In Noodle the row leaves it out and the expanded action names it, as the app does.
function render(defaultOpen: boolean, type = 'tax', destination?: { label: string; href: string }) {
  return renderToStaticMarkup(
    <Router ssrPath="/">
      <ChatStoreProvider>
        <ActionItem
          title="Max your HSA"
          description="Put the full family limit into your HSA."
          impact="+$120/yr"
          impactColor="green"
          chatPrompt="Help me max my HSA."
          tag="tax"
          area={actionArea(type, type)}
          defaultOpen={defaultOpen}
          destination={destination}
        />
      </ChatStoreProvider>
    </Router>,
  ).replace(/<[^>]+>/g, ' ');
}

describe('an action names its page', () => {
  it('when expanded', () => {
    expect(render(true)).toContain('Taxes');
  });

  it('not on the collapsed row', () => {
    expect(render(false)).not.toContain('Taxes');
  });

  it('not when its Open button names the page already', () => {
    expect(render(true, 'tax', { label: 'Open Taxes', href: '/tax' }).match(/Taxes/g)).toHaveLength(1);
  });

  it('not for the catch-all area, which has no page to find', () => {
    expect(render(true, 'general')).not.toContain('Overview');
  });
});
