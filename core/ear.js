// SRTREE · ear.js — recording in, timed words out.
// Ported from Transcriber: decode to 16 kHz mono, listen in ≤30 s windows cut at the
// quietest moment, skip silent windows, drop Whisper's [music]-style tags.
// New: optional per-word timing (Whisper "timestamped" models), checked for sanity,
// with Transcriber's letter-count timing as the fallback.
import { cleanText } from './subs.js';

// plain = Transcriber's proven models (phrase timing). words = "timestamped" exports that can time each word.
// Every words model below was seen on Hugging Face (Dec 2026); base has no English-only timestamped export,
// so English word timing at Balanced uses the multilingual base with language set to English.
export const MODELS = {
  quick:    { plain: { en: 'onnx-community/whisper-tiny.en',  multi: 'onnx-community/whisper-tiny'  }, words: { en: 'onnx-community/whisper-tiny.en_timestamped',  multi: 'onnx-community/whisper-tiny_timestamped'  }, mb: 40 },
  balanced: { plain: { en: 'onnx-community/whisper-base.en',  multi: 'onnx-community/whisper-base'  }, words: { en: 'onnx-community/whisper-base_timestamped',     multi: 'onnx-community/whisper-base_timestamped'  }, mb: 80 },
  best:     { plain: { en: 'onnx-community/whisper-small.en', multi: 'onnx-community/whisper-small' }, words: { en: 'onnx-community/whisper-small.en_timestamped', multi: 'onnx-community/whisper-small_timestamped' }, mb: 250 }
};

export async function decode16k(file) {
  const Ctx = window.AudioContext || window.webkitAudioContext, ctx = new Ctx();
  let ab; try { ab = await ctx.decodeAudioData(await file.arrayBuffer()); } finally { try { ctx.close(); } catch (_) {} }
  const n = Math.max(1, Math.ceil(ab.duration * 16000)), off = new OfflineAudioContext(1, n, 16000);
  const src = off.createBufferSource(); src.buffer = ab; src.connect(off.destination); src.start();
  const r = await off.startRendering();
  return { pcm: r.getChannelData(0), dur: ab.duration, full: ab };
}

// pieces of at most 30 s, cut at the quietest 100 ms between 22 and 29.5 s, so no word is split
export function windowsOf(pcm) {
  const SR = 16000, hop = SR / 10, N = pcm.length, out = []; let s = 0;
  while (s < N) {
    if (N - s <= 30 * SR) { out.push([s, N]); break; }
    let best = s + 28 * SR, bestE = Infinity;
    for (let c = s + 22 * SR; c <= s + 29.5 * SR; c += hop) {
      let e = 0; for (let i = c - hop / 2; i < c + hop / 2; i += 2) { const v = pcm[i]; e += v * v; }
      if (e < bestE) { bestE = e; best = c; }
    }
    out.push([s, best]); s = best;
  }
  return out;
}
const loudness = a => { let e = 0, n = 0; for (let i = 0; i < a.length; i += 4) { e += a[i] * a[i]; n++; } return Math.sqrt(e / Math.max(1, n)); };

// Transcriber's line splitter, used when only phrase timing is available
export function splitSeg(s, e, text, MAXC = 84, MAXS = 7) {
  if (text.length <= MAXC && e - s <= MAXS) return [{ s: +s.toFixed(2), e: +e.toFixed(2), text }];
  const parts = text.match(/[^.!?;,]+[.!?;,]*\s*/g) || [text], out = []; let cur = '';
  for (const p of parts) { if (cur && (cur + p).length > MAXC) { out.push(cur.trim()); cur = ''; } cur += p; } if (cur.trim()) out.push(cur.trim());
  const fin = []; for (const l of out) { if (l.length <= MAXC) { fin.push(l); continue; } const w = l.split(' '); let c = ''; for (const x of w) { if (c && (c + ' ' + x).length > MAXC) { fin.push(c); c = x; } else c = c ? c + ' ' + x : x; } if (c) fin.push(c); }
  const tot = fin.reduce((a, l) => a + l.length, 0) || 1; let t = s;
  return fin.map(l => { const d = (e - s) * l.length / tot, g = { s: +t.toFixed(2), e: +(t + d).toFixed(2), text: l }; t += d; return g; });
}

// ---------- engine (worker) ----------
export const Engine = {
  w: null, n: 0, wait: new Map(), onprog: null,
  start() {
    if (this.w) return;
    this.w = new Worker(new URL('./ear-worker.js', import.meta.url), { type: 'module' });
    this.w.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') { this.onprog && this.onprog(m.p); return; }
      const p = this.wait.get(m.id); if (!p) return; this.wait.delete(m.id);
      m.type === 'ok' ? p.res(m.r) : p.rej(new Error(m.msg));
    };
    this.w.onerror = e => { for (const [, p] of this.wait) p.rej(new Error('The listening engine stopped: ' + (e.message || 'worker error'))); this.wait.clear(); this.w = null; };
  },
  call(msg, transfer) { this.start(); const id = ++this.n; return new Promise((res, rej) => { this.wait.set(id, { res, rej }); this.w.postMessage({ ...msg, id }, transfer || []); }); }
};

// Are these word times real? Known failure: every word stamped with the same time (Transformers.js #551).
function wordsLookReal(chunks, winDur) {
  const ts = chunks.map(c => c.t && c.t[0]).filter(v => v != null);
  if (ts.length < 2) return chunks.length > 0;
  const uniq = new Set(ts.map(v => v.toFixed(2))).size;
  return uniq / ts.length > 0.5 && ts.every(v => v >= 0 && v <= winDur + 1);
}

/**
 * Listen to decoded audio. Calls onWords(list, mode) as each window finishes.
 * mode is 'heard' (per-word times from the model) or 'estimated' (phrase times shared by letters).
 */
export async function listen(audio, { acc = 'balanced', lang = 'en', translate = false, words = true, job, onProgress, onWords }) {
  const pick = MODELS[acc] || MODELS.balanced, side = l => (lang === 'en' ? l.en : l.multi);
  let model = side(words ? pick.words : pick.plain);
  const files = {};
  Engine.onprog = p => {
    if (p.status === 'progress' && p.file && p.total) files[p.file] = [p.loaded, p.total];
    else if (p.status === 'done' && p.file && files[p.file]) files[p.file][0] = files[p.file][1];
    const v = Object.values(files); if (!v.length) return;
    const got = v.reduce((s, x) => s + x[0], 0), all = v.reduce((s, x) => s + x[1], 0);
    onProgress && onProgress({ phase: 'model', frac: got / all, mb: [got / 1048576, all / 1048576] });
  };
  let loaded;
  try { loaded = await Engine.call({ type: 'load', model, words }); }
  catch (e) { if (!words) throw e; words = false; model = side(pick.plain); loaded = await Engine.call({ type: 'load', model, words: false }); }
  Engine.onprog = null;
  const opts = { words };
  if (lang !== 'en') { if (lang !== 'auto') opts.language = lang; opts.task = translate ? 'translate' : 'transcribe'; }
  else if (!/\.en/.test(model)) { opts.language = 'en'; opts.task = 'transcribe'; }
  const wins = windowsOf(audio.pcm), t0 = performance.now(); let wordMode = words;
  const modes = new Set();
  for (const [s, e] of wins) {
    if (job.cancel) break;
    const ws = s / 16000, we = e / 16000, chunk = audio.pcm.slice(s, e);
    if (loudness(chunk) > 0.003) {
      let res = await Engine.call({ type: 'run', audio: chunk, opts: { ...opts, words: wordMode } }, [chunk.buffer]);
      if (wordMode && !wordsLookReal(res.chunks, we - ws)) {         // word timing failed for this window → phrase timing
        wordMode = false; model = side(pick.plain); await Engine.call({ type: 'load', model, words: false });
        if (opts.language === 'en' && /\.en/.test(model)) { delete opts.language; delete opts.task; }
        res = await Engine.call({ type: 'run', audio: audio.pcm.slice(s, e), opts: { ...opts, words: false } });
      }
      const list = [];
      if (wordMode) {
        for (const c of res.chunks) {
          const w = cleanText(c.text); if (!w || /^[\s.,!?…-]*$/.test(w)) continue;
          const a = ws + (c.t && c.t[0] != null ? c.t[0] : 0), b = ws + (c.t && c.t[1] != null ? c.t[1] : a - ws + 0.3);
          list.push({ w, s: a, e: Math.min(Math.max(b, a + 0.05), we) });
        }
        modes.add('heard');
      } else {
        for (const c of res.chunks) {
          const txt = cleanText(c.text); if (!txt || /^[\s.,!?…-]*$/.test(txt)) continue;
          const cs = ws + (c.t && c.t[0] != null ? c.t[0] : 0), ce = ws + (c.t && c.t[1] != null ? c.t[1] : we - ws);
          splitSeg(cs, Math.min(ce, we), txt).forEach(g => {
            const ww = g.text.split(/\s+/).filter(Boolean), tot = ww.reduce((x, y) => x + y.length + 1, 0) || 1; let t = g.s;
            ww.forEach(x => { const d = (g.e - g.s) * (x.length + 1) / tot; list.push({ w: x, s: t, e: t + d, est: true }); t += d; });
          });
        }
        modes.add('estimated');
      }
      onWords(list);
    }
    const el = (performance.now() - t0) / 1000, left = el / we * (audio.dur - we);
    onProgress && onProgress({ phase: 'listen', frac: we / audio.dur, at: we, dur: audio.dur, left: we < audio.dur && el > 4 ? left : null, device: loaded.device });
  }
  return { model, device: loaded.device, timing: modes.size === 2 ? 'mixed' : (modes.values().next().value || 'none') };
}

// ---------- whisperfile (Mozilla) on this computer, optional ----------
export function wav16(pcm) {
  const b = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(b);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) { const x = Math.max(-1, Math.min(1, pcm[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
  return new Blob([b], { type: 'audio/wav' });
}
export async function viaWhisperfile(base, audio, signal) {
  const fd = new FormData(); fd.append('file', wav16(audio.pcm), 'recording.wav'); fd.append('response_format', 'srt'); fd.append('temperature', '0');
  const r = await fetch(base.replace(/\/+$/, '') + '/inference', { method: 'POST', body: fd, signal });
  if (!r.ok) throw new Error('whisperfile answered ' + r.status);
  return r.text();
}
