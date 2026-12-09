// SRTREE · ear-worker.js — runs Whisper off the main thread.
// Engine settings come from Transcriber (webgpu: fp32 encoder + q4 decoder; wasm: q8).
import { pipeline, env } from '../vendor/transformers.min.js';

const here = new URL('./', import.meta.url);
// the speech runtime (21 MB): from this repo's vendor folder if it's there (tools/get-model.sh puts it there),
// otherwise the same open-source file from the jsdelivr CDN, once, then cached by the browser
const ORT = '1.22.0-dev.20250409-89f8206ba4', vend = new URL('../vendor/', here).href;
let hasLocal = false; try { hasLocal = (await fetch(vend + 'ort-wasm-simd-threaded.jsep.wasm', { method: 'HEAD' })).ok; } catch (e) {}
env.backends.onnx.wasm.wasmPaths = hasLocal ? vend : `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT}/dist/`;
env.localModelPath = new URL('../models/', here).href;                  // filled by tools/get-model.sh, if run
env.allowLocalModels = true;                                            // look in /models first…
env.allowRemoteModels = true;                                           // …then Hugging Face, once, then browser cache

let asr = null, key = '';

async function load(model, wantWords) {
  const k = model + '|' + wantWords;
  if (asr && key === k) return { device: asr._device };
  const progress_callback = p => postMessage({ type: 'progress', p: { status: p.status, file: p.file, loaded: p.loaded, total: p.total } });
  const mk = dev => pipeline('automatic-speech-recognition', model, {
    device: dev, progress_callback,
    dtype: dev === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8'
  });
  // Word timing on WebGPU is a known open bug in Transformers.js (#820), so word mode uses wasm.
  let dev = (!wantWords && self.navigator && navigator.gpu) ? 'webgpu' : 'wasm';
  try { asr = await mk(dev); } catch (e) { if (dev === 'wasm') throw e; dev = 'wasm'; asr = await mk(dev); }
  asr._device = dev; key = k;
  return { device: dev };
}

async function run(audio, opts) {
  const o = { return_timestamps: opts.words ? 'word' : true };
  if (opts.language) o.language = opts.language;
  if (opts.task) o.task = opts.task;
  const r = await asr(audio, o);
  return { text: r.text, chunks: (r.chunks || []).map(c => ({ t: c.timestamp, text: c.text })) };
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') postMessage({ type: 'ok', id: m.id, r: await load(m.model, m.words) });
    else if (m.type === 'run') postMessage({ type: 'ok', id: m.id, r: await run(m.audio, m.opts) });
  } catch (err) { postMessage({ type: 'err', id: m.id, msg: String(err && err.message || err) }); }
};
