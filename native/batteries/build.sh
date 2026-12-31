#!/bin/sh
# Builds rgl-batteries, which asks earbuds and controllers for their batteries. Needs mingw-w64 and Zig (pip install ziglang).
set -e
cd "$(dirname "$0")"
x86_64-w64-mingw32-gcc -Os -s -Wall -Wextra -o bin/win32/rgl-batteries.exe win.c -lruntimeobject -lws2_32 -lole32 -Wl,--no-insert-timestamp
${ZIG:-python3 -m ziglang} cc -target x86_64-linux-musl -Os -s -Wall -Wextra -o bin/linux/rgl-batteries linux.c
ls -l bin/*
