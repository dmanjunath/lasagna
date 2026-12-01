import { describe, it, expect } from 'vitest';
import { popoverPosition, scrollCloses } from '../use-popover';

const rect = (top: number, bottom: number, right: number) => ({ top, bottom, right });

describe('popoverPosition', () => {
  it('opens below the trigger when there is room', () => {
    expect(popoverPosition(rect(68, 100, 640), 120, 844)).toEqual({ top: 104, left: 640, up: false });
  });

  it('flips above the trigger near the bottom of the viewport', () => {
    expect(popoverPosition(rect(768, 800, 640), 120, 844)).toEqual({ top: 764, left: 640, up: true });
  });
});

describe('scrollCloses', () => {
  const menu = { contains: (n: unknown) => n === inside } as unknown as Node;
  const inside = {} as Node;
  it('closes on a page scroll, not on scrolling the menu itself', () => {
    expect(scrollCloses({} as EventTarget, menu)).toBe(true);
    expect(scrollCloses(inside as unknown as EventTarget, menu)).toBe(false);
    expect(scrollCloses(menu as unknown as EventTarget, menu)).toBe(false);
  });
});
