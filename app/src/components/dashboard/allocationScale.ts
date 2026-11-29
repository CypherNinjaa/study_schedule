import type { DayMetrics } from '@/services/metrics';
import type { ISODate, Targets } from '@/types';

export type AllocationRangeDays = 7 | 14 | 30;

export interface AllocationDayPoint {
  date: ISODate;
  studyMinutes: number;
  codingMinutes: number;
  totalMinutes: number;
  isToday: boolean;
}

export interface AllocationSplit {
  studyMinutes: number;
  codingMinutes: number;
  totalMinutes: number;
  studyPct: number;
  codingPct: number;
  hasData: boolean;
}

export interface SplineScale {
  maxHours: number;
  maxMinutes: number;
  yTicksHours: [number, number, number, number, number];
}

export interface SplineCoord {
  x: number;
  y: number;
}

export interface SplinePaths {
  linePath: string;
  areaPath: string;
}

export function buildAllocationSeries(
  days: DayMetrics[],
  today: ISODate,
): AllocationDayPoint[] {
  return days.map((d) => ({
    date: d.date,
    studyMinutes: Math.max(0, d.studyMinutes),
    codingMinutes: Math.max(0, d.codingMinutes),
    totalMinutes: Math.max(0, d.studyMinutes) + Math.max(0, d.codingMinutes),
    isToday: d.date === today,
  }));
}

export function computeAllocationSplit(points: AllocationDayPoint[]): AllocationSplit {
  let studyMinutes = 0;
  let codingMinutes = 0;
  for (const p of points) {
    studyMinutes += Math.max(0, p.studyMinutes);
    codingMinutes += Math.max(0, p.codingMinutes);
  }
  const totalMinutes = studyMinutes + codingMinutes;
  if (totalMinutes <= 0) {
    return {
      studyMinutes: 0,
      codingMinutes: 0,
      totalMinutes: 0,
      studyPct: 0,
      codingPct: 0,
      hasData: false,
    };
  }
  const studyPct = Math.round((studyMinutes / totalMinutes) * 100);
  const codingPct = 100 - studyPct;
  return {
    studyMinutes,
    codingMinutes,
    totalMinutes,
    studyPct,
    codingPct,
    hasData: true,
  };
}

export function pickSplineMaxHours(maxSingleSeriesMinutes: number): number {
  const rawHours = Math.ceil(Math.max(maxSingleSeriesMinutes, 60) / 60);
  if (rawHours <= 4) return 4;
  if (rawHours <= 8) return 8;
  if (rawHours <= 12) return 12;
  return Math.ceil(rawHours / 4) * 4;
}

export function computeSplineScale(
  points: AllocationDayPoint[],
  targets: Pick<Targets, 'study' | 'coding'>,
): SplineScale {
  let maxDataMinutes = 0;
  for (const p of points) {
    if (p.studyMinutes > maxDataMinutes) maxDataMinutes = p.studyMinutes;
    if (p.codingMinutes > maxDataMinutes) maxDataMinutes = p.codingMinutes;
  }

  const maxSingleSeriesMinutes = Math.max(
    targets.study,
    targets.coding,
    maxDataMinutes,
    240,
  );
  const maxHours = pickSplineMaxHours(maxSingleSeriesMinutes);
  const step = maxHours / 4;
  return {
    maxHours,
    maxMinutes: maxHours * 60,
    yTicksHours: [0, step, step * 2, step * 3, maxHours],
  };
}

/**
 * Fritsch-Carlson monotone cubic Hermite spline interpolation.
 * Guarantees zero ringing/overshoot below `baselineY` on flat zero stretches.
 */
export function buildMonotoneSplinePath(
  coords: SplineCoord[],
  baselineY: number,
): SplinePaths {
  const n = coords.length;
  if (n === 0) return { linePath: '', areaPath: '' };

  const clampY = (y: number) => Math.max(0, Math.min(baselineY, y));
  const pts = coords.map((c) => ({ x: c.x, y: clampY(c.y) }));

  if (n === 1) {
    const p = pts[0];
    const r = (v: number) => v.toFixed(2);
    return {
      linePath: `M ${r(p.x)} ${r(p.y)}`,
      areaPath: `M ${r(p.x)} ${r(baselineY)} L ${r(p.x)} ${r(p.y)} L ${r(p.x)} ${r(baselineY)} Z`,
    };
  }

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const d = pts[i + 1].x - pts[i].x;
    dx.push(d);
    slope.push(d !== 0 ? (pts[i + 1].y - pts[i].y) / d : 0);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = slope[0];
  tangents[n - 1] = slope[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (slope[i - 1] + slope[i]) / 2;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / slope[i];
      const b = tangents[i + 1] / slope[i];
      const mag = Math.hypot(a, b);
      if (mag > 3) {
        const scale = 3 / mag;
        tangents[i] = scale * a * slope[i];
        tangents[i + 1] = scale * b * slope[i];
      }
    }
  }

  const f = (v: number) => v.toFixed(2);
  let line = `M ${f(pts[0].x)} ${f(pts[0].y)}`;

  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const c1x = p0.x + h;
    const c1y = clampY(p0.y + h * tangents[i]);
    const c2x = p1.x - h;
    const c2y = clampY(p1.y - h * tangents[i + 1]);
    line += ` C ${f(c1x)} ${f(c1y)}, ${f(c2x)} ${f(c2y)}, ${f(p1.x)} ${f(p1.y)}`;
  }

  const first = pts[0];
  const last = pts[n - 1];
  const area = `${line} L ${f(last.x)} ${f(baselineY)} L ${f(first.x)} ${f(baselineY)} Z`;

  return { linePath: line, areaPath: area };
}

export function pickXAxisLabelIndices(length: number): number[] {
  if (length <= 0) return [];
  if (length <= 7) {
    return Array.from({ length }, (_, i) => i);
  }
  const targetCount = 7;
  const out: number[] = [];
  for (let k = 0; k < targetCount; k++) {
    const idx = Math.round((k * (length - 1)) / (targetCount - 1));
    if (out[out.length - 1] !== idx) out.push(idx);
  }
  return out;
}
