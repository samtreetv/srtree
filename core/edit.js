// SRTREE · edit.js — the editing actions, at any scope.
// A selection is { scope: 'all' | 'caption' | 'words', c: captionIndex, ks: [wordIndexes] }.
// A line is selected as the words of that line, so "per line" and "per whatever" are the same thing.
import { tokens, WORD_KEYS } from './render.js';
import { wordsOf } from './subs.js';

export const flatWords = cap => tokens(cap.text).flat();          // [{w,k}]
export const lineWords = (cap, li) => (tokens(cap.text)[li] || []).map(t => t.k);
const join = lines => lines.map(l => l.join(' ')).filter(Boolean).join('\n');
const linesOf = cap => tokens(cap.text).map(l => l.map(t => t.w));

// rebuild a caption from a word list [{w, nl?, fx?, t?}] keeping line breaks, styles and times together
function rebuild(cap, list) {
  const lines = [[]], fx = {}, times = [];
  list.forEach(x => { if (x.nl && lines[lines.length - 1].length) lines.push([]); lines[lines.length - 1].push(x.w); });
  list.forEach((x, k) => { if (x.fx) fx[k] = x.fx; times.push(x.t); });
  cap.text = join(lines);
  cap.fx = Object.keys(fx).length ? fx : undefined;
  cap.words = times.every(Boolean) ? times.map((t, k) => ({ w: list[k].w, s: t.s, e: t.e })) : undefined;
}
// the caption as an editable list: each word with its line start, style and time
function unpack(cap) {
  const ws = flatWords(cap), heard = cap.words && cap.words.length === ws.length ? cap.words : null;
  const firstOfLine = new Set(tokens(cap.text).map(l => l[0].k));
  return ws.map(t => ({ w: t.w, nl: firstOfLine.has(t.k) && t.k > 0, fx: cap.fx && cap.fx[t.k] ? { ...cap.fx[t.k] } : undefined, t: heard ? { s: heard[t.k].s, e: heard[t.k].e } : null }));
}

/** Replace word k with new text (may be several words, or empty to delete). Styles and times follow. */
export function editWord(cap, k, text) {
  const L = unpack(cap), old = L[k]; if (!old) return;
  const parts = String(text).trim().split(/\s+/).filter(Boolean);
  const pieces = parts.map((w, i) => ({ w, nl: i === 0 ? old.nl : false, fx: old.fx ? { ...old.fx } : undefined,
    t: old.t ? { s: old.t.s + (old.t.e - old.t.s) * i / parts.length, e: old.t.s + (old.t.e - old.t.s) * (i + 1) / parts.length } : null }));
  L.splice(k, 1, ...pieces); rebuild(cap, L);
}
/** Start a new line before word k (or join it back to the line above). */
export function toggleBreak(cap, k) { const L = unpack(cap); if (!L[k] || k === 0) return; L[k].nl = !L[k].nl; rebuild(cap, L); }
export function deleteWords(cap, ks) { const kill = new Set(ks); rebuild(cap, unpack(cap).filter((_, k) => !kill.has(k))); }

/** Split caption i before word k into two captions. */
export function splitCaption(caps, i, k) {
  const cap = caps[i], L = unpack(cap); if (k <= 0 || k >= L.length) return false;
  const ws = wordsOf([cap]), cut = ws[k] ? ws[k].s : (cap.s + cap.e) / 2;
  const A = { s: cap.s, e: cut, look: cap.look ? { ...cap.look } : undefined }, B = { s: cut, e: cap.e, look: cap.look ? { ...cap.look } : undefined };
  const la = L.slice(0, k), lb = L.slice(k); if (lb[0]) lb[0].nl = false;
  rebuild(A, la); rebuild(B, lb); caps.splice(i, 1, A, B); return true;
}
/** Join caption i with the next one. */
export function joinNext(caps, i) {
  const a = caps[i], b = caps[i + 1]; if (!a || !b) return false;
  const la = unpack(a), lb = unpack(b);
  rebuild(a, [...la, ...lb]); a.e = b.e; caps.splice(i + 1, 1); return true;
}

// ---------- style at any scope ----------
/** The value a control should show for this selection. */
export function readStyle(S, caps, sel, key) {
  const cap = caps[sel.c];
  if (sel.scope === 'words' && cap && sel.ks.length && WORD_KEYS.includes(key)) { const f = cap.fx && cap.fx[sel.ks[0]]; if (f && key in f) return f[key]; }
  if (sel.scope !== 'all' && cap && cap.look && key in cap.look) return cap.look[key];
  return S[key];
}
/** Is this value overridden at this scope (shown with a dot in the controls)? */
export function isOverride(caps, sel, key) {
  const cap = caps[sel.c]; if (!cap || sel.scope === 'all') return false;
  if (sel.scope === 'words') return sel.ks.some(k => cap.fx && cap.fx[k] && key in cap.fx[k]);
  return !!(cap.look && key in cap.look);
}
/** Write a style value at the selection's scope. Word scope only takes word keys; the rest go to the caption. */
export function writeStyle(S, caps, sel, key, value) {
  const cap = caps[sel.c];
  if (sel.scope === 'all' || !cap) { S[key] = value; return 'all'; }
  if (sel.scope === 'words' && WORD_KEYS.includes(key)) {
    cap.fx = cap.fx || {}; for (const k of sel.ks) cap.fx[k] = { ...(cap.fx[k] || {}), [key]: value }; return 'words';
  }
  cap.look = { ...(cap.look || {}), [key]: value }; return 'caption';
}
/** Remove overrides at this scope, so it follows the layer above again. */
export function clearStyle(caps, sel) {
  const cap = caps[sel.c]; if (!cap) return;
  if (sel.scope === 'words') { if (cap.fx) { for (const k of sel.ks) delete cap.fx[k]; if (!Object.keys(cap.fx).length) cap.fx = undefined; } }
  else if (sel.scope === 'caption') { cap.look = undefined; cap.fx = undefined; }
  else caps.forEach(c => { c.look = undefined; c.fx = undefined; });
}

// ---------- text across everything ----------
export function findReplace(caps, find, repl, { matchCase = false, wholeWord = true } = {}) {
  if (!find) return 0;
  const esc = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), re = new RegExp(wholeWord ? `(?<![\\p{L}\\p{N}'])${esc}(?![\\p{L}\\p{N}'])` : esc, 'gu' + (matchCase ? '' : 'i'));
  let n = 0;
  caps.forEach(cap => {
    const L = unpack(cap); let changed = false;
    L.forEach((x, k) => { const nw = x.w.replace(re, () => { n++; changed = true; return repl; }); x.w = nw; });
    if (changed) { const out = []; L.forEach(x => { const parts = x.w.split(/\s+/).filter(Boolean); parts.forEach((w, i) => out.push({ ...x, w, nl: i === 0 ? x.nl : false, t: parts.length === 1 ? x.t : null })); }); rebuild(cap, out); }
  });
  return n;
}
export function setCase(cap, ks, mode) {
  const L = unpack(cap), f = mode === 'upper' ? s => s.toUpperCase() : mode === 'lower' ? s => s.toLowerCase() : s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  ks.forEach(k => { if (L[k]) L[k].w = f(L[k].w); }); rebuild(cap, L);
}
export { linesOf };
