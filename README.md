# 🌳 SRTREE

**Captions from your voice, on your own computer.** Record or drop a recording → Whisper listens → fix the words → every caption leaves as its own file.

Free · open source · no account · no upload · runs in the browser.

```
 1 👂 LISTEN   record voice / record video / drop a file → Whisper listens after you stop
 2 ✏️ WORDS    fix text · split · join · set in/out · Find the sync · Snap to voice · reshape
   🎨 LOOK     typeface · colour · outline · glow · shadow · plate · place · motion · word-by-word
 3 📦 EXPORT   .srt .vtt .txt .json · PNG · PNG sequence · GIF · WebM (see-through) · MP4
```

## ▶️ Run it

| Where | How |
|---|---|
| GitHub Pages | Settings → Pages → deploy from `main` / root. Open `https://<you>.github.io/srtree/` |
| Your computer | In this folder: `python3 -m http.server 8000` → open `http://localhost:8000` |

⚠️ Double-clicking `index.html` won't work: browsers only run the listening engine from a web address (`http://…`), not from a bare file.

## 👂 The speech model

The first time you transcribe, Whisper downloads once from Hugging Face (about 40 MB for Quick, 80 MB for Balanced, 250 MB for Most accurate) and then stays in your browser.

**Fully offline:** run `bash tools/get-model.sh` once. It saves the models into `models/` and the 21 MB speech runtime into `vendor/` (too big for GitHub's web upload, so the repo loads it from the free jsdelivr CDN until you run the script). SRTREE looks in those folders first.

**Time every word** (on by default) uses Whisper's "timestamped" models, which time each word themselves. If a stretch comes back with broken word times, SRTREE falls back to sharing time by letter count (Transcriber's method). The badge in **2 · Words** always tells you which you got:
- `✓ word times heard`
- `≈ word times estimated`

## 📦 Export: what each format gives you

| Format | Transparency | Best for |
|---|---|---|
| Subtitles `.srt` | text | Real caption track: Final Cut, YouTube, Premiere, DaVinci |
| Web subtitles `.vtt` | text | Web players |
| Plain text `.txt` | text | Reading, notes |
| SRTREE score `.json` | text | Every caption + every word time, for other tools |
| PNG still | 🟢 full | One frame of a caption |
| PNG sequence | 🟢 full | Best-quality overlay: every editor reads image sequences |
| GIF | 🟡 on/off | Web, chat, stickers. Set the edge colour so glows don't fringe |
| WebM VP9 | 🟢 full | See-through video (made in Chrome/Edge, recorded in real time) |
| MP4 H.264 | ⚪ none | Plays everywhere. Green/blue to key out, black to blend with Screen. Can include the recording's sound |

**Which:** this caption · each caption (one file each) · whole timeline (one continuous file from 0:00).
**Frame:** 16:9, 4K, 9:16, 4:5, 1:1, same as the video, or custom · 12–60 fps · **Crop to words** for small files.
**Timing:** empty frames before/after.

Every picture or video export is a `.zip` with:
- `manifest.json`: tool version, canvas size, fps, background, timing type, full look settings, and for each file its caption number, text, start/end (seconds + timecode), frame count, first-frame time, word times, and crop `x, y, width, height`, so a cropped file lands exactly where it was designed
- `captions.srt` for the same captions
- `README.txt` with conversion commands

File names: `<name>_<caption number>_<start HH-MM-SS.mmm>`

**Need ProRes 4444 `.mov` with alpha** (browsers can't write it)? From a PNG sequence, with free ffmpeg:
```
ffmpeg -framerate 30 -i frames/%05d.png -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le caption.mov
```

## 🗂️ What's inside

| File | Job | Came from |
|---|---|---|
| `core/ear.js` · `core/ear-worker.js` | decode, 30 s windows cut at the quietest moment, skip silence, Whisper, word-time check | Transcriber |
| `core/subs.js` | one reader/writer for .srt .vtt .txt .json + caption shaping | Transcriber, Clean Copy, Trail Overlay, Emoji Machine, Star Cuts, Aura Captions (6 readers → 1) |
| `core/sync.js` | Find the sync (whole shift) + Snap to voice (each caption) | Clean Copy |
| `core/render.js` | draws a caption on a see-through canvas | new |
| `core/export.js` · `core/zip.js` | every export format + manifest | new (MP4 path like Clean Copy / Star Cuts) |
| `room.css` · `fonts.css` | the room: back wall, side walls, corner view, orbs | new (fonts from Transcriber / Trail Overlay) |
| `core/edit.js` | edit at any scope: word · line · caption · all; split, join, find & replace | new |
| `vendor/` | Transformers.js 3.8.1, ONNX Runtime Web, mp4-muxer, gifenc | see LICENSES.md |
| `fonts/` | Barlow Semi Condensed, Source Sans 3, Inter Tight, Atkinson Hyperlegible | SIL OFL 1.1 |

## 🟡 Status (exact words)

| Part | State |
|---|---|
| Ring 2 editor, sync, Look, all 9 export formats | **tested** in headless Chrome (Linux): files opened and checked (PNG alpha, GIF transparency, MP4 H.264 + sound, WebM VP9 alpha_mode=1) |
| Ring 1 listening with Whisper | **integrated**, not tested: the build machine could not reach Hugging Face. The engine settings are Transcriber's own |
| Word timing ("timestamped" models) | **integrated**, not tested |
| Record voice / record video | **integrated**, not tested (needs a real mic/camera) |
| Anything on your own Mac/iPhone | **not verified yet** |

Known limits: AAC sound in MP4 depends on the browser (on Linux Chrome it falls back to Opus, recorded in the manifest). WebM export only exists in Chrome/Edge. GitHub Pages can't turn on multi-core Whisper, so long recordings are slower than whisperfile.

Made by Sam Tree · Sam Tree TV
