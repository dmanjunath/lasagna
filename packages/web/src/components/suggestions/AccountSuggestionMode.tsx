import { SuggestionPanel } from './SuggestionPanel';

/**
 * One account's page: its suggestions shown directly, each with its change,
 * why and Approve and Deny, above the balance. A detail page has nothing to
 * switch between, so no toggle.
 */
export function AccountSuggestionPanel({ accountId }: { accountId: string }) {
  return <SuggestionPanel entityIds={[accountId]} surface="accounts" className="mt-4" />;
}
