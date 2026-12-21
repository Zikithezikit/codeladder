#!/bin/sh
# Build clangd, the C language server behind the editor's completions,
# hovers and live diagnostics, for the browser (WebAssembly, emscripten).
#
#   image/clangd/build.sh [STEP ...]
#
# Steps (default: all of them, in this order):
#   fetch    download the LLVM source release (sha256-pinned) into
#            image/out/clangd and unpack the parts clangd needs
#   native   build the native table generators the cross build runs
#   wasm     build clangd.js + clangd.wasm with emscripten, and the clang
#            resource headers (stddef.h, stdarg.h, ...) it needs
#   vendor   copy the build into vendor/clangd/: clangd.js, clangd.wasm.gz
#            (gzipped: Cloudflare Pages refuses files over 25 MiB, and the
#            page inflates it with DecompressionStream), clang's own
#            freestanding headers (include/: stddef.h, stdarg.h, ...; the
#            x86/ARM intrinsics headers are left out), the guest's
#            /usr/include from image/out/rootfs (musl/: so completions and
#            errors match what the guest's compiler sees; run
#            image/build.sh rootfs first) and LLVM's license.
#            tools/build.mjs packs include/ and musl/ into
#            dist/clangd/headers.json.gz.
#
# Needs: docker, curl, tar, gzip and sha256sum. Takes about an hour on 8
# cores and ~15 GB of disk in image/out/clangd (git-ignored).
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$(dirname "$HERE")")"
OUT="$ROOT/image/out/clangd"
VENDOR="$ROOT/vendor/clangd"

LLVM_VERSION=21.1.8
LLVM_TARBALL="llvm-project-$LLVM_VERSION.src.tar.xz"
LLVM_URL="https://github.com/llvm/llvm-project/releases/download/llvmorg-$LLVM_VERSION/$LLVM_TARBALL"
LLVM_SHA256=4633a23617fa31a3ea51242586ea7fb1da7140e426bd62fc164261fe036aa142
LLVM_SRC="llvm-project-$LLVM_VERSION.src"
EMSDK_IMAGE="emscripten/emsdk:4.0.22@sha256:a08b927777707813e64af195db105f935bd554f5825606b2048031151a9635f5"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 4)}"

log() { printf '\n==> %s\n' "$*"; }

in_emsdk() {
  docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$OUT:/work" -v "$HERE:/recipe:ro" -w /work \
    "$EMSDK_IMAGE" sh -euc "$1"
}

step_fetch() {
  mkdir -p "$OUT"
  cd "$OUT"
  if [ ! -f "$LLVM_TARBALL" ]; then
    log "downloading $LLVM_URL"
    curl -fL -o "$LLVM_TARBALL.part" "$LLVM_URL"
    mv "$LLVM_TARBALL.part" "$LLVM_TARBALL"
  fi
  echo "$LLVM_SHA256  $LLVM_TARBALL" | sha256sum -c -
  if [ ! -f "$LLVM_SRC/.codeladder-patched" ]; then
    rm -rf "$LLVM_SRC"
    log "unpacking"
    tar xJf "$LLVM_TARBALL" "$LLVM_SRC/llvm" "$LLVM_SRC/clang" "$LLVM_SRC/clang-tools-extra" \
      "$LLVM_SRC/cmake" "$LLVM_SRC/third-party" "$LLVM_SRC/LICENSE.TXT"
    for p in "$HERE"/*.patch; do
      log "applying $(basename "$p")"
      patch -d "$LLVM_SRC" -p1 < "$p"
    done
    touch "$LLVM_SRC/.codeladder-patched"
  fi
}

step_native() {
  log "building the native table generators"
  in_emsdk "
    cmake -S $LLVM_SRC/llvm -B build-native -DCMAKE_BUILD_TYPE=Release \
      -DLLVM_ENABLE_PROJECTS='clang;clang-tools-extra' -DLLVM_TARGETS_TO_BUILD=WebAssembly \
      -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_EXAMPLES=OFF -DLLVM_INCLUDE_BENCHMARKS=OFF \
      -DLLVM_ENABLE_ZLIB=OFF -DLLVM_ENABLE_ZSTD=OFF -DLLVM_ENABLE_LIBXML2=OFF -DLLVM_ENABLE_TERMINFO=OFF
    cmake --build build-native -j $JOBS --target llvm-tblgen clang-tblgen clang-tidy-confusable-chars-gen
  "
}

# -pthread: clangd parses on worker threads (so the page needs to be
# cross-origin isolated for SharedArrayBuffer). ASYNCIFY lets the patched
# transport wait for input without blocking the worker. wait4 is not in
# emscripten's libc; LLVM only uses it to reap child processes, which
# clangd never starts.
LINK_FLAGS="-pthread -sENVIRONMENT=worker -sNO_INVOKE_RUN -sEXIT_RUNTIME \
-sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createClangd \
-sEXPORTED_RUNTIME_METHODS=FS,callMain \
-sINITIAL_MEMORY=256MB -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=2GB \
-sSTACK_SIZE=2MB -sDEFAULT_PTHREAD_STACK_SIZE=2MB -sPTHREAD_POOL_SIZE=6 \
-sASYNCIFY -sASYNCIFY_STACK_SIZE=65536 -Oz"

step_wasm() {
  log "building clangd for WebAssembly (this is the long part)"
  in_emsdk "
    emcmake cmake -S $LLVM_SRC/llvm -B build-wasm -DCMAKE_BUILD_TYPE=MinSizeRel \
      -DCMAKE_CXX_FLAGS='-pthread -Dwait4=__syscall_wait4' \
      -DCMAKE_EXE_LINKER_FLAGS='$LINK_FLAGS' \
      -DLLVM_TARGET_ARCH=wasm32-emscripten -DLLVM_DEFAULT_TARGET_TRIPLE=riscv64-alpine-linux-musl \
      -DLLVM_TARGETS_TO_BUILD=WebAssembly -DLLVM_ENABLE_PROJECTS='clang;clang-tools-extra' \
      -DLLVM_TABLEGEN=/work/build-native/bin/llvm-tblgen \
      -DCLANG_TABLEGEN=/work/build-native/bin/clang-tblgen \
      -DCLANG_TIDY_CONFUSABLE_CHARS_GEN=/work/build-native/bin/clang-tidy-confusable-chars-gen \
      -DLLVM_BUILD_STATIC=ON -DLLVM_ENABLE_PIC=OFF -DLLVM_ENABLE_THREADS=ON \
      -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_EXAMPLES=OFF -DLLVM_INCLUDE_BENCHMARKS=OFF \
      -DLLVM_ENABLE_BACKTRACES=OFF -DLLVM_ENABLE_UNWIND_TABLES=OFF -DLLVM_ENABLE_CRASH_OVERRIDES=OFF \
      -DLLVM_ENABLE_ZLIB=OFF -DLLVM_ENABLE_ZSTD=OFF -DLLVM_ENABLE_LIBXML2=OFF -DLLVM_ENABLE_TERMINFO=OFF \
      -DCLANG_ENABLE_STATIC_ANALYZER=OFF -DCLANG_ENABLE_ARCMT=OFF -DCLANG_PLUGIN_SUPPORT=OFF \
      -DCLANGD_TIDY_CHECKS=OFF -DCLANGD_ENABLE_REMOTE=OFF -DCLANGD_BUILD_XPC=OFF
    cmake --build build-wasm -j $JOBS --target clangd clang-resource-headers
  "
}

step_vendor() {
  log "copying the build into vendor/clangd"
  ROOTFS_INCLUDE="$ROOT/image/out/rootfs/usr/include"
  [ -f "$ROOTFS_INCLUDE/unistd.h" ] || { echo "no $ROOTFS_INCLUDE: run image/build.sh rootfs first" >&2; exit 1; }
  rm -rf "$VENDOR"
  mkdir -p "$VENDOR/include" "$VENDOR/musl"
  cp "$OUT/build-wasm/bin/clangd.js" "$VENDOR/clangd.js"
  gzip -9n < "$OUT/build-wasm/bin/clangd.wasm" > "$VENDOR/clangd.wasm.gz"
  for f in "$OUT/build-wasm/lib/clang/"*/include/*.h; do
    case "$(basename "$f")" in
      std*.h|__std*.h|limits.h|float.h|iso646.h|varargs.h|inttypes.h|tgmath.h|unwind.h) cp "$f" "$VENDOR/include/" ;;
    esac
  done
  cp -R "$ROOTFS_INCLUDE/." "$VENDOR/musl/"
  cp "$OUT/$LLVM_SRC/LICENSE.TXT" "$VENDOR/LICENSE.TXT"
  cat > "$VENDOR/SOURCES.md" <<EOF
# clangd for the browser

Built by \`image/clangd/build.sh\` from the LLVM $LLVM_VERSION source release
($LLVM_URL, sha256 \`$LLVM_SHA256\`)
with the patches in \`image/clangd/\`, using $EMSDK_IMAGE.

- \`clangd.js\`, \`clangd.wasm.gz\`: clangd (Apache-2.0 WITH LLVM-exception, see LICENSE.TXT)
- \`include/\`: clang's freestanding headers (same license)
- \`musl/\`: the guest's /usr/include (musl-dev, MIT; see ../linux/SOURCES.md)
EOF
  ls -l "$VENDOR" "$OUT/build-wasm/bin/clangd.wasm"
}

STEPS="${*:-fetch native wasm vendor}"
for s in $STEPS; do
  case "$s" in
    fetch|native|wasm|vendor) "step_$s" ;;
    *) echo "unknown step: $s" >&2; exit 2 ;;
  esac
done
