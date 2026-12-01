import { describe, expect, it } from 'vitest';
import {
  chooseNextItemCategory,
  computeLivingSnakeSpine,
  createSnakeWorld,
  forwardArcDistance,
  idealSnakeSpanFraction,
  MAX_SPAN_FRACTION,
  stepSnakeWorld,
} from './snakePhysics';

describe('snakePhysics', () => {
  it('spawns 2 items safely in the open arc ahead of the snake head', () => {
    const world = createSnakeWorld(0, () => 0.4);
    expect(world.items).toHaveLength(2);
    for (const item of world.items) {
      const dist = forwardArcDistance(world.headAngle, item.angle);
      expect(dist).toBeGreaterThan(0.15);
      expect(dist).toBeLessThan(Math.PI * 2 - world.bodySpan + 0.05);
    }
  });

  it('spawns insects when size exceeds progress equilibrium and fruits when below or finishing', () => {
    const idealMid = idealSnakeSpanFraction(0.25);

    expect(
      chooseNextItemCategory({
        targetSpanFraction: idealMid + 0.14,
        queuedItems: [],
        progress: 0.25,
      }),
    ).toBe('insect');

    expect(
      chooseNextItemCategory({
        targetSpanFraction: idealMid - 0.1,
        queuedItems: [],
        progress: 0.25,
      }),
    ).toBe('fruit');

    expect(
      chooseNextItemCategory({
        targetSpanFraction: 0.9,
        queuedItems: [],
        progress: 0.92,
      }),
    ).toBe('fruit');
  });

  it('grows on fruit, shrinks on insect, stays regulated mid-session, and completes full circle at progress=1', () => {
    const world = createSnakeWorld(0.2, () => 0.35);

    // Force item 0 to be a fruit right ahead of the head -> eating grows size
    world.items[0] = {
      id: 901,
      angle: world.headAngle + 0.08,
      category: 'fruit',
      kind: 'apple',
      spawnProgress: 1,
      bobPhase: 0,
    };
    const spanBeforeFruit = world.targetSpanFraction;

    let ateFruit = false;
    for (let i = 0; i < 12; i++) {
      const res = stepSnakeWorld({
        world,
        dt: 1 / 30,
        progress: 0.2,
        running: true,
        cx: 124,
        cy: 124,
        radius: 90,
        rng: () => 0.5,
      });
      if (res.ateCategory === 'fruit') ateFruit = true;
    }
    expect(ateFruit).toBe(true);
    expect(world.fruitsEaten).toBe(1);
    expect(world.targetSpanFraction).toBeGreaterThan(spanBeforeFruit);
    expect(world.bulges.length).toBeGreaterThan(0);

    // Force next item ahead to be an insect -> eating shrinks size!
    world.items[0] = {
      id: 902,
      angle: world.headAngle + 0.08,
      category: 'insect',
      kind: 'beetle',
      spawnProgress: 1,
      bobPhase: 0,
    };
    const spanBeforeInsect = world.targetSpanFraction;

    let ateInsect = false;
    for (let i = 0; i < 12; i++) {
      const res = stepSnakeWorld({
        world,
        dt: 1 / 30,
        progress: 0.2,
        running: true,
        cx: 124,
        cy: 124,
        radius: 90,
        rng: () => 0.5,
      });
      if (res.ateCategory === 'insect') ateInsect = true;
    }
    expect(ateInsect).toBe(true);
    expect(world.insectsEaten).toBe(1);
    expect(world.targetSpanFraction).toBeLessThan(spanBeforeInsect);
    expect(world.shrinkPulse).toBeGreaterThan(0);

    // Simulate extended running stuck at fixed progress=0.25 -> size stays bounded, NOT 100%!
    for (let i = 0; i < 400; i++) {
      stepSnakeWorld({
        world,
        dt: 1 / 20,
        progress: 0.25,
        running: true,
        cx: 124,
        cy: 124,
        radius: 90,
        rng: () => (i % 10) / 10,
      });
    }
    expect(world.bodySpan).toBeLessThan(Math.PI * 2 * 0.65);

    // At session completion (progress=1.0), snake smoothly converges to complete circle
    for (let i = 0; i < 120; i++) {
      stepSnakeWorld({
        world,
        dt: 1 / 30,
        progress: 1,
        running: true,
        cx: 124,
        cy: 124,
        radius: 90,
        rng: () => 0.5,
      });
    }
    expect(world.bodySpan).toBeGreaterThanOrEqual(Math.PI * 2 * (MAX_SPAN_FRACTION - 0.03));

    // Paused: headAngle stays stationary
    const pausedHead = world.headAngle;
    stepSnakeWorld({
      world,
      dt: 0.1,
      progress: 0.5,
      running: false,
      cx: 124,
      cy: 124,
      radius: 90,
    });
    expect(world.headAngle).toBe(pausedHead);
  });

  it('adds localized peristaltic swelling around swallow bulges on the spine', () => {
    const base = computeLivingSnakeSpine({
      cx: 124,
      cy: 124,
      radius: 90,
      headAngle: 0,
      bodySpan: Math.PI,
      slitherPhase: 0,
      bulges: [],
    });

    const withBulge = computeLivingSnakeSpine({
      cx: 124,
      cy: 124,
      radius: 90,
      headAngle: 0,
      bodySpan: Math.PI,
      slitherPhase: 0,
      bulges: [{ tFromHead: 0.2, strength: 1 }],
    });

    const idx = Math.round((withBulge.points.length - 1) * 0.8);
    expect(withBulge.points[idx].halfWidth).toBeGreaterThan(base.points[idx].halfWidth * 1.25);
  });
});
