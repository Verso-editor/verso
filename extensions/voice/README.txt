whisper.js, whisper.wasm, whisper-threads.js and whisper-threads.wasm are whisper.cpp, unchanged, built for the browser: the
only thing in Voice that was not written for Verso. It turns sound into text. The first pair uses one processor core, the second
several; a browser gets the second when it allows it. They are loaded when a recording starts, inside a frame that can't reach
the internet, the page or the library (engine.html; its rules are in core/app.js).

  from      https://github.com/ggml-org/whisper.cpp v1.9.6 (2026-11-23, MIT, LICENSE-whisper.cpp)
  commit    96ec4d9823e9d0211944172da35f9f29134af990
  built by  tools/voice/build.sh, with Emscripten 7.0.4, in a container without network; tools/voice/voice.cpp is the small
            part that hands it the sound and takes the text. Building again gives the same files:

  sha256    f0d7b2c73f46244395a86c23168837e07cd0753343dd6d3790492d3ea8a2703f  whisper.js
            928fbdb7871fffc0b25601200ac23f0605d5c4e9d4bc8025009eefad94bfa26a  whisper.wasm
            5f4e469f647fa4bcef5a020170fa5434f65f15a4df8781815e5739cee70dd451  whisper-threads.js
            76b05b5c427ef210b13cbf96393e19618ed78160b45e59c802cde1b407f919ee  whisper-threads.wasm

The speech models (OpenAI's Whisper, MIT) are not in here: they are downloaded on request, and core/voice.js holds their address,
size and sha256.

To update: change the version and commit in tools/voice/build.sh, run it, change this page, and run tests/voice.test.js and
desktop/tests/voice.test.js, the last one with VERSO_VOICE_MODEL (a speech model) and VERSO_VOICE_SOUND (a .wav with speech).
