import type { SnakeSpinePoint } from './timerMath';

export type FruitKind = 'apple' | 'citrus' | 'berry' | 'pear';
export type InsectKind = 'beetle' | 'firefly';
export type TrackItemCategory = 'fruit' | 'insect';
export type TrackItemKind = FruitKind | InsectKind;

export const FRUIT_KINDS: readonly FruitKind[] = ['apple', 'citrus', 'berry', 'pear'];
export const INSECT_KINDS: readonly InsectKind[] = ['beetle', 'firefly'];

export const FRUIT_GROWTH_FRACTION = 0.055;
export const INSECT_SHRINK_FRACTION = 0.052;
export const MIN_SPAN_FRACTION = 0.12;
export const MAX_SPAN_FRACTION = 0.96;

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

export const INSECT_PALETTE: Record<
  InsectKind,
  { body: string; accent: string; wing: string; glow: string }
> = {
  beetle: {
    body: '#3b2c25',
    accent: '#d97736',
    wing: '#7a4d32',
    glow: '#f0944d',
  },
  firefly: {
    body: '#2a2d36',
    accent: '#b8e356',
    wing: '#d8e4f2',
    glow: '#c8f55b',
  },
};

export interface TrackItem {
  id: number;
  angle: number;
  category: TrackItemCategory;
  kind: TrackItemKind;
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
  targetSpanFraction: number;
  bodySpan: number;
  fruitsEaten: number;
  insectsEaten: number;
  items: TrackItem[];
  bulges: SwallowBulge[];
  sparks: EatSpark[];
  biteGlow: number;
  shrinkPulse: number;
  nextItemId: number;
  slitherPhase: number;
}

const TAU = Math.PI * 2;

export function normalizeAngle(rad: number): number {
  return ((rad % TAU) + TAU) % TAU;
}

export function forwardArcDistance(from: number, to: number): number {
  return normalizeAngle(to - from);
}

/**
 * Target equilibrium size along the session timeline:
 * starts at ~18% of the ring and converges cleanly to 96% (full circle) at progress=1.
 */
export function idealSnakeSpanFraction(progress: number): number {
  const clamped = Math.min(1, Math.max(0, progress));
  return 0.18 + clamped * (MAX_SPAN_FRACTION - 0.18);
}

/**
 * Decides whether the next item spawned on the circular track should be a
 * fruit (grows snake) or an insect (shrinks snake) to maintain homeostatic balance.
 */
export function chooseNextItemCategory(params: {
  targetSpanFraction: number;
  queuedItems: readonly TrackItem[];
  progress: number;
  rng?: () => number;
}): TrackItemCategory {
  const { targetSpanFraction, queuedItems, progress, rng = Math.random } = params;
  if (progress >= 0.9) return 'fruit';

  let projected = targetSpanFraction;
  for (const item of queuedItems) {
    projected += item.category === 'fruit' ? FRUIT_GROWTH_FRACTION : -INSECT_SHRINK_FRACTION;
  }

  const ideal = idealSnakeSpanFraction(progress);
  const delta = projected - ideal;

  if (delta > 0.032) return 'insect';
  if (delta < -0.032) return 'fruit';
  return rng() < 0.55 ? 'fruit' : 'insect';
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

export function spawnItemInOpenArc(
  world: SnakeWorldState,
  progress = 0,
  rng: () => number = Math.random,
): TrackItem | null {
  const openArc = Math.max(0.24, TAU - world.bodySpan);
  const margin = Math.min(0.42, openArc * 0.2);
  const usable = Math.max(0.08, openArc - margin * 2);

  let chosenAngle = normalizeAngle(world.headAngle + margin + rng() * usable);
  let bestMinSep = -1;
  for (let attempt = 0; attempt < 5; attempt++) {
    const cand = normalizeAngle(world.headAngle + margin + rng() * usable);
    let minSep = TAU;
    for (const item of world.items) {
      const diff = Math.abs(normalizeAngle(cand - item.angle));
      const sep = Math.min(diff, TAU - diff);
      if (sep < minSep) minSep = sep;
    }
    if (minSep > bestMinSep) {
      bestMinSep = minSep;
      chosenAngle = cand;
    }
  }

  const category = chooseNextItemCategory({
    targetSpanFraction: world.targetSpanFraction,
    queuedItems: world.items,
    progress,
    rng,
  });

  const kind: TrackItemKind =
    category === 'fruit'
      ? FRUIT_KINDS[Math.floor(rng() * FRUIT_KINDS.length) % FRUIT_KINDS.length]
      : INSECT_KINDS[Math.floor(rng() * INSECT_KINDS.length) % INSECT_KINDS.length];

  const item: TrackItem = {
    id: world.nextItemId++,
    angle: chosenAngle,
    category,
    kind,
    spawnProgress: 0,
    bobPhase: rng() * TAU,
  };
  world.items.push(item);
  return item;
}

export function createSnakeWorld(
  initialProgress = 0,
  rng: () => number = Math.random,
): SnakeWorldState {
  const startFrac = idealSnakeSpanFraction(initialProgress);
  const world: SnakeWorldState = {
    headAngle: -Math.PI / 2,
    targetSpanFraction: startFrac,
    bodySpan: startFrac * TAU,
    fruitsEaten: 0,
    insectsEaten: 0,
    items: [],
    bulges: [],
    sparks: createSparkPool(24),
    biteGlow: 0,
    shrinkPulse: 0,
    nextItemId: 1,
    slitherPhase: 0,
  };
  spawnItemInOpenArc(world, initialProgress, rng);
  spawnItemInOpenArc(world, initialProgress, rng);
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
}): { ateCategory: TrackItemCategory | null; approachingItem: TrackItemCategory | null } {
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

  // Decay pulses
  if (world.biteGlow > 0) {
    world.biteGlow = Math.max(0, world.biteGlow - dt * 2.8);
  }
  if (world.shrinkPulse > 0) {
    world.shrinkPulse = Math.max(0, world.shrinkPulse - dt * 2.6);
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

  // Near final stretch, clear remaining insects so the snake finishes cleanly on a full circle
  if (clampedProgress >= 0.94) {
    for (let i = world.items.length - 1; i >= 0; i--) {
      if (world.items[i].category === 'insect') {
        world.items.splice(i, 1);
      }
    }
  }

  // Update items & check eating collisions
  let ateCategory: TrackItemCategory | null = null;
  let approachingItem: TrackItemCategory | null = null;

  for (let i = world.items.length - 1; i >= 0; i--) {
    const item = world.items[i];
    item.spawnProgress = Math.min(1, item.spawnProgress + dt * 3.5);
    item.bobPhase += dt * (item.category === 'insect' ? 4.4 : 2.6);

    if (running) {
      const distBefore = forwardArcDistance(prevHead, item.angle);
      const distAfter = forwardArcDistance(world.headAngle, item.angle);
      const passedDuringStep = distBefore <= stepArc + 0.095;

      if (passedDuringStep || distAfter < 0.085) {
        ateCategory = item.category;

        if (item.category === 'fruit') {
          world.fruitsEaten += 1;
          world.biteGlow = 1;
          world.bulges.push({ tFromHead: 0, strength: 1 });
          world.targetSpanFraction = Math.min(
            MAX_SPAN_FRACTION,
            world.targetSpanFraction + FRUIT_GROWTH_FRACTION,
          );
        } else {
          world.insectsEaten += 1;
          world.shrinkPulse = 1;
          world.targetSpanFraction = Math.max(
            MIN_SPAN_FRACTION,
            world.targetSpanFraction - INSECT_SHRINK_FRACTION,
          );
        }

        // Emit tinted particle sparks at collision point
        const fx = cx + radius * Math.cos(item.angle);
        const fy = cy + radius * Math.sin(item.angle);
        const primary =
          item.category === 'fruit'
            ? FRUIT_PALETTE[item.kind as FruitKind].fill
            : INSECT_PALETTE[item.kind as InsectKind].accent;
        const secondary =
          item.category === 'fruit'
            ? FRUIT_PALETTE[item.kind as FruitKind].highlight
            : INSECT_PALETTE[item.kind as InsectKind].glow;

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
          sp.radius = 1.15 + rng() * 1.35;
          sp.color = spawned % 2 === 0 ? primary : secondary;
          sp.life = 0;
          sp.maxLife = 0.42 + rng() * 0.24;
          spawned++;
        }

        world.items.splice(i, 1);
      } else if (distAfter < 0.42) {
        approachingItem = item.category;
      }
    }
  }

  // Final-stretch convergence guarantee: at completion the snake always fills the full circle cleanly
  if (clampedProgress >= 0.90) {
    const ideal = idealSnakeSpanFraction(clampedProgress);
    if (world.targetSpanFraction < ideal) {
      world.targetSpanFraction += (ideal - world.targetSpanFraction) * Math.min(1, dt * 4.5);
    }
  }

  // Smoothly animate visible bodySpan toward current dynamic targetSpanFraction
  const desiredSpan = world.targetSpanFraction * TAU;
  world.bodySpan += (desiredSpan - world.bodySpan) * Math.min(1, dt * 4.2);

  // Maintain 2 items in open track ahead until final circle completion
  if (clampedProgress < 0.96) {
    while (world.items.length < 2) {
      spawnItemInOpenArc(world, clampedProgress, rng);
    }
  }

  return { ateCategory, approachingItem };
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
    segmentCount = 96,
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
