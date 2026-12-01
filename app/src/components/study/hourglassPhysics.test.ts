import { describe, expect, it } from 'vitest';
import {
  bulbHalfWidthAtY,
  computeConeProfile,
  computeHourglassGeometry,
  createParticlePool,
  generateStaticGrains,
  pileSurfaceYAtX,
  stepSandParticles,
} from './hourglassPhysics';

describe('hourglassPhysics', () => {
  it('models a symmetric curved vessel narrowing smoothly to the waist neck', () => {
    const geom = computeHourglassGeometry(248);
    const wTop = bulbHalfWidthAtY(geom, geom.topY);
    const wMidUpper = bulbHalfWidthAtY(geom, (geom.topY + geom.cy) / 2);
    const wNeck = bulbHalfWidthAtY(geom, geom.cy);
    const wBottom = bulbHalfWidthAtY(geom, geom.bottomY);

    expect(wTop).toBeCloseTo(geom.bulbHalfW, 4);
    expect(wBottom).toBeCloseTo(geom.bulbHalfW, 4);
    expect(wNeck).toBeCloseTo(geom.neckHalfW, 4);
    expect(wMidUpper).toBeLessThan(wTop);
    expect(wMidUpper).toBeGreaterThan(wNeck);
  });

  it('builds a rising conical pile where center apex sits higher than edges', () => {
    const geom = computeHourglassGeometry(248);
    const low = computeConeProfile(geom, 0.25);
    const high = computeConeProfile(geom, 0.75);

    expect(high.pileHeight).toBeGreaterThan(low.pileHeight);
    expect(high.peakY).toBeLessThan(low.peakY);

    const yCenter = pileSurfaceYAtX(geom, high, geom.cx);
    const yEdge = pileSurfaceYAtX(geom, high, geom.cx + high.wallHalfWAtEdge * 0.85);
    expect(yCenter).toBeLessThan(yEdge);
  });

  it('accelerates falling grains under gravity and slides/settles cleanly when paused', () => {
    const geom = computeHourglassGeometry(248);
    const profile = computeConeProfile(geom, 0.35);
    const pool = createParticlePool(48);
    const acc = { value: 0 };

    // Deterministic pseudo-random sequence
    let i = 0;
    const rng = () => ((i++ * 0.37) % 1);

    // Run ~0.4s in small simulation steps
    for (let s = 0; s < 24; s++) {
      stepSandParticles({
        pool,
        dt: 1 / 60,
        geom,
        profile,
        running: true,
        hasTopSand: true,
        spawnAccumulator: acc,
        rng,
      });
    }

    const active = pool.filter((p) => p.active);
    expect(active.length).toBeGreaterThan(5);
    expect(active.every((p) => p.y <= geom.bottomY)).toBe(true);
    expect(active.some((p) => p.kind === 'sliding')).toBe(true);

    // Pause simulation -> active grains must finish settling naturally to 0 active particles
    let stillActive = true;
    for (let s = 0; s < 150; s++) {
      stillActive = stepSandParticles({
        pool,
        dt: 1 / 30,
        geom,
        profile,
        running: false,
        hasTopSand: true,
        spawnAccumulator: acc,
        rng,
      });
      if (!stillActive) break;
    }
    expect(stillActive).toBe(false);
  });

  it('generates deterministic mineral sand speckle coordinates', () => {
    const a = generateStaticGrains(40, 123);
    const b = generateStaticGrains(40, 123);
    expect(a).toEqual(b);
    expect(a).toHaveLength(40);
  });
});
