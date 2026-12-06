export * from "./schema";
export { themes, DEFAULT_THEME_ID, getTheme } from "./registry";
export { parseColor, withAlpha, composite, contrastRatio } from "./color";
export { armSvg, armOrigin, armTurn, armHand, ARM_FADE, SHOULDERS, ARM_LEN, ARM_BOX, ARM_ROOM, ARM_REST, ARM_UP, ARM_CHEER, ARM_LIFT, WAVE_HALF, INTRO_DELAY, HELLO_WAVE, HELLO_MS, LID_BOX, BLINK_LIDS, LID_SVG, BLINK_EVERY, BLINK_MS, BLINK_START } from "./mascot-arm";
export type { ArmSide, ArmMove } from "./mascot-arm";
