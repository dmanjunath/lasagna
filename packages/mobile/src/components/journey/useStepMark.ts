import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { pathApi } from "@/api/home";
import { stageMarkedLine, type JourneyStage } from "@/lib/journey";
import { markWebStale } from "@/lib/web-stale";
import { committed, failed } from "@/ui/feedback";

type Status = "pending" | "done";

/**
 * Ticking a stage, shared by Home's journey card and the journey screen: the
 * server answers with the journey after the tick, which replaces the shared
 * ["financial-path"] cache, then a toast whose Undo puts it back. One write
 * at a time: a tick or an Undo pressed while another is in flight does
 * nothing. `busy` names the stage whose write is in flight.
 */
export function useStepMark() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  // The same, for the toast's Undo, whose closure would read a stale `busy`.
  const inFlight = useRef(false);
  const refetch = () => void qc.invalidateQueries({ queryKey: ["financial-path"] });

  // The one write path, for a tick and for its Undo.
  const write = async (key: string, status: Status) => {
    inFlight.current = true;
    setBusy(key);
    try {
      qc.setQueryData(["financial-path"], await pathApi.mark(key, status));
      markWebStale();
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const mark = async (stage: Pick<JourneyStage, "key" | "order">, status: Status): Promise<boolean> => {
    if (inFlight.current) return false;
    try {
      await write(stage.key, status);
    } catch {
      failed("Couldn't update this step. Try again.");
      refetch();
      return false;
    }
    const undoTo: Status = status === "done" ? "pending" : "done";
    committed(stageMarkedLine(stage, status), () => {
      // A write already in flight wins. The next toast offers Undo again.
      if (inFlight.current) return;
      write(stage.key, undoTo).catch(() => {
        failed("Couldn't undo. Try again.");
        refetch();
      });
    });
    return true;
  };

  return { mark, busy };
}
