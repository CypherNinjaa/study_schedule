import { describe, expect, it } from 'vitest';
import {
  computeLivingSnakeSpine,
  createSnakeWorld,
  forwardArcDistance,
  stepSnakeWorld,
} from './snakePhysics';

describe('snakePhysics', () => {
  it('spawns 2 fruits safely in the open arc ahead of the snake head', () => {
    const world = createSnakeWorld(0, () => 0.4);
    expect(world.fruits).toHaveLength(2);
    for (const fruit of world.fruits) {
      const dist = forwardArcDistance(world.headAngle, fruit.angle);
      expect(dist).toBeGreaterThan(0.15);
      expect(dist).toBeLessThan(Math.PI * 2 - world.bodySpan + 0.05);
    }
  });

  it('continuously walks while running, eats fruits, emits sparks/bulges, and grows bodySpan', () => {
    const world = createSnakeWorld(0.1, () => 0.35);
    const startHead = world.headAngle;
    const startSpan = world.bodySpan;

    // Place a fruit just ahead of headAngle so the walking snake reaches it smoothly
    world.fruits[0].angle = startHead + 0.1;

    let ate = false;
    for (let i = 0; i < 15; i++) {
      const res = stepSnakeWorld({
        world,
        dt: 1 / 30,
        progress: 0.1,
        running: true,
        cx: 124,
        cy: 124,
        radius: 90,
        rng: () => 0.5,
      });
      if (res.ateFruit) ate = true;
    }

    expect(ate).toBe(true);
    expect(world.headAngle).toBeGreaterThan(startHead + 0.15);
    expect(world.fruitsEaten).toBeGreaterThanOrEqual(1);
    expect(world.fruits).toHaveLength(2);
    expect(world.bodySpan).toBeGreaterThan(startSpan);
    expect(world.bulges.length).toBeGreaterThan(0);
    expect(world.sparks.some((s) => s.active)).toBe(true);

    // Paused: headAngle remains stationary
    const pausedHead = world.headAngle;
    stepSnakeWorld({
      world,
      dt: 0.1,
      progress: 0.1,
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

    // Index corresponding to t = 0.8 (tFromHead = 0.2)
    const idx = Math.round((withBulge.points.length - 1) * 0.8);
    expect(withBulge.points[idx].halfWidth).toBeGreaterThan(base.points[idx].halfWidth * 1.25);
  });
});
