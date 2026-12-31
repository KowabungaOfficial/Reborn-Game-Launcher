#!/bin/sh
# Builds the three files in bin/. Needs python3 and mingw-w64 (Debian and Ubuntu: apt install gcc-mingw-w64).
set -e
cd "$(dirname "$0")"
mkdir -p bin
python3 make.py
no="-Wno-unused-function -Wno-cast-function-type -Wno-attributes"
x86_64-w64-mingw32-gcc -O2 -Wall -Wextra $no -shared -static-libgcc -s -Wl,--no-insert-timestamp -o bin/rgl-steam64.dll steam.c -ladvapi32
i686-w64-mingw32-gcc -O2 -Wall -Wextra $no -mstackrealign -shared -static-libgcc -s -Wl,--kill-at,--no-insert-timestamp -o bin/rgl-steam.dll steam.c -ladvapi32
i686-w64-mingw32-gcc -O2 -Wall -Wextra -municode -mwindows -static-libgcc -s -Wl,--no-insert-timestamp -o bin/rgl-start.exe start.c -ladvapi32
