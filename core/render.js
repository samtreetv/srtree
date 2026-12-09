// SRTREE · render.js — draws one caption at one moment onto a canvas.
// Transparent by default: nothing is painted except the letters (and a plate, if you turn it on).
//
// Style has three layers, each one overriding the one before:
//   look (all captions)  →  cap.look (this caption)  →  cap.fx[k] (word k of this caption)
// A "line" is just its words: styling a line writes the same override to each of its words.
import { wordsOf } from './subs.js';

export const FONTS = [
  { id: 'Barlow Semi Condensed', label: 'Barlow Semi Condensed', from: 'Transcriber, Trail Overlay', weights: [600, 700, 800] },
  { id: 'Source Sans 3', label: 'Source Sans 3', from: 'Trail Overlay', weights: [600, 700, 800] },
  { id: 'Inter Tight', label: 'Inter Tight', from: 'Trail Overlay', weights: [600, 700, 800] },
  { id: 'Atkinson Hyperlegible', label: 'Atkinson Hyperlegible', from: 'Trail Overlay', weights: [700] }
];

export const DEFAULT_STYLE = {
  font: 'Barlow Semi Condensed', weight: 700, italic: false, size: 0.07, scale: 1, caseMode: 'as', track: 0, lead: 1.12,
  color: '#ffffff', outline: '#000000', outlineW: 0.0, shadowColor: '#000000', shadowAlpha: 0.55, shadowBlur: 0.18, shadowY: 0.04,
  glowColor: '#ffffff', glow: 0, plate: false, plateColor: '#000000', plateAlpha: 0.6, platePad: 0.35, plateRadius: 0.25,
  align: 'center', x: 0.5, y: 0.86, maxWidth: 0.86, hide: false,
  animIn: 'fade', animOut: 'fade', animDur: 0.18, karaoke: false, karaokeColor: '#ffd23f', dimUnsaid: 0.35
};
// what a single word may carry; everything else belongs to the caption (layout, plate, motion)
export const WORD_KEYS = ['font', 'weight', 'italic', 'scale', 'caseMode', 'track', 'color', 'outline', 'outlineW', 'glowColor', 'glow', 'shadowColor', 'shadowAlpha', 'shadowBlur', 'karaokeColor', 'hide'];

const ease = u => 1 - Math.pow(1 - Math.min(1, Math.max(0, u)), 3);
const rgba = (hex, a) => { const n = parseInt(String(hex).slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const caseOf = (s, m) => m === 'upper' ? s.toUpperCase() : m === 'lower' ? s.toLowerCase() : s;
export function fontStr(S, px) { return `${S.italic ? 'italic ' : ''}${S.weight} ${px}px "${S.font}", "Arial Narrow", sans-serif`; }

/** Split caption text into lines of words. Word k is counted across lines; '\n' in the text is a line the person chose. */
export function tokens(text) {
  const lines = []; let k = 0;
  String(text).split('\n').forEach(l => { const ws = l.split(/\s+/).filter(Boolean); if (ws.length) lines.push(ws.map(w => ({ w, k: k++ }))); });
  return lines;
}
export const capStyle = (S, cap) => cap && cap.look ? { ...S, ...cap.look } : S;
export const wordStyle = (base, cap, k) => cap && cap.fx && cap.fx[k] ? { ...base, ...cap.fx[k] } : base;

/**
 * Draw caption `cap` at absolute time `t` (seconds).
 * Returns null when nothing is on screen, otherwise the word boxes [{k, line, x, y, w, h}] in canvas pixels
 * (used to click a word on the video).
 */
export function drawCaption(g, W, H, cap, t, S, { clear = true, force = false } = {}) {
  if (clear) g.clearRect(0, 0, W, H);
  if (!cap || (!force && (t < cap.s || t > cap.e))) return null;
  const B = capStyle(S, cap), basePx = Math.max(8, Math.round(B.size * H));
  g.save();
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  const setF = st => { const px = Math.max(6, Math.round(basePx * (st.scale || 1))); g.font = fontStr(st, px); if ('letterSpacing' in g) g.letterSpacing = (st.track * px / 100) + 'px'; return px; };

  // measure every word in its own style, then wrap into lines that fit
  const maxW = B.maxWidth * W; setF(B); const space = g.measureText(' ').width;
  const rows = [];
  for (const line of tokens(cap.text)) {
    let row = [], rw = 0;
    for (const tk of line) {
      const st = wordStyle(B, cap, tk.k); if (st.hide) continue;
      const px = setF(st), txt = caseOf(tk.w, st.caseMode), w = g.measureText(txt).width;
      if (row.length && rw + space + w > maxW) { rows.push({ words: row, w: rw }); row = []; rw = 0; }
      rw += (row.length ? space : 0) + w; row.push({ ...tk, txt, st, px, w });
    }
    if (row.length) rows.push({ words: row, w: rw });
  }
  if (!rows.length) { g.restore(); return []; }

  // word times, for karaoke and word-by-word
  const ws = (B.karaoke || B.animIn === 'words') ? wordsOf([cap]) : null;
  const saidAt = k => ws && ws[k] ? ws[k].s : cap.s;

  // entrance / exit
  const din = force ? 1 : B.animDur > 0 ? (t - cap.s) / B.animDur : 1, dout = force ? 1 : B.animDur > 0 ? (cap.e - t) / B.animDur : 1;
  let alpha = 1, dy = 0, sc = 1;
  if (B.animIn === 'fade') alpha *= ease(din);
  if (B.animIn === 'rise') { alpha *= ease(din); dy += (1 - ease(din)) * basePx * 0.5; }
  if (B.animIn === 'pop') { const u = Math.min(1, din); sc *= u < 1 ? 0.6 + 0.4 * (1 + 2.2 * Math.pow(u - 1, 3) + 1.2 * Math.pow(u - 1, 2)) : 1; alpha *= Math.min(1, din * 2); }
  if (B.animOut === 'fade') alpha *= ease(dout);

  // line heights follow the biggest word in each line
  rows.forEach(r => { r.px = Math.max(...r.words.map(x => x.px)); r.h = r.px * B.lead; });
  const blockH = rows.reduce((a, r) => a + r.h, 0), bw = Math.max(...rows.map(r => r.w));
  const top = B.y * H - blockH + dy, cx = B.x * W;
  const left = B.align === 'left' ? cx - bw / 2 : B.align === 'right' ? cx - bw / 2 : cx - bw / 2;   // the block is centred on x; lines align inside it
  const boxes = [];

  g.translate(cx, top + blockH / 2); g.scale(sc, sc); g.translate(-cx, -(top + blockH / 2));
  g.globalAlpha = Math.max(0, alpha);
  if (B.plate) {
    const p = B.platePad * basePx;
    g.fillStyle = rgba(B.plateColor, B.plateAlpha); g.beginPath();
    g.roundRect ? g.roundRect(left - p, top - p * 0.6, bw + 2 * p, blockH + p * 1.2, B.plateRadius * basePx) : g.rect(left - p, top - p * 0.6, bw + 2 * p, blockH + p * 1.2); g.fill();
  }
  let y = top;
  rows.forEach((r, li) => {
    y += r.h; const base = y - (r.h - r.px) / 2 - r.px * 0.18;
    let x = B.align === 'left' ? left : B.align === 'right' ? left + bw - r.w : left + (bw - r.w) / 2;
    r.words.forEach((wd, i) => {
      if (i) x += space;
      const st = wd.st, said = t >= saidAt(wd.k);
      boxes.push({ k: wd.k, line: li, x, y: base - wd.px * 0.82, w: wd.w, h: wd.px * 1.05 });
      if (B.animIn === 'words' && !said && !force) { x += wd.w; return; }
      setF(st);
      const fill = B.karaoke && !force ? (said ? st.karaokeColor : rgba(st.color, B.dimUnsaid)) : st.color;
      if (st.shadowAlpha > 0) { g.save(); g.shadowColor = rgba(st.shadowColor, st.shadowAlpha); g.shadowBlur = st.shadowBlur * wd.px; g.shadowOffsetY = B.shadowY * wd.px; g.fillStyle = fill; g.fillText(wd.txt, x, base); g.restore(); }
      if (st.glow > 0) { g.save(); g.shadowColor = st.glowColor; g.shadowBlur = st.glow * wd.px; g.fillStyle = fill; g.fillText(wd.txt, x, base); g.fillText(wd.txt, x, base); g.restore(); }
      if (st.outlineW > 0) { g.lineJoin = 'round'; g.lineWidth = st.outlineW * wd.px; g.strokeStyle = st.outline; g.strokeText(wd.txt, x, base); }
      g.fillStyle = fill; g.fillText(wd.txt, x, base);
      x += wd.w;
    });
  });
  g.restore();
  // boxes in un-scaled canvas space
  if (sc !== 1) boxes.forEach(b => { b.x = cx + (b.x - cx) * sc; b.y = top + blockH / 2 + (b.y - top - blockH / 2) * sc; b.w *= sc; b.h *= sc; });
  return boxes;
}

/** Fill the canvas background according to export choice. 'none' keeps it transparent. */
export function paintBackground(g, W, H, bg) {
  if (!bg || bg === 'none') return;
  g.save(); g.globalCompositeOperation = 'destination-over';
  g.fillStyle = bg; g.fillRect(0, 0, W, H); g.restore();
}
