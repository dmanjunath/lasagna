// Noodle's arms. The artwork (src/mascot/happy.svg) has none: an arm shows
// only while it moves. Each arm is one stroke from its shoulder, drawn in its
// own layer and turned at the shoulder. At rest it hangs at Noodle's side and
// is hidden. It fades in as it lifts off the side and fades out as it comes
// back. Shared so the web, the native app and the site move the arms the same way.

export type ArmSide = "left" | "right";

/**
 * Where each arm starts, in the 140 by 124 artwork: the left on the front
 * face's edge, the right on the side face's edge, at the same height on the
 * slice (the side face is drawn 14 units higher).
 */
export const SHOULDERS = { left: { x: 16, y: 74 }, right: { x: 123, y: 60 } } as const;
/** An arm's length, in artwork units. */
export const ARM_LEN = 24;

/** Room each arm layer draws into past every edge of the artwork, so a raised or waving arm is never clipped. */
export const ARM_ROOM = 24;
/** An arm layer's box: the artwork plus ARM_ROOM on every side. */
export const ARM_BOX = { x: -ARM_ROOM, y: -ARM_ROOM, w: 140 + 2 * ARM_ROOM, h: 124 + 2 * ARM_ROOM } as const;

// An arm's angle is in degrees away from hanging straight down, toward the outside.
/** At Noodle's side: where every move starts and ends. The arm is hidden here. */
export const ARM_REST = 25;
/** Raised to wave. */
export const ARM_UP = 135;
/** Both hands up, a roller coaster rider's: the dive into the sauce. */
export const ARM_CHEER = 148;

/** One move of an arm: the angle it turns to, and how long the turn takes in ms. */
export type ArmMove = { deg: number; ms: number };
/** One half of a wave (out, or back), in ms. */
export const WAVE_HALF = 260;
/** Lifting the arm from the side, or lowering it back, in ms. */
export const ARM_LIFT = 340;
/** The hello waits this long for the screen to settle before the arm starts. */
export const INTRO_DELAY = 400;
/** The hello, from ARM_REST: the right arm comes up from the side, waves three times, and goes back down. */
export const HELLO_WAVE: readonly ArmMove[] = [
  { deg: ARM_UP, ms: ARM_LIFT },
  { deg: ARM_UP - 35, ms: WAVE_HALF },
  { deg: ARM_UP + 15, ms: WAVE_HALF },
  { deg: ARM_UP - 35, ms: WAVE_HALF },
  { deg: ARM_UP + 15, ms: WAVE_HALF },
  { deg: ARM_UP - 35, ms: WAVE_HALF },
  { deg: ARM_REST, ms: ARM_LIFT },
];
/** The whole hello, in ms. */
export const HELLO_MS = HELLO_WAVE.reduce((t, m) => t + m.ms, 0);

/** An arm fades in over this many ms as it leaves the side, and out over as many as it gets back. */
export const ARM_FADE = 80;

/** The arm layer's rotation, clockwise in degrees, for an arm at `deg`. The left turns outward clockwise, the right the other way. */
export function armTurn(side: ArmSide, deg: number): number {
  return side === "left" ? deg : -deg;
}

/** The arm alone, hanging straight down from its shoulder, in an ARM_BOX sized SVG. currentColor is the outline. */
export function armSvg(side: ArmSide): string {
  const s = SHOULDERS[side];
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ARM_BOX.x} ${ARM_BOX.y} ${ARM_BOX.w} ${ARM_BOX.h}">` +
    `<path d="M${s.x} ${s.y} L${s.x} ${s.y + ARM_LEN}" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg>`
  );
}

/** The shoulder as fractions of the arm layer's box, for its transform origin. */
export function armOrigin(side: ArmSide): { x: number; y: number } {
  const s = SHOULDERS[side];
  return { x: (s.x - ARM_BOX.x) / ARM_BOX.w, y: (s.y - ARM_BOX.y) / ARM_BOX.h };
}

/** Where the hand is for an arm at `deg`, in the artwork's coordinates. */
export function armHand(side: ArmSide, deg: number): { x: number; y: number } {
  const s = SHOULDERS[side];
  const r = (deg * Math.PI) / 180;
  const out = side === "left" ? -1 : 1;
  return { x: s.x + out * ARM_LEN * Math.sin(r), y: s.y + ARM_LEN * Math.cos(r) };
}

// The happy artwork's eyes are at (48, 73) and (74, 73) on the ricotta layer.
// A blink lays a ricotta lid with a closed-eye curve over each one and drops it
// from the top for a moment. Shared so the web and the native app blink alike.

/** One lid's box in artwork units. */
export const LID_BOX = { w: 12, h: 11.6 } as const;
/** Where each lid's box sits (its top left) in the 140 by 124 artwork. */
export const BLINK_LIDS = [{ x: 42, y: 67.4 }, { x: 68, y: 67.4 }] as const;
/** A lid: the ricotta covering the eye, with the closed eye drawn across it. */
export const LID_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 11.6"><ellipse cx="6" cy="5.8" rx="5.8" ry="5.6" fill="#FFF6E0"/><path d="M1.5 5.8 q4.5 2.6 9 0" fill="none" stroke="#2A2420" stroke-width="2.6" stroke-linecap="round"/></svg>';
/** Time from one blink to the next, in ms. */
export const BLINK_EVERY = 4200;
/** One blink, closing and opening, in ms. */
export const BLINK_MS = 180;
/** The first blink waits for the hello wave to finish. */
export const BLINK_START = INTRO_DELAY + HELLO_MS + 600;
