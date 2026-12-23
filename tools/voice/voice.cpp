// Verso Voice: the few functions the page needs from whisper.cpp, built to WebAssembly by build.sh and called by
// extensions/voice/engine.js. It is handed the model and the sound; it has no files, no network and no microphone.
#include <emscripten.h>
#include <emscripten/eventloop.h>
#ifdef __EMSCRIPTEN_PTHREADS__
#include <thread>
#endif
#include <cstring>
#include <vector>
#include "whisper.h"

static whisper_context *ctx = nullptr;

// to engine.js (its worker, whichever thread this is): percent 0-100, or done with a code (0 = well)
static void tell(int percent) { MAIN_THREAD_ASYNC_EM_ASM({ Module.tell($0); }, percent); }
static void done(int code) { MAIN_THREAD_ASYNC_EM_ASM({ Module.done($0); }, code); }

// warm: a very short try, whose text nobody sees. A browser first runs a new program slowly and makes the parts that are
// used often fast while it runs; doing that on a little sound costs a moment, on real sound it cost 15 seconds.
// The model listens in stretches of 30 seconds (1500 steps of 20 ms), also when only four of them hold sound. Giving it as many
// steps as there is sound, and 5 seconds of quiet after it, made short notes four times faster with the same mistakes (measured).
static int steps(int samples) {
  const int n = (samples / 320 + 250 + 63) / 64 * 64;
  return n < 1500 ? n : 0;             // 0 = all of them
}
static int found = -1, sure = 0;                 // how sure tongue() is, in %
static int tongue(const float *sound, int samples, int threads);
static int hear(const float *sound, int samples, const char *language, int english, int threads, bool warm = false) {
  if (!ctx) return -1;
  whisper_full_params p = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
  p.n_threads = threads;
  p.language = language;
  p.translate = english != 0;
  p.print_progress = p.print_realtime = p.print_timestamps = p.print_special = false;
  p.no_context = true;                 // each piece on its own: a mistake is not carried on into the next
  p.suppress_nst = true;               // no "(music)", "[applause]"
  p.greedy.best_of = 2;
  if (warm) { p.audio_ctx = 128; p.max_tokens = 12; p.single_segment = true; p.temperature_inc = 0; }
  else p.audio_ctx = steps(samples), p.progress_callback = [](whisper_context *, whisper_state *, int n, void *) { tell(n); };
  if (!warm && !strcmp(language, "auto")) {
    const int id = tongue(sound, samples, threads);
    if (id < 0) return id;
    p.language = whisper_lang_str(id);
  }
  return whisper_full(ctx, p, sound, samples);
}
// Which language is it? whisper_full can hear that too, but it does so before it looks at audio_ctx, with the number of the piece
// before: at the start that was the 2.5 seconds of the warm-up.
static int tongue(const float *sound, int samples, int threads) {
  if (!ctx) return -1;
  whisper_full_params q = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
  q.n_threads = threads;
  q.language = "en";
  q.print_progress = false;
  q.audio_ctx = steps(samples);
  q.encoder_begin_callback = [](whisper_context *, whisper_state *, void *) { return false; };      // stopped before it listens: only gets the sound ready and sets the number
  whisper_full(ctx, q, sound, samples);
  std::vector<float> chance(whisper_lang_max_id() + 1, 0.0f);
  const int id = whisper_lang_auto_detect(ctx, 0, threads, chance.data());
  sure = id < 0 ? 0 : (int) (chance[id] * 100);
  found = id;
  return id;
}

extern "C" {

EMSCRIPTEN_KEEPALIVE int voice_load(void *model, int size) {
  if (ctx) { whisper_free(ctx); ctx = nullptr; }
  else emscripten_runtime_keepalive_push();      // or it ends itself after the first message from a thread
  whisper_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
  whisper_context_params p = whisper_context_default_params();
  p.use_gpu = false;
  p.flash_attn = true;
  ctx = whisper_init_from_buffer_with_params(model, size, p);
  return ctx ? 1 : 0;
}

// sound: 16 kHz, one channel, -1..1; language: "auto" or a code. Both stay the caller's until done() is told.
EMSCRIPTEN_KEEPALIVE void voice_text(const float *sound, int samples, const char *language, int english, int threads, int warm) {
#ifdef __EMSCRIPTEN_PTHREADS__
  // on a thread of its own: the worker has to stay free to start the other threads
  std::thread([=] { done(hear(sound, samples, language, english, threads, warm)); }).detach();
#else
  done(hear(sound, samples, language, english, 1, warm));
#endif
}

// only which language it is; the rules are those of voice_text
EMSCRIPTEN_KEEPALIVE void voice_tongue(const float *sound, int samples, int threads) {
#ifdef __EMSCRIPTEN_PTHREADS__
  std::thread([=] { done(tongue(sound, samples, threads) < 0 ? -1 : 0); }).detach();
#else
  done(tongue(sound, samples, 1) < 0 ? -1 : 0);
#endif
}

EMSCRIPTEN_KEEPALIVE const char *voice_found() { return found < 0 ? "" : whisper_lang_str(found); }       // after voice_tongue
EMSCRIPTEN_KEEPALIVE int voice_sure() { return sure; }
EMSCRIPTEN_KEEPALIVE int voice_parts() { return ctx ? whisper_full_n_segments(ctx) : 0; }
EMSCRIPTEN_KEEPALIVE const char *voice_part(int i) { return whisper_full_get_segment_text(ctx, i); }
EMSCRIPTEN_KEEPALIVE int voice_from(int i) { return (int) whisper_full_get_segment_t0(ctx, i); }      // hundredths of a second
EMSCRIPTEN_KEEPALIVE int voice_to(int i) { return (int) whisper_full_get_segment_t1(ctx, i); }
EMSCRIPTEN_KEEPALIVE const char *voice_language() { return ctx ? whisper_lang_str(whisper_full_lang_id(ctx)) : ""; }

}
