#!/bin/sh
# Build the CodeLadder Linux guest from pinned sources, with Docker.
#
#   image/build.sh [--update-lock] [--apk-dir=DIR] [STEP ...]
#
# Steps (default: all of them, in this order):
#   fetch   download TinyEMU and Bellard's RISC-V Linux disk image tarballs
#           (sha256-pinned) into image/out/dl, unpack them into
#           image/out/src and apply image/patches/*.patch to TinyEMU
#   rootfs  assemble the riscv64 Alpine root file system in image/out/rootfs
#           with the package versions pinned in image/packages.lock
#           (--update-lock: resolve the newest edge packages and rewrite it;
#           --apk-dir=DIR: install the .apk files saved by the sources step,
#           e.g. image/out/sources/apk, instead of downloading them: Alpine
#           edge keeps only the newest revision of each package, so a pin
#           stops resolving once Alpine updates that package), and with
#           the manual pages image/man_pages.sh picks and makes; musl's
#           headers and static libc are kept in image/out/sysroot
#   clmux   cross-compile image/guest/clmux.c (the console multiplexer)
#           into a static riscv64 binary against that musl, with Debian's
#           gcc-riscv64-linux-gnu 12.2.0 at the versions pinned below,
#           from snapshot.debian.org (nothing riscv64 runs), and install
#           it as /etc/codeladder/clmux in image/out/rootfs
#   native  build the native temu and build_filelist; image/out/native/ is a
#           complete VM directory (temu, bbl64.bin, kernel-riscv64.bin,
#           vm.cfg, rootfs/), the default of tools/check_exercises.py --guest
#   web     build TinyEMU for the web with emscripten (image/out/web)
#   webfs   turn the root file system into TinyEMU's 9p-over-HTTP tree
#           (image/out/webfs: head + files/<id>)
#   vendor  copy the web build and image/licenses/ into vendor/linux/ and
#           write SOURCES.md
#   sources (not run by default) collect the complete corresponding source
#           of the guest in image/out/sources/ and pack it as
#           image/out/codeladder-linux-sources.tar: the kernel tree, the
#           TinyEMU and disk image tarballs, every Alpine package's recipe
#           and upstream sources (checked against the recipe's sha512sums),
#           the exact signed .apk files, and this directory. Publish that
#           tarball with every vendor/linux/ that is deployed (see
#           vendor/linux/SOURCES.md).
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
# The kernel source the disk image's kernel was built from (with the
# disk image's patches/riscv-linux.diff and patches/config_linux_riscv64).
LINUX_COMMIT=a3b1e7acc6a181e04e9a943942084395df4498dd
LINUX_TARBALL="riscv-linux-$LINUX_COMMIT.tar.gz"
LINUX_URL="https://github.com/riscvarchive/riscv-linux/archive/$LINUX_COMMIT.tar.gz"
LINUX_SHA256=cd7d190fcd20ee3a326329374a67c9e2839393669aa283def2a2ee0daeee9020

# Container images, pinned by digest.
ALPINE_IMAGE="alpine:edge@sha256:2dea97a48e36f00d50cb2bb9dda99384da355affd1e2041e85dcf20321d9cc83"
DEBIAN_IMAGE="debian:bookworm@sha256:b67460dbc208490b4a9bc304fbf64bdbba683ac535343686e2fe5639eeffd9e6"
EMSDK_IMAGE="emscripten/emsdk:7.0.5@sha256:b65cf3fb6a6737d45401458342164e1e5a1f20b5917bc4dc6c445bae6a0f10c1"

# The riscv64 cross compiler that builds clmux, which ships in vendor/linux:
# installed from the snapshot.debian.org timestamp the Debian image above
# was made from (its /etc/apt/sources.list.d/debian.sources names it), at
# these exact versions, and checked against libgcc.a's sha256, so a rebuild
# links the same compiler and libgcc whatever bookworm's archive holds now.
DEBIAN_SNAPSHOT=20261218T000000Z
RISCV_GCC_DEBS="gcc-riscv64-linux-gnu=4:12.2.0-5 gcc-12-riscv64-linux-gnu=12.2.0-13cross1 cpp-12-riscv64-linux-gnu=12.2.0-13cross1 libgcc-12-dev-riscv64-cross=12.2.0-13cross1 binutils-riscv64-linux-gnu=2.40-2"
RISCV_LIBGCC_SHA256=735d66d90967e002d5055f469d05dfb6dd7e409d5d88866dd56065835e13660c

# Every file in the guest gets this mtime (2026-01-01), so rebuilds of the
# same packages produce the same tree.
SOURCE_DATE_EPOCH=1767225600
# Upper bound for what the guest may write into the web root file system
# (it lives in the page's memory).
WEBFS_MAX_MB=256

UID_GID="$(id -u):$(id -g)"
update_lock=0
apk_dir=""
steps=""
for arg in "$@"; do
  case "$arg" in
    --update-lock) update_lock=1 ;;
    --apk-dir=?*) apk_dir="$(cd "${arg#--apk-dir=}" && pwd)" || exit 2 ;;
    fetch|rootfs|clmux|native|web|webfs|vendor|sources) steps="$steps $arg" ;;
    -h|--help) sed -n '2,/^set -eu$/p' "$0" | sed '$d'; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done
[ -n "$steps" ] || steps="fetch rootfs clmux native web webfs vendor"

log() { printf '\n== %s\n' "$*"; }
die() { echo "error: $*" >&2; exit 1; }

if [ -n "$apk_dir" ] && [ "$update_lock" = 1 ]; then
  die "--apk-dir installs the pinned versions: it does not go with --update-lock"
fi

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
  set --
  if [ -n "$apk_dir" ]; then
    [ -n "$lockarg" ] || die "--apk-dir needs image/packages.lock"
    set -- -e APK_DIR=/apk -v "$apk_dir:/apk:ro"
  fi
  docker run --rm -e SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" -e SYSROOT=/out/sysroot "$@" \
    -v "$HERE:/image:ro" -v "$OUT:/out" "$ALPINE_IMAGE" \
    sh -c "sh /image/assemble_rootfs.sh /out/rootfs '$lockarg' /out/apk-repos.txt && chown $UID_GID /out/apk-repos.txt"
  installed="$OUT/rootfs/lib/apk/db/installed"
  [ -f "$installed" ] || die "no apk database in the root file system"
  awk -F: '/^P:/ { p = $2 } /^V:/ { print p "=" $2 }' "$installed" | LC_ALL=C sort > "$OUT/packages.resolved"
  if [ -z "$lockarg" ]; then
    {
      echo "# Alpine edge riscv64 packages in the guest, written by image/build.sh."
      echo "# Rebuilds install exactly these; image/build.sh --update-lock refreshes them."
      cat "$OUT/packages.resolved"
    } > "$LOCK"
    echo "wrote $LOCK"
  elif ! grep -v '^#' "$LOCK" | LC_ALL=C sort | cmp -s - "$OUT/packages.resolved"; then
    die "installed packages differ from image/packages.lock (see $OUT/packages.resolved)"
  fi
}

step_clmux() {
  log "clmux: the console multiplexer, static riscv64"
  [ -f "$OUT/sysroot/lib/libc.a" ] && [ -d "$OUT/rootfs" ] || die "run the rootfs step first"
  # -nostdinc/-nostdlib: musl's headers, start files and libc.a from the
  # guest's musl-dev, and only libgcc from the cross compiler.
  docker run --rm -v "$OUT:/out" -v "$HERE/guest/clmux.c:/src/clmux.c:ro" "$DEBIAN_IMAGE" sh -ec "
    rm -f /etc/apt/sources.list.d/debian.sources
    echo 'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT bookworm main' \
      > /etc/apt/sources.list
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends $RISCV_GCC_DEBS >/dev/null
    riscv64-linux-gnu-gcc --version | head -1
    echo '$RISCV_LIBGCC_SHA256  '\$(riscv64-linux-gnu-gcc -print-libgcc-file-name) | sha256sum -c -
    S=/out/sysroot
    cd /src
    riscv64-linux-gnu-gcc -std=c11 -O2 -Wall -Wextra -Werror -fno-pie -no-pie -static \
      -nostdinc -isystem \$S/include -nostdlib -Wl,--build-id=none -s -o /tmp/clmux \
      \$S/lib/crt1.o \$S/lib/crti.o clmux.c \
      -Wl,--start-group \$S/lib/libc.a \$(riscv64-linux-gnu-gcc -print-libgcc-file-name) -Wl,--end-group \
      \$S/lib/crtn.o
    install -m 0755 /tmp/clmux /out/rootfs/etc/codeladder/clmux
    touch -h -d @$SOURCE_DATE_EPOCH /out/rootfs/etc/codeladder/clmux /out/rootfs/etc/codeladder
    ls -l /out/rootfs/etc/codeladder/clmux && sha256sum /out/rootfs/etc/codeladder/clmux
  "
}

step_native() {
  log "native: temu and build_filelist"
  [ -d "$OUT/src/$TINYEMU" ] || die "run the fetch step first"
  [ -d "$OUT/rootfs" ] || die "run the rootfs step first"
  [ -x "$OUT/rootfs/etc/codeladder/clmux" ] || die "run the clmux step first"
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
  # The rootfs step leaves clmux out: without it the console stays silent.
  [ -x "$OUT/rootfs/etc/codeladder/clmux" ] || die "run the clmux step first"
  out_rm "$OUT/webfs"
  # /.preload2/preload.txt tells TinyEMU's fs_net which files to fetch in
  # parallel when a given file is first opened: image/preload.txt lists the
  # boot files (under /bin/busybox), man's and its pager's, and tcc's files
  # (under /usr/bin/tcc, the last entry), and every header in /usr/include
  # is added to the latter, so the first compile does not fetch headers one
  # by one. It names real files (fs_net follows no links) and has no
  # comments (fs_net loops forever on a '#').
  # Alpine's package database stays out: the guest has no apk, and it is
  # a quarter of a megabyte.
  docker run --rm -v "$OUT:/out" -v "$HERE:/image:ro" "$DEBIAN_IMAGE" sh -ec "
    cp -a /out/rootfs /tmp/rootfs
    rm -r /tmp/rootfs/lib/apk
    for f in \$(grep -o '/[^ ]*' /image/preload.txt); do
      [ -f \"/tmp/rootfs\$f\" ] && [ ! -L \"/tmp/rootfs\$f\" ] \\
        || { echo \"image/preload.txt: the guest has no file \$f\" >&2; exit 1; }
    done
    mkdir -p /tmp/rootfs/.preload2
    { cat /image/preload.txt
      cd /tmp/rootfs && find usr/include -type f | LC_ALL=C sort | sed 's|^|  /|'
    } > /tmp/rootfs/.preload2/preload.txt
    touch -h -d @$SOURCE_DATE_EPOCH /tmp/rootfs/.preload2 /tmp/rootfs/.preload2/preload.txt /tmp/rootfs /tmp/rootfs/lib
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
  rm -rf "${VENDOR:?}/licenses"
  cp -R "$HERE/licenses" "$VENDOR/licenses"
  chmod -R u+rwX,go+rX,go-w "$VENDOR"
  write_sources > "$VENDOR/SOURCES.md"
  echo "vendor/linux: $(find "$VENDOR" -type f | wc -l) files, $(du -sh "$VENDOR" | cut -f1)"
}

# tar, with root as every file's owner instead of whoever runs this script.
nameless_tar() {
  if tar --version | grep -q GNU; then
    tar --owner=root:0 --group=root:0 "$@"
  else
    tar --uid 0 --gid 0 --uname root --gname root "$@"
  fi
}

step_sources() {
  log "sources: the corresponding source of the guest"
  installed="$OUT/rootfs/lib/apk/db/installed"
  [ -f "$installed" ] && [ -f "$OUT/apk-repos.txt" ] || die "run the rootfs step first"
  mkdir -p "$OUT/dl"
  fetch_pinned "$TINYEMU_URL" "$TINYEMU_SHA256" "$OUT/dl/$TINYEMU.tar.gz"
  fetch_pinned "$DISKIMAGE_URL" "$DISKIMAGE_SHA256" "$OUT/dl/$DISKIMAGE.tar.gz"
  fetch_pinned "$LINUX_URL" "$LINUX_SHA256" "$OUT/dl/$LINUX_TARBALL"
  out_rm "$OUT/sources"
  mkdir -p "$OUT/sources/upstream"
  docker run --rm -v "$HERE:/image:ro" -v "$OUT:/out" "$ALPINE_IMAGE" sh -c "
    sh /image/fetch_sources.sh /out/rootfs/lib/apk/db/installed /out/apk-repos.txt \
      /image/packages.lock /out/sources && chown -R $UID_GID /out/sources"
  cp "$OUT/dl/$TINYEMU.tar.gz" "$OUT/dl/$DISKIMAGE.tar.gz" "$OUT/dl/$LINUX_TARBALL" "$OUT/sources/upstream/"
  # This repository's part: the build scripts, patches and guest files.
  nameless_tar -C "$ROOT" --exclude=image/out -cf "$OUT/sources/codeladder-image.tar" image
  write_sources_readme > "$OUT/sources/README"
  (
    cd "$OUT/sources" || exit 1
    find . -type f ! -name SHA256SUMS | LC_ALL=C sort | while read -r f; do
      echo "$(sha256 "$f")  ${f#./}"
    done > SHA256SUMS
  ) || die "cannot write $OUT/sources/SHA256SUMS"
  rm -f "$OUT/codeladder-linux-sources.tar"
  nameless_tar -C "$OUT" -cf "$OUT/codeladder-linux-sources.tar" sources
  echo "$OUT/codeladder-linux-sources.tar: $(du -h "$OUT/codeladder-linux-sources.tar" | cut -f1)"
}

write_sources_readme() {
  cat <<EOF
Complete corresponding source of the CodeLadder Linux guest (vendor/linux/),
collected by image/build.sh sources. See vendor/linux/SOURCES.md.

upstream/$LINUX_TARBALL
    Linux 4.15 for RISC-V (riscv-linux git $LINUX_COMMIT). The kernel
    binary is this tree with patches/riscv-linux.diff applied, built with
    patches/config_linux_riscv64; both are in upstream/$DISKIMAGE.tar.gz
    (see patches/readme.txt there).
upstream/$DISKIMAGE.tar.gz
    Fabrice Bellard's disk image: the kernel and boot loader binaries
    used as they are, with their patches and build configurations.
upstream/$TINYEMU.tar.gz
    TinyEMU; image/patches/ in codeladder-image.tar is applied to it.
aports/<repository>/<origin>/
    Alpine's build recipe (APKBUILD) and patches for every package in the
    guest, at the aports commit its binary was built from.
distfiles/
    The upstream source archives those recipes name, checked against the
    recipes' sha512sums.
apk/
    The exact signed riscv64 binary packages installed in the guest
    (image/build.sh --apk-dir=... rebuilds the guest from them).
codeladder-image.tar
    CodeLadder's image/ directory: how the guest is assembled.
SHA256SUMS
    Checksums of all of the above.
EOF
}

write_sources() {
  cat <<EOF
# vendor/linux: sources and licenses

This directory is generated by \`image/build.sh\` (see \`image/\` for the
build recipe and the patches) and served to browsers as \`/linux/\`. The
full license texts are in [\`licenses/\`](licenses/), listed under
"License texts" below.

| File | What | License | Source |
|------|------|---------|--------|
| \`tinyemu.js\`, \`tinyemu.wasm\` | TinyEMU 2019-12-21 by Fabrice Bellard, compiled with emscripten 7.0.5 (\`emscripten/emsdk:7.0.5\`) with the patches in \`image/patches/\` | MIT ([\`licenses/tinyemu-MIT-LICENSE.txt\`](licenses/tinyemu-MIT-LICENSE.txt)) | <$TINYEMU_URL> (sha256 \`$TINYEMU_SHA256\`) |
| \`bbl64.bin\` | riscv-pk Berkeley Boot Loader, git ac2c910b18c3e36cfd85080472e78ad2fe484325 with TinyEMU's \`riscv-pk.diff\` | BSD-3-Clause ([\`licenses/riscv-pk-LICENSE.txt\`](licenses/riscv-pk-LICENSE.txt)) | \`patches/\` in <$DISKIMAGE_URL> (sha256 \`$DISKIMAGE_SHA256\`); upstream <https://github.com/riscv-software-src/riscv-pk> |
| \`kernel-riscv64.bin\` | Linux 4.15 (riscv-linux git $LINUX_COMMIT) with TinyEMU's \`riscv-linux.diff\` and \`config_linux_riscv64\` | GPL-2.0-only ([\`licenses/linux-COPYING.txt\`](licenses/linux-COPYING.txt)) | see "Corresponding source" below: the kernel tree <$LINUX_URL> (sha256 \`$LINUX_SHA256\`) and, in the disk image tarball above, \`patches/riscv-linux.diff\`, \`patches/config_linux_riscv64\` and \`patches/readme.txt\` |
| \`vm.cfg\` | TinyEMU machine configuration (\`image/vm.cfg\`) | MIT (this repository) | this repository |
| \`rootfs/\` | the guest's root file system in TinyEMU's 9p-over-HTTP format (\`rootfs/head\`, \`rootfs/files/<id>\`; file 1 is the file list), made by TinyEMU's \`build_filelist\` from the Alpine packages below plus \`image/guest/\` | per package, below | below |
| \`rootfs/etc/codeladder/clmux\` | CodeLadder's console multiplexer: \`image/guest/clmux.c\` compiled by the clmux step of \`image/build.sh\` with Debian bookworm's riscv64 cross GCC 12.2.0 (\`$RISCV_GCC_DEBS\` from <http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/>; libgcc.a sha256 \`$RISCV_LIBGCC_SHA256\`), statically linked with the guest's musl (\`libc.a\` of musl-dev, below) and libgcc | MIT (this repository); musl: MIT; libgcc: GPL-3.0-or-later with the GCC Runtime Library Exception 3.1 ([\`licenses/GCC-exception-3.1.txt\`](licenses/GCC-exception-3.1.txt)) | this repository; musl below |
| \`licenses/\` | the license texts listed below | each file's own | copied from the upstream sources |

## Alpine Linux packages (edge, riscv64)

Installed by \`image/assemble_rootfs.sh\` from
<https://dl-cdn.alpinelinux.org/alpine/edge/>, versions pinned in
\`image/packages.lock\`. Left out of the guest: \`/usr/lib/libc.a\`,
documents other than manual pages, the manual pages of what this Linux
does not have (commands, the POSIX pages of headers and C functions,
mandoc's C library), man-pages' own programs but \`sortman\`, most
terminal descriptions, and Alpine's package database. Each package's
build recipe (APKBUILD) and patches are in Alpine's aports repository at
the commit listed. The license is the one in the package's metadata,
except where noted.

| Package | Version | License | Recipe (aports) |
|---------|---------|---------|-----------------|
EOF
  awk -F: -v repos="$OUT/apk-repos.txt" '
    BEGIN {
      while ((getline line < repos) > 0) { split(line, a, " "); repo[a[1]] = a[2] }
      # Licenses where the Alpine metadata is out of date (checked
      # against the upstream source).
      fix["strace"] = "LGPL-2.1-or-later (upstream COPYING; the Alpine metadata says BSD-3-Clause)"
      fix["strace-doc"] = fix["strace"]
      fix["man-pages"] = "named in each page (the Alpine metadata says GPL-2.0-or-later)"
      fix["man-pages-posix"] = "the POSIX copyright notice, see Manual pages below"
    }
    function flush() {
      if (p == "") return
      r = (p in repo) ? repo[p] : "main"
      url = "https://gitlab.alpinelinux.org/alpine/aports/-/tree/" c "/" r "/" o
      printf "| %s | %s | %s | [%s/%s @ %s](%s) |\n", p, v, (p in fix) ? fix[p] : l, r, o, substr(c, 1, 12), url
      p = ""
    }
    /^P:/ { flush(); p = substr($0, 3) }
    /^V:/ { v = substr($0, 3) }
    /^L:/ { l = substr($0, 3) }
    /^o:/ { o = substr($0, 3) }
    /^c:/ { c = substr($0, 3) }
    END { flush() }
  ' "$OUT/rootfs/lib/apk/db/installed"
  cat <<EOF

## Manual pages

\`rootfs/usr/share/man\`, put together by \`image/man_pages.sh\`. The pages
are their own source, compressed with gzip.

| Pages | From | License |
|-------|------|---------|
| every page not listed below | the Linux man-pages project (in \`printf.3\` and \`pthread_getattr_default_np.3\` a comma is taken out of NAME) | named at the top of each page; the texts are in [\`licenses/man-pages/\`](licenses/man-pages/) and, for the GNU licenses and 0BSD, in [\`licenses/\`](licenses/) |
| section 1p | the POSIX standard (IEEE Std 1003.1-2017), reprinted by the Linux man-pages project with permission | [\`licenses/man-pages-posix-COPYRIGHT.txt\`](licenses/man-pages-posix-COPYRIGHT.txt), and the notices in each page |
| the busybox commands, in sections 1 and 8 | made by \`image/busybox_pages.awk\` from BusyBox's own \`busybox.1\` and \`image/busybox_pages.txt\` | GPL-2.0-only, as BusyBox |
| \`gcc.1\` (also \`cc.1\`), \`ulimit.1\` | \`image/guest/\` | MIT (this repository) |
| those of less, make, mandoc, strace and tcc | their packages, above | as the package |

\`mandoc.db\` is the index of all of them, made by mandoc's \`makewhatis\`.

## License texts

Copied from the upstream sources into \`image/licenses/\` (and from there
into \`licenses/\` here). Update them when \`image/packages.lock\` changes.

| File | Applies to |
|------|------------|
| [\`GPL-2.0.txt\`](licenses/GPL-2.0.txt) | alpine-baselayout, alpine-baselayout-data; libdw and libelf (GPL-2.0-or-later option); the GPL-2.0-or-later parts of xz-libs and zstd-libs |
| [\`linux-COPYING.txt\`](licenses/linux-COPYING.txt) | the kernel: GPL-2.0 with the note on user programs |
| [\`busybox-LICENSE.txt\`](licenses/busybox-LICENSE.txt) | busybox, busybox-binsh, busybox-doc and the pages made from it: GPL-2.0-only |
| [\`LGPL-2.1.txt\`](licenses/LGPL-2.1.txt) | tcc, tcc-libs, tcc-doc, strace, strace-doc; the LGPL-2.1-or-later parts of xz-libs |
| [\`strace-COPYING.txt\`](licenses/strace-COPYING.txt) | strace's copyright notice |
| [\`GPL-3.0.txt\`](licenses/GPL-3.0.txt), [\`LGPL-3.0.txt\`](licenses/LGPL-3.0.txt) | libdw, libelf (elfutils) |
| [\`GPL-3.0.txt\`](licenses/GPL-3.0.txt) | make, make-doc: GPL-3.0-or-later |
| [\`mandoc-LICENSE.txt\`](licenses/mandoc-LICENSE.txt) | mandoc, mandoc-apropos, mandoc-doc: ISC, and the licenses it lists |
| [\`less-LICENSE.txt\`](licenses/less-LICENSE.txt) | less, less-doc: BSD-2-Clause (or GPL-3.0-or-later) |
| [\`ncurses-COPYING.txt\`](licenses/ncurses-COPYING.txt) | libncursesw, ncurses-terminfo-base: X11 |
| [\`man-pages/\`](licenses/man-pages/), and the GNU licenses above | man-pages |
| [\`man-pages-posix-COPYRIGHT.txt\`](licenses/man-pages-posix-COPYRIGHT.txt) | man-pages-posix |
| [\`GPL-3.0.txt\`](licenses/GPL-3.0.txt), [\`GCC-exception-3.1.txt\`](licenses/GCC-exception-3.1.txt) | libgcc (linked into \`clmux\`): GPL-3.0-or-later with the GCC Runtime Library Exception 3.1 |
| [\`musl-COPYRIGHT.txt\`](licenses/musl-COPYRIGHT.txt) | musl, musl-dev: MIT |
| [\`musl-fts-COPYING.txt\`](licenses/musl-fts-COPYING.txt) | musl-fts: BSD-3-Clause |
| [\`bzip2-LICENSE.txt\`](licenses/bzip2-LICENSE.txt) | libbz2 |
| [\`xz-COPYING.txt\`](licenses/xz-COPYING.txt), [\`xz-COPYING.0BSD.txt\`](licenses/xz-COPYING.0BSD.txt) | xz-libs (liblzma: 0BSD); a page of man-pages under 0BSD |
| [\`zlib-LICENSE.txt\`](licenses/zlib-LICENSE.txt) | zlib |
| [\`zstd-LICENSE.txt\`](licenses/zstd-LICENSE.txt) | zstd-libs: BSD-3-Clause (or GPL-2.0-or-later) |
| [\`tinyemu-MIT-LICENSE.txt\`](licenses/tinyemu-MIT-LICENSE.txt) | \`tinyemu.js\`, \`tinyemu.wasm\` |
| [\`riscv-pk-LICENSE.txt\`](licenses/riscv-pk-LICENSE.txt) | \`bbl64.bin\` |

## Corresponding source

The kernel, busybox, alpine-baselayout, TinyCC (tcc, tcc-libs), strace,
elfutils (libdw, libelf), GNU make, parts of xz-libs and zstd-libs and
some of the manual pages are under the GNU GPL or LGPL. Their complete
corresponding source is:

- the kernel: the riscv-linux tree at $LINUX_COMMIT
  (<$LINUX_URL>, sha256 \`$LINUX_SHA256\`) with
  \`patches/riscv-linux.diff\` applied and built with
  \`patches/config_linux_riscv64\`, both from the disk image tarball above;
- each Alpine package: its recipe and patches at the aports commit listed
  above, and the upstream archives the recipe names (the recipe pins
  their sha512 sums).

\`image/build.sh sources\` downloads and checks all of it, adds the exact
binary packages and CodeLadder's own \`image/\` directory, and packs it
as \`codeladder-linux-sources.tar\` with a \`SHA256SUMS\` list, so the
complete source of this exact guest can be reproduced even if the
upstream links above change.
EOF
}

for s in $steps; do
  "step_$s"
done
log "done"
