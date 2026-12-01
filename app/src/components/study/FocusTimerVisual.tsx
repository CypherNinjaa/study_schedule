import { useEffect, useMemo, useRef, useState } from 'react';
import type { PomodoroTimerStyle } from '@/types';
import { cn } from '@/utils/misc';
import {
  computeChronometerTicks,
  computeHourglassLevels,
  computeSnakeSpinePoints,
} from './timerMath';
import {
  bulbHalfWidthAtY,
  computeConeProfile,
  computeHourglassGeometry,
  createParticlePool,
  generateStaticGrains,
  stepSandParticles,
} from './hourglassPhysics';

export interface FocusTimerVisualProps {
  style: PomodoroTimerStyle;
  /** 0 to 1 fraction of time elapsed */
  progress: number;
  timeText: string;
  phaseLabel: string;
  running?: boolean;
  alerting?: boolean;
  size?: number;
  strokeWidth?: number;
  subjectColor?: string | null;
  subjectCode?: string | null;
  sessionNote?: string | null;
  /** Force dark-surface palette (e.g. Zen Fullscreen dark backdrop) */
  darkSurface?: boolean;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.reduceMotion === 'true'
    );
  });

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      setReduced(mq.matches || document.documentElement.dataset.reduceMotion === 'true');
    };
    mq.addEventListener('change', sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-reduce-motion'],
    });
    return () => {
      mq.removeEventListener('change', sync);
      observer.disconnect();
    };
  }, []);

  return reduced;
}

function parseRgbTuple(color: string): [number, number, number] {
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    const full =
      hex.length === 3
        ? hex
            .split('')
            .map((c) => c + c)
            .join('')
        : hex;
    if (full.length === 6) {
      const r = parseInt(full.slice(0, 2), 16);
      const g = parseInt(full.slice(2, 4), 16);
      const b = parseInt(full.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [r, g, b];
      }
    }
  }
  const nums = trimmed.match(/\d+/g);
  if (nums && nums.length >= 3) {
    return [Number(nums[0]), Number(nums[1]), Number(nums[2])];
  }
  return [229, 139, 74];
}

/** Convert hex (#rgb / #rrggbb) or css rgb(r g b) / r g b triple to rgba(). */
function toRgba(color: string, alpha: number): string {
  const [r, g, b] = parseRgbTuple(color);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Shift RGB luminance smoothly for mineral highlights (+) or crevices (-). */
function shadeRgba(color: string, delta: number, alpha: number): string {
  const [r, g, b] = parseRgbTuple(color);
  const shift = (c: number) => Math.max(0, Math.min(255, Math.round(c + delta)));
  return `rgba(${shift(r)}, ${shift(g)}, ${shift(b)}, ${alpha})`;
}

function readCanvasPalette(darkSurface?: boolean) {
  if (typeof window === 'undefined' || darkSurface) {
    return {
      accent: '#e58b4a',
      ink: '236, 234, 228',
      line: '45, 47, 53',
      muted: '154, 150, 141',
      surface: '25, 26, 29',
      isDark: true,
    };
  }
  const cs = getComputedStyle(document.documentElement);
  const getTriple = (varName: string, fallback: string) => {
    const val = cs.getPropertyValue(varName).trim();
    return val ? val.split(/\s+/).slice(0, 3).join(', ') : fallback;
  };
  const isDark = document.documentElement.dataset.theme === 'dark';
  const accentTriple = getTriple('--accent', isDark ? '229, 139, 74' : '217, 119, 6');
  return {
    accent: `rgb(${accentTriple})`,
    ink: getTriple('--ink', isDark ? '236, 234, 228' : '28, 25, 22'),
    line: getTriple('--line', isDark ? '45, 47, 53' : '224, 220, 211'),
    muted: getTriple('--muted', isDark ? '154, 150, 141' : '105, 98, 88'),
    surface: getTriple('--surface', isDark ? '25, 26, 29' : '254, 253, 250'),
    isDark,
  };
}

export function FocusTimerVisual({
  style,
  ...rest
}: FocusTimerVisualProps) {
  if (style === 'hourglass') return <HourglassTimer {...rest} />;
  if (style === 'chronometer') return <ChronometerTimer {...rest} />;
  return <ZigZagSnakeTimer {...rest} />;
}

/* ==========================================================================
   1. Zig-Zag Slither Snake Visualizer
   ========================================================================== */

const SNAKE_ORBS = 24;

function ZigZagSnakeTimer({
  progress,
  timeText,
  phaseLabel,
  running = false,
  alerting = false,
  size = 248,
  strokeWidth = 9,
  subjectColor,
  subjectCode,
  sessionNote,
  darkSurface = false,
}: Omit<FocusTimerVisualProps, 'style'>) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reducedMotion = useReducedMotion();
  const clamped = Math.min(1, Math.max(0, progress));

  const stateRef = useRef({
    progress: clamped,
    running,
    subjectColor,
    darkSurface,
    reducedMotion,
    strokeWidth,
  });
  stateRef.current = {
    progress: clamped,
    running,
    subjectColor,
    darkSurface,
    reducedMotion,
    strokeWidth,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let phaseTime = 0;
    let lastTs = performance.now();

    const render = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      const s = stateRef.current;
      if (!s.reducedMotion) {
        phaseTime += dt * (s.running ? 2.6 : 0.45);
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetPx = Math.round(size * dpr);
      if (canvas.width !== targetPx || canvas.height !== targetPx) {
        canvas.width = targetPx;
        canvas.height = targetPx;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, size, size);

      const palette = readCanvasPalette(s.darkSurface);
      const snakeBase = s.subjectColor || palette.accent;
      const cx = size / 2;
      const cy = size / 2;
      const waveAmp = size >= 300 ? 8.5 : 6.4;
      const radius = (size - s.strokeWidth * 2 - waveAmp * 2 - 14) / 2;

      // 1. Calm orbit ring track
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${palette.line}, ${palette.isDark ? 0.65 : 0.75})`;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([2, 6]);
      ctx.stroke();
      ctx.setLineDash([]);

      // 2. Focus orbs along the un-eaten arc ahead of the snake head
      const spine = computeSnakeSpinePoints({
        cx,
        cy,
        radius,
        progress: s.progress,
        phaseTime,
        segmentCount: 84,
        waveAmplitude: s.reducedMotion ? waveAmp * 0.55 : waveAmp,
        waveCycles: 12,
        maxHalfWidth: Math.max(4.4, s.strokeWidth * 0.56),
      });

      const headFrac = s.progress;
      for (let i = 0; i < SNAKE_ORBS; i++) {
        const frac = i / SNAKE_ORBS;
        // Hide orbs already behind/under the head; keep remaining ahead orbs visible
        if (frac <= headFrac + 0.015) continue;
        // Skip orbs overlapping tail starter region when at very start so tail looks crisp
        if (headFrac < 0.02 && frac > 0.76) continue;

        const angle = -Math.PI / 2 + frac * Math.PI * 2;
        const ox = cx + radius * Math.cos(angle);
        const oy = cy + radius * Math.sin(angle);
        const distToHead = frac - headFrac;
        const isNext = distToHead > 0 && distToHead < 1 / SNAKE_ORBS + 0.025;
        const pulse = isNext && s.running ? 0.8 + 0.4 * Math.sin(now * 0.005) : 1;

        ctx.beginPath();
        ctx.arc(ox, oy, (isNext ? 3.1 : 1.9) * pulse, 0, Math.PI * 2);
        ctx.fillStyle = toRgba(snakeBase, isNext ? 0.92 : 0.34);
        ctx.fill();
      }

      // 3. Draw organic zig-zag snake polygon
      const pts = spine.points;
      if (pts.length > 2) {
        ctx.save();
        ctx.shadowColor = toRgba(snakeBase, s.running ? 0.36 : 0.16);
        ctx.shadowBlur = s.running ? 12 : 5;

        ctx.beginPath();
        // Left contour: tail -> head
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          const lx = p.x + p.nx * p.halfWidth;
          const ly = p.y + p.ny * p.halfWidth;
          if (i === 0) ctx.moveTo(lx, ly);
          else ctx.lineTo(lx, ly);
        }
        // Right contour: head -> tail
        for (let i = pts.length - 1; i >= 0; i--) {
          const p = pts[i];
          const rx = p.x - p.nx * p.halfWidth;
          const ry = p.y - p.ny * p.halfWidth;
          ctx.lineTo(rx, ry);
        }
        ctx.closePath();

        const tail = pts[0];
        const head = pts[pts.length - 1];
        const grad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
        grad.addColorStop(0, toRgba(snakeBase, 0.38));
        grad.addColorStop(0.35, toRgba(snakeBase, 0.82));
        grad.addColorStop(1, toRgba(snakeBase, 1));
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();

        // 4. Subtle dorsal scale markings along the spine
        for (let i = 8; i < pts.length - 4; i += 5) {
          const p = pts[i];
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(0.8, p.halfWidth * 0.28), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${palette.surface}, 0.35)`;
          ctx.fill();
        }

        // 5. Sculpted Snake Head aligned with instantaneous slither tangent
        ctx.save();
        ctx.translate(head.x, head.y);
        ctx.rotate(head.tangentAngle);

        const headScale = Math.max(0.95, s.strokeWidth / 9);
        ctx.scale(headScale, headScale);

        // Periodic calm forked tongue flick (~every 3s while running)
        if (s.running && !s.reducedMotion) {
          const cycle = (now % 3200) / 3200;
          if (cycle < 0.24) {
            const ext = Math.sin((cycle / 0.24) * Math.PI);
            const tipX = 7 + ext * 5.2;
            ctx.beginPath();
            ctx.moveTo(6.5, 0);
            ctx.lineTo(tipX, 0);
            ctx.lineTo(tipX + 2, -1.6);
            ctx.moveTo(tipX, 0);
            ctx.lineTo(tipX + 2, 1.6);
            ctx.strokeStyle = 'rgba(224, 92, 92, 0.9)';
            ctx.lineWidth = 1.25;
            ctx.lineCap = 'round';
            ctx.stroke();
          }
        }

        // Diamond-oval head
        ctx.beginPath();
        ctx.moveTo(8.2, 0);
        ctx.bezierCurveTo(6.2, -4.6, -1.5, -5.8, -5.5, -3.4);
        ctx.bezierCurveTo(-7.2, -1.5, -7.2, 1.5, -5.5, 3.4);
        ctx.bezierCurveTo(-1.5, 5.8, 6.2, 4.6, 8.2, 0);
        ctx.closePath();
        ctx.fillStyle = snakeBase;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.22)';
        ctx.lineWidth = 0.9;
        ctx.stroke();

        // Nostrils
        ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
        ctx.beginPath();
        ctx.arc(5.4, -1.2, 0.48, 0, Math.PI * 2);
        ctx.arc(5.4, 1.2, 0.48, 0, Math.PI * 2);
        ctx.fill();

        // Eyes with white glint
        for (const ey of [-2.85, 2.85]) {
          ctx.beginPath();
          ctx.arc(1.2, ey, 1.45, 0, Math.PI * 2);
          ctx.fillStyle = '#121316';
          ctx.fill();

          ctx.beginPath();
          ctx.arc(1.6, ey - 0.35, 0.55, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
        }

        ctx.restore();
      }

      ctx.restore();
      if (!s.reducedMotion) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [size, reducedMotion, running, clamped, subjectColor, darkSurface]);

  return (
    <div
      className="relative flex flex-col items-center justify-center select-none"
      style={{ width: size, height: size }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: size, height: size }}
        className="block"
        aria-hidden
      />

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
        {subjectCode && (
          <span className="mb-1 rounded border border-line bg-elevated/80 px-2 py-0.5 font-mono text-[11px] font-medium tracking-wide text-muted">
            {subjectCode}
          </span>
        )}
        <div
          className={cn(
            'font-mono text-3xl font-semibold tabular tracking-tight sm:text-4xl',
            darkSurface ? 'text-[#eceae4]' : 'text-ink',
            alerting && 'text-warn animate-bounce',
          )}
        >
          {timeText}
        </div>
        <p className="mt-1 text-xs font-medium text-muted">
          {alerting ? 'Session complete!' : phaseLabel}
        </p>
        {sessionNote && (
          <p className="mt-0.5 max-w-[132px] truncate text-[11px] text-faint">{sessionNote}</p>
        )}
      </div>
    </div>
  );
}

/* ==========================================================================
   2. Precision Liquid-Sand Hourglass Visualizer
   ========================================================================== */

const STATIC_UPPER_GRAINS = generateStaticGrains(130, 9137);
const STATIC_LOWER_GRAINS = generateStaticGrains(120, 4821);

function HourglassTimer({
  progress,
  timeText,
  phaseLabel,
  running = false,
  alerting = false,
  size = 248,
  subjectColor,
  subjectCode,
  sessionNote,
  darkSurface = false,
}: Omit<FocusTimerVisualProps, 'style' | 'strokeWidth'>) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reducedMotion = useReducedMotion();
  const clamped = Math.min(1, Math.max(0, progress));

  const poolRef = useRef(createParticlePool(96));
  const spawnAccRef = useRef({ value: 0 });
  const targetTiltRef = useRef(0);
  const currentTiltRef = useRef(0);

  const stateRef = useRef({
    progress: clamped,
    running,
    subjectColor,
    darkSurface,
    reducedMotion,
  });
  stateRef.current = {
    progress: clamped,
    running,
    subjectColor,
    darkSurface,
    reducedMotion,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let flowClock = 0;
    let lastTs = performance.now();

    const render = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const s = stateRef.current;
      if (s.running && !s.reducedMotion) {
        flowClock += dt;
      }

      // Smoothly interpolate gentle pointer-induced gravity tilt
      currentTiltRef.current += (targetTiltRef.current - currentTiltRef.current) * Math.min(1, dt * 8);

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetPx = Math.round(size * dpr);
      if (canvas.width !== targetPx || canvas.height !== targetPx) {
        canvas.width = targetPx;
        canvas.height = targetPx;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, size, size);

      const palette = readCanvasPalette(s.darkSurface);
      const sandColor = s.subjectColor || palette.accent;
      const levels = computeHourglassLevels(s.progress);
      const geom = computeHourglassGeometry(size);
      const { cx, cy, topY, bottomY, bulbHalfW, upperH } = geom;
      const cone = computeConeProfile(geom, levels.bottomFill);

      // Helper tracing the exact glass cavity perimeter matching bulbHalfWidthAtY
      const traceVessel = () => {
        const steps = 28;
        ctx.beginPath();
        ctx.moveTo(cx - bulbHalfW, topY);
        ctx.lineTo(cx + bulbHalfW, topY);
        for (let i = 1; i <= steps; i++) {
          const y = topY + (i / steps) * (bottomY - topY);
          ctx.lineTo(cx + bulbHalfWidthAtY(geom, y), y);
        }
        ctx.lineTo(cx - bulbHalfW, bottomY);
        for (let i = steps - 1; i >= 0; i--) {
          const y = topY + (i / steps) * (bottomY - topY);
          ctx.lineTo(cx - bulbHalfWidthAtY(geom, y), y);
        }
        ctx.closePath();
      };

      // 1. Grounded contact shadow beneath the bottom cap
      const shadowGrad = ctx.createRadialGradient(
        cx,
        bottomY + 6,
        2,
        cx,
        bottomY + 6,
        bulbHalfW + 14,
      );
      shadowGrad.addColorStop(0, `rgba(0, 0, 0, ${palette.isDark ? 0.45 : 0.16})`);
      shadowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.ellipse(cx, bottomY + 6, bulbHalfW + 14, 6, 0, 0, Math.PI * 2);
      ctx.fill();

      // 2. Inner glass cavity tint (subtle 3D concave rim depth)
      traceVessel();
      const glassGrad = ctx.createLinearGradient(cx - bulbHalfW, cy, cx + bulbHalfW, cy);
      glassGrad.addColorStop(0, `rgba(${palette.ink}, ${palette.isDark ? 0.08 : 0.09})`);
      glassGrad.addColorStop(0.5, `rgba(${palette.line}, ${palette.isDark ? 0.1 : 0.14})`);
      glassGrad.addColorStop(1, `rgba(${palette.ink}, ${palette.isDark ? 0.06 : 0.07})`);
      ctx.fillStyle = glassGrad;
      ctx.fill();

      // Step live falling/avalanching grains when not in reducedMotion
      const hasActiveParticles = s.reducedMotion
        ? false
        : stepSandParticles({
            pool: poolRef.current,
            dt,
            geom,
            profile: cone,
            running: s.running,
            hasTopSand: levels.topFill > 0.005,
            gravityTilt: currentTiltRef.current,
            spawnAccumulator: spawnAccRef.current,
          });

      // 3. Clipped physical sand rendering inside the borosilicate bulbs
      ctx.save();
      traceVessel();
      ctx.clip();

      // --- A. Upper chamber draining funnel + animated mineral flow ---
      if (levels.topFill > 0.004) {
        const sandHeight = upperH * Math.pow(levels.topFill, 0.74);
        const surfaceY = cy - sandHeight;
        const funnelDip = s.running ? Math.min(8.5, sandHeight * 0.3) : 2.2;

        const topGrad = ctx.createLinearGradient(cx, surfaceY, cx, cy);
        topGrad.addColorStop(0, shadeRgba(sandColor, 26, 0.88));
        topGrad.addColorStop(0.55, toRgba(sandColor, 0.96));
        topGrad.addColorStop(1, shadeRgba(sandColor, -34, 1));

        ctx.beginPath();
        ctx.moveTo(cx - bulbHalfW - 4, surfaceY);
        ctx.quadraticCurveTo(cx, surfaceY + funnelDip * 2.1, cx + bulbHalfW + 4, surfaceY);
        ctx.lineTo(cx + bulbHalfW + 4, cy + 2);
        ctx.lineTo(cx - bulbHalfW - 4, cy + 2);
        ctx.closePath();
        ctx.fillStyle = topGrad;
        ctx.fill();

        // Rim highlight along the meniscus lip of the funnel
        ctx.beginPath();
        ctx.moveTo(cx - bulbHalfW - 2, surfaceY);
        ctx.quadraticCurveTo(cx, surfaceY + funnelDip * 2.1, cx + bulbHalfW + 2, surfaceY);
        ctx.strokeStyle = shadeRgba(sandColor, 55, 0.55);
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // Mineral sand grains creeping along streamlines toward the waist orifice
        for (let i = 0; i < STATIC_UPPER_GRAINS.length; i++) {
          const g = STATIC_UPPER_GRAINS[i];
          const v = s.running && !s.reducedMotion ? (g.v + flowClock * 0.22) % 1 : g.v;
          const gy = surfaceY + funnelDip * (1 - Math.abs(g.u) * 0.45) + v * Math.max(2, cy - surfaceY);
          if (gy > cy - 1 || gy < surfaceY) continue;
          const halfW = bulbHalfWidthAtY(geom, gy);
          // Converge gently inward toward orifice as grains sink
          const funnelPull = 1 - Math.pow(v, 1.5) * 0.28;
          const gx = cx + g.u * (halfW - 1.5) * funnelPull;

          ctx.beginPath();
          ctx.arc(gx, gy, g.r * (size / 248), 0, Math.PI * 2);
          ctx.fillStyle =
            g.tone >= 0
              ? shadeRgba(sandColor, 58 * g.tone, 0.36)
              : shadeRgba(sandColor, -52 * Math.abs(g.tone), 0.34);
          ctx.fill();
        }
      }

      // --- B. Gravity-accelerated grain stream + core beam ---
      if ((s.running && levels.topFill > 0.005) || hasActiveParticles) {
        if (s.running && levels.topFill > 0.005) {
          const streamEndY = Math.max(cy + 6, cone.peakY + 2);
          const endX = cx + Math.sin(currentTiltRef.current) * (streamEndY - cy) * 0.35;
          const streamGrad = ctx.createLinearGradient(cx, cy, endX, streamEndY);
          streamGrad.addColorStop(0, shadeRgba(sandColor, 38, 0.95));
          streamGrad.addColorStop(1, toRgba(sandColor, 0.32));

          ctx.beginPath();
          ctx.moveTo(cx, cy - 2);
          ctx.quadraticCurveTo(
            (cx + endX) * 0.5 - Math.sin(currentTiltRef.current) * 2,
            (cy + streamEndY) * 0.5,
            endX,
            streamEndY,
          );
          ctx.strokeStyle = streamGrad;
          ctx.lineWidth = 1.4;
          ctx.stroke();

          // Subtle apex impact glow right where grains strike the cone peak
          const impactGlow = ctx.createRadialGradient(
            cx,
            cone.peakY,
            1,
            cx,
            cone.peakY,
            12 * (size / 248),
          );
          impactGlow.addColorStop(0, shadeRgba(sandColor, 65, 0.55));
          impactGlow.addColorStop(1, toRgba(sandColor, 0));
          ctx.fillStyle = impactGlow;
          ctx.beginPath();
          ctx.arc(cx, cone.peakY, 12 * (size / 248), 0, Math.PI * 2);
          ctx.fill();
        }

        // Individual falling and bouncing/sliding avalanche particles
        for (let i = 0; i < poolRef.current.length; i++) {
          const p = poolRef.current[i];
          if (!p.active) continue;
          const alpha =
            p.kind === 'sliding' ? Math.max(0, 1 - p.life / p.maxLife) * 0.9 : 0.92;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
          ctx.fillStyle =
            p.tone >= 0
              ? shadeRgba(sandColor, 64 * p.tone, alpha)
              : shadeRgba(sandColor, -42 * Math.abs(p.tone), alpha);
          ctx.fill();
        }
      }

      // --- C. Lower chamber realistic angle-of-repose sand cone + texture ---
      if (levels.bottomFill > 0.004) {
        const botGrad = ctx.createLinearGradient(cx, cone.peakY, cx, bottomY);
        botGrad.addColorStop(0, shadeRgba(sandColor, 32, 0.98));
        botGrad.addColorStop(0.55, toRgba(sandColor, 0.95));
        botGrad.addColorStop(1, shadeRgba(sandColor, -48, 0.98));

        ctx.beginPath();
        ctx.moveTo(cx - bulbHalfW - 4, cone.edgeY);
        ctx.quadraticCurveTo(
          cx,
          cone.peakY - Math.min(8, cone.pileHeight * 0.34),
          cx + bulbHalfW + 4,
          cone.edgeY,
        );
        ctx.lineTo(cx + bulbHalfW + 4, bottomY + 2);
        ctx.lineTo(cx - bulbHalfW - 4, bottomY + 2);
        ctx.closePath();
        ctx.fillStyle = botGrad;
        ctx.fill();

        // Warm lit ridge along the top cone slopes
        ctx.beginPath();
        ctx.moveTo(cx - bulbHalfW - 2, cone.edgeY);
        ctx.quadraticCurveTo(
          cx,
          cone.peakY - Math.min(8, cone.pileHeight * 0.34),
          cx + bulbHalfW + 2,
          cone.edgeY,
        );
        ctx.strokeStyle = shadeRgba(sandColor, 65, 0.55);
        ctx.lineWidth = 1.1;
        ctx.stroke();

        // Settled mineral sand speckle texture inside cone
        for (let i = 0; i < STATIC_LOWER_GRAINS.length; i++) {
          const g = STATIC_LOWER_GRAINS[i];
          const surfaceAtU =
            cone.peakY + (cone.edgeY - cone.peakY) * Math.pow(Math.abs(g.u), 0.9);
          const gy = surfaceAtU + g.v * Math.max(1, bottomY - surfaceAtU - 1);
          if (gy >= bottomY - 0.8 || gy <= surfaceAtU + 0.5) continue;
          const halfW = bulbHalfWidthAtY(geom, gy);
          const gx = cx + g.u * (halfW - 1.5);

          ctx.beginPath();
          ctx.arc(gx, gy, g.r * (size / 248), 0, Math.PI * 2);
          ctx.fillStyle =
            g.tone >= 0
              ? shadeRgba(sandColor, 54 * g.tone, 0.32)
              : shadeRgba(sandColor, -56 * Math.abs(g.tone), 0.34);
          ctx.fill();
        }
      }

      ctx.restore();

      // 4. Borosilicate glass outline & dual-sided 3D Fresnel specular reflections
      traceVessel();
      ctx.strokeStyle = `rgba(${palette.ink}, ${palette.isDark ? 0.28 : 0.24})`;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Primary curved left glass catchlight (upper & lower shoulders)
      ctx.strokeStyle = `rgba(255, 255, 255, ${palette.isDark ? 0.17 : 0.55})`;
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i <= 10; i++) {
        const frac = 0.08 + (i / 10) * 0.68;
        const y = topY + frac * (cy - topY);
        const x = cx - bulbHalfWidthAtY(geom, y) + 4.5;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.beginPath();
      for (let i = 0; i <= 10; i++) {
        const frac = 0.24 + (i / 10) * 0.68;
        const y = cy + frac * (bottomY - cy);
        const x = cx - bulbHalfWidthAtY(geom, y) + 4.5;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Delicate opposite right rim catchlight
      ctx.strokeStyle = `rgba(255, 255, 255, ${palette.isDark ? 0.07 : 0.28})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= 8; i++) {
        const frac = 0.14 + (i / 8) * 0.55;
        const y = topY + frac * (cy - topY);
        const x = cx + bulbHalfWidthAtY(geom, y) - 3.2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // 5. Architectural brushed top/bottom caps & slender beveled support rods
      const capW = bulbHalfW + 11;
      const rodXOffset = capW - 3.5;

      // Vertical frame rods
      for (const side of [-1, 1]) {
        const rx = cx + side * rodXOffset;
        const rodGrad = ctx.createLinearGradient(rx - 1.5, cy, rx + 1.5, cy);
        rodGrad.addColorStop(0, `rgba(${palette.ink}, ${palette.isDark ? 0.16 : 0.14})`);
        rodGrad.addColorStop(0.5, `rgba(${palette.ink}, ${palette.isDark ? 0.34 : 0.28})`);
        rodGrad.addColorStop(1, `rgba(${palette.ink}, ${palette.isDark ? 0.12 : 0.1})`);
        ctx.strokeStyle = rodGrad;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(rx, topY + 2);
        ctx.lineTo(rx, bottomY - 2);
        ctx.stroke();
      }

      // Top and bottom machined metallic/obsidian end-caps
      for (const capY of [topY - 1.5, bottomY + 1.5]) {
        const capGrad = ctx.createLinearGradient(cx - capW, capY, cx + capW, capY);
        capGrad.addColorStop(0, `rgba(${palette.ink}, ${palette.isDark ? 0.22 : 0.2})`);
        capGrad.addColorStop(0.35, `rgba(${palette.ink}, ${palette.isDark ? 0.45 : 0.36})`);
        capGrad.addColorStop(0.7, `rgba(${palette.ink}, ${palette.isDark ? 0.3 : 0.26})`);
        capGrad.addColorStop(1, `rgba(${palette.ink}, ${palette.isDark ? 0.2 : 0.18})`);

        ctx.fillStyle = capGrad;
        ctx.beginPath();
        ctx.roundRect(cx - capW, capY - 2.2, capW * 2, 4.4, 2.2);
        ctx.fill();

        // Crisp upper specular edge highlight on cap
        ctx.strokeStyle = `rgba(255, 255, 255, ${palette.isDark ? 0.14 : 0.42})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(cx - capW + 3, capY - 1.6);
        ctx.lineTo(cx + capW - 3, capY - 1.6);
        ctx.stroke();
      }

      ctx.restore();
      if (!s.reducedMotion && (s.running || hasActiveParticles || Math.abs(targetTiltRef.current - currentTiltRef.current) > 0.002)) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [size, reducedMotion, running, clamped, subjectColor, darkSurface]);

  return (
    <div
      tabIndex={0}
      aria-label={`Hourglass timer: ${timeText} ${alerting ? 'Complete' : phaseLabel}`}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width <= 0) return;
        const normX = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
        targetTiltRef.current = Math.max(-0.085, Math.min(0.085, normX * 0.085));
      }}
      onMouseLeave={() => {
        targetTiltRef.current = 0;
      }}
      className="group relative flex flex-col items-center justify-center select-none rounded-ctl focus-visible:outline-none"
      style={{ width: size, height: size }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: size, height: size }}
        className="block"
        aria-hidden
      />

      {subjectCode && (
        <span className="pointer-events-none absolute top-0.5 rounded border border-line bg-elevated/85 px-2 py-0.5 font-mono text-[10px] font-medium tracking-wide text-muted">
          {subjectCode}
        </span>
      )}

      {/* Floating frosted readout centered across the waist: shown cleanly on hover/focus or completion */}
      <div
        className={cn(
          'pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border px-4 py-1.5 text-center shadow-card backdrop-blur-md transition-all duration-200',
          alerting
            ? 'scale-100 opacity-100'
            : 'scale-95 opacity-0 group-hover:scale-100 group-hover:opacity-100 group-focus-visible:scale-100 group-focus-visible:opacity-100',
          darkSurface
            ? 'border-[#2d2f35] bg-[#16171a]/90'
            : 'border-line/85 bg-surface/92',
        )}
      >
        <div
          className={cn(
            'font-mono text-2xl font-semibold tabular leading-none tracking-tight sm:text-3xl',
            darkSurface ? 'text-[#eceae4]' : 'text-ink',
            alerting && 'text-warn animate-bounce',
          )}
        >
          {timeText}
        </div>
        <p className="mt-1 text-[10px] font-medium uppercase tracking-wider text-muted">
          {alerting ? 'Complete' : phaseLabel}
        </p>
      </div>

      {sessionNote && (
        <p className="pointer-events-none absolute bottom-0.5 max-w-[180px] truncate text-[11px] text-faint">
          {sessionNote}
        </p>
      )}
    </div>
  );
}

/* ==========================================================================
   3. Precision Chronometer + Rolling Odometer Digits
   ========================================================================== */

function RollingDigits({
  value,
  reducedMotion,
  className,
}: {
  value: string;
  reducedMotion: boolean;
  className?: string;
}) {
  return (
    <span className={cn('inline-flex items-center justify-center font-mono tabular', className)}>
      {value.split('').map((ch, idx) => (
        <span
          key={ch === ':' ? `sep-${idx}` : `${idx}-${ch}`}
          className={cn(
            'inline-block',
            ch === ':' ? 'px-0.5 opacity-80' : 'min-w-[0.62ch] text-center',
            !reducedMotion && ch !== ':' && 'animate-digit-roll',
          )}
        >
          {ch}
        </span>
      ))}
    </span>
  );
}

function ChronometerTimer({
  progress,
  timeText,
  phaseLabel,
  running = false,
  alerting = false,
  size = 248,
  strokeWidth = 6,
  subjectColor,
  subjectCode,
  sessionNote,
  darkSurface = false,
}: Omit<FocusTimerVisualProps, 'style'>) {
  const reducedMotion = useReducedMotion();
  const clamped = Math.min(1, Math.max(0, progress));
  const cx = size / 2;
  const cy = size / 2;
  const outerTickR = size / 2 - 6;
  const arcRadius = outerTickR - 18;
  const circumference = 2 * Math.PI * arcRadius;
  const dashOffset = circumference * (1 - clamped);
  const accentColor = subjectColor || 'rgb(var(--accent))';

  const ticks = useMemo(() => computeChronometerTicks(60, clamped), [clamped]);
  const headAngle = -Math.PI / 2 + clamped * Math.PI * 2;
  const needleX = cx + arcRadius * Math.cos(headAngle);
  const needleY = cy + arcRadius * Math.sin(headAngle);

  return (
    <div
      className="relative flex flex-col items-center justify-center select-none"
      style={{ width: size, height: size }}
    >
      {/* Calm ambient breathing halo when running */}
      {running && !reducedMotion && (
        <div
          className="pointer-events-none absolute rounded-full opacity-20 blur-xl animate-[pulse_4s_ease-in-out_infinite]"
          style={{
            width: arcRadius * 1.4,
            height: arcRadius * 1.4,
            background: accentColor,
          }}
          aria-hidden
        />
      )}

      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="overflow-visible"
        aria-hidden
      >
        {/* 60 etched radial chronometer ticks */}
        {ticks.map((tick) => {
          const len = tick.isMajor ? 9 : 4.5;
          const r1 = outerTickR - len;
          const r2 = outerTickR;
          const cos = Math.cos(tick.angleRad);
          const sin = Math.sin(tick.angleRad);
          return (
            <line
              key={tick.index}
              x1={cx + r1 * cos}
              y1={cy + r1 * sin}
              x2={cx + r2 * cos}
              y2={cy + r2 * sin}
              stroke={tick.lit ? accentColor : 'rgb(var(--line))'}
              strokeOpacity={tick.lit ? (tick.isMajor ? 1 : 0.78) : tick.isMajor ? 0.9 : 0.55}
              strokeWidth={tick.isMajor ? 1.8 : 1}
              strokeLinecap="round"
            />
          );
        })}

        {/* Inner base track */}
        <circle
          cx={cx}
          cy={cy}
          r={arcRadius}
          fill="none"
          stroke="rgb(var(--line))"
          strokeOpacity={0.55}
          strokeWidth={Math.max(3, strokeWidth * 0.55)}
        />

        {/* Smooth progress sweep arc */}
        {clamped > 0 && (
          <circle
            cx={cx}
            cy={cy}
            r={arcRadius}
            fill="none"
            stroke={accentColor}
            strokeWidth={Math.max(3.5, strokeWidth * 0.65)}
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            transform={`rotate(-90 ${cx} ${cy})`}
            className="transition-[stroke-dashoffset] duration-300 ease-linear"
          />
        )}

        {/* Precision leading marker dot */}
        <circle
          cx={needleX}
          cy={needleY}
          r={4}
          fill={accentColor}
          stroke={darkSurface ? '#111215' : 'rgb(var(--surface))'}
          strokeWidth={1.8}
        />
      </svg>

      {/* Center Odometer Digits & Metadata */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
        {subjectCode && (
          <span className="mb-1.5 rounded border border-line bg-elevated/80 px-2 py-0.5 font-mono text-[11px] font-medium tracking-wide text-muted">
            {subjectCode}
          </span>
        )}
        <RollingDigits
          value={timeText}
          reducedMotion={reducedMotion}
          className={cn(
            'text-3xl font-semibold tracking-tight sm:text-4xl',
            darkSurface ? 'text-[#eceae4]' : 'text-ink',
            alerting && 'text-warn animate-bounce',
          )}
        />
        <p className="mt-1 text-xs font-medium text-muted">
          {alerting ? 'Session complete!' : phaseLabel}
        </p>
        {sessionNote && (
          <p className="mt-0.5 max-w-[132px] truncate text-[11px] text-faint">{sessionNote}</p>
        )}
      </div>
    </div>
  );
}
