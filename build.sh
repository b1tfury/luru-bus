#!/bin/sh
# Builds dist/ from an unzipped GTFS feed and the stored map. usage: build.sh GTFS_DIR
# Needs blood, clang, wasm-ld, Python with numpy and pandas, and `npm install`.
set -eu
cd "$(dirname "$0")"
py=${PYTHON:-python3}
mkdir -p out
$py pipeline/build_arena.py "$1" out/plan.bin
blood build bus.tool.main -o out/bus-pack
out/bus-pack out/plan.bin out/plan.pack
out/bus-pack data/map.bin out/map.pack
$py pipeline/lean.py . out/lean
(cd out/lean && blood build bus.wasm.root --emit cdylib --target wasm32-unknown-unknown --opt z -o ../full.wasm)
# Only features the compiler already uses, so no browser is left behind.
"${WASM_OPT:-node_modules/.bin/wasm-opt}" --enable-bulk-memory --enable-bulk-memory-opt --enable-simd --enable-sign-ext --enable-nontrapping-float-to-int --enable-mutable-globals \
    -Oz out/full.wasm -o out/code.wasm
$py pipeline/bundle.py out/code.wasm out/plan.pack out/map.pack out/bus.wasm
$py pipeline/site.py out/bus.wasm web dist
