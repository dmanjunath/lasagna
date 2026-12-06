import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ARM_BOX, ARM_CHEER, ARM_REST, ARM_UP, armHand, armOrigin, armSvg, HELLO_WAVE, SHOULDERS, type ArmSide } from "../mascot-arm";
import { getTheme } from "../registry";

const SIDES: ArmSide[] = ["left", "right"];
const inBox = (p: { x: number; y: number }) => p.x > ARM_BOX.x + 2 && p.x < ARM_BOX.x + ARM_BOX.w - 2 && p.y > ARM_BOX.y + 2 && p.y < ARM_BOX.y + ARM_BOX.h - 2;

describe("Noodle's arms", () => {
  it("are not in the artwork: a still Noodle has no arms", () => {
    const { happy, sleepy } = getTheme("noodle").mascot!;
    for (const svg of [happy, sleepy]) assert.ok(!svg.includes('stroke-width="4"'));
  });

  it("wave hello from the side and go back to it", () => {
    assert.equal(HELLO_WAVE[0].deg, ARM_UP);
    assert.equal(HELLO_WAVE.at(-1)!.deg, ARM_REST);
    // Three waves out, between the lift and the drop.
    assert.equal(HELLO_WAVE.filter((m) => m.deg > ARM_REST && m.deg < ARM_UP).length, 3);
  });

  it("keep the hand outside the body and inside the arm's layer at every angle", () => {
    for (const deg of [ARM_REST, ...HELLO_WAVE.map((m) => m.deg), ARM_CHEER]) {
      const right = armHand("right", deg);
      const left = armHand("left", deg);
      assert.ok(right.x > 124, `right hand at ${deg} deg is right of the body`);
      assert.ok(left.x < 16, `left hand at ${deg} deg is left of the body`);
      assert.ok(inBox(right) && inBox(left), `hands at ${deg} deg stay in the layer`);
    }
  });

  it("hang down at the side and go up for the cheer", () => {
    for (const side of SIDES) {
      assert.ok(armHand(side, ARM_REST).y > SHOULDERS[side].y);
      assert.ok(armHand(side, ARM_CHEER).y < SHOULDERS[side].y - 15);
    }
  });

  it("turn at the shoulder, where each arm's stroke starts", () => {
    for (const side of SIDES) {
      const o = armOrigin(side);
      const s = SHOULDERS[side];
      assert.ok(Math.abs(o.x * ARM_BOX.w + ARM_BOX.x - s.x) < 1e-9);
      assert.ok(Math.abs(o.y * ARM_BOX.h + ARM_BOX.y - s.y) < 1e-9);
      assert.ok(armSvg(side).includes(`d="M${s.x} ${s.y} `));
      assert.ok(armSvg(side).includes(`viewBox="${ARM_BOX.x} ${ARM_BOX.y} ${ARM_BOX.w} ${ARM_BOX.h}"`));
    }
  });
});
