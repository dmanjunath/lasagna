import type { ScenarioCompareKey, ScenarioDetailResponse, ScenarioListResponse } from "@web/lib/api";
import { patch, post, request } from "./client";

// Financial scenarios' calls, mirroring packages/web/src/lib/api.ts.
export const scenariosApi = {
  list: () => request<ScenarioListResponse>("/scenarios"),
  detail: (id: string, version?: number, compare?: ScenarioCompareKey) => {
    const q = [version ? `v=${version}` : null, compare ? `compare=${compare}` : null].filter(Boolean).join("&");
    return request<ScenarioDetailResponse>(`/scenarios/${id}${q ? `?${q}` : ""}`);
  },
  create: (body: { scenario: string; mode: "new" | "fork"; from?: { planId: string; version?: number } }) =>
    post<{ id: string; version: number }>("/scenarios", body),
  feedback: (id: string, feedback: string) => post<{ id: string; version: number }>(`/scenarios/${id}/feedback`, { feedback }),
  retry: (id: string) => post<{ id: string; version: number }>(`/scenarios/${id}/retry`),
  rename: (id: string, title: string) => patch<{ id: string; title: string }>(`/scenarios/${id}`, { title }),
  remove: (id: string) => request<{ ok: true }>(`/scenarios/${id}`, { method: "DELETE" }),
};
