import type { PomodoroTimerStyle } from '@/types';

export const TIMER_STYLE_ORDER: readonly PomodoroTimerStyle[] = [
  'snake',
  'hourglass',
  'chronometer',
];

export function nextTimerStyle(current?: PomodoroTimerStyle): PomodoroTimerStyle {
  const idx = current ? TIMER_STYLE_ORDER.indexOf(current) : -1;
  return TIMER_STYLE_ORDER[(idx + 1) % TIMER_STYLE_ORDER.length];
}

export interface SnakeSpinePoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
  halfWidth: number;
  t: number;
  tangentAngle: number;
}

export interface SnakeSpineResult {
  points: SnakeSpinePoint[];
  headAngle: number;
  headTheta: number;
  tailTheta: number;
  span: number;
}

export interface HourglassLevels {
  topFill: number;
  bottomFill: number;
  isEmpty: boolean;
  isFull: boolean;
}

export interface ChronometerTick {
  index: number;
  angleRad: number;
  isMajor: boolean;
  lit: boolean;
  isLeading: boolean;
}

/**
 * Generates an articulated sinusoidal zig-zag snake spine orbiting around
 * a circular focus ring. Even at progress=0 a coiled starter snake is visible,
 * growing cleanly up to ~90% of the ring as the focus session completes.
 */
export function computeSnakeSpinePoints(params: {
  cx: number;
  cy: number;
  radius: number;
  progress: number;
  phaseTime: number;
  segmentCount?: number;
  waveAmplitude?: number;
  waveCycles?: number;
  maxHalfWidth?: number;
}): SnakeSpineResult {
  const {
    cx,
    cy,
    radius,
    progress,
    phaseTime,
    segmentCount = 84,
    waveAmplitude = 7.5,
    waveCycles = 11,
    maxHalfWidth = 5.4,
  } = params;

  const clamped = Math.min(1, Math.max(0, progress));
  const minSpan = 0.24 * Math.PI * 2;
  const maxSpan = 0.90 * Math.PI * 2;
  const span = minSpan + clamped * (maxSpan - minSpan);

  const headTheta = -Math.PI / 2 + clamped * Math.PI * 2;
  const tailTheta = headTheta - span;

  const rawPoints: Array<{ x: number; y: number; t: number; halfWidth: number }> = [];

  for (let i = 0; i <= segmentCount; i++) {
    const t = i / segmentCount; // 0 = tail tip, 1 = head center
    const theta = tailTheta + t * span;

    // Taper wave envelope smoothly at tail tip and neck so the head stays on track
    const envelope = Math.sin(Math.pow(t, 0.72) * Math.PI);
    const radialOffset = waveAmplitude * envelope * Math.sin(waveCycles * theta - phaseTime);
    const r = radius + radialOffset;

    const x = cx + r * Math.cos(theta);
    const y = cy + r * Math.sin(theta);

    // Tapered organic body thickness: pointed tail -> fuller mid-body -> slight neck taper
    let thicknessRatio: number;
    if (t < 0.22) {
      thicknessRatio = 0.14 + (t / 0.22) * 0.68;
    } else if (t < 0.85) {
      thicknessRatio = 0.82 + Math.sin(((t - 0.22) / 0.63) * Math.PI) * 0.2;
    } else {
      thicknessRatio = 0.82 - ((t - 0.85) / 0.15) * 0.08;
    }

    rawPoints.push({
      x,
      y,
      t,
      halfWidth: Math.max(0.7, maxHalfWidth * thicknessRatio),
    });
  }

  const points: SnakeSpinePoint[] = rawPoints.map((pt, idx) => {
    const prev = rawPoints[Math.max(0, idx - 1)];
    const next = rawPoints[Math.min(rawPoints.length - 1, idx + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const tx = dx / len;
    const ty = dy / len;
    return {
      x: pt.x,
      y: pt.y,
      nx: -ty,
      ny: tx,
      halfWidth: pt.halfWidth,
      t: pt.t,
      tangentAngle: Math.atan2(ty, tx),
    };
  });

  const headAngle = points.length > 0 ? points[points.length - 1].tangentAngle : headTheta + Math.PI / 2;

  return {
    points,
    headAngle,
    headTheta,
    tailTheta,
    span,
  };
}

export function computeHourglassLevels(progress: number): HourglassLevels {
  const p = Math.min(1, Math.max(0, progress));
  return {
    topFill: 1 - p,
    bottomFill: p,
    isEmpty: p >= 1,
    isFull: p <= 0,
  };
}

export function computeChronometerTicks(count: number, progress: number): ChronometerTick[] {
  const total = Math.max(1, Math.round(count));
  const clamped = Math.min(1, Math.max(0, progress));
  const litCutoff = clamped * total;
  const leadIdx = Math.min(total - 1, Math.floor(litCutoff));

  const ticks: ChronometerTick[] = [];
  for (let i = 0; i < total; i++) {
    const angleRad = -Math.PI / 2 + (i / total) * Math.PI * 2;
    const lit = clamped > 0 && i <= litCutoff;
    ticks.push({
      index: i,
      angleRad,
      isMajor: i % 5 === 0,
      lit,
      isLeading: clamped > 0 && i === leadIdx,
    });
  }
  return ticks;
}
