import { describe, expect, it } from 'vitest';
import {
  computeChronometerTicks,
  computeHourglassLevels,
  computeSnakeSpinePoints,
  nextTimerStyle,
} from './timerMath';

describe('timerMath', () => {
  it('cycles timer styles cleanly across snake -> hourglass -> chronometer -> snake', () => {
    expect(nextTimerStyle(undefined)).toBe('snake');
    expect(nextTimerStyle('snake')).toBe('hourglass');
    expect(nextTimerStyle('hourglass')).toBe('chronometer');
    expect(nextTimerStyle('chronometer')).toBe('snake');
  });
  it('generates a coiled starter snake with sinusoidal zig-zag undulation and tapered tail', () => {
    const cx = 120;
    const cy = 120;
    const radius = 92;

    const atStart = computeSnakeSpinePoints({
      cx,
      cy,
      radius,
      progress: 0,
      phaseTime: 0,
      waveAmplitude: 8,
    });

    expect(atStart.span).toBeGreaterThan(1.4);
    expect(atStart.points.length).toBeGreaterThan(20);

    // Tapered tail -> fuller mid-body
    const tail = atStart.points[0];
    const mid = atStart.points[Math.floor(atStart.points.length / 2)];
    expect(tail.halfWidth).toBeLessThan(mid.halfWidth);

    // Confirm actual radial zig-zag deviation around base radius
    const radialDistances = atStart.points.map((p) => Math.hypot(p.x - cx, p.y - cy));
    const spread = Math.max(...radialDistances) - Math.min(...radialDistances);
    expect(spread).toBeGreaterThan(8);

    // Snake grows longer as progress increases
    const atMid = computeSnakeSpinePoints({
      cx,
      cy,
      radius,
      progress: 0.75,
      phaseTime: 1.5,
    });
    expect(atMid.span).toBeGreaterThan(atStart.span);
  });

  it('computes complementary hourglass top/bottom fills and clamps bounds', () => {
    const full = computeHourglassLevels(-0.2);
    expect(full).toEqual({ topFill: 1, bottomFill: 0, isEmpty: false, isFull: true });

    const half = computeHourglassLevels(0.35);
    expect(half.topFill).toBeCloseTo(0.65, 5);
    expect(half.bottomFill).toBeCloseTo(0.35, 5);
    expect(half.isEmpty).toBe(false);
    expect(half.isFull).toBe(false);

    const done = computeHourglassLevels(1.4);
    expect(done).toEqual({ topFill: 0, bottomFill: 1, isEmpty: true, isFull: false });
  });

  it('builds 60 chronometer ticks with 12 major marks and accurate lit state', () => {
    const startTicks = computeChronometerTicks(60, 0);
    expect(startTicks).toHaveLength(60);
    expect(startTicks.filter((t) => t.isMajor)).toHaveLength(12);
    expect(startTicks.every((t) => !t.lit)).toBe(true);

    const midTicks = computeChronometerTicks(60, 0.5);
    expect(midTicks.filter((t) => t.lit).length).toBe(31);
    expect(midTicks[30]?.isLeading).toBe(true);

    const doneTicks = computeChronometerTicks(60, 1);
    expect(doneTicks.every((t) => t.lit)).toBe(true);
  });
});
