#!/bin/sh
# Runs in the container (build.sh): /src = whisper.cpp, /me = this folder, /out = the result.
#   inside.sh NAME [more compiler switches]
set -eu
name=$1; shift
W=/src; obj=$(mktemp -d); cd "$obj"
printf '#pragma once\n#define GGML_VERSION ""\n#define GGML_COMMIT ""\n' > ggml-version.h      # cmake would make it
INC="-I$obj -I$W/include -I$W/src -I$W/ggml/include -I$W/ggml/src -I$W/ggml/src/ggml-cpu"
DEF='-DGGML_USE_CPU -DWHISPER_VERSION=\"\" -D_GNU_SOURCE'
OPT="-O3 -DNDEBUG -msimd128 -ffile-prefix-map=$W=whisper.cpp ${SIMD:-} $*"
G=ggml/src; P=$G/ggml-cpu
{
  for f in $G/ggml.c $G/ggml-alloc.c $G/ggml-quants.c $P/ggml-cpu.c $P/quants.c $P/arch/wasm/quants.c; do
    echo "emcc -std=gnu11 $OPT $DEF $INC -c $W/$f -o $(echo $f | tr / _).o"
  done
  for f in $G/ggml.cpp $G/ggml-backend.cpp $G/ggml-backend-meta.cpp $G/ggml-backend-reg.cpp $G/ggml-backend-dl.cpp $G/ggml-opt.cpp $G/ggml-threading.cpp $G/gguf.cpp \
      $P/ggml-cpu.cpp $P/repack.cpp $P/hbm.cpp $P/traits.cpp $P/binary-ops.cpp $P/unary-ops.cpp $P/vec.cpp $P/ops.cpp $P/tiled/tiled.cpp $P/tiled/tiled-kernel.cpp src/aneforge/whisper-aneforge.cpp src/whisper.cpp; do
    echo "em++ -std=gnu++17 $OPT $DEF $INC -c $W/$f -o $(echo $f | tr / _).o"
  done
  echo "em++ -std=gnu++17 $OPT $INC -c /me/voice.cpp -o voice.o"
} > jobs
tr '\n' '\0' < jobs | xargs -0 -P 3 -I{} sh -c '{}'
em++ $OPT ${LINK:-} ./*.o -o "/out/$name.js" -sMODULARIZE=1 -sEXPORT_NAME=VersoWhisper -sENVIRONMENT=worker -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sMAXIMUM_MEMORY=2GB \
  -sSTACK_SIZE=5MB -sDEFAULT_PTHREAD_STACK_SIZE=5MB -sFILESYSTEM=0 -sDYNAMIC_EXECUTION=0 -sEXPORTED_FUNCTIONS=_malloc,_free \
  -sINCOMING_MODULE_JS_API=wasmBinary,print,printErr,mainScriptUrlOrBlob -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,stringToNewUTF8,UTF8ToString
