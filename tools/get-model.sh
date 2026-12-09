#!/usr/bin/env bash
# SRTREE · get-model.sh — save Whisper into ./models so SRTREE works with no internet at all.
# Usage:  bash tools/get-model.sh            (tiny + base, English and multilingual, plain + word-timed)
#         bash tools/get-model.sh small      (adds the "Most accurate" models: big, see note)
# Needs: curl. Files come from Hugging Face (onnx-community, MIT / Apache 2.0).
# Note: GitHub refuses single files over 100 MB, so the "small" encoder may be too big to commit.
set -u
cd "$(dirname "$0")/.."
SIZES="tiny base"; [ "${1:-}" = "small" ] && SIZES="tiny base small"
FILES="config.json generation_config.json preprocessor_config.json tokenizer.json tokenizer_config.json vocab.json merges.txt added_tokens.json special_tokens_map.json normalizer.json
onnx/encoder_model_quantized.onnx onnx/decoder_model_merged_quantized.onnx onnx/encoder_model.onnx onnx/decoder_model_merged_q4.onnx"
for s in $SIZES; do
  for v in "" ".en"; do
    for t in "" "_timestamped"; do
      repo="onnx-community/whisper-${s}${v}${t}"
      echo "== $repo"
      for f in $FILES; do
        out="models/$repo/$f"; mkdir -p "$(dirname "$out")"
        [ -s "$out" ] && { echo "   have $f"; continue; }
        if curl -fsSL "https://huggingface.co/$repo/resolve/main/$f" -o "$out.part"; then mv "$out.part" "$out"; echo "   got  $f ($(du -h "$out" | cut -f1))"; else rm -f "$out.part"; echo "   --   $f (not in this model, fine)"; fi
      done
      [ -s "models/$repo/config.json" ] || { rm -rf "models/$repo"; echo "   (model not found, skipped)"; }
    done
  done
done
echo "== speech runtime (ONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4, MIT)"
[ -s vendor/ort-wasm-simd-threaded.jsep.wasm ] || curl -fsSL "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0-dev.20250409-89f8206ba4/dist/ort-wasm-simd-threaded.jsep.wasm" -o vendor/ort-wasm-simd-threaded.jsep.wasm && echo "   got the runtime"
echo "Done. SRTREE now looks in ./models and ./vendor first."
