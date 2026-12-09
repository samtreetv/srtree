// SRTREE · export.js — every caption as a file you can carry anywhere.
// Each export is a zip or file plus a manifest.json that says exactly what's inside:
// sizes, frame rate, crop position, times, text, transparency type and how to convert it.
import { drawCaption, paintBackground, capStyle } from './render.js';
import { Zip } from './zip.js';
import { toSRT, toVTT, toTXT, toScore, fileClock, clock } from './subs.js';
import { GIFEncoder, quantize, applyPalette } from '../vendor/gifenc.esm.js';
import * as MP4 from '../vendor/mp4-muxer.mjs';

export const VERSION = '0.2.0';

// alpha: 'full' = every level of see-through (soft glows stay soft) · 'onoff' = each pixel is solid or clear · 'none' = solid background
export const FORMATS = [
  { id: 'srt',    group: 'words', label: 'Subtitles .srt',      ext: 'srt',  alpha: '—',     note: 'Real caption track. Final Cut, YouTube, Premiere and DaVinci import it.' },
  { id: 'vtt',    group: 'words', label: 'Web subtitles .vtt',  ext: 'vtt',  alpha: '—',     note: 'For web video players.' },
  { id: 'txt',    group: 'words', label: 'Plain text .txt',     ext: 'txt',  alpha: '—',     note: 'Just the words, in paragraphs.' },
  { id: 'json',   group: 'words', label: 'SRTREE score .json',  ext: 'json', alpha: '—',     note: 'Every caption and every word time. Other tools read this instead of guessing.' },
  { id: 'png',    group: 'image', label: 'PNG still',           ext: 'png',  alpha: 'full',  note: 'One frame of the caption, fully in. Drop onto any timeline or design.' },
  { id: 'pngseq', group: 'image', label: 'PNG sequence',        ext: 'zip',  alpha: 'full',  note: 'Every frame as a numbered PNG. Every video editor reads image sequences. Best quality overlay.' },
  { id: 'gif',    group: 'image', label: 'GIF',                 ext: 'gif',  alpha: 'onoff', note: 'Plays everywhere. Only on/off transparency and 256 colours: soft glows get a hard edge (set the edge colour).' },
  { id: 'webm',   group: 'video', label: 'WebM (VP9, see-through)', ext: 'webm', alpha: 'full', note: 'Video with transparency. Made in Chrome or Edge, recorded in real time. Not every editor reads WebM.' },
  { id: 'mp4',    group: 'video', label: 'MP4 (H.264)',         ext: 'mp4',  alpha: 'none',  note: 'Plays everywhere. No transparency: choose green or blue to key out, or black to blend with Screen.' }
];
export const ALPHA_LABEL = { full: '🟢 full', onoff: '🟡 on/off', none: '⚪ none', '—': '—' };

export const SIZES = [
  { id: '1920x1080', label: '1920 × 1080 · 16:9' }, { id: '3840x2160', label: '3840 × 2160 · 4K' }, { id: '1280x720', label: '1280 × 720' },
  { id: '1080x1920', label: '1080 × 1920 · 9:16' }, { id: '1080x1350', label: '1080 × 1350 · 4:5' }, { id: '1080x1080', label: '1080 × 1080 · 1:1' }
];

export const CONVERT = {
  prores4444: 'ffmpeg -framerate {fps} -i frames/%05d.png -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le caption.mov',
  hevcAlphaMac: 'Open the PNG sequence in Final Cut or Motion and share as "Apple ProRes 4444" or "HEVC with alpha".',
  webmFromPng: 'ffmpeg -framerate {fps} -i frames/%05d.png -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 24 caption.webm'
};

export function canWebmAlpha() { return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('video/webm;codecs=vp9'); }
export function canMp4() { return typeof VideoEncoder !== 'undefined'; }

const capAt = (caps, t) => { let lo = 0, hi = caps.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (caps[m].s <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r >= 0 && t <= caps[r].e ? caps[r] : null; };
const mkCanvas = (w, h) => { const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }); return c; };
const toPNG = c => c.convertToBlob ? c.convertToBlob({ type: 'image/png' }) : new Promise(r => c.toBlob(r, 'image/png'));
const even = n => n + (n & 1);

/** Plan an export: which pieces, how many frames, rough size. Shown to the person before they press Export. */
export function plan({ caps, sel, scope, format, fps, padBefore = 0, padAfter = 0 }) {
  const f = FORMATS.find(x => x.id === format);
  if (f.group === 'words') return { pieces: 1, frames: 0, seconds: 0, note: 'Text file.' };
  const list = scope === 'one' ? [caps[sel]].filter(Boolean) : caps;
  let seconds = scope === 'timeline' ? (caps.length ? caps[caps.length - 1].e + padAfter : 0) : list.reduce((a, c) => a + (c.e - c.s) + padBefore + padAfter, 0);
  if (format === 'png') return { pieces: scope === 'timeline' ? caps.length : list.length, frames: list.length, seconds: 0 };
  return { pieces: scope === 'timeline' ? 1 : list.length, frames: Math.ceil(seconds * fps), seconds, realtime: format === 'webm' };
}

/** Find the smallest box that holds every visible pixel of a caption, for tight crops. */
function measureBox(cap, S, W, H, fps, padBefore, padAfter) {
  const c = mkCanvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  const a = cap.s - padBefore, b = cap.e + padAfter, n = Math.max(1, Math.ceil((b - a) * fps));
  for (let i = 0; i <= n; i += Math.max(1, Math.floor(n / 12))) {
    const t = a + i / fps; drawCaption(g, W, H, cap, t, S);
    const d = g.getImageData(0, 0, W, H).data;
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) if (d[(y * W + x) * 4 + 3] > 3) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return { x: 0, y: 0, w: W, h: H };
  const p = Math.round(Math.min(W, H) * 0.02);
  x0 = Math.max(0, x0 - p); y0 = Math.max(0, y0 - p); x1 = Math.min(W, x1 + p); y1 = Math.min(H, y1 + p);
  return { x: x0, y: y0, w: even(Math.min(W - x0, x1 - x0)), h: even(Math.min(H - y0, y1 - y0)) };
}

function manifestBase(o, fmt, box) {
  return {
    tool: 'SRTREE', version: VERSION, made: new Date().toISOString(), source: { name: o.srcName || null, duration: o.duration || null },
    format: { id: fmt.id, label: fmt.label, transparency: fmt.alpha, note: fmt.note },
    frame: { canvas: { width: o.W, height: o.H }, fps: o.fps, crop: box ? { x: box.x, y: box.y, width: box.w, height: box.h, note: 'Place the file at x,y on a canvas of the canvas size to land exactly where it was designed.' } : null },
    background: o.bg === 'none' ? 'transparent' : o.bg, timing: o.timing || 'unknown',
    style: o.S, convert: Object.fromEntries(Object.entries(CONVERT).map(([k, v]) => [k, v.replace('{fps}', o.fps)])), items: []
  };
}
const itemInfo = (cap, idx, file, frames, from, fps) => ({ file, caption: idx + 1, text: cap.text, start: +cap.s.toFixed(3), end: +cap.e.toFixed(3), start_tc: clock(cap.s), end_tc: clock(cap.e), duration: +(cap.e - cap.s).toFixed(3), first_frame_time: +from.toFixed(3), frames, fps, words: cap.words || null, look_override: cap.look || null, word_styles: cap.fx || null });

// ---------- frame renderers ----------
async function* frames(o, caps, from, to, box) {
  const full = mkCanvas(o.W, o.H), fg = full.getContext('2d');
  const out = box ? mkCanvas(box.w, box.h) : full, og = out.getContext('2d');
  const n = Math.max(1, Math.round((to - from) * o.fps));
  for (let i = 0; i < n; i++) {
    if (o.job && o.job.cancel) return;
    const t = from + i / o.fps, cap = caps.length === 1 ? caps[0] : capAt(caps, t);
    drawCaption(fg, o.W, o.H, cap, t, o.S); paintBackground(fg, o.W, o.H, o.bg);
    if (box) { og.clearRect(0, 0, box.w, box.h); og.drawImage(full, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h); }
    yield { canvas: out, i, t, n };
  }
}

// the moment a caption is fully on screen: every word in, before it starts to leave
export function heroTime(cap, S0) {
  const S = capStyle(S0, cap);
  const lastWord = (cap.words && cap.words.length) ? cap.words[cap.words.length - 1].s : cap.s;
  const want = Math.max(cap.s + S.animDur + 0.05, S.animIn === 'words' || S.karaoke ? lastWord + 0.05 : 0);
  const latest = cap.e - (S.animOut === 'fade' ? S.animDur : 0) - 0.01;
  return latest > cap.s ? Math.min(want, latest) : (cap.s + cap.e) / 2;
}
async function pngStill(o, cap) {
  const box = o.crop ? measureBox(cap, o.S, o.W, o.H, o.fps, 0, 0) : null, t = heroTime(cap, o.S);
  for await (const f of frames(o, [cap], t, t + 1 / o.fps, box)) return { blob: await toPNG(f.canvas), box };
}

async function pngSeq(o, cap, zip, folder, onFrame) {
  const from = cap.s - o.padBefore, to = cap.e + o.padAfter, box = o.crop ? measureBox(cap, o.S, o.W, o.H, o.fps, o.padBefore, o.padAfter) : null;
  let n = 0;
  for await (const f of frames(o, [cap], from, to, box)) { await zip.add(`${folder}/${String(f.i + 1).padStart(5, '0')}.png`, await toPNG(f.canvas)); n = f.n; onFrame(f); }
  return { n, box, from };
}

async function gifOf(o, cap, onFrame) {
  const from = cap.s - o.padBefore, to = cap.e + o.padAfter, box = o.crop ? measureBox(cap, o.S, o.W, o.H, o.fps, o.padBefore, o.padAfter) : null;
  const gif = GIFEncoder(), delay = Math.max(20, Math.round(1000 / o.fps / 10) * 10);
  const m = o.gifMatte ? parseInt(o.gifMatte.slice(1), 16) : 0, mr = m >> 16 & 255, mg = m >> 8 & 255, mb = m & 255;
  let n = 0;
  for await (const f of frames(o, [cap], from, to, box)) {
    const c = f.canvas, w = c.width, h = c.height, d = c.getContext('2d').getImageData(0, 0, w, h).data;
    if (o.bg === 'none') for (let i = 0; i < d.length; i += 4) {           // flatten soft edges onto the edge colour, then cut at half
      const a = d[i + 3] / 255; if (a < 0.5) { d[i + 3] = 0; continue; }
      d[i] = d[i] * a + mr * (1 - a); d[i + 1] = d[i + 1] * a + mg * (1 - a); d[i + 2] = d[i + 2] * a + mb * (1 - a); d[i + 3] = 255;
    }
    const pal = quantize(d, 256, { format: 'rgba4444', oneBitAlpha: true }), idx = applyPalette(d, pal, 'rgba4444');
    const ti = pal.findIndex(p => p[3] === 0);
    gif.writeFrame(idx, w, h, { palette: pal, delay, transparent: ti >= 0, transparentIndex: Math.max(0, ti), dispose: 2 });
    n = f.n; onFrame(f);
  }
  gif.finish();
  return { blob: new Blob([gif.bytes()], { type: 'image/gif' }), n, box, from, delay };
}

async function webmOf(o, caps, from, to, box, onFrame) {
  const c = box ? Object.assign(document.createElement('canvas'), { width: box.w, height: box.h }) : Object.assign(document.createElement('canvas'), { width: o.W, height: o.H });
  const g = c.getContext('2d'), full = mkCanvas(o.W, o.H), fg = full.getContext('2d');
  const stream = c.captureStream(o.fps), rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: Math.round(o.W * o.H * o.fps * 0.12) });
  const parts = []; rec.ondataavailable = e => e.data.size && parts.push(e.data);
  const done = new Promise(r => rec.onstop = r);
  const draw = t => { const cap = caps.length === 1 ? caps[0] : capAt(caps, t); drawCaption(fg, o.W, o.H, cap, t, o.S); paintBackground(fg, o.W, o.H, o.bg); g.clearRect(0, 0, c.width, c.height); box ? g.drawImage(full, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h) : g.drawImage(full, 0, 0); };
  draw(from); rec.start(250);
  const t0 = performance.now(), n = Math.round((to - from) * o.fps);
  await new Promise(res => { const tick = () => { const el = (performance.now() - t0) / 1000, t = from + el; if (el >= to - from || (o.job && o.job.cancel)) return res(); draw(t); onFrame({ i: Math.min(n - 1, Math.floor(el * o.fps)), n, t }); requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  draw(to); await new Promise(r => setTimeout(r, 120)); rec.stop(); await done;
  return { blob: new Blob(parts, { type: 'video/webm' }), n };
}

async function pickAvc(w, h, fps) {
  for (const codec of ['avc1.640033', 'avc1.640028', 'avc1.4d0028', 'avc1.42001f']) {
    const cfg = { codec, width: w, height: h, bitrate: Math.round(w * h * fps * 0.15), framerate: fps, avc: { format: 'avc' } };
    try { const s = await VideoEncoder.isConfigSupported(cfg); if (s.supported) return cfg; } catch (e) {}
  }
  throw new Error('This browser cannot write H.264 at ' + w + '×' + h + '.');
}

async function mp4Of(o, caps, from, to, box, onFrame) {
  const w = box ? box.w : even(o.W), h = box ? box.h : even(o.H), cfg = await pickAvc(w, h, o.fps);
  let aud = null;
  if (o.audio && o.withAudio) {
    for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
      const ac = { codec, sampleRate: o.audio.sampleRate, numberOfChannels: Math.min(2, o.audio.numberOfChannels), bitrate: 192000 };
      try { if ((await AudioEncoder.isConfigSupported(ac)).supported) { aud = { ac, mux }; break; } } catch (e) {}
    }
  }
  const target = new MP4.ArrayBufferTarget();
  const muxer = new MP4.Muxer({ target, fastStart: 'in-memory', video: { codec: 'avc', width: w, height: h, frameRate: o.fps },
    audio: aud ? { codec: aud.mux, sampleRate: aud.ac.sampleRate, numberOfChannels: aud.ac.numberOfChannels } : undefined });
  let err = null;
  const enc = new VideoEncoder({ output: (ch, meta) => muxer.addVideoChunk(ch, meta), error: e => err = e });
  enc.configure(cfg);
  let n = 0;
  for await (const f of frames(o, caps, from, to, box)) {
    if (err) throw err;
    const vf = new VideoFrame(f.canvas, { timestamp: Math.round(f.i * 1e6 / o.fps), duration: Math.round(1e6 / o.fps) });
    enc.encode(vf, { keyFrame: f.i % (o.fps * 2) === 0 }); vf.close();
    while (enc.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 2));
    n = f.n; onFrame(f);
  }
  await enc.flush(); enc.close();
  if (aud) {                                                    // the recording's own sound, same stretch of time
    const ae = new AudioEncoder({ output: (ch, meta) => muxer.addAudioChunk(ch, meta), error: e => err = e }); ae.configure(aud.ac);
    const ab = o.audio, sr = ab.sampleRate, ch = aud.ac.numberOfChannels, a0 = Math.max(0, Math.round(from * sr)), a1 = Math.min(ab.length, Math.round(to * sr)), step = 4096;
    for (let p = a0; p < a1; p += step) {
      const len = Math.min(step, a1 - p), data = new Float32Array(len * ch);
      for (let k = 0; k < ch; k++) data.set(ab.getChannelData(Math.min(k, ab.numberOfChannels - 1)).subarray(p, p + len), k * len);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: len, numberOfChannels: ch, timestamp: Math.round((p - a0) / sr * 1e6), data });
      ae.encode(ad); ad.close();
    }
    await ae.flush(); ae.close();
  }
  if (err) throw err;
  muxer.finalize();
  return { blob: new Blob([target.buffer], { type: 'video/mp4' }), n, codec: cfg.codec, audio: aud ? aud.ac.codec : null };
}

/**
 * Run an export. o = { caps, sel, scope: 'one'|'all'|'timeline', format, W, H, fps, crop, bg, S, padBefore, padAfter,
 *                      gifMatte, withAudio, audio (AudioBuffer), srcName, duration, timing, base, job, onProgress }
 * Returns { blob, name }.
 */
export async function runExport(o) {
  const fmt = FORMATS.find(f => f.id === o.format), base = o.base || 'captions';
  o.padBefore = o.padBefore || 0; o.padAfter = o.padAfter || 0;
  const say = (msg, frac) => o.onProgress && o.onProgress(msg, frac);
  if (fmt.group === 'words') {
    const meta = { source: { name: o.srcName || null, duration: o.duration || null }, timing: o.timing || 'unknown' };
    const data = { srt: toSRT, vtt: toVTT, txt: toTXT }[fmt.id]?.(o.caps) ?? toScore(o.caps, meta);
    return { blob: new Blob([data], { type: 'text/plain;charset=utf-8' }), name: `${base}.${fmt.ext}` };
  }
  const caps = o.caps, list = o.scope === 'one' ? [[caps[o.sel], o.sel]] : caps.map((c, i) => [c, i]);
  const man = manifestBase(o, fmt, null), nameOf = (c, i) => `${base}_${String(i + 1).padStart(3, '0')}_${fileClock(c.s)}`;
  const total = plan(o).frames || list.length; let doneFrames = 0;
  const onFrame = f => { doneFrames++; say(`Frame ${doneFrames} of ${total}`, doneFrames / total); };

  // whole timeline as one continuous piece
  if (o.scope === 'timeline' && fmt.id !== 'png') {
    const from = 0, to = (caps.length ? caps[caps.length - 1].e : 0) + o.padAfter;
    man.items = caps.map((c, i) => itemInfo(c, i, null, null, c.s, o.fps));
    man.timeline = { from, to, frames: Math.round((to - from) * o.fps), note: 'One continuous file from 0:00. Line it up with the start of your recording.' };
    if (fmt.id === 'mp4') { const r = await mp4Of(o, caps, from, to, null, onFrame); man.format.codec = r.codec; man.format.audio = r.audio; return wrap(r.blob, `${base}_timeline.mp4`); }
    if (fmt.id === 'webm') { const r = await webmOf(o, caps, from, to, null, onFrame); return wrap(r.blob, `${base}_timeline.webm`); }
    const zip = new Zip(); let k = 0;
    if (fmt.id === 'pngseq') { for await (const f of frames(o, caps, from, to, null)) { await zip.add(`frames/${String(f.i + 1).padStart(5, '0')}.png`, await toPNG(f.canvas)); onFrame(f); k++; } }
    if (fmt.id === 'gif') throw new Error('A whole-timeline GIF would be huge. Export each caption instead.');
    await zip.add('manifest.json', JSON.stringify(man, null, 1)); await zip.add('captions.srt', toSRT(caps));
    return { blob: zip.blob(), name: `${base}_timeline_pngs.zip` };
  }

  // one file per caption (zipped when there is more than one, or when the format is a folder of frames)
  const zip = new Zip(); let single = null;
  for (const [cap, i] of list) {
    if (o.job && o.job.cancel) break;
    const nm = nameOf(cap, i);
    say(`Caption ${i + 1}: ${cap.text.slice(0, 40)}`, doneFrames / total);
    if (fmt.id === 'png') {
      const r = await pngStill(o, cap); man.items.push({ ...itemInfo(cap, i, nm + '.png', 1, cap.s, o.fps), crop: r.box });
      if (list.length === 1) single = { blob: r.blob, name: nm + '.png' }; else await zip.add(nm + '.png', r.blob); onFrame({});
    } else if (fmt.id === 'pngseq') {
      const r = await pngSeq(o, cap, zip, nm, onFrame); man.items.push({ ...itemInfo(cap, i, nm + '/', r.n, r.from, o.fps), crop: r.box });
    } else if (fmt.id === 'gif') {
      const r = await gifOf(o, cap, onFrame); man.items.push({ ...itemInfo(cap, i, nm + '.gif', r.n, r.from, o.fps), crop: r.box, gif_frame_ms: r.delay });
      if (list.length === 1) single = { blob: r.blob, name: nm + '.gif' }; else await zip.add(nm + '.gif', r.blob);
    } else {
      const from = cap.s - o.padBefore, to = cap.e + o.padAfter, box = o.crop ? measureBox(cap, o.S, o.W, o.H, o.fps, o.padBefore, o.padAfter) : null;
      const r = fmt.id === 'mp4' ? await mp4Of(o, [cap], from, to, box, onFrame) : await webmOf(o, [cap], from, to, box, onFrame);
      const file = `${nm}.${fmt.ext}`; man.items.push({ ...itemInfo(cap, i, file, r.n, from, o.fps), crop: box, codec: r.codec || 'vp9' });
      if (list.length === 1) single = { blob: r.blob, name: file }; else await zip.add(file, r.blob);
    }
  }
  if (single && o.includeManifest === false) return single;
  if (single) { await zip.add(single.name, single.blob); }
  await zip.add('manifest.json', JSON.stringify(man, null, 1));
  await zip.add('captions.srt', toSRT(o.scope === 'one' ? [caps[o.sel]] : caps));
  await zip.add('README.txt', readme(man));
  return { blob: zip.blob(), name: `${base}_${fmt.id}${o.scope === 'one' ? '_' + String(o.sel + 1).padStart(3, '0') : ''}.zip` };

  function wrap(blob, name) { return (async () => { const z = new Zip(); await z.add(name, blob); await z.add('manifest.json', JSON.stringify(man, null, 1)); await z.add('captions.srt', toSRT(caps)); await z.add('README.txt', readme(man)); return { blob: z.blob(), name: name.replace(/\.\w+$/, '') + '.zip' }; })(); }
}

function readme(m) {
  return [
    `Made with SRTREE ${m.version} · ${m.made}`,
    `Format: ${m.format.label} · transparency: ${m.format.transparency}`,
    `Canvas: ${m.frame.canvas.width}×${m.frame.canvas.height} at ${m.frame.fps} fps · background: ${m.background}`,
    `Timing: ${m.timing} (heard = Whisper timed each word · estimated = shared out by letter count)`,
    '',
    'Files are named  <name>_<caption number>_<start time HH-MM-SS.mmm>',
    'Cropped files: manifest.json gives x,y for each one, so it lands where it was designed.',
    '',
    'Need ProRes 4444 (.mov with alpha)? From a PNG sequence folder, with ffmpeg (free):',
    '  ' + m.convert.prores4444,
    'Need see-through WebM from PNGs:',
    '  ' + m.convert.webmFromPng,
    ''
  ].join('\n');
}
