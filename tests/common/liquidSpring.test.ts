import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIQUID_SPRING,
  retargetLiquidState,
  snapLiquidState,
  stepLiquidIndicator,
} from '@/common';

describe('liquidSpring', () => {
  it('stretches along the travel axis via leading/trailing edge springs and settles cleanly', () => {
    const start = { left: 0, top: 0, width: 80, height: 32 };
    const target = { left: 160, top: 0, width: 80, height: 32 };

    const result = Array.from({ length: 60 }).reduce(
      acc => {
        if (acc.settled) return acc;
        const next = stepLiquidIndicator(acc.state, target, 1 / 60, DEFAULT_LIQUID_SPRING);
        return {
          state: next.state,
          maxWidth: Math.max(acc.maxWidth, next.frame.rect.width),
          minScaleY: Math.min(acc.minScaleY, next.frame.scaleY),
          settled: next.frame.settled,
          lastFrame: next.frame,
        };
      },
      {
        state: retargetLiquidState(snapLiquidState(start), target),
        maxWidth: start.width,
        minScaleY: 1,
        settled: false,
        lastFrame: { rect: start, scaleX: 1, scaleY: 1, settled: false },
      },
    );

    expect(result.maxWidth).toBeGreaterThan(start.width + 10);
    expect(result.minScaleY).toBeLessThan(0.99);
    expect(result.settled).toBe(true);
    expect(result.lastFrame.rect).toEqual(target);
    expect(result.lastFrame.scaleX).toBe(1);
    expect(result.lastFrame.scaleY).toBe(1);
  });

  it('reverses smoothly mid-flight without inverting span', () => {
    const a = { left: 8, top: 10, width: 36, height: 36 };
    const b = { left: 8, top: 180, width: 36, height: 36 };
    const c = { left: 8, top: 52, width: 36, height: 36 };

    const midState = Array.from({ length: 5 }).reduce(
      state => stepLiquidIndicator(state, b, 1 / 60).state,
      retargetLiquidState(snapLiquidState(a), b),
    );

    const reversed = retargetLiquidState(midState, c);
    expect(reversed.dirY).toBe(-1);

    const end = Array.from({ length: 70 }).reduce(
      acc => {
        if (acc.settled) return acc;
        const next = stepLiquidIndicator(acc.state, c, 1 / 60);
        expect(next.frame.rect.height).toBeGreaterThanOrEqual(2);
        return { state: next.state, settled: next.frame.settled, rect: next.frame.rect };
      },
      { state: reversed, settled: false, rect: a },
    );

    expect(end.settled).toBe(true);
    expect(end.rect).toEqual(c);
  });

  it('keeps scale at 1 when jellyIntensity is 0 while still stretching span', () => {
    const start = { left: 0, top: 30, width: 48, height: 2 };
    const target = { left: 120, top: 30, width: 72, height: 2 };

    const outcome = Array.from({ length: 60 }).reduce(
      acc => {
        if (acc.settled) return acc;
        const next = stepLiquidIndicator(acc.state, target, 1 / 60, {
          ...DEFAULT_LIQUID_SPRING,
          jellyIntensity: 0,
        });
        expect(next.frame.scaleX).toBe(1);
        expect(next.frame.scaleY).toBe(1);
        return {
          state: next.state,
          settled: next.frame.settled,
          sawStretch: acc.sawStretch || next.frame.rect.width > target.width,
        };
      },
      {
        state: retargetLiquidState(snapLiquidState(start), target),
        settled: false,
        sawStretch: false,
      },
    );

    expect(outcome.sawStretch).toBe(true);
    expect(outcome.settled).toBe(true);
  });
});
