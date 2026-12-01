import { Fragment } from "react";
import { StyleSheet, View } from "react-native";
import type { SuggestionMode } from "@/api/suggestions";
import { useAmountsHidden } from "@/lib/hide-amounts";
import { openPath } from "@/lib/navigation";
import { entryStatus, isOpen, type SuggestionGroup } from "@/lib/suggestions";
import { space, themedStyles } from "@/theme";
import { Card } from "@/ui/Card";
import { Divider } from "@/ui/Form";
import { SuggestionLine } from "./SuggestionLine";
import { useOutcomes } from "./useSuggestions";

/**
 * The suggestions, one entry per suggestion (its rows together), in the
 * server's order and the plan's line layout. An answered entry stays in its
 * place and says what became of it, with Undo.
 */
export function SuggestionList({ groups, mode }: { groups: SuggestionGroup[]; mode: SuggestionMode }) {
  const local = useOutcomes();
  useAmountsHidden();
  if (groups.length === 0) return null;
  return (
    <Card style={styles.flush}>
      {groups.map((g, i) => (
        <Fragment key={g.suggestionId}>
          {i > 0 ? <Divider /> : null}
          <View style={styles.entry}>
            <SuggestionLine
              subject={g.subject}
              change={g.change}
              done={g.done}
              surface={g.surface}
              reason={g.reason}
              status={entryStatus(g, local)}
              mode={mode}
              pendingIds={g.itemIds.filter((id) => isOpen(id, local))}
              answeredIds={g.itemIds.filter((id) => !isOpen(id, local))}
              link={{ title: g.link, onPress: () => openPath(g.href) }}
              from={g.from}
              to={g.to}
              name={g.name}
              ruleOffer={g.ruleOffer}
              // Answered as one only while every row still waits: then Approve all makes the rule it offers.
              suggestionId={g.itemIds.every((id) => isOpen(id, local)) ? g.suggestionId : undefined}
            />
          </View>
        </Fragment>
      ))}
    </Card>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    flush: { padding: 0 },
    entry: { paddingHorizontal: space.rowInset, paddingVertical: 4 },
  }),
);
