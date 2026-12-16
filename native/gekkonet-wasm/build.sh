#!/usr/bin/env bash
# GekkoNet を固定コミットから取得し、WASM へビルドする。
#
#   EMSDK_ENV=/path/to/emsdk_env.sh ./native/gekkonet-wasm/build.sh
#
# 必要: git, Emscripten 7.0.5 (emsdk), Python 3.10+ (emsdk の要件)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
COMMIT="$(cat "$HERE/GEKKONET_COMMIT")"
WORK="${GEKKONET_WORK:-$HERE/.work}"
OUT="$ROOT/src/netcode/gekkonet/gekkonet.wasm"

if [[ -n "${EMSDK_ENV:-}" ]]; then
  # shellcheck disable=SC1090
  source "$EMSDK_ENV" >/dev/null 2>&1
fi
command -v em++ >/dev/null || { echo "em++ が見つかりません。EMSDK_ENV を指定してください。" >&2; exit 1; }

mkdir -p "$WORK"
if [[ ! -d "$WORK/GekkoNet/.git" ]]; then
  git clone --quiet https://github.com/HeatXD/GekkoNet "$WORK/GekkoNet"
fi
git -C "$WORK/GekkoNet" checkout --quiet --detach "$COMMIT"
test -z "$(git -C "$WORK/GekkoNet" status --porcelain)" || { echo "上流ソースが改変されています" >&2; exit 1; }

LIB="$WORK/GekkoNet/GekkoLib"
mkdir -p "$(dirname "$OUT")"

# 上流 CMakeLists.txt の NO_ASIO_BUILD 相当 (C++20 / GEKKONET_STATIC / GEKKONET_NO_ASIO)。
# STANDALONE_WASM + --no-entry により JS グルーなしの reactor モジュールになる。
em++ -std=gnu++20 -O3 -flto -sDISABLE_EXCEPTION_CATCHING=1 \
  -DNDEBUG -DGEKKONET_STATIC -DGEKKONET_NO_ASIO \
  -ffile-prefix-map="$ROOT"=. -ffile-prefix-map="$WORK"=. \
  -I "$LIB/include" -I "$LIB/include/private" -I "$LIB/thirdparty" \
  "$LIB"/src/*.cpp "$HERE/glue.cpp" \
  -sSTANDALONE_WASM=1 --no-entry \
  -sINITIAL_MEMORY=2MB -sSTACK_SIZE=128KB -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=64MB \
  -sMALLOC=emmalloc -sERROR_ON_UNDEFINED_SYMBOLS=1 \
  -o "$OUT"

ls -l "$OUT"
shasum -a 256 "$OUT" | awk '{print $1}' > "$HERE/gekkonet.wasm.sha256"
cat "$HERE/gekkonet.wasm.sha256"
