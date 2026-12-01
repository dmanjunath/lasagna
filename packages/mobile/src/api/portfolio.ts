import type { Composition, Exposure, SymbolAccounts } from "@/lib/portfolio";
import { patch, request } from "./client";

// The Portfolio page's calls, mirroring packages/web/src/lib/api.ts.

export const portfolioApi = {
  composition: () => request<Composition>("/portfolio/composition"),
  exposure: () => request<Exposure>("/portfolio/exposure"),
  /** The asset class the household sets on one position, or null for the app's own (PATCH /portfolio/holdings/:id). */
  setHoldingClass: (id: string, assetClass: string | null) => patch<{ ok: true; assetClass: string | null }>(`/portfolio/holdings/${id}`, { assetClass }),
  symbolAccounts: (symbol: string) => request<SymbolAccounts>(`/portfolio/holdings/${encodeURIComponent(symbol)}/accounts`),
};
