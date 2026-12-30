#!/bin/sh
# Builds native/libSDL3.so.0 for Linux. SDL itself only offers finished files for Windows and macOS.
# Only what controllers need is in it. Zig aims at glibc 2.28, so it runs on systems from 2018 on.
# Needs cmake, ninja, pkg-config, the headers of libudev and libusb 1.0, and Zig (pip install ziglang).
# Only necessary for a new version of SDL.
set -e
cd "$(dirname "$0")/.."
V=3.4.22
SHA=60311d7eb782ba4db8dcf29c01c25e04071973a464a31dd96016dcdbe3ec9427
dl=vendor/.download; mkdir -p $dl
[ -f $dl/SDL3-$V.tar.gz ] || curl -sSfL -o $dl/SDL3-$V.tar.gz https://github.com/libsdl-org/SDL/releases/download/release-$V/SDL3-$V.tar.gz
echo "$SHA  $dl/SDL3-$V.tar.gz" | sha256sum -c -
rm -rf $dl/sdl; mkdir -p $dl/sdl; tar xzf $dl/SDL3-$V.tar.gz -C $dl/sdl
# The headers of two system libraries, apart from the rest of this system.
mkdir -p $dl/sdl/inc; cp /usr/include/libudev.h $dl/sdl/inc/; cp /usr/include/libusb-1.0/libusb.h $dl/sdl/inc/
printf '#!/bin/sh\nexec %s cc -target x86_64-linux-gnu.2.28 "$@"\n' "${ZIG:-python3 -m ziglang}" > $dl/sdl/cc; chmod +x $dl/sdl/cc
here=$(pwd)/$dl/sdl
CC=$here/cc CFLAGS="-I$here/inc" cmake -S $here/SDL3-$V -B $here/build -G Ninja -DCMAKE_BUILD_TYPE=MinSizeRel \
  -DSDL_SHARED=ON -DSDL_STATIC=OFF -DSDL_TESTS=OFF -DSDL_TEST_LIBRARY=OFF -DSDL_EXAMPLES=OFF -DSDL_INSTALL=OFF -DSDL_UNIX_CONSOLE_BUILD=ON \
  -DSDL_AUDIO=OFF -DSDL_VIDEO=OFF -DSDL_GPU=OFF -DSDL_RENDER=OFF -DSDL_CAMERA=OFF -DSDL_DIALOG=OFF -DSDL_TRAY=OFF -DSDL_POWER=OFF -DSDL_SENSOR=OFF \
  -DSDL_JOYSTICK=ON -DSDL_HAPTIC=ON -DSDL_HIDAPI=ON -DSDL_HIDAPI_LIBUSB=ON -DSDL_HIDAPI_LIBUSB_SHARED=ON -DSDL_DBUS=OFF -DSDL_IBUS=OFF -DSDL_LIBURING=OFF -DSDL_CCACHE=OFF
cmake --build $here/build
${ZIG:-python3 -m ziglang} objcopy --strip-all $here/build/libSDL3.so.0.*.* native/libSDL3.so.0 2>/dev/null || strip -o native/libSDL3.so.0 $here/build/libSDL3.so.0.*.*
ls -l native/libSDL3.so.0
