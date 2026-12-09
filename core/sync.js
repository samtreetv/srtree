// SRTREE · sync.js — line captions up with the voice.
// Global shift: Clean Copy's "Find the sync" (match syllable bursts to word starts).
// New: per-caption snap, which nudges each caption start onto the nearest voice onset.

export const RATE = 50;                                   // envelope frames per second

export function envelope(pcm, sr = 16000) {
  const hop = Math.round(sr / RATE), n = Math.ceil(pcm.length / hop), env = new Float32Array(n);
  for (let i = 0; i < n; i++) { let e = 0; const a = i * hop, b = Math.min(pcm.length, a + hop); for (let j = a; j < b; j++) e += pcm[j] * pcm[j]; env[i] = Math.sqrt(e / Math.max(1, b - a)); }
  return env;
}
// rises in loudness, in log scale (Clean Copy's onsetStrength)
export function onsets(env) {
  const n = env.length, o = new Float32Array(n), L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = Math.log(1e-4 + env[i]);
  for (let i = 1; i < n; i++) o[i] = Math.max(0, L[i] - L[i - 1]);
  return o;
}

/** Whole-transcript shift (seconds) that best fits the voice; z > 5 = confident (Clean Copy's test). */
export function findShift(words, O, rangeSec = 30) {
  const R = RATE, end = Math.max(...words.map(w => w.e), 1), n = Math.ceil(end * R), mask = new Float32Array(n);
  for (const w of words) { const c = Math.round(w.s * R); for (let d = -2; d <= 2; d++) { const j = c + d; if (j >= 0 && j < n) mask[j] = Math.max(mask[j], 1 - Math.abs(d) * .3); } }
  const mm = mask.reduce((a, b) => a + b, 0) / n, om = O.reduce((a, b) => a + b, 0) / O.length, scores = [], range = Math.round(rangeSec * R);
  for (let s = -range; s <= range; s++) {
    let sc = 0, cnt = 0;
    for (let i = 0; i < n; i++) { const j = i - s; if (j < 0 || j >= O.length) continue; sc += (mask[i] - mm) * (O[j] - om); cnt++; }
    scores.push(cnt > n * .3 ? sc / cnt : -Infinity);
  }
  let bi = 0; scores.forEach((v, i) => { if (v > scores[bi]) bi = i; });
  const fin = scores.filter(isFinite), mean = fin.reduce((a, b) => a + b, 0) / fin.length, sd = Math.sqrt(fin.reduce((a, b) => a + (b - mean) ** 2, 0) / fin.length) || 1;
  return { shift: (bi - range) / R, z: (scores[bi] - mean) / sd };
}

/** Snap each caption's start to the strongest onset within ±reach s, never crossing neighbours. */
export function snapCaps(caps, O, reach = 0.35) {
  const R = RATE, moved = [];
  caps.forEach((c, i) => {
    const lo = Math.max(i ? caps[i - 1].s + 0.1 : 0, c.s - reach), hi = Math.min(c.e - 0.2, c.s + reach);
    let best = c.s, bv = 0;
    for (let t = lo; t <= hi; t += 1 / R) { const v = O[Math.round(t * R)] || 0; const w = v * (1 - Math.abs(t - c.s) / (reach * 2)); if (w > bv) { bv = w; best = t; } }
    if (bv > 0.15 && Math.abs(best - c.s) > 0.02) {
      const d = best - c.s; c.s = +best.toFixed(3);
      if (c.words && c.words.length) { c.words[0].s = c.s; }
      if (i && caps[i - 1].e > c.s) caps[i - 1].e = c.s;
      moved.push(d);
    }
  });
  return moved;
}

export const shiftCaps = (caps, d) => caps.forEach(c => { c.s = Math.max(0, c.s + d); c.e = Math.max(c.s + 0.1, c.e + d); if (c.words) c.words.forEach(w => { w.s = Math.max(0, w.s + d); w.e = Math.max(w.s, w.e + d); }); });
