#!/bin/sh
# Builds bin/rgl-galaxy.exe. Needs mingw-w64 (Debian and Ubuntu: apt install gcc-mingw-w64).
set -e
cd "$(dirname "$0")"
mkdir -p bin
i686-w64-mingw32-gcc -O2 -Wall -Wextra -municode -mwindows -static-libgcc -s -Wl,--no-insert-timestamp -o bin/rgl-galaxy.exe service.c -ladvapi32
