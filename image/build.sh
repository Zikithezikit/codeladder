#!/bin/sh
# Build the CodeLadder Linux guest from pinned sources, with Docker.
#
#   image/build.sh [--update-lock] [STEP ...]
#
# Steps (default: all of them, in this order):
#   fetch   download TinyEMU and Bellard's RISC-V Linux disk image tarballs
#           (sha256-pinned) into image/out/dl, unpack them into
#           image/out/src and apply image/patches/*.patch to TinyEMU
#   rootfs  assemble the riscv64 Alpine root file system in image/out/rootfs
#           with the package versions pinned in image/packages.lock
#           (--update-lock: resolve the newest edge packages and rewrite it)
#   native  build the native temu and build_filelist; image/out/native/ is a
#           complete VM directory (temu, bbl64.bin, kernel-riscv64.bin,
#           vm.cfg, rootfs/), the default of tools/check_exercises.py --guest
#   web     build TinyEMU for the web with emscripten (image/out/web)
#   webfs   turn the root file system into TinyEMU's 9p-over-HTTP tree
#           (image/out/webfs: head + files/<id>)
#   vendor  copy the web build into vendor/linux/ and write SOURCES.md
#
# Needs: docker, curl, tar, patch, awk and sha256sum (or shasum).
# image/out/ is git-ignored; vendor/linux/ is committed.
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
OUT="$HERE/out"
VENDOR="$ROOT/vendor/linux"
LOCK="$HERE/packages.lock"

TINYEMU=tinyemu-2019-12-21
TINYEMU_URL="https://bellard.org/tinyemu/$TINYEMU.tar.gz"
TINYEMU_SHA256=be8351f2121819b3172fcedce5cb1826fa12c87da1b7ed98f269d3e802a05555
DISKIMAGE=diskimage-linux-riscv-2018-09-23
DISKIMAGE_URL="https://bellard.org/tinyemu/$DISKIMAGE.tar.gz"
DISKIMAGE_SHA256=808ecc1b32efdd76103172129b77b46002a616dff2270664207c291e4fde9e14

# Container images, pinned by digest.
ALPINE_IMAGE="alpine:edge@sha256:2dea97a48e36f00d50cb2bb9dda99384da355affd1e2041e85dcf20321d9cc83"
DEBIAN_IMAGE="debian:bookworm@sha256:b67460dbc208490b4a9bc304fbf64bdbba683ac535343686e2fe5639eeffd9e6"
EMSDK_IMAGE="emscripten/emsdk:7.0.5@sha256:b65cf3fb6a6737d45401458342164e1e5a1f20b5917bc4dc6c445bae6a0f10c1"

# Every file in the guest gets this mtime (2026-01-01), so rebuilds of the
# same packages produce the same tree.
SOURCE_DATE_EPOCH=1767225600
# Upper bound for what the guest may write into the web root file system
# (it lives in the page's memory).
WEBFS_MAX_MB=256

UID_GID="$(id -u):$(id -g)"
update_lock=0
steps=""
for arg in "$@"; do
  case "$arg" in
    --update-lock) update_lock=1 ;;
    fetch|rootfs|native|web|webfs|vendor) steps="$steps $arg" ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done
[ -n "$steps" ] || steps="fetch rootfs native web webfs vendor"

log() { printf '\n== %s\n' "$*"; }
die() { echo "error: $*" >&2; exit 1; }

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# Remove a path under image/out that may hold root-owned files.
out_rm() {
  case "$1" in
    "$OUT"/?*) ;;
    *) die "refusing to remove $1" ;;
  esac
  [ -e "$1" ] || return 0
  docker run --rm -v "$OUT:/out" "$ALPINE_IMAGE" rm -rf "/out/${1#"$OUT"/}"
}

fetch_pinned() { # url sha256 file
  if [ -f "$3" ] && [ "$(sha256 "$3")" = "$2" ]; then return 0; fi
  echo "downloading $1"
  curl -fsSL --retry 3 -o "$3.part" "$1"
  got="$(sha256 "$3.part")"
  [ "$got" = "$2" ] || die "$1: sha256 $got, expected $2"
  mv "$3.part" "$3"
}

step_fetch() {
  log "fetch: TinyEMU and the RISC-V Linux disk image"
  mkdir -p "$OUT/dl" "$OUT/src"
  fetch_pinned "$TINYEMU_URL" "$TINYEMU_SHA256" "$OUT/dl/$TINYEMU.tar.gz"
  fetch_pinned "$DISKIMAGE_URL" "$DISKIMAGE_SHA256" "$OUT/dl/$DISKIMAGE.tar.gz"
  out_rm "$OUT/src/$TINYEMU"
  out_rm "$OUT/src/$DISKIMAGE"
  tar -xzf "$OUT/dl/$TINYEMU.tar.gz" -C "$OUT/src"
  tar -xzf "$OUT/dl/$DISKIMAGE.tar.gz" -C "$OUT/src"
  for p in "$HERE"/patches/*.patch; do
    echo "applying $(basename "$p")"
    patch -d "$OUT/src/$TINYEMU" -p1 --no-backup-if-mismatch --quiet < "$p"
  done
}

step_rootfs() {
  log "rootfs: riscv64 Alpine edge"
  mkdir -p "$OUT"
  out_rm "$OUT/rootfs"
  lockarg=""
  if [ "$update_lock" = 0 ] && [ -s "$LOCK" ]; then lockarg=/image/packages.lock; fi
  docker run --rm -e SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" \
    -v "$HERE:/image:ro" -v "$OUT:/out" "$ALPINE_IMAGE" \
    sh -c "sh /image/assemble_rootfs.sh /out/rootfs '$lockarg' /out/apk-repos.txt && chown $UID_GID /out/apk-repos.txt"
  installed="$OUT/rootfs/lib/apk/db/installed"
  [ -f "$installed" ] || die "no apk database in the root file system"
  awk -F: '/^P:/ { p = $2 } /^V:/ { print p "=" $2 }' "$installed" | sort > "$OUT/packages.resolved"
  if [ -z "$lockarg" ]; then
    {
      echo "# Alpine edge riscv64 packages in the guest, written by image/build.sh."
      echo "# Rebuilds install exactly these; image/build.sh --update-lock refreshes them."
      cat "$OUT/packages.resolved"
    } > "$LOCK"
    echo "wrote $LOCK"
  elif ! grep -v '^#' "$LOCK" | sort | cmp -s - "$OUT/packages.resolved"; then
    die "installed packages differ from image/packages.lock (see $OUT/packages.resolved)"
  fi
}

step_native() {
  log "native: temu and build_filelist"
  [ -d "$OUT/src/$TINYEMU" ] || die "run the fetch step first"
  [ -d "$OUT/rootfs" ] || die "run the rootfs step first"
  out_rm "$OUT/native"
  docker run --rm -v "$OUT:/out" -v "$HERE/vm.cfg:/vm.cfg:ro" "$DEBIAN_IMAGE" sh -ec "
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends gcc make libc6-dev >/dev/null
    cp -a /out/src/$TINYEMU /tmp/build
    make -C /tmp/build -j\$(nproc) CONFIG_FS_NET= CONFIG_SDL= CONFIG_SLIRP= CONFIG_X86EMU= temu >/dev/null
    cd /tmp/build && gcc -O2 -Wall -o build_filelist build_filelist.c fs_utils.c cutils.c
    mkdir -p /out/tools /out/native
    install -m 0755 /tmp/build/build_filelist /out/tools/
    install -m 0755 /tmp/build/temu /out/native/
    install -m 0644 /out/src/$DISKIMAGE/bbl64.bin /out/src/$DISKIMAGE/kernel-riscv64.bin /vm.cfg /out/native/
    cp -a /out/rootfs /out/native/rootfs
    chown $UID_GID /out/tools /out/tools/build_filelist /out/native /out/native/temu \
      /out/native/bbl64.bin /out/native/kernel-riscv64.bin /out/native/vm.cfg
  "
  echo "built $OUT/native"
}

step_web() {
  log "web: TinyEMU with emscripten"
  [ -d "$OUT/src/$TINYEMU" ] || die "run the fetch step first"
  out_rm "$OUT/web"
  mkdir -p "$OUT/web"
  docker run --rm -u "$UID_GID" -e HOME=/tmp -v "$OUT:/out" "$EMSDK_IMAGE" sh -ec "
    emcc --version | head -1
    cp -a /out/src/$TINYEMU /tmp/build
    make -C /tmp/build -f Makefile.js -j\$(nproc) >/dev/null
    cp /tmp/build/js/tinyemu.js /tmp/build/js/tinyemu.wasm /out/web/
  "
  ls -l "$OUT/web"
}

step_webfs() {
  log "webfs: the root file system as a 9p-over-HTTP tree"
  [ -x "$OUT/tools/build_filelist" ] || die "run the native step first"
  [ -d "$OUT/rootfs" ] || die "run the rootfs step first"
  out_rm "$OUT/webfs"
  # /.preload2/preload.txt tells TinyEMU's fs_net which files to fetch in
  # parallel when a given file is first opened: image/preload.txt lists the
  # boot files (under /bin/busybox) and tcc's files (under /usr/bin/tcc,
  # the last entry), and every header in /usr/include is added to the
  # latter, so the first compile does not fetch headers one by one. The
  # format has no comments (fs_net loops forever on a '#').
  docker run --rm -v "$OUT:/out" -v "$HERE:/image:ro" "$DEBIAN_IMAGE" sh -ec "
    cp -a /out/rootfs /tmp/rootfs
    mkdir -p /tmp/rootfs/.preload2
    { cat /image/preload.txt
      cd /tmp/rootfs && find usr/include -type f | LC_ALL=C sort | sed 's|^|  /|'
    } > /tmp/rootfs/.preload2/preload.txt
    touch -h -d @$SOURCE_DATE_EPOCH /tmp/rootfs/.preload2 /tmp/rootfs/.preload2/preload.txt /tmp/rootfs
    /out/tools/build_filelist -m $WEBFS_MAX_MB /tmp/rootfs /out/webfs
    rm -f /out/webfs/lock
    chown -R $UID_GID /out/webfs
  "
  echo "$(find "$OUT/webfs/files" -type f | wc -l) files, $(du -sh "$OUT/webfs" | cut -f1)"
}

step_vendor() {
  log "vendor: vendor/linux"
  for f in web/tinyemu.js web/tinyemu.wasm webfs/head "src/$DISKIMAGE/bbl64.bin" apk-repos.txt; do
    [ -e "$OUT/$f" ] || die "missing image/out/$f: run the earlier steps first"
  done
  mkdir -p "$VENDOR"
  rm -rf "${VENDOR:?}/rootfs"
  cp "$OUT/web/tinyemu.js" "$OUT/web/tinyemu.wasm" "$VENDOR/"
  cp "$OUT/src/$DISKIMAGE/bbl64.bin" "$OUT/src/$DISKIMAGE/kernel-riscv64.bin" "$VENDOR/"
  cp "$HERE/vm.cfg" "$VENDOR/vm.cfg"
  cp -R "$OUT/webfs" "$VENDOR/rootfs"
  chmod -R u+rwX,go+rX,go-w "$VENDOR"
  write_sources > "$VENDOR/SOURCES.md"
  echo "vendor/linux: $(find "$VENDOR" -type f | wc -l) files, $(du -sh "$VENDOR" | cut -f1)"
}

write_sources() {
  cat <<EOF
# vendor/linux: sources and licenses

This directory is generated by \`image/build.sh\` (see \`image/\` for the
build recipe and the patches) and served to browsers as \`/linux/\`.

| File | What | License | Source |
|------|------|---------|--------|
| \`tinyemu.js\`, \`tinyemu.wasm\` | TinyEMU 2019-12-21 by Fabrice Bellard, compiled with emscripten 7.0.5 (\`emscripten/emsdk:7.0.5\`) with the patches in \`image/patches/\` | MIT (\`MIT-LICENSE.txt\` in the source) | <$TINYEMU_URL> (sha256 \`$TINYEMU_SHA256\`) |
| \`bbl64.bin\` | riscv-pk Berkeley Boot Loader, git ac2c910b18c3e36cfd85080472e78ad2fe484325 with TinyEMU's \`riscv-pk.diff\` | BSD-3-Clause | \`patches/\` in <$DISKIMAGE_URL> (sha256 \`$DISKIMAGE_SHA256\`); upstream <https://github.com/riscv-software-src/riscv-pk> |
| \`kernel-riscv64.bin\` | Linux 4.15 (riscv-linux git a3b1e7acc6a181e04e9a943942084395df4498dd) with TinyEMU's \`riscv-linux.diff\` and \`config_linux_riscv64\` | GPL-2.0 | the same tarball: \`patches/riscv-linux.diff\`, \`patches/config_linux_riscv64\`, \`patches/readme.txt\`; upstream <https://github.com/riscv/riscv-linux> and <https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tag/?h=v4.15> |
| \`vm.cfg\` | TinyEMU machine configuration (\`image/vm.cfg\`) | MIT (this repository) | this repository |
| \`rootfs/\` | the guest's root file system in TinyEMU's 9p-over-HTTP format (\`rootfs/head\`, \`rootfs/files/<id>\`; file 1 is the file list), made by TinyEMU's \`build_filelist\` from the Alpine packages below plus \`image/guest/\` | per package, below | below |

TinyEMU, MIT License: Copyright (c) 2016-2019 Fabrice Bellard. Permission
is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions: The above
copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED
"AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.

## Alpine Linux packages (edge, riscv64)

Installed by \`image/assemble_rootfs.sh\` from
<https://dl-cdn.alpinelinux.org/alpine/edge/>, versions pinned in
\`image/packages.lock\`. Removed after installation: man pages, docs and
\`/usr/lib/libc.a\`. Each package's build recipe (APKBUILD) and patches are
in Alpine's aports repository at the commit listed; binary packages and
their sources are linked from <https://pkgs.alpinelinux.org/>.

| Package | Version | License | Recipe (aports) |
|---------|---------|---------|-----------------|
EOF
  awk -F: -v repos="$OUT/apk-repos.txt" '
    BEGIN { while ((getline line < repos) > 0) { split(line, a, " "); repo[a[1]] = a[2] } }
    function flush() {
      if (p == "") return
      r = (p in repo) ? repo[p] : "main"
      url = "https://gitlab.alpinelinux.org/alpine/aports/-/tree/" c "/" r "/" o
      printf "| %s | %s | %s | [%s/%s @ %s](%s) |\n", p, v, l, r, o, substr(c, 1, 12), url
      p = ""
    }
    /^P:/ { flush(); p = substr($0, 3) }
    /^V:/ { v = substr($0, 3) }
    /^L:/ { l = substr($0, 3) }
    /^o:/ { o = substr($0, 3) }
    /^c:/ { c = substr($0, 3) }
    END { flush() }
  ' "$OUT/rootfs/lib/apk/db/installed"
}

for s in $steps; do
  "step_$s"
done
log "done"
