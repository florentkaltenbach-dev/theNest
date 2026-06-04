// hub/static/sim/wave-core.js
//
// Pure DOM-free phased-array wave engine: field sum, array factor, steering /
// focus phases, window tapers, dB + peak/null/HPBW helpers. No imports, no DOM.
// One scalar-wave interference engine; light/sound/water differ only in c (so
// in λ = c/f). Consumed by waves.html and wave-core.test.js.

export const TWO_PI = Math.PI * 2;
export const DEG = Math.PI / 180;

// ── Medium presets ─────────────────────────────────────
// One engine, three skins. Only the wave speed c (m/s) and a sensible default
// frequency differ; the interference math is identical, so a given d/λ + steer
// produces the same normalized pattern in every medium.
export const MEDIA = {
  light: { id: 'light', label: 'Light', c: 299_792_458, f: 5.0e14, fMin: 4.0e14, fMax: 7.5e14, unit: 'Hz' },
  sound: { id: 'sound', label: 'Sound', c: 343, f: 3430, fMin: 200, fMax: 20000, unit: 'Hz' },
  water: { id: 'water', label: 'Water', c: 1.5, f: 1.5, fMin: 0.2, fMax: 5, unit: 'Hz' },
};

/** @param {number} c speed @param {number} f frequency @returns {number} wavelength */
export function wavelength(c, f) { return c / f; }

/** @param {number} lambda @returns {number} wavenumber k = 2π/λ */
export function wavenumber(lambda) { return TWO_PI / lambda; }

/** @param {number} value @param {number} [ref] @returns {number} 20·log10(value/ref) */
export function toDb(value, ref = 1) { return 20 * Math.log10(value / ref); }

/** @param {{re:number,im:number}} c @returns {number} complex magnitude */
export function magnitude(c) { return Math.hypot(c.re, c.im); }

// ── Geometry ───────────────────────────────────────────

/**
 * Linear array element positions along x, centered on the origin.
 * @param {number} N element count
 * @param {number} d spacing (same length unit as λ)
 * @returns {Array<{x:number,y:number,z:number}>}
 */
export function linearArray(N, d) {
  const els = [];
  const offset = (N - 1) / 2;
  for (let n = 0; n < N; n++) els.push({ x: (n - offset) * d, y: 0, z: 0 });
  return els;
}

/**
 * Planar (rectangular) array in the x-y plane, centered on the origin.
 * @param {number} Nx @param {number} Ny @param {number} dx @param {number} dy
 * @returns {Array<{x:number,y:number,z:number}>}
 */
export function planarArray(Nx, Ny, dx, dy) {
  const els = [];
  const ox = (Nx - 1) / 2, oy = (Ny - 1) / 2;
  for (let j = 0; j < Ny; j++)
    for (let i = 0; i < Nx; i++)
      els.push({ x: (i - ox) * dx, y: (j - oy) * dy, z: 0 });
  return els;
}

// ── Amplitude tapers ───────────────────────────────────

/**
 * Binomial coefficient C(n, k), iterative for numerical stability.
 * @param {number} n @param {number} k @returns {number}
 */
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

/**
 * Real-part of the length-M DFT of a complex sequence (forward, e^{-i...}).
 * @param {Array<{re:number,im:number}>} p @returns {number[]}
 */
function dftReal(p) {
  const M = p.length;
  const out = new Array(M);
  for (let j = 0; j < M; j++) {
    let re = 0;
    for (let k = 0; k < M; k++) {
      const ang = -TWO_PI * j * k / M;
      re += p[k].re * Math.cos(ang) - p[k].im * Math.sin(ang);
    }
    out[j] = re;
  }
  return out;
}

/**
 * Dolph–Chebyshev excitation weights for an equiripple sidelobe level.
 * Port of the scipy.signal.windows.chebwin DFT method. Normalized to peak 1.
 * @param {number} N @param {number} atDb sidelobe level magnitude in dB (e.g. 30)
 * @returns {number[]}
 */
function chebyshevWeights(N, atDb) {
  const M = N;
  const order = M - 1;
  const beta = Math.cosh(Math.acosh(Math.pow(10, Math.abs(atDb) / 20)) / order);
  const p = new Array(M);
  for (let k = 0; k < M; k++) {
    const x = beta * Math.cos(Math.PI * k / M);
    if (x > 1) p[k] = Math.cosh(order * Math.acosh(x));
    else if (x < -1) p[k] = (2 * (M % 2) - 1) * Math.cosh(order * Math.acosh(-x));
    else p[k] = Math.cos(order * Math.acos(x));
  }
  let w;
  if (M % 2 === 1) {
    const fw = dftReal(p.map((v) => ({ re: v, im: 0 })));
    const n = (M + 1) / 2;
    const half = fw.slice(0, n);
    w = half.slice(1).reverse().concat(half);
  } else {
    const pc = p.map((v, i) => ({ re: v * Math.cos(Math.PI * i / M), im: v * Math.sin(Math.PI * i / M) }));
    const fw = dftReal(pc);
    const n = M / 2 + 1;
    const mid = fw.slice(1, n);
    w = mid.slice().reverse().concat(mid);
  }
  const max = Math.max(...w);
  return w.map((v) => v / max);
}

/**
 * Amplitude taper weights, normalized to peak 1.
 * @param {string} type uniform|hamming|hanning|blackman|gaussian|binomial|chebyshev
 * @param {number} N element count
 * @param {{sidelobe?:number, sigma?:number}} [opts] chebyshev target (dB, +ve); gaussian σ (fraction)
 * @returns {number[]}
 */
export function taperWeights(type, N, opts = {}) {
  if (N <= 1) return new Array(Math.max(N, 0)).fill(1);
  const M = N - 1;
  let w;
  switch (type) {
    case 'hamming':
      w = Array.from({ length: N }, (_, n) => 0.54 - 0.46 * Math.cos(TWO_PI * n / M));
      break;
    case 'hanning':
      w = Array.from({ length: N }, (_, n) => 0.5 - 0.5 * Math.cos(TWO_PI * n / M));
      break;
    case 'blackman':
      w = Array.from({ length: N }, (_, n) =>
        0.42 - 0.5 * Math.cos(TWO_PI * n / M) + 0.08 * Math.cos(2 * TWO_PI * n / M));
      break;
    case 'gaussian': {
      const sigma = opts.sigma ?? 0.4;
      const c = M / 2;
      w = Array.from({ length: N }, (_, n) => Math.exp(-0.5 * Math.pow((n - c) / (sigma * c || 1), 2)));
      break;
    }
    case 'binomial':
      w = Array.from({ length: N }, (_, n) => binom(M, n));
      break;
    case 'chebyshev':
      w = chebyshevWeights(N, opts.sidelobe ?? 30);
      break;
    case 'uniform':
    default:
      w = new Array(N).fill(1);
      break;
  }
  const max = Math.max(...w);
  return max > 0 ? w.map((v) => v / max) : w;
}

// ── Phases: steering, focus, quantization ──────────────

/**
 * Progressive phase shifts that steer the main beam to θ₀ (far field).
 * @param {Array<{x:number}>} elements @param {number} lambda @param {number} theta0 radians
 * @returns {number[]}
 */
export function steeringPhases(elements, lambda, theta0) {
  const k = wavenumber(lambda);
  const s0 = Math.sin(theta0);
  return elements.map((e) => -k * e.x * s0);
}

/**
 * Per-element phases that focus the field at a near-field point.
 * @param {Array<{x:number,y?:number,z?:number}>} elements @param {number} lambda
 * @param {{x:number,y?:number,z:number}} focal
 * @returns {number[]}
 */
export function focusPhases(elements, lambda, focal) {
  const k = wavenumber(lambda);
  return elements.map((e) => {
    const dx = focal.x - e.x;
    const dy = (focal.y || 0) - (e.y || 0);
    const dz = (focal.z || 0) - (e.z || 0);
    return -k * Math.sqrt(dx * dx + dy * dy + dz * dz);
  });
}

/**
 * Quantize phases to b bits (2^b discrete levels over 2π). bits<=0 = no change.
 * @param {number[]} phases @param {number} bits @returns {number[]}
 */
export function quantizePhases(phases, bits) {
  if (!bits || bits <= 0) return phases.slice();
  const step = TWO_PI / Math.pow(2, bits);
  return phases.map((p) => Math.round(p / step) * step);
}

// ── Far-field array factor ─────────────────────────────

/**
 * Complex array factor AF(θ) = Σ aₙ·exp(i(k·xₙ·sinθ + φₙ)).
 * @param {Array<{x:number}>} elements @param {number} lambda @param {number} theta radians
 * @param {{amplitudes?:number[], phases?:number[]}} [opts]
 * @returns {{re:number,im:number}}
 */
export function arrayFactor(elements, lambda, theta, opts = {}) {
  const { amplitudes, phases } = opts;
  const k = wavenumber(lambda);
  const s = Math.sin(theta);
  let re = 0, im = 0;
  for (let n = 0; n < elements.length; n++) {
    const a = amplitudes ? amplitudes[n] : 1;
    const ph = k * elements[n].x * s + (phases ? phases[n] : 0);
    re += a * Math.cos(ph);
    im += a * Math.sin(ph);
  }
  return { re, im };
}

/**
 * Sample |AF| over a θ sweep (degrees).
 * @param {Array<{x:number}>} elements @param {number} lambda
 * @param {{amplitudes?:number[], phases?:number[], minDeg?:number, maxDeg?:number, steps?:number}} [opts]
 * @returns {{anglesDeg:number[], mag:number[], maxMag:number}}
 */
export function samplePattern(elements, lambda, opts = {}) {
  const { amplitudes, phases, minDeg = -90, maxDeg = 90, steps = 4001 } = opts;
  const anglesDeg = new Array(steps);
  const mag = new Array(steps);
  let maxMag = 0;
  for (let i = 0; i < steps; i++) {
    const deg = minDeg + (maxDeg - minDeg) * i / (steps - 1);
    const m = magnitude(arrayFactor(elements, lambda, deg * DEG, { amplitudes, phases }));
    anglesDeg[i] = deg;
    mag[i] = m;
    if (m > maxMag) maxMag = m;
  }
  return { anglesDeg, mag, maxMag };
}

// ── Pattern analysis ───────────────────────────────────

/** @param {number[]} anglesDeg @param {number} deg @returns {number} nearest sample index */
function nearestIndex(anglesDeg, deg) {
  const step = anglesDeg[1] - anglesDeg[0];
  let idx = Math.round((deg - anglesDeg[0]) / step);
  if (idx < 0) idx = 0;
  if (idx >= anglesDeg.length) idx = anglesDeg.length - 1;
  return idx;
}

/** Parabolic-refined angle of the sample at index i. */
function refineDeg(pattern, i) {
  const { anglesDeg, mag } = pattern;
  if (i <= 0 || i >= mag.length - 1) return anglesDeg[i];
  const denom = mag[i - 1] - 2 * mag[i] + mag[i + 1];
  if (denom === 0) return anglesDeg[i];
  const delta = 0.5 * (mag[i - 1] - mag[i + 1]) / denom;
  return anglesDeg[i] + delta * (anglesDeg[1] - anglesDeg[0]);
}

/**
 * Angle (deg) of the global peak, parabolically refined.
 * @param {{anglesDeg:number[],mag:number[]}} pattern @returns {number}
 */
export function peakAngleDeg(pattern) {
  let bi = 0;
  for (let i = 1; i < pattern.mag.length; i++) if (pattern.mag[i] > pattern.mag[bi]) bi = i;
  return refineDeg(pattern, bi);
}

/**
 * First null adjacent to the main beam on the given side.
 * @param {{anglesDeg:number[],mag:number[]}} pattern
 * @param {number} [fromDeg] start angle (default main peak) @param {number} [dir] +1/-1
 * @returns {number} null angle (deg)
 */
export function firstNullAngleDeg(pattern, fromDeg, dir = 1) {
  const { anglesDeg, mag } = pattern;
  const start = fromDeg === undefined ? peakAngleDeg(pattern) : fromDeg;
  let i = nearestIndex(anglesDeg, start);
  while (i + dir > 0 && i + dir < mag.length - 1 && mag[i + dir] <= mag[i]) i += dir;
  return anglesDeg[i];
}

/**
 * Level of the first sidelobe relative to the main beam, in dB.
 * @param {{anglesDeg:number[],mag:number[],maxMag:number}} pattern @param {number} [dir]
 * @returns {number}
 */
export function firstSidelobeDb(pattern, dir = 1) {
  const { anglesDeg, mag, maxMag } = pattern;
  let i = nearestIndex(anglesDeg, peakAngleDeg(pattern));
  while (i + dir > 0 && i + dir < mag.length - 1 && mag[i + dir] <= mag[i]) i += dir; // to first null
  while (i + dir > 0 && i + dir < mag.length - 1 && mag[i + dir] >= mag[i]) i += dir; // to sidelobe peak
  return toDb(mag[i], maxMag);
}

/**
 * Half-power (−3 dB) beamwidth of the main lobe, in degrees.
 * @param {{anglesDeg:number[],mag:number[],maxMag:number}} pattern @returns {number}
 */
export function hpbwDeg(pattern) {
  const { anglesDeg, mag, maxMag } = pattern;
  const pi = nearestIndex(anglesDeg, peakAngleDeg(pattern));
  const level = maxMag / Math.SQRT2;
  const cross = (dir) => {
    let i = pi;
    while (i + dir >= 0 && i + dir < mag.length && mag[i + dir] >= level) i += dir;
    const j = i + dir;
    if (j < 0 || j >= mag.length) return anglesDeg[i];
    const t = (mag[i] - level) / (mag[i] - mag[j]);
    return anglesDeg[i] + t * (anglesDeg[j] - anglesDeg[i]);
  };
  return cross(1) - cross(-1);
}

/**
 * Analytic grating-lobe angles (deg) for spacing d, wavelength λ, steer θ₀.
 * @param {number} d @param {number} lambda @param {number} [theta0] radians @returns {number[]}
 */
export function gratingLobeAnglesDeg(d, lambda, theta0 = 0) {
  const s0 = Math.sin(theta0);
  const out = [];
  for (let m = -20; m <= 20; m++) {
    if (m === 0) continue;
    const s = s0 + m * lambda / d;
    if (s >= -1 && s <= 1) out.push(Math.asin(s) / DEG);
  }
  return out.sort((a, b) => a - b);
}

/**
 * Local maxima (deg) above frac·maxMag — captures grating lobes & multi-slit orders.
 * @param {{anglesDeg:number[],mag:number[],maxMag:number}} pattern @param {number} [frac]
 * @returns {number[]}
 */
export function localMaximaDeg(pattern, frac = 0.5) {
  const { mag, maxMag } = pattern;
  const thresh = frac * maxMag;
  const out = [];
  for (let i = 1; i < mag.length - 1; i++) {
    if (mag[i] > mag[i - 1] && mag[i] >= mag[i + 1] && mag[i] >= thresh) out.push(refineDeg(pattern, i));
  }
  return out;
}

// ── Near-field synthesis ───────────────────────────────

/**
 * Complex field at a point from coherent element sum, with optional spreading
 * (none | 2d ∝ 1/√r | 3d ∝ 1/r) and exponential attenuation α.
 * @param {Array<{x:number,y?:number,z?:number}>} elements @param {number} lambda
 * @param {{x:number,y?:number,z:number}} point
 * @param {{amplitudes?:number[], phases?:number[], spreading?:string, alpha?:number}} [opts]
 * @returns {{re:number,im:number}}
 */
export function fieldAt(elements, lambda, point, opts = {}) {
  const { amplitudes, phases, spreading = 'none', alpha = 0 } = opts;
  const k = wavenumber(lambda);
  let re = 0, im = 0;
  for (let n = 0; n < elements.length; n++) {
    const e = elements[n];
    const dx = point.x - e.x;
    const dy = (point.y || 0) - (e.y || 0);
    const dz = (point.z || 0) - (e.z || 0);
    const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const rr = r < 1e-9 ? 1e-9 : r;
    let a = amplitudes ? amplitudes[n] : 1;
    if (spreading === '2d') a /= Math.sqrt(rr);
    else if (spreading === '3d') a /= rr;
    if (alpha) a *= Math.exp(-alpha * r);
    const ph = k * r + (phases ? phases[n] : 0);
    re += a * Math.cos(ph);
    im += a * Math.sin(ph);
  }
  return { re, im };
}

/**
 * Time-averaged intensity |E|² at a point.
 * @param {Array<{x:number,y?:number,z?:number}>} elements @param {number} lambda
 * @param {{x:number,y?:number,z:number}} point @param {Object} [opts] @returns {number}
 */
export function intensityAt(elements, lambda, point, opts) {
  const f = fieldAt(elements, lambda, point, opts);
  return f.re * f.re + f.im * f.im;
}
