import { StyleSheet, Text } from "react-native";
import { figures, space, themedStyles, type, useTheme } from "@/theme";
import { CARD_TITLE_MAX_SCALE } from "@/ui/Card";

/**
 * A scenario's top section heading ("1 Summary", "In retirement"), above its
 * card: the heading Home's and Actions' groups carry (ActionGroup), so a
 * section reads above the labels and card titles inside it, as on the web.
 * `number` sets the plan document's muted numeral before the title, on the
 * same line, read as one header ("1, Summary").
 */
export function SectionTitle({ children, number }: { children: string; number?: number | string }) {
  const t = useTheme();
  return (
    <Text
      style={[styles.title, { color: t.content }]}
      accessibilityRole="header"
      accessibilityLabel={number != null ? `${number}, ${children}` : undefined}
      maxFontSizeMultiplier={CARD_TITLE_MAX_SCALE}
    >
      {number != null ? <Text style={[styles.number, { color: t.contentMuted }]}>{`${number}  `}</Text> : null}
      {children}
    </Text>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    title: { ...type.title, paddingHorizontal: space.card, paddingTop: space.sm },
    number: { ...type.subhead, ...figures },
  }),
);
