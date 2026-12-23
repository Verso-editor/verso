#!/usr/bin/env bash
# Build the Voice add-on's speech engine from whisper.cpp's source, in a container without network:
#   tools/voice/build.sh        -> extensions/voice/whisper.js + .wasm (one core), whisper-threads.js + .wasm (several cores)
# To take a newer whisper.cpp: change TAG and COMMIT (and IMAGE), run this, run tests/voice.test.js and desktop/tests/voice.test.js
# with VERSO_VOICE_MODEL set, and change extensions/voice/README.txt.
set -euo pipefail
TAG=v1.9.6 COMMIT=96ec4d9823e9d0211944172da35f9f29134af990
IMAGE=docker.io/emscripten/emsdk:7.0.4
here="$(cd "$(dirname "$0")" && pwd)"; out="$here/../../extensions/voice"
src="${VERSO_WHISPER_SRC:-$(mktemp -d)/whisper.cpp}"
[[ -d "$src" ]] || git clone -q --depth 1 -b "$TAG" https://github.com/ggml-org/whisper.cpp "$src" 2>/dev/null
[[ "$(git -C "$src" rev-parse HEAD)" == "$COMMIT" ]] || { echo "whisper.cpp is not at $COMMIT" >&2; exit 1; }
tmp="$(mktemp -d)"
run() { podman run --rm -e LINK="${LINK:-}" --network=none --security-opt label=disable -v "$src:/src:ro" -v "$here:/me:ro" -v "$tmp:/out" "$IMAGE" sh /me/inside.sh "$@"; }
run whisper & one=$!
LINK=-sPTHREAD_POOL_SIZE=5 run whisper-threads -pthread      # four that work, one that leads them (voice.js: at most 4)
wait "$one"
for f in whisper whisper-threads; do install -m 0644 "$tmp/$f.js" "$tmp/$f.wasm" "$out/"; done
install -m 0644 "$src/LICENSE" "$out/LICENSE-whisper.cpp"
(cd "$out" && sha256sum whisper*.js whisper*.wasm)
