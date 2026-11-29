import { describe, expect, it } from 'vitest';
import type { DayMetrics } from '@/services/metrics';
import {
  buildAllocationSeries,
  buildMonotoneSplinePath,
  computeAllocationSplit,
  computeSplineScale,
  pickSplineMaxHours,
  pickXAxisLabelIndices,
} from './allocationScale';

function makeDay(date: string, studyMinutes: number, codingMinutes: number): DayMetrics {
  return {
    date,
    studyMinutes,
    codingMinutes,
    collegeMinutes: 0,
    travelMinutes: 0,
    exerciseMinutes: 0,
    relationshipMinutes: 0,
    socialMediaMinutes: 0,
    entertainmentMinutes: 0,
    otherMinutes: 0,
    sleepMinutes: null,
    tasksTotal: 0,
    tasksCompleted: 0,
    tasksSkipped: 0,
    habitsDue: 0,
    habitsDone: 0,
    sessions: 0,
    pomodoros: 0,
    xpEarned: 0,
    wokeAt: null,
    hasAnyActivity: studyMinutes > 0 || codingMinutes > 0,
  };
}

describe('allocationScale', () => {
  it('computes study vs coding percentage split summing to 100%', () => {
    const days = [
      makeDay('2026-11-23', 180, 90),
      makeDay('2026-11-24', 204, 90),
    ];
    const points = buildAllocationSeries(days, '2026-11-24');
    const split = computeAllocationSplit(points);

    expect(split.hasData).toBe(true);
    expect(split.studyMinutes).toBe(384);
    expect(split.codingMinutes).toBe(180);
    expect(split.studyPct).toBe(68);
    expect(split.codingPct).toBe(32);
    expect(split.studyPct + split.codingPct).toBe(100);
  });

  it('handles 100% single-series and zero-total empty splits cleanly', () => {
    const emptySplit = computeAllocationSplit(
      buildAllocationSeries([makeDay('2026-11-29', 0, 0)], '2026-11-29'),
    );
    expect(emptySplit).toEqual({
      studyMinutes: 0,
      codingMinutes: 0,
      totalMinutes: 0,
      studyPct: 0,
      codingPct: 0,
      hasData: false,
    });

    const studyOnly = computeAllocationSplit(
      buildAllocationSeries([makeDay('2026-11-29', 120, 0)], '2026-11-29'),
    );
    expect(studyOnly.studyPct).toBe(100);
    expect(studyOnly.codingPct).toBe(0);

    const codingOnly = computeAllocationSplit(
      buildAllocationSeries([makeDay('2026-11-29', 0, 90)], '2026-11-29'),
    );
    expect(codingOnly.studyPct).toBe(0);
    expect(codingOnly.codingPct).toBe(100);
  });

  it('picks clean multiple-of-4 spline Y-axis ceilings and 5 even ticks', () => {
    expect(pickSplineMaxHours(0)).toBe(4);
    expect(pickSplineMaxHours(240)).toBe(4);
    expect(pickSplineMaxHours(320)).toBe(8);
    expect(pickSplineMaxHours(480)).toBe(8);
    expect(pickSplineMaxHours(600)).toBe(12);
    expect(pickSplineMaxHours(780)).toBe(16);

    const days = [makeDay('2026-11-28', 320, 130), makeDay('2026-11-29', 180, 90)];
    const scale = computeSplineScale(buildAllocationSeries(days, '2026-11-29'), {
      study: 180,
      coding: 150,
    });
    expect(scale.maxHours).toBe(8);
    expect(scale.maxMinutes).toBe(480);
    expect(scale.yTicksHours).toEqual([0, 2, 4, 6, 8]);
  });

  it('generates monotone cubic Hermite spline paths without below-baseline overshoot', () => {
    const baselineY = 172;
    const coords = [
      { x: 0, y: 120 },
      { x: 100, y: 40 },
      { x: 200, y: 172 },
      { x: 300, y: 172 },
    ];
    const { linePath, areaPath } = buildMonotoneSplinePath(coords, baselineY);

    expect(linePath.startsWith('M 0.00 120.00')).toBe(true);
    expect(linePath).toContain(' C ');
    expect(areaPath.endsWith('L 300.00 172.00 L 0.00 172.00 Z')).toBe(true);

    // Every numeric Y token inside the SVG path must stay within [0, baselineY].
    const numbers = linePath.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
    for (let i = 1; i < numbers.length; i += 2) {
      expect(numbers[i]).toBeGreaterThanOrEqual(0);
      expect(numbers[i]).toBeLessThanOrEqual(baselineY);
    }
  });

  it('picks evenly distributed X-axis label indices for 7d, 14d, and 30d', () => {
    expect(pickXAxisLabelIndices(7)).toEqual([0, 1, 2, 3, 4, 5, 6]);

    const idx14 = pickXAxisLabelIndices(14);
    expect(idx14).toHaveLength(7);
    expect(idx14[0]).toBe(0);
    expect(idx14[idx14.length - 1]).toBe(13);

    const idx30 = pickXAxisLabelIndices(30);
    expect(idx30).toHaveLength(7);
    expect(idx30[0]).toBe(0);
    expect(idx30[idx30.length - 1]).toBe(29);
  });
});
