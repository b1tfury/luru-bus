#!/bin/sh
# Builds dist/ from an unzipped GTFS feed and the stored map. usage: build.sh GTFS_DIR
# Needs blood, clang, wasm-ld, esbuild, and Python with numpy and pandas.
set -eu
cd "$(dirname "$0")"
py=${PYTHON:-python3}
mkdir -p out
$py pipeline/build_arena.py "$1" out/plan.bin
blood build bus.tool.main -o out/bus-pack
out/bus-pack out/plan.bin out/plan.pack
out/bus-pack data/map.bin out/map.pack
blood build bus.wasm.root --emit cdylib --target wasm32-unknown-unknown --opt z -o out/code.wasm
$py pipeline/bundle.py out/code.wasm out/plan.pack out/map.pack out/bus.wasm
$py pipeline/site.py out/bus.wasm web dist
