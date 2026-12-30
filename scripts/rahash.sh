#!/bin/sh
# Builds src/main/retro/rahash.wasm from the hashing code of RetroAchievements (MIT).
# Needs git and Zig (pip install ziglang). Only necessary when rcheevos learns a new console.
set -e
cd "$(dirname "$0")/.."
src=${RCHEEVOS:-vendor/.download/rcheevos}
[ -d "$src" ] || git clone --depth 1 https://github.com/RetroAchievements/rcheevos "$src"
${ZIG:-python3 -m ziglang} cc -target wasm32-wasi -mexec-model=reactor -Oz -flto -s \
  -DRC_HASH_NO_ENCRYPTED -I "$src/include" -I "$src/src/hash" -I "$src/src" \
  native/rahash.c "$src"/src/hash/rc_hash.c "$src"/src/hash/rc_hash_rom.c "$src"/src/hash/rc_hash_disc.c "$src"/src/hash/rc_hash_zip.c "$src"/src/hash/rc_cdreader.c "$src"/src/util/md5.c "$src"/src/util/rc_compat.c \
  -o src/main/retro/rahash.wasm
ls -l src/main/retro/rahash.wasm
