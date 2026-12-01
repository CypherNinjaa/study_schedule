import type { SnakeSpinePoint } from './timerMath';

export type FruitKind = 'apple' | 'citrus' | 'berry' | 'pear';

export const FRUIT_KINDS: readonly FruitKind[] = ['apple', 'citrus', 'berry', 'pear'];

export const FRUIT_PALETTE: Record<
  FruitKind,
  { fill: string; highlight: string; shade: string; leaf: string }
> = {
  apple: {
    fill: '#e05353',
    highlight: '#ff9696',
    shade: '#8f2424',
    leaf: '#53b868',
  },
  citrus: {
    fill: '#f0a23b',
    highlight: '#ffd584',
    shade: '#a35d12',
    leaf: '#5ab868',
  },
  berry: {
    fill: '#9c7cf4',
    highlight: '#d0c0ff',
    shade: '#5639ad',
    leaf: '#4ca674',
  },
  pear: {
    fill: '#48b878',
    highlight: '#9ee8b8',
    shade: '#216e43',
    leaf: '#3b8c52',
  },
};

export interface TrackFruit {
  id: number;
  angle: number;
  kind: FruitKind;
  spawnProgress: number;
  bobPhase: number;
}

export interface SwallowBulge {
  /** Normalized distance behind the head (0 = at neck, 1 = tail tip) */
  tFromHead: number;
  strength: number;
}

export interface EatSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  life: number;
  maxLife: number;
  active: boolean;
}

export interface SnakeWorldState {
  headAngle: number;
  bodySpan: number;
  fruitsEaten: number;
  fruits: TrackFruit[];
  bulges: SwallowBulge[];
  sparks: EatSpark[];
  biteGlow: number;
  nextFruitId: number;
  slitherPhase: number;
}

const TAU = Math.PI * 2;

export function normalizeAngle(rad: number): number {
  return ((rad % TAU) + TAU) % TAU;
}

export function forwardArcDistance(from: number, to: number): number {
  return normalizeAngle(to - from);
}

function createSparkPool(count = 24): EatSpark[] {
  return Array.from({ length: count }, () => ({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    radius: 1.5,
    color: '#e05353',
    life: 0,
    maxLife: 0.5,
    active: false,
  }));
}

export function spawnFruitInOpenArc(
  world: SnakeWorldState,
  rng: () => number = Math.random,
): TrackFruit | null {
  const openArc = Math.max(0.25, TAU - world.bodySpan);
  const margin = Math.min(0.42, openArc * 0.2);
  const usable = Math.max(0.08, openArc - margin * 2);

  let chosenAngle = normalizeAngle(world.headAngle + margin + rng() * usable);
  // Pick the best of 5 candidates that avoids sitting too close to an existing fruit
  let bestMinSep = -1;
  for (let attempt = 0; attempt < 5; attempt++) {
    const cand = normalizeAngle(world.headAngle + margin + rng() * usable);
    let minSep = TAU;
    for (const f of world.fruits) {
      const diff = Math.abs(normalizeAngle(cand - f.angle));
      const sep = Math.min(diff, TAU - diff);
      if (sep < minSep) minSep = sep;
    }
    if (minSep > bestMinSep) {
      bestMinSep = minSep;
      chosenAngle = cand;
    }
  }

  const kind = FRUIT_KINDS[Math.floor(rng() * FRUIT_KINDS.length) % FRUIT_KINDS.length];
  const fruit: TrackFruit = {
    id: world.nextFruitId++,
    angle: chosenAngle,
    kind,
    spawnProgress: 0,
    bobPhase: rng() * TAU,
  };
  world.fruits.push(fruit);
  return fruit;
}

export function createSnakeWorld(
  initialProgress = 0,
  rng: () => number = Math.random,
): SnakeWorldState {
  const clamped = Math.min(1, Math.max(0, initialProgress));
  const world: SnakeWorldState = {
    headAngle: -Math.PI / 2,
    bodySpan: (0.18 + clamped * 0.34) * TAU,
    fruitsEaten: 0,
    fruits: [],
    bulges: [],
    sparks: createSparkPool(24),
    biteGlow: 0,
    nextFruitId: 1,
    slitherPhase: 0,
  };
  spawnFruitInOpenArc(world, rng);
  spawnFruitInOpenArc(world, rng);
  return world;
}

export function stepSnakeWorld(params: {
  world: SnakeWorldState;
  dt: number;
  progress: number;
  running: boolean;
  cx: number;
  cy: number;
  radius: number;
  rng?: () => number;
}): { ateFruit: boolean; approachingFruit: boolean } {
  const { world, dt, progress, running, cx, cy, radius, rng = Math.random } = params;
  const clampedProgress = Math.min(1, Math.max(0, progress));

  const prevHead = world.headAngle;
  const angularSpeed = running ? 0.36 : 0;
  if (running) {
    world.headAngle += angularSpeed * dt;
    world.slitherPhase += 3.1 * dt;
  } else {
    world.slitherPhase += 0.45 * dt;
  }

  const stepArc = Math.max(0, world.headAngle - prevHead);

  // Target body span grows visibly with eaten fruits + session progress
  const fruitGrowth = Math.min(0.42, world.fruitsEaten * 0.038);
  const targetSpan = Math.min(0.84, 0.18 + fruitGrowth + clampedProgress * 0.34) * TAU;
  world.bodySpan += (targetSpan - world.bodySpan) * Math.min(1, dt * 3.2);

  // Decay bite glow
  if (world.biteGlow > 0) {
    world.biteGlow = Math.max(0, world.biteGlow - dt * 2.8);
  }

  // Advance swallow bulges down the snake body
  for (let i = world.bulges.length - 1; i >= 0; i--) {
    const b = world.bulges[i];
    b.tFromHead += dt * 0.28;
    b.strength = Math.max(0, 1 - b.tFromHead / 0.72);
    if (b.tFromHead >= 0.72 || b.strength <= 0.01) {
      world.bulges.splice(i, 1);
    }
  }

  // Animate sparks
  for (let i = 0; i < world.sparks.length; i++) {
    const sp = world.sparks[i];
    if (!sp.active) continue;
    sp.life += dt;
    if (sp.life >= sp.maxLife) {
      sp.active = false;
      continue;
    }
    sp.x += sp.vx * dt;
    sp.y += sp.vy * dt;
    sp.vx *= Math.max(0, 1 - 3.5 * dt);
    sp.vy *= Math.max(0, 1 - 3.5 * dt);
  }

  // Update fruits & check eating collision
  let ateFruit = false;
  let approachingFruit = false;

  for (let i = world.fruits.length - 1; i >= 0; i--) {
    const fruit = world.fruits[i];
    fruit.spawnProgress = Math.min(1, fruit.spawnProgress + dt * 3.5);
    fruit.bobPhase += dt * 2.6;

    if (running) {
      const distBefore = forwardArcDistance(prevHead, fruit.angle);
      const distAfter = forwardArcDistance(world.headAngle, fruit.angle);
      const passedDuringStep = distBefore <= stepArc + 0.095;

      if (passedDuringStep || distAfter < 0.085) {
        ateFruit = true;
        world.fruitsEaten += 1;
        world.biteGlow = 1;
        world.bulges.push({ tFromHead: 0, strength: 1 });

        // Emit fruit juice/seed spark droplets at bite location
        const fx = cx + radius * Math.cos(fruit.angle);
        const fy = cy + radius * Math.sin(fruit.angle);
        const palette = FRUIT_PALETTE[fruit.kind];
        let spawned = 0;
        for (let k = 0; k < world.sparks.length && spawned < 7; k++) {
          const sp = world.sparks[k];
          if (sp.active) continue;
          const a = (spawned / 7) * TAU + (rng() - 0.5) * 0.5;
          const spd = 28 + rng() * 44;
          sp.active = true;
          sp.x = fx;
          sp.y = fy;
          sp.vx = Math.cos(a) * spd;
          sp.vy = Math.sin(a) * spd;
          sp.radius = 1.2 + rng() * 1.4;
          sp.color = spawned % 2 === 0 ? palette.fill : palette.highlight;
          sp.life = 0;
          sp.maxLife = 0.42 + rng() * 0.24;
          spawned++;
        }

        world.fruits.splice(i, 1);
      } else if (distAfter < 0.42) {
        approachingFruit = true;
      }
    }
  }

  // Keep 2 botanical fruits available on the circular path
  while (world.fruits.length < 2) {
    spawnFruitInOpenArc(world, rng);
  }

  return { ateFruit, approachingFruit };
}

export function computeLivingSnakeSpine(params: {
  cx: number;
  cy: number;
  radius: number;
  headAngle: number;
  bodySpan: number;
  slitherPhase: number;
  bulges: readonly SwallowBulge[];
  segmentCount?: number;
  waveAmplitude?: number;
  waveCycles?: number;
  maxHalfWidth?: number;
}): { points: SnakeSpinePoint[]; headAngle: number; tailAngle: number } {
  const {
    cx,
    cy,
    radius,
    headAngle,
    bodySpan,
    slitherPhase,
    bulges,
    segmentCount = 92,
    waveAmplitude = 7.2,
    waveCycles = 12,
    maxHalfWidth = 5.5,
  } = params;

  const tailAngle = headAngle - bodySpan;
  const raw: Array<{ x: number; y: number; t: number; halfWidth: number }> = [];

  for (let i = 0; i <= segmentCount; i++) {
    const t = i / segmentCount; // 0 = tail tip, 1 = head center
    const theta = tailAngle + t * bodySpan;
    const env = Math.sin(Math.pow(t, 0.72) * Math.PI);
    const dr = waveAmplitude * env * Math.sin(waveCycles * theta - slitherPhase);
    const r = radius + dr;

    let thicknessRatio: number;
    if (t < 0.22) {
      thicknessRatio = 0.14 + (t / 0.22) * 0.68;
    } else if (t < 0.85) {
      thicknessRatio = 0.82 + Math.sin(((t - 0.22) / 0.63) * Math.PI) * 0.2;
    } else {
      thicknessRatio = 0.82 - ((t - 0.85) / 0.15) * 0.1;
    }

    // Add peristaltic swallow bulge thickness near recently eaten fruits
    const distFromHead = 1 - t;
    let bulgeBoost = 1;
    for (let b = 0; b < bulges.length; b++) {
      const bulge = bulges[b];
      const diff = distFromHead - bulge.tFromHead;
      bulgeBoost += 0.44 * bulge.strength * Math.exp(-(diff * diff) / 0.0042);
    }

    raw.push({
      x: cx + r * Math.cos(theta),
      y: cy + r * Math.sin(theta),
      t,
      halfWidth: Math.max(0.7, maxHalfWidth * thicknessRatio * bulgeBoost),
    });
  }

  const points: SnakeSpinePoint[] = raw.map((pt, idx) => {
    const prev = raw[Math.max(0, idx - 1)];
    const next = raw[Math.min(raw.length - 1, idx + 1)];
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

  const headTangent =
    points.length > 0 ? points[points.length - 1].tangentAngle : headAngle + Math.PI / 2;

  return {
    points,
    headAngle: headTangent,
    tailAngle,
  };
}
