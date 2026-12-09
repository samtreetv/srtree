// SRTREE · app.js — the room.
// Back wall: video · timeline · the words of one caption (select a word, a line, the caption, or everything).
// Right wall: settings as orbs. Left wall: every caption. Click past a perspective line to turn toward that corner.
import { readSubs, toSRT, toScore, wordsOf, shape, short } from './core/subs.js';
import { decode16k, listen, viaWhisperfile, MODELS } from './core/ear.js';
import { envelope, onsets, findShift, snapCaps, shiftCaps, RATE } from './core/sync.js';
import { drawCaption, DEFAULT_STYLE, FONTS, WORD_KEYS, tokens } from './core/render.js';
import { FORMATS, ALPHA_LABEL, SIZES, runExport, plan, canWebmAlpha, canMp4, VERSION, heroTime } from './core/export.js';
import * as E from './core/edit.js';

const $ = id => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem('srtree.' + k) || 'null'); return v == null ? d : v; } catch (e) { return d; } };
const save = (k, v) => { try { localStorage.setItem('srtree.' + k, JSON.stringify(v)); } catch (e) {} };
const IN_VIEWER = !!(window.claude && typeof window.claude.use === 'function');

// ---------- state ----------
const ST = { caps: [], file: null, url: null, isVideo: false, audio: null, onset: null, timing: 'none', base: 'captions', dur: 0, job: null, words: [] };
const P = {
  acc: load('acc', 'balanced'), lang: load('lang', 'en'), words: load('words', true), tr: load('tr', false), wf: load('wf', ''),
  shape: load('shape', { maxChars: 42, maxLines: 2, maxSec: 6 }),
  S: { ...DEFAULT_STYLE, ...load('look', {}) },
  X: { format: 'pngseq', scope: 'one', size: '1920x1080', W: 1920, H: 1080, fps: 30, crop: false, bg: 'none', bgCustom: '#00b140', padBefore: 0, padAfter: 0, gifMatte: '#000000', withAudio: true, ...load('exp', {}) }
};
let SEL = { scope: 'caption', c: 0, ks: [] };           // what edits and styles apply to
const cur = () => ST.caps[SEL.c];
const persist = () => { save('lastCaps', { caps: ST.caps, timing: ST.timing, base: ST.base }); save('look', P.S); };

// ---------- undo / redo (captions + look together) ----------
const UNDO = [], REDO = []; let lastSnap = 0;
function snap(force) { const n = performance.now(); if (!force && n - lastSnap < 700) return; lastSnap = n; UNDO.push(JSON.stringify({ caps: ST.caps, S: P.S })); if (UNDO.length > 120) UNDO.shift(); REDO.length = 0; }
function restore(from, to) { const h = from.pop(); if (!h) return; to.push(JSON.stringify({ caps: ST.caps, S: P.S })); const o = JSON.parse(h); ST.caps = o.caps; Object.assign(P.S, o.S); SEL.c = clamp(SEL.c, 0, Math.max(0, ST.caps.length - 1)); SEL.ks = SEL.ks.filter(k => cur() && k < E.flatWords(cur()).length); if (!SEL.ks.length && SEL.scope === 'words') SEL.scope = 'caption'; changed(); }
$('undoB').onclick = () => restore(UNDO, REDO); $('redoB').onclick = () => restore(REDO, UNDO);
/** after any change: save, redraw the lists, refresh an open settings package */
function changed(opts = {}) { persist(); renderEdit(); renderList(); if (!opts.keepWall) refreshWall(); }

const status = (msg, kind) => { const e = $('status'); e.textContent = msg; e.className = 'status' + (kind ? ' ' + kind : ''); };
const barTo = f => { $('bar').hidden = f == null; $('barI').style.width = (clamp(f || 0, 0, 1) * 100).toFixed(1) + '%'; };

// ======================= the room =======================
const room = $('room');
function corner(side) { room.classList.toggle('cornerR', side === 'R'); room.classList.toggle('cornerL', side === 'L'); if (side === 'R') refreshWall(); }
$('wallR').addEventListener('click', e => { if (!room.classList.contains('cornerR')) { e.stopPropagation(); corner('R'); } }, true);
$('wallL').addEventListener('click', e => { if (!room.classList.contains('cornerL')) { e.stopPropagation(); corner('L'); } }, true);
$('home').onclick = () => corner(null);
$('goR').onclick = () => corner(room.classList.contains('cornerR') ? null : 'R');
$('goL').onclick = () => corner(room.classList.contains('cornerL') ? null : 'L');
// click in the empty margin past a perspective line (the walls' slivers can be very thin)
addEventListener('pointerdown', e => {
  if (room.classList.contains('cornerR') || room.classList.contains('cornerL')) return;
  const back = $('back').getBoundingClientRect();
  if (e.clientX > back.right) corner('R'); else if (e.clientX < back.left) corner('L');
});

// ======================= listen =======================
const isSubs = f => /\.(srt|vtt|txt|json)$/i.test(f.name);
const isMedia = f => f.type.startsWith('audio/') || f.type.startsWith('video/') || /\.(mp3|m4a|wav|aac|flac|ogg|opus|mp4|mov|webm|m4v|caf|aiff?)$/i.test(f.name);
$('pickB').onclick = () => $('fileIn').click(); $('subsB').onclick = () => $('subsIn').click();
$('fileIn').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) takeMedia(f, true); };
$('subsIn').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) openSubs(f); };
let dz = 0;
addEventListener('dragenter', e => { e.preventDefault(); dz++; $('drop').classList.add('over'); $('drop').hidden = false; });
addEventListener('dragleave', () => { if (--dz <= 0) { dz = 0; $('drop').classList.remove('over'); $('drop').hidden = ST.caps.length > 0 || !!ST.file; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => {
  e.preventDefault(); dz = 0; $('drop').classList.remove('over');
  const fs = [...(e.dataTransfer.files || [])], subs = fs.find(isSubs), media = fs.find(isMedia);
  if (media) takeMedia(media, !subs); if (subs) openSubs(subs);
  $('drop').hidden = ST.caps.length > 0 || !!media;
});

let rec = null;
async function record(withVideo) {
  const btn = withVideo ? $('recV') : $('recA');
  if (rec) { rec.mr.stop(); return; }
  let st; try { st = await navigator.mediaDevices.getUserMedia(withVideo ? { audio: true, video: { width: { ideal: 1920 }, height: { ideal: 1080 } } } : { audio: true }); }
  catch (e) { status(withVideo ? 'The camera or microphone could not be opened. Check the browser permission.' : 'The microphone could not be opened. Check the browser permission.', 'err'); return; }
  const type = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => (withVideo ? t.startsWith('video') : t.startsWith('audio')) && MediaRecorder.isTypeSupported(t)) || '';
  const mr = new MediaRecorder(st, type ? { mimeType: type } : {}), parts = [], t0 = Date.now();
  if (withVideo) { const v = $('vid'); v.hidden = false; v.srcObject = st; v.muted = true; v.play().catch(() => {}); }
  mr.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
  mr.onstop = () => {
    st.getTracks().forEach(t => t.stop()); clearInterval(rec.tick); rec = null; btn.textContent = withVideo ? '● Record video' : '● Record voice';
    const v = $('vid'); v.srcObject = null; v.muted = false;
    const mt = mr.mimeType || type || 'audio/webm', ext = /mp4/.test(mt) ? (withVideo ? 'mp4' : 'm4a') : 'webm', d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;
    takeMedia(new File(parts, `${withVideo ? 'video' : 'voice'} ${stamp}.${ext}`, { type: mt }), true);
  };
  mr.start(1000);
  rec = { mr, tick: setInterval(() => btn.textContent = '■ Stop · ' + short((Date.now() - t0) / 1000), 500) };
  btn.textContent = '■ Stop · 0:00'; status(withVideo ? 'Recording video. Press Stop and Whisper will listen.' : 'Recording. Press Stop and Whisper will listen.');
}
$('recA').onclick = () => record(false); $('recV').onclick = () => record(true);

async function takeMedia(file, andListen) {
  if (!isMedia(file)) { status("That file isn't a recording. Choose audio or video, or Open captions for .srt files.", 'err'); return; }
  ST.file = file; ST.base = file.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'captions';
  if (ST.url) URL.revokeObjectURL(ST.url); ST.url = URL.createObjectURL(file);
  const v = $('vid'); v.src = ST.url; ST.isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name); v.hidden = !ST.isVideo;
  $('drop').hidden = true; status('Opening ' + file.name + '…'); barTo(0);
  try { ST.audio = await decode16k(file); }
  catch (e) { status("This file's sound couldn't be opened here. Try .mp3, .m4a, .wav or .mp4.", 'err'); barTo(null); $('drop').hidden = !!ST.caps.length; return; }
  ST.dur = ST.audio.dur; ST.onset = onsets(envelope(ST.audio.pcm)); barTo(null);
  v.onloadedmetadata = () => { if (P.X.size === 'video' && v.videoWidth) { P.X.W = v.videoWidth; P.X.H = v.videoHeight; } fitStage(); };
  if (!andListen) { status(`${file.name} · ${short(ST.dur)}`); return; }
  await transcribe();
}

async function transcribe() {
  const job = ST.job = { cancel: false };
  snap(true); ST.caps = []; ST.words = []; SEL = { scope: 'caption', c: 0, ks: [] }; changed();
  barTo(0);
  try {
    if (P.wf) {
      status('whisperfile is listening…');
      const srt = await viaWhisperfile(P.wf, ST.audio); ST.caps = shape(wordsOf(readSubs(srt)), P.shape); ST.timing = 'estimated';
    } else {
      status('Getting the speech model ready…');
      const r = await listen(ST.audio, {
        acc: P.acc, lang: P.lang, translate: P.tr, words: P.words, job,
        onProgress: p => {
          barTo(p.frac);
          if (p.phase === 'model') status(`Getting the speech model ready · ${p.mb[0].toFixed(0)} of ${p.mb[1].toFixed(0)} MB (once only)`);
          else status(`Listening… ${short(p.at)} of ${short(p.dur)}${p.left != null ? ' · about ' + short(p.left) + ' left' : ''}${p.device === 'webgpu' ? ' · graphics chip' : ''}`);
        },
        onWords: list => { ST.words.push(...list); ST.caps = shape(ST.words, P.shape); renderList(); renderEdit(); }
      });
      ST.timing = r.timing;
    }
  } catch (e) {
    barTo(null);
    const m = String(e && e.message || e);
    status(/fetch|network|Failed|import|404/i.test(m) ? "The speech model couldn't be downloaded. The first time needs internet, or run tools/get-model.sh (see README)." : /memory/i.test(m) ? 'Out of memory. Choose Quick, or a shorter recording.' : 'Listening stopped: ' + m, 'err');
    return;
  }
  barTo(null); setTiming(); changed();
  status(ST.caps.length ? `${ST.caps.length} captions. Click any word to change it; the walls hold everything else.` : 'No speech was heard in that recording.', ST.caps.length ? 'ok' : 'err');
}

function openSubs(f) {
  const r = new FileReader();
  r.onload = () => {
    const caps = readSubs(r.result);
    try { const j = JSON.parse(r.result); if (j && j.kind === 'srtree-score' && j.look) Object.assign(P.S, j.look); } catch (e) {}
    if (!caps.length) { status('No captions were found in ' + f.name, 'err'); return; }
    snap(true); ST.caps = caps; SEL = { scope: 'caption', c: 0, ks: [] }; ST.timing = caps.some(c => c.words) ? 'heard' : 'estimated';
    if (!ST.file) ST.base = f.name.replace(/\.[^.]+$/, '');
    ST.dur = Math.max(ST.dur, caps[caps.length - 1].e + 1); $('drop').hidden = true;
    setTiming(); changed(); status(`Opened ${caps.length} captions from ${f.name}.` + (ST.audio ? '' : ' Drop the recording too, to hear it and sync.'));
  };
  r.readAsText(f);
}
function setTiming() { const b = $('timingBadge'); b.hidden = ST.timing === 'none'; b.className = 'badge ' + ST.timing; b.textContent = { heard: '✓ word times heard', estimated: '≈ word times estimated', mixed: '≈ some word times estimated' }[ST.timing] || ''; }

// ======================= stage + timeline =======================
const vid = $('vid'), view = $('view'), vg = view.getContext('2d'), tl = $('tl'), tg = tl.getContext('2d');
let clockPlaying = false, clockBase = 0, clockStart = 0, boxes = null;
const usingVid = () => ST.url && !vid.srcObject;
const now = () => usingVid() ? vid.currentTime : (clockPlaying ? clockBase + (performance.now() - clockStart) / 1000 : clockBase);
const endT = () => Math.max(ST.dur, ST.caps.length ? ST.caps[ST.caps.length - 1].e + 0.5 : 0, 1);
function seek(t) { t = clamp(t, 0, endT()); if (usingVid()) vid.currentTime = t; else { clockBase = t; clockStart = performance.now(); } }
const playing = () => usingVid() ? !vid.paused : clockPlaying;
function setPlay(p) { if (usingVid()) { p ? vid.play().catch(() => {}) : vid.pause(); } else { clockBase = now(); clockStart = performance.now(); clockPlaying = p; } $('play').textContent = p ? 'Pause' : 'Play'; }
$('play').onclick = () => setPlay(!playing()); vid.onended = () => $('play').textContent = 'Play';
$('prevC').onclick = () => pickCaption(SEL.c - 1, true); $('nextC').onclick = () => pickCaption(SEL.c + 1, true);

function fitStage() {
  const W = P.X.W, H = P.X.H, ar = $('arBox'); ar.width = W; ar.height = H; $('stage').style.setProperty('--ar', W / H);
  const scale = Math.min(1, 1280 / W); view.width = Math.round(W * scale); view.height = Math.round(H * scale);
  const r = tl.getBoundingClientRect(); tl.width = Math.round(r.width * devicePixelRatio) || 800; tl.height = Math.round(56 * devicePixelRatio);
}
addEventListener('resize', fitStage);
const capIndexAt = t => ST.caps.findIndex(c => t >= c.s && t <= c.e);

function frame() {
  const t = now(), i = capIndexAt(t);
  if (playing() && i >= 0 && i !== SEL.c && SEL.scope !== 'all') { SEL = { scope: 'caption', c: i, ks: [] }; renderEdit(); markList(); }
  // paused: show the caption fully in, so a style change is visible straight away
  if (!playing()) { const c = i >= 0 ? ST.caps[i] : cur(); boxes = drawCaption(vg, view.width, view.height, c, c ? Math.max(i >= 0 ? t : 0, heroTime(c, P.S)) : t, P.S); boxes && (boxes.cap = i >= 0 ? i : SEL.c); }
  else { boxes = drawCaption(vg, view.width, view.height, i >= 0 ? ST.caps[i] : null, t, P.S); boxes && (boxes.cap = i); }
  // outline the selected words on the video
  if (boxes && boxes.cap === SEL.c && SEL.scope === 'words') { vg.save(); vg.strokeStyle = '#2084ff'; vg.lineWidth = 2; vg.setLineDash([5, 4]); boxes.filter(b => SEL.ks.includes(b.k)).forEach(b => vg.strokeRect(b.x - 3, b.y - 2, b.w + 6, b.h + 4)); vg.restore(); }
  drawTL(t);
  $('tc').textContent = `${short(t)}.${Math.floor((t % 1) * 10)} / ${short(endT())}`;
  if (clockPlaying && t >= endT()) setPlay(false);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function drawTL(t) {
  const W = tl.width, H = tl.height, D = endT(), dpr = devicePixelRatio;
  tg.clearRect(0, 0, W, H);
  if (ST.onset) { tg.fillStyle = 'rgba(127,127,127,.35)'; const step = Math.max(1, Math.floor(ST.onset.length / W)); for (let x = 0; x < W; x++) { const j = Math.floor(x / W * D * RATE); let m = 0; for (let k = 0; k < step; k++) m = Math.max(m, ST.onset[j + k] || 0); const h = Math.min(1, m / 2) * H * 0.4; tg.fillRect(x, H - h, 1, h); } }
  ST.caps.forEach((c, i) => { const x0 = c.s / D * W, x1 = c.e / D * W; tg.fillStyle = i === SEL.c ? '#2084ff' : 'rgba(32,132,255,.38)'; tg.fillRect(x0, 6 * dpr, Math.max(2, x1 - x0 - 1), H * 0.42); });
  tg.fillStyle = '#e5383b'; tg.fillRect(t / D * W - dpr, 0, 2 * dpr, H);
}
tl.addEventListener('pointerdown', e => {
  const go = ev => { const r = tl.getBoundingClientRect(); seek((ev.clientX - r.left) / r.width * endT()); const i = capIndexAt(now()); if (i >= 0 && i !== SEL.c) { SEL = { scope: 'caption', c: i, ks: [] }; renderEdit(); markList(); refreshWall(); } };
  go(e); tl.setPointerCapture(e.pointerId); tl.onpointermove = go; tl.onpointerup = () => { tl.onpointermove = null; };
});
// click a word on the video to select it (shift = add a range, ⌘/ctrl = add one)
view.addEventListener('click', e => {
  if (!boxes || boxes.cap == null || boxes.cap < 0) return;
  const r = view.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * view.width, y = (e.clientY - r.top) / r.height * view.height;
  const hit = boxes.find(b => x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4);
  if (boxes.cap !== SEL.c) SEL = { scope: 'caption', c: boxes.cap, ks: [] };
  if (hit) selectWord(hit.k, e); else SEL = { scope: 'caption', c: SEL.c, ks: [] };
  renderEdit(); markList(); refreshWall();
});

// ======================= the words of one caption =======================
const parseT = s => { s = String(s).trim().replace(',', '.'); return s ? s.split(':').map(Number).reduce((a, b) => a * 60 + b, 0) : NaN; };
const fmtT = t => { const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(2).padStart(5, '0')}`; };
let anchor = null;
function selectWord(k, e) {
  if (SEL.scope === 'words' && e && e.shiftKey && anchor != null) { const a = Math.min(anchor, k), b = Math.max(anchor, k); SEL.ks = Array.from({ length: b - a + 1 }, (_, i) => a + i); }
  else if (SEL.scope === 'words' && e && (e.metaKey || e.ctrlKey)) { SEL.ks = SEL.ks.includes(k) ? SEL.ks.filter(x => x !== k) : [...SEL.ks, k].sort((a, b) => a - b); if (!SEL.ks.length) SEL.scope = 'caption'; anchor = k; }
  else { SEL.scope = 'words'; SEL.ks = [k]; anchor = k; }
  if (SEL.ks.length) SEL.scope = 'words';
}
function scopeLabel() {
  const c = cur(); if (!c) return 'nothing yet';
  if (SEL.scope === 'all') return `all ${ST.caps.length} captions`;
  if (SEL.scope === 'caption') return `caption ${SEL.c + 1}`;
  const lines = tokens(c.text), whole = lines.findIndex(l => l.length === SEL.ks.length && l.every((t, i) => t.k === SEL.ks[i]));
  if (whole >= 0) return `line ${whole + 1} of caption ${SEL.c + 1}`;
  return `${SEL.ks.length} word${SEL.ks.length > 1 ? 's' : ''} in caption ${SEL.c + 1}`;
}
function renderEdit() {
  const c = cur(); $('edit').hidden = !c; $('capCount').textContent = ST.caps.length ? ST.caps.length + ' captions' : '';
  if (!c) return;
  $('capNum').textContent = SEL.c + 1; $('tIn').value = fmtT(c.s); $('tOut').value = fmtT(c.e);
  const lines = tokens(c.text);
  $('scope').innerHTML = `Changes apply to: <b>${esc(scopeLabel())}</b> <button class="pill${SEL.scope === 'all' ? ' on' : ''}" data-s="all" type="button">All captions</button><button class="pill${SEL.scope === 'caption' ? ' on' : ''}" data-s="caption" type="button">This caption</button><button class="pill" data-s="allwords" type="button">Every word here</button>`;
  $('lines').innerHTML = lines.map((l, li) => {
    const on = SEL.scope === 'words' && l.every(t => SEL.ks.includes(t.k));
    return `<div class="lrow"><button class="lh${on ? ' on' : ''}" data-l="${li}" type="button" title="Select line ${li + 1}">L${li + 1}</button>` +
      l.map(t => { const fx = c.fx && c.fx[t.k]; return `<span class="chip${SEL.scope === 'words' && SEL.ks.includes(t.k) ? ' sel' : ''}${fx ? ' fx' : ''}${fx && fx.hide ? ' hid' : ''}" data-k="${t.k}" tabindex="0" role="button">${esc(t.w)}</span>`; }).join('') + '</div>';
  }).join('');
}
$('scope').onclick = e => {
  const b = e.target.closest('[data-s]'); if (!b) return;
  if (b.dataset.s === 'allwords') SEL = { scope: 'words', c: SEL.c, ks: E.flatWords(cur()).map(t => t.k) };
  else SEL = { scope: b.dataset.s, c: SEL.c, ks: [] };
  renderEdit(); refreshWall();
};
$('lines').addEventListener('click', e => {
  const lh = e.target.closest('.lh'), ch = e.target.closest('.chip');
  if (lh) { const ks = E.lineWords(cur(), +lh.dataset.l); if (e.shiftKey && SEL.scope === 'words') SEL.ks = [...new Set([...SEL.ks, ...ks])].sort((a, b) => a - b); else SEL = { scope: 'words', c: SEL.c, ks }; renderEdit(); refreshWall(); return; }
  if (ch && !ch.querySelector('input')) { selectWord(+ch.dataset.k, e); renderEdit(); refreshWall(); }
});
$('lines').addEventListener('dblclick', e => { const ch = e.target.closest('.chip'); if (ch) editChip(+ch.dataset.k); });
function editChip(k) {
  const ch = document.querySelector(`#lines .chip[data-k="${k}"]`); if (!ch) return;
  const old = ch.textContent; ch.innerHTML = `<input value="${esc(old)}" size="${Math.max(3, old.length)}" aria-label="Change this word">`;
  const inp = ch.querySelector('input'); inp.focus(); inp.select();
  let done = false;
  const commit = ok => { if (done) return; done = true; if (ok && inp.value !== old) { snap(true); E.editWord(cur(), k, inp.value); const n = E.flatWords(cur()).length; SEL.ks = SEL.ks.filter(x => x < n); if (!SEL.ks.length) SEL.scope = 'caption'; changed(); } else renderEdit(); };
  inp.oninput = () => inp.size = Math.max(3, inp.value.length);
  inp.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); commit(true); } if (ev.key === 'Escape') commit(false); if (ev.key === 'Tab') { ev.preventDefault(); commit(true); const nk = k + (ev.shiftKey ? -1 : 1); if (nk >= 0 && nk < E.flatWords(cur()).length) { SEL = { scope: 'words', c: SEL.c, ks: [nk] }; renderEdit(); editChip(nk); } } };
  inp.onblur = () => commit(true);
}
$('tIn').onchange = () => { const v = parseT($('tIn').value), c = cur(); if (!isNaN(v)) { snap(true); c.s = clamp(v, 0, c.e - 0.05); changed({ keepWall: true }); } else renderEdit(); };
$('tOut').onchange = () => { const v = parseT($('tOut').value), c = cur(); if (!isNaN(v)) { snap(true); c.e = Math.max(c.s + 0.05, v); changed({ keepWall: true }); } else renderEdit(); };
$('inHere').onclick = () => { const c = cur(); snap(true); c.s = clamp(now(), 0, c.e - 0.05); changed({ keepWall: true }); };
$('outHere').onclick = () => { const c = cur(); snap(true); c.e = Math.max(c.s + 0.05, now()); changed({ keepWall: true }); };
$('nudgeM').onclick = () => { snap(true); shiftCaps([cur()], -0.1); changed({ keepWall: true }); };
$('nudgeP').onclick = () => { snap(true); shiftCaps([cur()], 0.1); changed({ keepWall: true }); };

// the quick actions: one tap, applied to the current selection
function act(a) {
  const c = cur(); if (!c) return;
  const ks = SEL.scope === 'words' ? SEL.ks : [], first = ks[0];
  const style = (key, fn) => { snap(true); const v = fn(E.readStyle(P.S, ST.caps, SEL, key)); E.writeStyle(P.S, ST.caps, SEL, key, v); changed(); };
  switch (a) {
    case 'edit': if (first == null) { status('Select a word first (click it, or click it on the video).'); return; } editChip(first); return;
    case 'break': if (!first) { status('Select the word that should start the new line.'); return; } snap(true); E.toggleBreak(c, first); SEL.ks = [first]; changed(); return;
    case 'split': if (!first) { status('Select the word the new caption should start with.'); return; } snap(true); if (E.splitCaption(ST.caps, SEL.c, first)) { SEL = { scope: 'caption', c: SEL.c + 1, ks: [] }; changed(); } return;
    case 'join': snap(true); if (E.joinNext(ST.caps, SEL.c)) changed(); return;
    case 'del':
      snap(true);
      if (ks.length) { E.deleteWords(c, ks); if (!E.flatWords(c).length) ST.caps.splice(SEL.c, 1); }
      else ST.caps.splice(SEL.c, 1);
      SEL = { scope: 'caption', c: clamp(SEL.c, 0, Math.max(0, ST.caps.length - 1)), ks: [] }; changed(); return;
    case 'bold': return style('weight', w => (w >= 800 ? 600 : w >= 700 ? 800 : 700));
    case 'ital': return style('italic', v => !v);
    case 'big': return SEL.scope === 'words' ? style('scale', v => +((v || 1) * 1.2).toFixed(3)) : style('size', v => +Math.min(0.2, v * 1.15).toFixed(4));
    case 'small': return SEL.scope === 'words' ? style('scale', v => +((v || 1) / 1.2).toFixed(3)) : style('size', v => +Math.max(0.02, v / 1.15).toFixed(4));
    case 'upper': return style('caseMode', v => v === 'upper' ? 'as' : 'upper');
    case 'hide': if (!ks.length) { status('Hide works on words: select some first.'); return; } return style('hide', v => !v);
    case 'clear': snap(true); E.clearStyle(ST.caps, SEL); if (SEL.scope === 'all') Object.assign(P.S, DEFAULT_STYLE); changed(); return;
  }
}
$('acts').onclick = e => { const b = e.target.closest('[data-a]'); if (b) act(b.dataset.a); };
$('quickColor').oninput = e => { snap(); E.writeStyle(P.S, ST.caps, SEL, 'color', e.target.value); changed(); };

addEventListener('keydown', e => {
  if (e.target.closest('input,select,textarea,[contenteditable]')) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? restore(REDO, UNDO) : restore(UNDO, REDO); return; }
  if (e.key === 'Escape') { corner(null); return; }
  if (e.code === 'Space') { e.preventDefault(); setPlay(!playing()); return; }
  const n = cur() ? E.flatWords(cur()).length : 0;
  if (SEL.scope === 'words' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); const k = clamp((e.key === 'ArrowRight' ? Math.max(...SEL.ks) + 1 : Math.min(...SEL.ks) - 1), 0, n - 1); selectWord(k, e); renderEdit(); refreshWall(); return; }
  if (e.key === 'Enter' && SEL.scope === 'words') { e.preventDefault(); editChip(SEL.ks[0]); return; }
  if ((e.key === 'Backspace' || e.key === 'Delete') && SEL.scope === 'words') { e.preventDefault(); act('del'); }
});

// ======================= left wall: every caption =======================
function renderList() {
  const L = $('clist'), keep = L.scrollTop;
  L.innerHTML = ST.caps.map((c, i) => `<div class="crow${i === SEL.c ? ' sel' : ''}" data-i="${i}"><span class="cn">${i + 1}</span><span class="ct">${esc(c.text)}</span><span class="cm">${fmtT(c.s)} → ${fmtT(c.e)}${c.look || c.fx ? ' · styled' : ''}</span></div>`).join('');
  L.scrollTop = keep;
}
function markList() { document.querySelectorAll('#clist .crow').forEach(r => r.classList.toggle('sel', +r.dataset.i === SEL.c)); const r = document.querySelector(`#clist .crow[data-i="${SEL.c}"]`); r && r.scrollIntoView({ block: 'nearest' }); }
function pickCaption(i, jump) { if (!ST.caps.length) return; SEL = { scope: 'caption', c: clamp(i, 0, ST.caps.length - 1), ks: [] }; if (jump) seek(ST.caps[SEL.c].s); renderEdit(); markList(); refreshWall(); }
$('clist').onclick = e => { const r = e.target.closest('.crow'); if (r) pickCaption(+r.dataset.i, true); };
$('replGo').onclick = () => { const f = $('findIn').value; if (!f) return; snap(true); const n = E.findReplace(ST.caps, f, $('replIn').value); changed(); status(n ? `Replaced ${n} time${n > 1 ? 's' : ''}.` : `“${f}” wasn't found.`); };

// ======================= right wall: settings as orbs =======================
function controls(host, schema, get, set, { dimFor } = {}) {
  for (const [title, items] of schema) {
    const sec = document.createElement('div'); sec.className = 'sec'; sec.innerHTML = `<h4>${title}</h4>`;
    for (const it of items) {
      const row = document.createElement('label'); row.className = 'ctl' + (['seg', 'toggle', 'select'].includes(it.t) ? ' stack' : '');
      if (dimFor && dimFor(it.k)) row.classList.add('dim');
      if (it.ov && it.ov(it.k)) row.classList.add('ov');
      row.innerHTML = `<span>${it.l}</span>`;
      const v = get(it.k); let el, out = document.createElement('output');
      if (it.t === 'range') { el = Object.assign(document.createElement('input'), { type: 'range', min: it.min, max: it.max, step: it.step, value: v }); out.textContent = it.f(+v); el.oninput = () => { out.textContent = it.f(+el.value); set(it.k, +el.value); }; }
      else if (it.t === 'color') { el = Object.assign(document.createElement('input'), { type: 'color', value: v }); el.oninput = () => set(it.k, el.value); }
      else if (it.t === 'toggle') { el = document.createElement('div'); el.className = 'seg'; el.innerHTML = `<button type="button" class="${v ? '' : 'on'}">Off</button><button type="button" class="${v ? 'on' : ''}">On</button>`; el.onclick = e => { if (e.target.tagName === 'BUTTON') set(it.k, e.target.textContent === 'On', true); }; }
      else if (it.t === 'seg') { el = document.createElement('div'); el.className = 'seg'; el.innerHTML = it.o.map(([val, l]) => `<button type="button" data-v="${val}" class="${String(v) === String(val) ? 'on' : ''}">${l}</button>`).join(''); el.onclick = e => { const b = e.target.closest('button'); if (b) set(it.k, it.o.find(([val]) => String(val) === b.dataset.v)[0], true); }; }
      else if (it.t === 'select') { el = document.createElement('select'); el.innerHTML = it.o.map(([val, l]) => `<option value="${val}">${l}</option>`).join(''); el.value = v; el.onchange = () => set(it.k, el.value, true); }
      else if (it.t === 'number') { el = Object.assign(document.createElement('input'), { type: 'number', min: it.min, max: it.max, step: it.step || 1, value: v }); el.onchange = () => set(it.k, clamp(+el.value || it.min, it.min, it.max), true); }
      row.append(el, out); sec.appendChild(row);
    }
    host.appendChild(sec);
  }
}
// look controls read and write at the selection's scope (all · caption · line · words)
function lookPanel(host, schema) {
  const note = document.createElement('p'); note.className = 'note';
  note.innerHTML = SEL.scope === 'words' ? 'Words take type, colour and hide. Faded settings belong to the whole caption: pick <b>This caption</b> on the back wall.' : SEL.scope === 'caption' ? 'Only this caption changes. ● marks its own settings. "Clear style" goes back to the look of all captions.' : 'Changes every caption that has no style of its own.';
  host.appendChild(note);
  controls(host, schema, k => E.readStyle(P.S, ST.caps, SEL, k),
    (k, v, rebuild) => { snap(); E.writeStyle(P.S, ST.caps, SEL, k, v); persist(); renderEdit(); if (rebuild) refreshWall(); },
    { dimFor: k => SEL.scope === 'words' && !WORD_KEYS.includes(k) });
  host.querySelectorAll('.ctl').forEach((row, i) => { const it = schema.flatMap(s => s[1])[i]; if (it && E.isOverride(ST.caps, SEL, it.k)) row.classList.add('ov'); });
}
const pct = v => Math.round(v * 100) + '%';
const PKG = [
  { id: 'listen', label: 'Listen', glyph: '◉', c: '#2084ff', build: buildListen },
  { id: 'time', label: 'Time', glyph: '◷', c: '#12a594', build: buildTime },
  { id: 'fix', label: 'Fix', glyph: '✎', c: '#e8a10c', build: buildFix },
  { id: 'type', label: 'Type', glyph: 'Aa', c: '#7a3fd1', build: h => lookPanel(h, [['Typeface', [
      { k: 'font', l: 'Typeface', t: 'select', o: FONTS.map(f => [f.id, f.label]) }, { k: 'weight', l: 'Weight', t: 'seg', o: [[600, 'Semi'], [700, 'Bold'], [800, 'Extra']] },
      { k: 'italic', l: 'Italic', t: 'toggle' }, { k: 'caseMode', l: 'Case', t: 'seg', o: [['as', 'As said'], ['upper', 'UPPER'], ['lower', 'lower']] }]],
    ['Size', [{ k: 'size', l: 'Caption size', t: 'range', min: 0.02, max: 0.2, step: 0.005, f: v => (Math.round(v * 1000) / 10) + '% h' },
      { k: 'scale', l: 'Word scale', t: 'range', min: 0.4, max: 3, step: 0.05, f: v => '×' + (+v).toFixed(2) },
      { k: 'track', l: 'Letter spacing', t: 'range', min: -8, max: 30, step: 0.5, f: v => v }, { k: 'lead', l: 'Line height', t: 'range', min: 0.8, max: 1.8, step: 0.02, f: v => (+v).toFixed(2) }]]]) },
  { id: 'colour', label: 'Colour', glyph: '◐', c: '#e6307f', build: h => lookPanel(h, [['Letters', [{ k: 'color', l: 'Letters', t: 'color' }, { k: 'outline', l: 'Outline', t: 'color' }, { k: 'outlineW', l: 'Outline width', t: 'range', min: 0, max: 0.25, step: 0.005, f: pct }]],
    ['Glow', [{ k: 'glowColor', l: 'Glow', t: 'color' }, { k: 'glow', l: 'Glow amount', t: 'range', min: 0, max: 1.5, step: 0.02, f: v => (+v).toFixed(2) }]],
    ['Shadow', [{ k: 'shadowColor', l: 'Shadow', t: 'color' }, { k: 'shadowAlpha', l: 'Strength', t: 'range', min: 0, max: 1, step: 0.02, f: pct }, { k: 'shadowBlur', l: 'Softness', t: 'range', min: 0, max: 0.8, step: 0.01, f: v => (+v).toFixed(2) }]]]) },
  { id: 'plate', label: 'Plate', glyph: '▭', c: '#4b5a72', build: h => lookPanel(h, [['Plate behind the words', [{ k: 'plate', l: 'Plate', t: 'toggle' }, { k: 'plateColor', l: 'Colour', t: 'color' },
    { k: 'plateAlpha', l: 'Strength', t: 'range', min: 0, max: 1, step: 0.02, f: pct }, { k: 'platePad', l: 'Padding', t: 'range', min: 0.05, max: 1, step: 0.01, f: v => (+v).toFixed(2) }, { k: 'plateRadius', l: 'Corners', t: 'range', min: 0, max: 1, step: 0.01, f: v => (+v).toFixed(2) }]]]) },
  { id: 'place', label: 'Place', glyph: '✛', c: '#1e9f48', build: h => lookPanel(h, [['Where it sits', [{ k: 'align', l: 'Align', t: 'seg', o: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] },
    { k: 'x', l: 'Across', t: 'range', min: 0.05, max: 0.95, step: 0.005, f: pct }, { k: 'y', l: 'Down', t: 'range', min: 0.08, max: 0.98, step: 0.005, f: pct }, { k: 'maxWidth', l: 'Widest line', t: 'range', min: 0.3, max: 1, step: 0.01, f: pct }]]]) },
  { id: 'motion', label: 'Motion', glyph: '∿', c: '#f06a00', build: h => lookPanel(h, [['Arrive and leave', [{ k: 'animIn', l: 'Arrives', t: 'seg', o: [['none', 'Cut'], ['fade', 'Fade'], ['rise', 'Rise'], ['pop', 'Pop'], ['words', 'Word by word']] },
    { k: 'animOut', l: 'Leaves', t: 'seg', o: [['none', 'Cut'], ['fade', 'Fade']] }, { k: 'animDur', l: 'Fade time', t: 'range', min: 0, max: 0.8, step: 0.01, f: v => (+v).toFixed(2) + ' s' }]],
    ['Light each word as it is said', [{ k: 'karaoke', l: 'Light words', t: 'toggle' }, { k: 'karaokeColor', l: 'Lit colour', t: 'color' }, { k: 'dimUnsaid', l: 'Unsaid words', t: 'range', min: 0, max: 1, step: 0.02, f: pct }]]]) },
  { id: 'export', label: 'Export', glyph: '⇪', c: '#3b4bd8', build: buildExport },
  { id: 'files', label: 'Files', glyph: '⌂', c: '#0e7490', build: buildFiles }
];
let openPkg = null;
function refreshWall() {
  const h = $('wallRin'); const keep = h.scrollTop; h.innerHTML = '';
  if (!openPkg) {
    h.innerHTML = `<div class="walltitle"><h3>Settings</h3><span class="applies">applies to <b>${esc(scopeLabel())}</b></span></div><div class="orbs">${PKG.map(p => `<button class="orb" type="button" data-p="${p.id}" style="--c:${p.c}"><span>${p.glyph}</span><b>${p.label}</b></button>`).join('')}</div>
      <p class="note">Select a word, a line (L1, L2), a caption or <b>All captions</b> on the back wall: Type, Colour, Plate, Place and Motion change exactly that.</p>`;
    return;
  }
  const p = PKG.find(x => x.id === openPkg);
  const head = document.createElement('div'); head.className = 'walltitle';
  head.innerHTML = `<button class="orb small" type="button" data-back style="--c:${p.c}" title="All settings"><span>${p.glyph}</span><b></b></button><div><h3>${p.label}</h3><div class="applies">applies to <b>${esc(scopeLabel())}</b> · <a href="#" data-back>all settings</a></div></div>`;
  h.appendChild(head); p.build(h); h.scrollTop = keep;
}
$('wallRin').addEventListener('click', e => {
  const o = e.target.closest('[data-p]'); if (o) { openPkg = o.dataset.p; refreshWall(); $('wallRin').scrollTop = 0; return; }
  if (e.target.closest('[data-back]')) { e.preventDefault(); openPkg = null; refreshWall(); }
});

// ---- Listen package ----
function buildListen(h) {
  const s = document.createElement('div'); s.className = 'sec';
  s.innerHTML = `<h4>Bring in sound</h4><div class="btns"><button class="pill blue" data-x="pick" type="button">Choose a recording</button><button class="pill" data-x="recA" type="button">● Record voice</button><button class="pill" data-x="recV" type="button">● Record video</button><button class="pill" data-x="subs" type="button">Open captions</button>${ST.audio ? '<button class="pill" data-x="again" type="button">Listen again</button>' : ''}</div>`;
  s.onclick = e => { const x = e.target.dataset.x; if (x === 'pick') $('fileIn').click(); if (x === 'subs') $('subsIn').click(); if (x === 'recA') record(false); if (x === 'recV') record(true); if (x === 'again' && ST.audio) transcribe(); };
  h.appendChild(s);
  controls(h, [['How Whisper listens', [
    { k: 'lang', l: 'Language', t: 'select', o: [['en', 'English'], ['auto', 'Detect it'], ['es', 'Spanish'], ['fr', 'French'], ['pt', 'Portuguese'], ['de', 'German'], ['it', 'Italian'], ['nl', 'Dutch'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['pl', 'Polish'], ['tr', 'Turkish'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['he', 'Hebrew']] },
    { k: 'acc', l: 'Accuracy', t: 'seg', o: [['quick', 'Quick'], ['balanced', 'Balanced'], ['best', 'Most accurate']] },
    { k: 'words', l: 'Time every word', t: 'toggle' }, ...(P.lang !== 'en' ? [{ k: 'tr', l: 'Translate to English', t: 'toggle' }] : [])]]],
    k => P[k], (k, v, rb) => { P[k] = v; save(k, v); if (rb) refreshWall(); });
  const n = document.createElement('p'); n.className = 'note';
  n.textContent = `${P.acc === 'quick' ? 'Quick: smallest, fast, can mishear names.' : P.acc === 'balanced' ? 'Balanced: good for most recordings.' : 'Most accurate: slower on older computers.'} About ${MODELS[P.acc].mb} MB, downloaded once. ` + (P.words ? 'Word timing: Whisper times each word; if it fails it falls back to letter-count timing, and the badge says so.' : '');
  h.appendChild(n);
  const w = document.createElement('div'); w.className = 'sec';
  w.innerHTML = `<h4>whisperfile on this computer</h4><p class="note">Mozilla's one-file Whisper. Faster on long recordings; sound still never leaves your computer.</p><div class="findrow"><input id="wfUrl" placeholder="http://127.0.0.1:8080" value="${esc(P.wf || '')}"><button class="pill" id="wfGo" type="button">${P.wf ? 'Disconnect' : 'Connect'}</button></div>`;
  h.appendChild(w);
  w.querySelector('#wfGo').onclick = async () => {
    if (P.wf) { P.wf = ''; save('wf', ''); refreshWall(); return; }
    const base = w.querySelector('#wfUrl').value.trim().replace(/\/+$/, ''); if (!base) return;
    try { const r = await fetch(base + '/health', { cache: 'no-store' }); if (!r.ok) throw 0; P.wf = base; save('wf', base); status('whisperfile connected.', 'ok'); refreshWall(); } catch (e) { status('No answer from whisperfile at that address.', 'err'); }
  };
}
// ---- Time package ----
function buildTime(h) {
  const s = document.createElement('div'); s.className = 'sec';
  s.innerHTML = `<h4>Line up with the voice</h4><div class="btns"><button class="pill" data-x="sync" type="button">Find the sync</button><button class="pill" data-x="snap" type="button">Snap to voice</button><button class="pill" data-x="m" type="button">All −0.1 s</button><button class="pill" data-x="p" type="button">All +0.1 s</button></div>
    <p class="note"><b>Find the sync</b> moves everything together (from Clean Copy). <b>Snap to voice</b> moves each caption start onto the nearest burst of voice.</p>`;
  s.onclick = e => {
    const x = e.target.dataset.x; if (!x) return;
    if ((x === 'sync' || x === 'snap') && !ST.onset) { status('Drop the recording first: sync listens to it.', 'err'); return; }
    snap(true);
    if (x === 'sync') { const r = findShift(wordsOf(ST.caps), ST.onset, 30), d = -r.shift; shiftCaps(ST.caps, d); status((r.z > 5 ? 'Synced: ' : 'Best guess, check by ear: ') + `everything moved ${d >= 0 ? '+' : ''}${d.toFixed(2)} s.`, r.z > 5 ? 'ok' : ''); }
    if (x === 'snap') { const m = snapCaps(ST.caps, ST.onset); status(m.length ? `${m.length} caption starts moved onto the voice.` : 'Every caption already starts on the voice.'); }
    if (x === 'm') shiftCaps(ST.caps, -0.1); if (x === 'p') shiftCaps(ST.caps, 0.1);
    changed({ keepWall: true });
  };
  h.appendChild(s);
  controls(h, [['Caption shape', [
    { k: 'maxChars', l: 'Letters a line', t: 'range', min: 12, max: 64, step: 1, f: v => v }, { k: 'maxLines', l: 'Lines', t: 'range', min: 1, max: 3, step: 1, f: v => v },
    { k: 'maxSec', l: 'Longest', t: 'range', min: 1, max: 10, step: 0.5, f: v => v + ' s' }]]], k => P.shape[k], (k, v) => { P.shape[k] = v; save('shape', P.shape); });
  const r = document.createElement('div'); r.className = 'btns';
  r.innerHTML = `<button class="pill blue" type="button">Reshape all captions</button>`; r.querySelector('button').onclick = () => { snap(true); ST.caps = shape(wordsOf(ST.caps), P.shape); SEL = { scope: 'caption', c: 0, ks: [] }; changed({ keepWall: true }); status(`Reshaped into ${ST.caps.length} captions. Styles of single captions are cleared by reshaping.`); };
  h.appendChild(r);
  const n = document.createElement('p'); n.className = 'note'; n.textContent = '42 letters × 2 lines × 6 s is the usual subtitle shape. 1 line and about 20 letters reads like social captions.'; h.appendChild(n);
}
// ---- Fix package ----
function buildFix(h) {
  const s = document.createElement('div'); s.className = 'sec';
  s.innerHTML = `<h4>Find and replace, everywhere</h4><div class="findrow"><input id="fx1" placeholder="Find"><input id="fx2" placeholder="Replace with"></div><div class="btns"><button class="pill blue" data-x="repl" type="button">Replace all</button></div>
   <h4>Clean up</h4><div class="btns"><button class="pill" data-x="filler" type="button">Remove um / uh / erm</button><button class="pill" data-x="empty" type="button">Remove empty captions</button></div>
   <h4>Letters of the selection</h4><div class="btns"><button class="pill" data-x="Upper" type="button">UPPER</button><button class="pill" data-x="lower" type="button">lower</button><button class="pill" data-x="title" type="button">Title</button></div>
   <p class="note">Every change can be undone (⌘Z). Keys on the back wall: ← → move between words, Enter edits, Delete removes, Space plays.</p>`;
  s.onclick = e => {
    const x = e.target.dataset.x; if (!x) return; snap(true);
    if (x === 'repl') { const f = s.querySelector('#fx1').value; if (!f) return; const n = E.findReplace(ST.caps, f, s.querySelector('#fx2').value); status(n ? `Replaced ${n} time${n > 1 ? 's' : ''}.` : `“${f}” wasn't found.`); }
    if (x === 'filler') { let n = 0; for (const w of ['um', 'uh', 'erm', 'uhm', 'umm']) n += E.findReplace(ST.caps, w + ',', '') + E.findReplace(ST.caps, w, ''); status(`Removed ${n} filler word${n === 1 ? '' : 's'}.`); }
    if (x === 'empty') { const b = ST.caps.length; ST.caps = ST.caps.filter(c => c.text.trim()); status(`Removed ${b - ST.caps.length} empty caption${b - ST.caps.length === 1 ? '' : 's'}.`); }
    if (['Upper', 'lower', 'title'].includes(x)) {
      const targets = SEL.scope === 'all' ? ST.caps.map((c, i) => [c, E.flatWords(c).map(t => t.k)]) : [[cur(), SEL.scope === 'words' ? SEL.ks : E.flatWords(cur()).map(t => t.k)]];
      targets.forEach(([c, ks]) => E.setCase(c, ks, x === 'Upper' ? 'upper' : x));
    }
    SEL.c = clamp(SEL.c, 0, Math.max(0, ST.caps.length - 1)); changed({ keepWall: true });
  };
  h.appendChild(s);
}
// ---- Files package ----
async function saveBlob(blob, name) {
  if (IN_VIEWER) { try { const dl = await window.claude.use('downloads'); if (dl) { await dl.save({ filename: name, data: blob }); return; } } catch (e) {} }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
function buildFiles(h) {
  const s = document.createElement('div'); s.className = 'sec';
  s.innerHTML = `<h4>Keep your work</h4><div class="btns"><button class="pill blue" data-x="srt" type="button">Save .srt</button><button class="pill" data-x="json" type="button">Save project (.json)</button><button class="pill" data-x="open" type="button">Open .srt / .json</button></div>
   <p class="note">The .srt has the words and times. The project .json keeps everything: word times, every caption's look and every word's style. Open it here to carry on.</p>
   <h4>Start over</h4><div class="btns"><button class="pill" data-x="new" type="button">Clear captions</button></div>
   <p class="note">SRTREE v${VERSION} · free and open source · nothing leaves this computer.</p>`;
  s.onclick = async e => {
    const x = e.target.dataset.x;
    if (x === 'srt') saveBlob(new Blob([toSRT(ST.caps)], { type: 'text/plain' }), ST.base + '.srt');
    if (x === 'json') saveBlob(new Blob([toScore(ST.caps, { look: P.S, timing: ST.timing, source: { name: ST.file ? ST.file.name : null } })], { type: 'application/json' }), ST.base + '.json');
    if (x === 'open') $('subsIn').click();
    if (x === 'new') { snap(true); ST.caps = []; SEL = { scope: 'caption', c: 0, ks: [] }; $('drop').hidden = !!ST.file; changed(); }
  };
  h.appendChild(s);
}
// ---- Export package ----
const fmtOK = f => f.id === 'webm' ? canWebmAlpha() : f.id === 'mp4' ? canMp4() : true;
const bgValue = () => P.X.bg === 'custom' ? P.X.bgCustom : P.X.bg;
function buildExport(h) {
  const f = FORMATS.find(x => x.id === P.X.format);
  if (f.alpha === 'none' && P.X.bg === 'none') P.X.bg = '#00b140';
  if ((f.id === 'png' || f.id === 'gif') && P.X.scope === 'timeline') P.X.scope = 'all';
  const s = document.createElement('div'); s.className = 'sec';
  s.innerHTML = `<h4>Format</h4><p class="note">🟢 full transparency · 🟡 on/off · ⚪ solid background</p><div class="fmts">${FORMATS.map(x => `<button type="button" class="fmt${x.id === P.X.format ? ' on' : ''}" data-f="${x.id}" ${fmtOK(x) ? '' : 'disabled'}><b>${x.label}</b><span class="al">${x.alpha === '—' ? 'text' : ALPHA_LABEL[x.alpha]}</span><small>${x.note}${fmtOK(x) ? '' : ' Not in this browser.'}</small></button>`).join('')}</div>`;
  s.onclick = e => { const b = e.target.closest('.fmt'); if (b && !b.disabled) { P.X.format = b.dataset.f; save('exp', P.X); refreshWall(); } };
  h.appendChild(s);
  if (f.group !== 'words') controls(h, [
    ['What', [{ k: 'scope', l: 'Which', t: 'seg', o: [['one', `Caption ${SEL.c + 1}`], ['all', 'Each caption'], ...(f.id !== 'png' && f.id !== 'gif' ? [['timeline', 'Whole timeline']] : [])] }]],
    ['Frame', [{ k: 'size', l: 'Canvas', t: 'select', o: [...SIZES.map(z => [z.id, z.label]), ['video', 'Same as the video'], ['custom', 'Custom']] },
      { k: 'W', l: 'Width', t: 'number', min: 64, max: 7680, step: 2 }, { k: 'H', l: 'Height', t: 'number', min: 64, max: 4320, step: 2 },
      ...(f.id !== 'png' ? [{ k: 'fps', l: 'Frames a second', t: 'seg', o: [[12, '12'], [15, '15'], [24, '24'], [25, '25'], [30, '30'], [50, '50'], [60, '60']] }] : []),
      ...(P.X.scope !== 'timeline' ? [{ k: 'crop', l: 'Crop to the words', t: 'toggle' }] : [])]],
    ['Background', [{ k: 'bg', l: 'Behind the words', t: 'seg', o: [...(f.alpha !== 'none' ? [['none', 'See-through']] : []), ['#00b140', 'Green'], ['#0047bb', 'Blue'], ['#000000', 'Black'], ['#ffffff', 'White'], ['custom', 'Colour']] },
      { k: 'bgCustom', l: 'Colour', t: 'color' }, ...(f.id === 'gif' ? [{ k: 'gifMatte', l: 'GIF edge colour', t: 'color' }] : [])]],
    ...(f.id !== 'png' ? [['Timing', [{ k: 'padBefore', l: 'Empty before', t: 'range', min: 0, max: 2, step: 0.05, f: v => (+v).toFixed(2) + ' s' }, { k: 'padAfter', l: 'Empty after', t: 'range', min: 0, max: 2, step: 0.05, f: v => (+v).toFixed(2) + ' s' },
      ...(f.id === 'mp4' ? [{ k: 'withAudio', l: 'Include the sound', t: 'toggle' }] : [])]]] : [])
  ], k => P.X[k], (k, v, rb) => {
    P.X[k] = v;
    if (k === 'size') { if (v === 'video' && vid.videoWidth) { P.X.W = vid.videoWidth; P.X.H = vid.videoHeight; } else if (/^\d+x\d+$/.test(v)) [P.X.W, P.X.H] = v.split('x').map(Number); fitStage(); }
    if (k === 'W' || k === 'H') { P.X.size = 'custom'; fitStage(); }
    save('exp', P.X); if (rb || k === 'W' || k === 'H') refreshWall(); else updatePlan();
  });
  const go = document.createElement('div'); go.className = 'sec';
  go.innerHTML = `<div class="note" id="plan"></div><div class="btns"><button class="pill blue" id="expGo" type="button">Export</button><button class="pill" id="expStop" type="button" hidden>Stop</button></div><div class="bar" id="expBar" hidden><i id="expBarI"></i></div><div class="note" id="expStat"></div><div class="note result" id="expResult"></div>
   <p class="note">Pictures and video come as a .zip with <code>manifest.json</code> (times, text, frames, crop x/y, every style), the matching <code>captions.srt</code> and a README with the ffmpeg line for ProRes 4444.</p>`;
  h.appendChild(go); go.querySelector('#expGo').onclick = doExport; updatePlan();
}
function updatePlan() {
  const el = $('plan'); if (!el) return; const f = FORMATS.find(x => x.id === P.X.format);
  if (!ST.caps.length) { el.textContent = 'Nothing to export yet.'; return; }
  if (f.group === 'words') { el.innerHTML = `<b>${ST.caps.length} captions</b> → ${esc(ST.base)}.${f.ext}`; return; }
  const p = plan({ caps: ST.caps, sel: SEL.c, scope: P.X.scope, format: P.X.format, fps: P.X.fps, padBefore: P.X.padBefore, padAfter: P.X.padAfter });
  const which = P.X.scope === 'one' ? `caption ${SEL.c + 1}` : P.X.scope === 'all' ? `${ST.caps.length} captions, one file each` : 'the whole timeline as one file';
  const mb = f.id === 'pngseq' ? p.frames * P.X.W * P.X.H * 0.03 / 1048576 : f.id === 'gif' ? p.frames * P.X.W * P.X.H * 0.05 / 1048576 : f.id === 'png' ? p.pieces * P.X.W * P.X.H * 0.03 / 1048576 : p.seconds * P.X.W * P.X.H * P.X.fps * 0.15 / 8 / 1048576;
  el.innerHTML = `<b>${which}</b> · ${P.X.W}×${P.X.H}${f.id !== 'png' ? ` · ${P.X.fps} fps · ${p.frames} frames · ${p.seconds.toFixed(1)} s` : ''} · ${bgValue() === 'none' ? 'see-through' : 'background ' + bgValue()} · about ${mb < 1 ? '<1' : Math.round(mb)} MB${p.realtime ? ` · <b>records in real time (${Math.ceil(p.seconds)} s)</b>` : ''}`;
}
async function doExport() {
  if (!ST.caps.length) return;
  await document.fonts.ready;
  const job = { cancel: false }, stat = $('expStat');
  $('expGo').disabled = true; $('expStop').hidden = false; $('expBar').hidden = false; $('expResult').textContent = '';
  $('expStop').onclick = () => { job.cancel = true; stat.textContent = 'Stopping…'; };
  const t0 = performance.now();
  try {
    const r = await runExport({
      caps: ST.caps, sel: SEL.c, scope: P.X.scope, format: P.X.format, W: P.X.W, H: P.X.H, fps: P.X.fps, crop: P.X.crop && P.X.scope !== 'timeline',
      bg: bgValue(), S: { ...P.S }, padBefore: P.X.padBefore, padAfter: P.X.padAfter, gifMatte: P.X.gifMatte, withAudio: P.X.withAudio,
      audio: ST.audio && ST.audio.full, srcName: ST.file ? ST.file.name : null, duration: ST.dur || null, timing: ST.timing, base: ST.base, job,
      onProgress: (msg, frac) => { stat.textContent = msg; $('expBarI').style.width = (clamp(frac || 0, 0, 1) * 100).toFixed(1) + '%'; }
    });
    if (job.cancel) stat.textContent = 'Stopped. Nothing was saved.';
    else {
      await saveBlob(r.blob, r.name);
      stat.textContent = `Saved ${r.name} · ${(r.blob.size / 1048576).toFixed(r.blob.size > 1048576 ? 1 : 2)} MB · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
      const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = r.name; a.textContent = 'Download again'; $('expResult').appendChild(a);
      status('Exported ' + r.name, 'ok');
    }
  } catch (e) { stat.textContent = 'Export stopped: ' + (e && e.message || e); console.error(e); }
  $('expGo').disabled = false; $('expStop').hidden = true; setTimeout(() => { const b = $('expBar'); if (b) b.hidden = true; }, 800);
}

// ---------- start ----------
fitStage(); refreshWall();
const last = load('lastCaps', null);
if (last && last.caps && last.caps.length) { ST.caps = last.caps; ST.timing = last.timing || 'estimated'; ST.base = last.base || 'captions'; ST.dur = ST.caps[ST.caps.length - 1].e + 1; $('drop').hidden = true; setTiming(); changed(); status(`Your last ${ST.caps.length} captions. Drop the recording again to hear them.`); }
window.SRTREE = { ST, P, get SEL() { return SEL; }, set SEL(v) { SEL = v; renderEdit(); refreshWall(); }, corner, act, openPkg: id => { openPkg = id; refreshWall(); } };
