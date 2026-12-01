export interface HourglassGeometry {
  size: number;
  cx: number;
  cy: number;
  topY: number;
  bottomY: number;
  bulbHalfW: number;
  neckHalfW: number;
  upperH: number;
  lowerH: number;
}

export interface ConeProfile {
  peakY: number;
  edgeY: number;
  pileHeight: number;
  wallHalfWAtEdge: number;
}

export interface SandGrainParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  tone: number; // -1..1 brightness variance
  kind: 'falling' | 'sliding';
  life: number;
  maxLife: number;
  active: boolean;
}

export interface StaticSandGrain {
  /** Normalized horizontal offset in [-1, 1] */
  u: number;
  /** Normalized depth inside chamber in [0, 1] */
  v: number;
  r: number;
  tone: number;
  phase: number;
}

export function computeHourglassGeometry(size: number): HourglassGeometry {
  const cx = size / 2;
  const cy = size / 2;
  const padY = size * 0.125;
  const topY = padY;
  const bottomY = size - padY;
  const bulbHalfW = size * 0.255;
  const neckHalfW = Math.max(3.2, size * 0.017);
  return {
    size,
    cx,
    cy,
    topY,
    bottomY,
    bulbHalfW,
    neckHalfW,
    upperH: Math.max(1, cy - topY - 4),
    lowerH: Math.max(1, bottomY - cy - 4),
  };
}

/**
 * Exact radial width of the borosilicate glass cavity at vertical position `y`.
 * Symmetric above and below `cy`, smoothly pinching to `neckHalfW` at `cy`.
 */
export function bulbHalfWidthAtY(geom: HourglassGeometry, y: number): number {
  const distFromCap =
    y <= geom.cy
      ? Math.min(1, Math.max(0, (y - geom.topY) / Math.max(1, geom.cy - geom.topY)))
      : Math.min(1, Math.max(0, (geom.bottomY - y) / Math.max(1, geom.bottomY - geom.cy)));

  // Hermite smoothstep blend gives rounded shoulders and vertical neck tangent
  const pinch = distFromCap * distFromCap * (3 - 2 * distFromCap);
  return geom.bulbHalfW - (geom.bulbHalfW - geom.neckHalfW) * pinch;
}

export function computeConeProfile(geom: HourglassGeometry, bottomFill: number): ConeProfile {
  const clamped = Math.min(1, Math.max(0, bottomFill));
  const pileHeight = clamped <= 0.002 ? 0 : geom.lowerH * Math.pow(clamped, 0.72);
  const peakY = geom.bottomY - pileHeight;
  const edgeY = geom.bottomY - pileHeight * 0.52;
  const wallHalfWAtEdge = Math.max(geom.neckHalfW, bulbHalfWidthAtY(geom, edgeY));
  return {
    peakY,
    edgeY,
    pileHeight,
    wallHalfWAtEdge,
  };
}

export function pileSurfaceYAtX(
  geom: HourglassGeometry,
  profile: ConeProfile,
  x: number,
): number {
  if (profile.pileHeight <= 0) return geom.bottomY - 1;
  const dx = Math.abs(x - geom.cx);
  const frac = Math.min(1, dx / Math.max(1, profile.wallHalfWAtEdge));
  // Slight bell curve slope (~33 deg angle of repose)
  return profile.peakY + (profile.edgeY - profile.peakY) * Math.pow(frac, 0.9);
}

export function createParticlePool(count = 96): SandGrainParticle[] {
  return Array.from({ length: count }, () => ({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    radius: 1,
    tone: 0,
    kind: 'falling',
    life: 0,
    maxLife: 1,
    active: false,
  }));
}

export function stepSandParticles(params: {
  pool: SandGrainParticle[];
  dt: number;
  geom: HourglassGeometry;
  profile: ConeProfile;
  running: boolean;
  hasTopSand: boolean;
  gravityTilt?: number;
  spawnAccumulator: { value: number };
  rng?: () => number;
}): boolean {
  const {
    pool,
    dt,
    geom,
    profile,
    running,
    hasTopSand,
    gravityTilt = 0,
    spawnAccumulator,
    rng = Math.random,
  } = params;

  const scale = geom.size / 248;
  const gravity = 490 * scale;
  const windX = Math.sin(gravityTilt) * gravity * 0.85;

  // Spawn continuous grain stream from the neck while running with remaining upper sand
  if (running && hasTopSand && dt > 0) {
    spawnAccumulator.value += dt * 72;
    let toSpawn = Math.floor(spawnAccumulator.value);
    if (toSpawn > 0) {
      spawnAccumulator.value -= toSpawn;
      for (let i = 0; i < pool.length && toSpawn > 0; i++) {
        const p = pool[i];
        if (p.active) continue;
        p.active = true;
        p.kind = 'falling';
        p.x = geom.cx + (rng() - 0.5) * geom.neckHalfW * 0.72;
        p.y = geom.cy + rng() * 2.5 * scale;
        p.vx = (rng() - 0.5) * 10 * scale;
        p.vy = (26 + rng() * 24) * scale;
        p.radius = (0.75 + rng() * 0.85) * scale;
        p.tone = rng() * 2 - 1;
        p.life = 0;
        p.maxLife = 2.4;
        toSpawn--;
      }
    }
  } else if (!running || !hasTopSand) {
    spawnAccumulator.value = 0;
  }

  let anyActive = false;

  for (let i = 0; i < pool.length; i++) {
    const p = pool[i];
    if (!p.active) continue;

    p.life += dt;
    if (p.life >= p.maxLife) {
      p.active = false;
      continue;
    }

    if (p.kind === 'falling') {
      p.vx += windX * dt;
      p.vy += gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      // Clamp loosely inside glass cavity
      const wallW = bulbHalfWidthAtY(geom, Math.min(geom.bottomY, Math.max(geom.cy, p.y)));
      if (Math.abs(p.x - geom.cx) > wallW - p.radius) {
        p.x = geom.cx + Math.sign(p.x - geom.cx) * (wallW - p.radius);
        p.vx *= -0.35;
      }

      const surfaceY = pileSurfaceYAtX(geom, profile, p.x);
      if (p.y >= surfaceY) {
        // Impact splash & transition to slope slide along cone angle
        p.y = surfaceY - p.radius * 0.5;
        p.kind = 'sliding';
        const dir =
          Math.abs(p.x - geom.cx) > 0.6
            ? Math.sign(p.x - geom.cx)
            : rng() < 0.5
              ? -1
              : 1;
        p.vx = dir * (24 + rng() * 44) * scale;
        p.vy = -(12 + rng() * 22) * scale;
        p.life = 0;
        p.maxLife = 0.42 + rng() * 0.25;
      }
    } else {
      // Granular avalanche sliding down the cone slope
      const slopeDir = p.x >= geom.cx ? 1 : -1;
      p.vx += (slopeDir * 48 * scale + windX * 0.25) * dt;
      p.vy += gravity * 0.55 * dt;
      p.vx *= Math.max(0, 1 - 2.6 * dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      const surfaceY = pileSurfaceYAtX(geom, profile, p.x);
      if (p.y > surfaceY) {
        p.y = surfaceY;
        p.vy *= -0.25;
      }

      const wallW = bulbHalfWidthAtY(geom, Math.min(geom.bottomY - 1, Math.max(geom.cy, p.y)));
      if (Math.abs(p.x - geom.cx) >= wallW - p.radius * 1.4 || p.y >= geom.bottomY - 1.5) {
        p.active = false;
        continue;
      }
    }

    if (p.active) anyActive = true;
  }

  return anyActive;
}

/** Deterministic PRNG for textured mineral sand speckle & streamlines. */
export function generateStaticGrains(count: number, seed = 4219): StaticSandGrain[] {
  let state = seed >>> 0;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return Array.from({ length: count }, () => ({
    u: rand() * 2 - 1,
    v: rand(),
    r: 0.55 + rand() * 0.9,
    tone: rand() * 2 - 1,
    phase: rand(),
  }));
}
