// SRTREE · subs.js
// One reader and one writer for every caption format.
// Merges the readers that lived separately in Transcriber, Clean Copy,
// Trail Overlay, Emoji Machine, Star Cuts and Aura Captions.
//
// A caption ("cap") is: { s: startSeconds, e: endSeconds, text, words?: [{w, s, e}] }
// words are present when the ear heard per-word timing (or after a reshape).

export const ts2s = s => s.split(':').map(Number).reduce((a, b) => a * 60 + b, 0);

// Whisper writes these when it hears non-speech; they are never captions.
export const cleanText = t => String(t || '')
  .replace(/[\[(][^\])]{0,40}?(blank_audio|music|applause|laugh|inaudible|silence|noise|sound|sigh|cough|wind|bird|footstep|breath|static|no speech)[^\])]{0,40}[\])]/ig, ' ')
  .replace(/\s+/g, ' ').trim();

// ---------- read ----------
export function readSubs(text) {
  text = String(text).replace(/^﻿/, '').replace(/\r/g, '');
  const t = s => {
    const m = s.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/);
    return m ? (m[1] ? +m[1] * 3600 : 0) + +m[2] * 60 + +m[3] + +('0.' + m[4]) : null;
  };
  const out = [];
  if (/^\s*\{/.test(text)) {                       // SRTREE score (.json)
    try {
      const j = JSON.parse(text);
      (j.captions || []).forEach(c => out.push({ s: +c.start, e: +c.end, text: String(c.text), words: c.words ? c.words.map(w => ({ w: w.w, s: +w.s, e: +w.e })) : undefined, look: c.look || undefined, fx: c.fx || undefined }));
      return out.sort((a, b) => a.s - b.s);
    } catch (e) { /* fall through */ }
  }
  if (/-->/.test(text)) {                          // .srt / .vtt
    text.split(/\n\s*\n/).forEach(b => {
      const ln = b.split('\n'), i = ln.findIndex(l => /-->/.test(l));
      if (i < 0) return;
      const [a, z] = ln[i].split('-->'), s = t(a), e = t(z);
      const body = cleanText(ln.slice(i + 1).join(' ').replace(/<[^>]+>/g, ''));
      if (s != null && body) out.push({ s, e: e != null ? e : s + 3, text: body });
    });
  } else {                                         // "0:12 words" lines, or plain text
    const re = /^\s*[\[(]?(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)[\])]?\s?(.*)$/;
    const segs = [];
    text.split('\n').forEach(line => {
      const m = line.match(re);
      if (m) segs.push({ s: ts2s(m[1]), text: m[2] });
      else if (segs.length && line.trim()) segs[segs.length - 1].text += ' ' + line.trim();
    });
    segs.forEach((g, i) => { const tx = cleanText(g.text); if (tx) out.push({ s: g.s, e: segs[i + 1] ? segs[i + 1].s : g.s + 4, text: tx }); });
  }
  return out.sort((a, b) => a.s - b.s);
}

// ---------- write ----------
const pad = (n, k = 2) => String(n).padStart(k, '0');
export const clock = (sec, sep = ',') => {
  sec = Math.max(0, sec);
  const ms = Math.round(sec * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms % 1000, 3)}`;
};
export const fileClock = sec => clock(sec, '.').replace(/:/g, '-');    // safe in file names
export const short = t => { t = Math.max(0, Math.floor(t)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = pad(t % 60); return h ? `${h}:${pad(m)}:${s}` : `${m}:${s}`; };

export const toSRT = caps => caps.map((c, i) => `${i + 1}\n${clock(c.s)} --> ${clock(Math.max(c.e, c.s + 0.3))}\n${c.text}`).join('\n\n') + '\n';
export const toVTT = caps => 'WEBVTT\n\n' + caps.map((c, i) => `${i + 1}\n${clock(c.s, '.')} --> ${clock(Math.max(c.e, c.s + 0.3), '.')}\n${c.text}`).join('\n\n') + '\n';
export const toTXT = caps => {
  const out = []; let para = '';
  caps.forEach((c, i) => { para += (para ? ' ' : '') + c.text.replace(/\n/g, ' '); const gap = caps[i + 1] ? caps[i + 1].s - c.e : 9; if (gap > 1.6 || para.length > 600) { out.push(para); para = ''; } });
  if (para) out.push(para);
  return out.join('\n\n') + '\n';
};
// The score: everything SRTREE knows, so other tools never have to guess.
export const toScore = (caps, meta = {}) => JSON.stringify({
  kind: 'srtree-score', version: 1, created: new Date().toISOString(), ...meta,
  captions: caps.map((c, i) => ({ index: i + 1, start: +c.s.toFixed(3), end: +c.e.toFixed(3), text: c.text, words: c.words ? c.words.map(w => ({ w: w.w, s: +w.s.toFixed(3), e: +w.e.toFixed(3) })) : null, look: c.look || undefined, fx: c.fx || undefined }))
}, null, 1);

// ---------- shape: words → subtitle-sized captions ----------
// Standard subtitle shape: ≤ maxChars per line, ≤ maxLines lines, ≤ maxSec on screen.
// With heard word times the cuts are exact; without them, time is shared by letter count
// (Transcriber's method) and labelled "estimated".
export function wordsOf(caps) {
  const out = [];
  for (const c of caps) {
    if (c.words && c.words.length) { c.words.forEach(w => out.push({ ...w })); continue; }
    const ws = c.text.replace(/\n/g, ' ').split(/\s+/).filter(Boolean), tot = ws.reduce((a, w) => a + w.length + 1, 0) || 1;
    let t = c.s;
    ws.forEach(w => { const d = (c.e - c.s) * (w.length + 1) / tot; out.push({ w, s: t, e: t + d, est: true }); t += d; });
  }
  return out;
}

export function shape(words, { maxChars = 42, maxLines = 2, maxSec = 6, gapSplit = 0.7 } = {}) {
  const caps = []; let cur = [];
  const lineBreak = ws => {                         // balance words into ≤ maxLines lines
    const text = ws.map(w => w.w).join(' ');
    if (maxLines < 2 || text.length <= maxChars) return text;
    let best = text, bestD = Infinity;
    for (let i = 1; i < ws.length; i++) {
      const a = ws.slice(0, i).map(w => w.w).join(' '), b = ws.slice(i).map(w => w.w).join(' ');
      if (a.length > maxChars || b.length > maxChars) continue;
      const d = Math.abs(a.length - b.length) - (/[,.;:!?]$/.test(ws[i - 1].w) ? 6 : 0);
      if (d < bestD) { bestD = d; best = a + '\n' + b; }
    }
    return best;
  };
  const flush = () => { if (!cur.length) return; caps.push({ s: cur[0].s, e: cur[cur.length - 1].e, text: lineBreak(cur), words: cur.some(w => w.est) ? undefined : cur.map(w => ({ w: w.w, s: w.s, e: w.e })) }); cur = []; };
  const cap = maxChars * maxLines;
  for (const w of words) {
    if (cur.length) {
      const len = cur.map(x => x.w).join(' ').length + 1 + w.w.length, prev = cur[cur.length - 1];
      const tooLong = len > cap, tooSlow = w.e - cur[0].s > maxSec, pause = w.s - prev.e > gapSplit;
      const sentenceEnd = /[.!?]$/.test(prev.w) && len > cap * 0.45;
      if (tooLong || tooSlow || pause || sentenceEnd) flush();
    }
    cur.push(w);
  }
  flush();
  return caps;
}
