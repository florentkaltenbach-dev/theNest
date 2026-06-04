// hub/static/sim/wave-core.test.js
//
// node --test gate for the phased-array engine. Verifies the standard array
// patterns (broadside/steer/null/sidelobe/HPBW/grating/taper/focus) plus the
// /waves integration invariants. Run: node --test hub/static/sim/wave-core.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import * as W from './wave-core.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../../..');
const LAMBDA = 1;

/** Assert `actual` is within `tol` of `expected`. */
function near(actual, expected, tol, msg) {
  assert.ok(Math.abs(actual - expected) <= tol, `${msg}: got ${actual}, expected ${expected} ±${tol}`);
}

// ── 1. Broadside / steering / coherent peak ────────────

test('broadside main lobe at 0°, uniform N=16 d=λ/2', () => {
  const els = W.linearArray(16, 0.5);
  const p = W.samplePattern(els, LAMBDA);
  near(W.peakAngleDeg(p), 0, 0.5, 'broadside peak');
});

test('steer θ₀=30° puts the peak at 30°', () => {
  const els = W.linearArray(16, 0.5);
  const phases = W.steeringPhases(els, LAMBDA, 30 * W.DEG);
  const p = W.samplePattern(els, LAMBDA, { phases });
  near(W.peakAngleDeg(p), 30, 0.7, 'steered peak');
});

test('|AF| at the steer angle equals N for uniform amplitudes', () => {
  const els = W.linearArray(16, 0.5);
  const phases = W.steeringPhases(els, LAMBDA, 30 * W.DEG);
  const af = W.magnitude(W.arrayFactor(els, LAMBDA, 30 * W.DEG, { phases }));
  near(af, 16, 1e-6, 'coherent peak |AF|');
});

// ── 2. Null / sidelobe / beamwidth ─────────────────────

test('first null at sinθ = λ/(Nd) ≈ 7.18°', () => {
  const els = W.linearArray(16, 0.5);
  const p = W.samplePattern(els, LAMBDA);
  const expected = Math.asin(LAMBDA / (16 * 0.5)) / W.DEG; // 7.1808°
  near(W.firstNullAngleDeg(p), expected, 0.5, 'first null');
});

test('uniform first sidelobe ≈ −13.2 dB', () => {
  const els = W.linearArray(16, 0.5);
  const p = W.samplePattern(els, LAMBDA, { steps: 8001 });
  near(W.firstSidelobeDb(p), -13.2, 0.6, 'first sidelobe');
});

test('HPBW ≈ 50.8°·λ/(Nd) within 15%', () => {
  const els = W.linearArray(16, 0.5);
  const p = W.samplePattern(els, LAMBDA);
  const expected = 50.8 * LAMBDA / (16 * 0.5); // 6.35°
  near(W.hpbwDeg(p), expected, 0.15 * expected, 'HPBW');
});

// ── 3. Grating lobes ───────────────────────────────────

test('d=1.5λ broadside has a full-height grating lobe at ≈ ±41.8°', () => {
  const els = W.linearArray(16, 1.5);
  const p = W.samplePattern(els, LAMBDA);
  const peaks = W.localMaximaDeg(p, 0.95);
  const expected = Math.asin(LAMBDA / 1.5) / W.DEG; // 41.81°
  assert.ok(peaks.some((a) => Math.abs(a - expected) <= 1), `+grating lobe near ${expected}: ${peaks}`);
  assert.ok(peaks.some((a) => Math.abs(a + expected) <= 1), `−grating lobe near ${-expected}: ${peaks}`);
  // analytic helper agrees
  const g = W.gratingLobeAnglesDeg(1.5, LAMBDA);
  assert.ok(g.some((a) => Math.abs(a - expected) <= 1e-6), `analytic grating ${g}`);
});

test('d=λ/2 broadside has no grating lobe (single full-height peak)', () => {
  const els = W.linearArray(16, 0.5);
  const p = W.samplePattern(els, LAMBDA);
  const peaks = W.localMaximaDeg(p, 0.95);
  assert.equal(peaks.length, 1, `only the main lobe: ${peaks}`);
  near(peaks[0], 0, 0.5, 'main lobe');
  assert.equal(W.gratingLobeAnglesDeg(0.5, LAMBDA).length, 0, 'no analytic grating lobes');
});

// ── 4. Cross-domain patterns ───────────────────────────

test('two-source N=2 d=2λ maxima at d·sinθ = mλ', () => {
  const els = W.linearArray(2, 2);
  const p = W.samplePattern(els, LAMBDA, { steps: 8001 });
  const maxima = W.localMaximaDeg(p, 0.99);
  for (const m of [0, 30]) {
    assert.ok(maxima.some((a) => Math.abs(a - m) <= 0.7), `maximum near ${m}°: ${maxima}`);
  }
});

test('wide aperture N=64 d=λ/8 (L=8λ) sinc² first null at λ/L ≈ 7.18°', () => {
  const els = W.linearArray(64, 1 / 8);
  const p = W.samplePattern(els, LAMBDA, { steps: 8001 });
  const expected = Math.asin(LAMBDA / 8) / W.DEG; // 7.18°
  near(W.firstNullAngleDeg(p), expected, 0.7, 'wide-aperture first null');
});

test('hamming and chebyshev tapers lower the first sidelobe below uniform', () => {
  const els = W.linearArray(16, 0.5);
  const uniform = W.firstSidelobeDb(W.samplePattern(els, LAMBDA, { steps: 8001 }));
  const ham = W.taperWeights('hamming', 16);
  const hamDb = W.firstSidelobeDb(W.samplePattern(els, LAMBDA, { amplitudes: ham, steps: 8001 }));
  assert.ok(hamDb < uniform, `hamming ${hamDb} < uniform ${uniform}`);
  const cheb = W.taperWeights('chebyshev', 16, { sidelobe: 30 });
  const chebDb = W.firstSidelobeDb(W.samplePattern(els, LAMBDA, { amplitudes: cheb, steps: 8001 }));
  assert.ok(chebDb < uniform, `chebyshev ${chebDb} < uniform ${uniform}`);
  near(chebDb, -30, 2, 'chebyshev −30 dB target');
});

test('near-field focus → |E|² peaks at the focal point', () => {
  const els = W.linearArray(16, 0.5);
  const focal = { x: 0, z: 10 };
  const phases = W.focusPhases(els, LAMBDA, focal);
  // Coherent sum at the focus equals N (all path phases cancel).
  near(Math.sqrt(W.intensityAt(els, LAMBDA, focal, { phases })), 16, 1e-6, 'focal |E|');
  // Lateral scan at the focal depth peaks on-axis.
  let bestX = NaN, bestI = -1;
  for (let x = -8; x <= 8; x += 0.05) {
    const I = W.intensityAt(els, LAMBDA, { x, z: 10 }, { phases });
    if (I > bestI) { bestI = I; bestX = x; }
  }
  near(bestX, 0, 0.5, 'lateral focus location');
  // Off-axis intensity is far below the focus.
  const off = W.intensityAt(els, LAMBDA, { x: 2, z: 10 }, { phases });
  assert.ok(off < 0.5 * bestI, `off-axis ${off} ≪ focus ${bestI}`);
});

// ── 5. Integration ─────────────────────────────────────

test('/waves registered in HUB.md page table', () => {
  const hub = readFileSync(join(ROOT, 'HUB.md'), 'utf-8');
  const row = hub.split('\n').find((l) => /^\|\s*`\/waves`\s*\|/.test(l));
  assert.ok(row, '/waves row present in HUB.md §2');
  assert.match(row, /`waves\.html`/, 'maps to waves.html');
  assert.match(row, /\|\s*yes\s*\|/, 'auth = yes');
});

test('/waves registered in defaultPageTable() in index.js', () => {
  const idx = readFileSync(join(ROOT, 'hub/src/index.js'), 'utf-8');
  assert.match(idx, /path:\s*'\/waves'.*file:\s*'waves\.html'/, '/waves entry in default page table');
});

test('pageRegistration invariant: every static .html is in the HUB.md page table', () => {
  const hub = readFileSync(join(ROOT, 'HUB.md'), 'utf-8');
  const registered = new Set();
  for (const line of hub.split('\n')) {
    const m = line.match(/^\|\s*`[^`]+`\s*\|\s*`([^`]+\.html)`\s*\|/);
    if (m) registered.add(m[1]);
  }
  const onDisk = readdirSync(join(ROOT, 'hub/static')).filter((f) => f.endsWith('.html'));
  const unregistered = onDisk.filter((f) => !registered.has(f));
  assert.deepEqual(unregistered, [], `unregistered pages: ${unregistered}`);
  assert.ok(registered.has('waves.html'), 'waves.html among registered pages');
});

test('one-engine invariant: same d/λ + steer yields an identical pattern across Light/Sound/Water', () => {
  const patternFor = (medium) => {
    const lambda = W.wavelength(medium.c, medium.f);
    const els = W.linearArray(16, 0.5 * lambda);
    const phases = W.steeringPhases(els, lambda, 20 * W.DEG);
    return W.samplePattern(els, lambda, { phases });
  };
  const light = patternFor(W.MEDIA.light);
  const sound = patternFor(W.MEDIA.sound);
  const water = patternFor(W.MEDIA.water);
  // Normalize to peak and compare shape point-by-point.
  for (let i = 0; i < light.mag.length; i++) {
    const a = light.mag[i] / light.maxMag;
    const b = sound.mag[i] / sound.maxMag;
    const c = water.mag[i] / water.maxMag;
    assert.ok(Math.abs(a - b) < 1e-9 && Math.abs(a - c) < 1e-9,
      `pattern shape diverges at ${light.anglesDeg[i].toFixed(2)}°`);
  }
  // And all three steer to the same place.
  near(W.peakAngleDeg(sound), W.peakAngleDeg(light), 1e-6, 'sound vs light steer');
  near(W.peakAngleDeg(water), W.peakAngleDeg(light), 1e-6, 'water vs light steer');
});
