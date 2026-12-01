import type { QueryClient } from "@tanstack/react-query";
import { Alert } from "react-native";
import { scenariosApi } from "@/api/scenarios";
import { renameValue, RENAME_MAX } from "@/lib/scenarios";
import { DELETED_TOAST, DELETE_FAILED_TOAST, deleteConfirm } from "@web/lib/scenarios";
import { committed, failed } from "@/ui/feedback";

/**
 * Rename (Alert.prompt, the system idiom) a scenario of the household's, up
 * to RENAME_MAX characters. A failed save asks again with what was typed, so
 * nothing typed is lost. Calls `done` once saved.
 */
export function promptRename(s: { id: string; title: string }, qc: QueryClient, done?: () => void, typed?: string) {
  Alert.prompt(
    "Rename scenario",
    typed !== undefined ? "Couldn't rename the scenario. Try again." : undefined,
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Save",
        isPreferred: true,
        onPress: (value?: string) => {
          const title = renameValue(value, s.title);
          if (!title) return;
          void (async () => {
            try {
              await scenariosApi.rename(s.id, title);
            } catch {
              // The prompt comes back with what was typed and says why.
              promptRename(s, qc, done, title);
              return;
            }
            void qc.invalidateQueries({ queryKey: ["scenarios"] });
            void qc.invalidateQueries({ queryKey: ["scenario", s.id] });
            done?.();
          })();
        },
      },
    ],
    "plain-text",
    (typed ?? s.title).slice(0, RENAME_MAX),
  );
}

/** Delete a scenario of the household's after the system confirm. Calls `done` once it is gone. */
export function confirmDelete(s: { id: string; title: string; versions: number }, qc: QueryClient, done?: () => void) {
  const c = deleteConfirm(s.title, s.versions);
  Alert.alert(c.title, c.body, [
    { text: "Cancel", style: "cancel" },
    {
      text: c.confirm,
      style: "destructive",
      onPress: () =>
        void (async () => {
          try {
            await scenariosApi.remove(s.id);
          } catch {
            failed(DELETE_FAILED_TOAST);
            return;
          }
          // Its page (if open) steps back first, so nothing reads the scenario again into "not found" on the way out.
          await qc.cancelQueries({ queryKey: ["scenario", s.id] });
          done?.();
          setTimeout(() => qc.removeQueries({ queryKey: ["scenario", s.id] }), 600);
          void qc.invalidateQueries({ queryKey: ["scenarios"] });
          committed(DELETED_TOAST);
        })(),
    },
  ]);
}
