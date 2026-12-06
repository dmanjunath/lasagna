import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { SvgXml } from "react-native-svg";
import { useTheme } from "@/design";
import { ARM_BOX, ARM_REST, BLINK_EVERY, BLINK_LIDS, BLINK_MS, BLINK_START, LID_BOX, LID_SVG, armOrigin, armSvg, type ArmSide } from "@lasagna/design";

// The artwork is 140 by 124 (packages/design/src/mascot/*.svg).
const ASPECT = 124 / 140;

/**
 * The theme's character: `happy` greets, `sleepy` waits on an empty screen.
 * Renders nothing when the theme has no mascot. Decorative unless given a label.
 * The artwork's outline token (currentColor) takes the scheme's ink, so the
 * silhouette reads on a dark canvas as on a light one. The artwork has no
 * arms. Given `arms` (each an angle on the UI thread, ARM_REST at Noodle's
 * side), each arm is drawn on its own layer and turns at the shoulder: hidden
 * at the side, shown once it lifts off it. With
 * `blink`, the happy artwork closes its eyes for a moment every few seconds
 * once the hello is over. Reduce Motion: no blink.
 */
export function Mascot({
  name,
  width,
  label,
  outline,
  arms,
  blink,
}: {
  name: "happy" | "sleepy";
  width: number;
  label?: string;
  /** The outline on a surface of the other scheme (the always-dark toast). */
  outline?: string;
  /** Each arm's angle in degrees away from hanging down (ARM_REST is at the side, hidden). The happy artwork only. */
  arms?: Partial<Record<ArmSide, SharedValue<number>>>;
  /** Blink every few seconds (the happy artwork only). */
  blink?: boolean;
}) {
  const { mascot, color } = useTheme();
  if (!mascot) return null;
  const height = Math.round(width * ASPECT);
  const ink = outline ?? color.content;
  const a11y = {
    accessible: !!label,
    accessibilityLabel: label,
    accessibilityElementsHidden: !label,
    importantForAccessibility: (label ? "yes" : "no-hide-descendants") as "yes" | "no-hide-descendants",
  };
  const moving = name === "happy" && arms ? (["left", "right"] as const).filter((side) => arms[side]) : [];
  const lids = blink && name === "happy" ? <Lids width={width} /> : null;
  if (!moving.length) {
    if (!lids) return <SvgXml xml={mascot[name]} color={ink} width={width} height={height} {...a11y} />;
    return (
      <View style={{ width, height }} {...a11y}>
        <SvgXml xml={mascot[name]} color={ink} width={width} height={height} />
        {lids}
      </View>
    );
  }
  return (
    <View style={{ width, height }} {...a11y}>
      {moving.map((side) => (
        <Arm key={side} side={side} deg={arms![side]!} width={width} color={ink} />
      ))}
      <SvgXml xml={mascot[name]} color={ink} width={width} height={height} style={StyleSheet.absoluteFill} />
      {lids}
    </View>
  );
}

/**
 * A lid over each eye that drops from its top edge and lifts again, one blink
 * every BLINK_EVERY ms, starting after the hello wave.
 */
function Lids({ width }: { width: number }) {
  const reduceMotion = useReducedMotion();
  const shut = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) return;
    const half = { duration: BLINK_MS / 2, easing: Easing.inOut(Easing.quad) };
    shut.value = withDelay(
      BLINK_START,
      withRepeat(withSequence(withTiming(1, half), withTiming(0, half), withDelay(BLINK_EVERY - BLINK_MS, withTiming(0, { duration: 0 }))), -1),
    );
    return () => cancelAnimation(shut);
  }, [reduceMotion, shut]);
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: shut.value }] }));
  const k = width / 140;
  return BLINK_LIDS.map((l) => (
    <Animated.View
      key={l.x}
      pointerEvents="none"
      style={[{ position: "absolute", left: l.x * k, top: l.y * k, width: LID_BOX.w * k, height: LID_BOX.h * k, transformOrigin: "50% 0%" }, style]}
    >
      <SvgXml xml={LID_SVG} width={LID_BOX.w * k} height={LID_BOX.h * k} />
    </Animated.View>
  ));
}

/**
 * One arm alone, turning about its shoulder, drawn under the body so it comes
 * out from behind the slice's edge. Its layer runs past every edge of the
 * artwork (ARM_BOX), so a raised or waving arm is never clipped. Hidden at the
 * side, it fades in over the first 10 degrees of a lift (about ARM_FADE ms).
 */
function Arm({ side, deg, width, color }: { side: ArmSide; deg: SharedValue<number>; width: number; color: string }) {
  const sign = side === "left" ? 1 : -1;
  const style = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, (deg.value - ARM_REST) / 10)),
    transform: [{ rotate: `${sign * deg.value}deg` }],
  }));
  const k = width / 140;
  const w = ARM_BOX.w * k;
  const h = ARM_BOX.h * k;
  const o = armOrigin(side);
  return (
    <Animated.View
      pointerEvents="none"
      style={[{ position: "absolute", left: ARM_BOX.x * k, top: ARM_BOX.y * k, width: w, height: h, transformOrigin: `${o.x * 100}% ${o.y * 100}%` }, style]}
    >
      <SvgXml xml={armSvg(side)} color={color} width={w} height={h} />
    </Animated.View>
  );
}
