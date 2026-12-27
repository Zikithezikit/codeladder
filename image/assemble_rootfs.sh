#!/bin/sh
# Assemble the guest root filesystem in $1 from riscv64 Alpine packages and
# the files in guest/. Runs inside an x86_64 Alpine container (see
# build.sh): nothing in the riscv64 tree is executed here.
#
#   assemble_rootfs.sh ROOT [LOCK [REPOS_OUT]]
#
# LOCK: if the file exists, install exactly the "name=version" lines it
# lists instead of resolving the newest packages. REPOS_OUT: write
# "name repository" for every installed package (for SOURCES.md).
# SOURCE_DATE_EPOCH: if set, every file's mtime is set to it.
# SYSROOT: if set, copy musl's headers and static-linking files (crt*.o,
# libc.a) there, outside the guest, for image/build.sh's clmux step.
# APK_DIR: if set (needs LOCK), install the signed .apk files in it that
# LOCK names (<name>-<version>.apk, as saved by fetch_sources.sh) instead
# of downloading them, so the guest can be rebuilt after Alpine edge has
# dropped the pinned revisions. APK_DIR/repos.txt, if present, is copied
# to REPOS_OUT.
set -eu
root="$1"
lock="${2:-}"
repos_out="${3:-}"
here="$(cd "$(dirname "$0")" && pwd)"
mirror="https://dl-cdn.alpinelinux.org/alpine/edge"
repos="-X $mirror/main -X $mirror/community"
packages="alpine-baselayout busybox musl musl-dev tcc tcc-libs strace make
  mandoc mandoc-apropos less man-pages man-pages-posix
  busybox-doc less-doc make-doc mandoc-doc strace-doc tcc-doc"

apk add --no-cache alpine-keys >/dev/null
if [ -n "$lock" ] && [ -s "$lock" ]; then
  packages="$(grep -v '^#' "$lock" | grep .)"
  echo "installing the versions pinned in $(basename "$lock")"
fi
if [ -n "${APK_DIR:-}" ]; then
  [ -n "$lock" ] && [ -s "$lock" ] || { echo "APK_DIR needs a lock file" >&2; exit 1; }
  files=""
  for pin in $packages; do
    f="$APK_DIR/${pin%%=*}-${pin#*=}.apk"
    [ -f "$f" ] || { echo "missing $f" >&2; exit 1; }
    files="$files $f"
  done
  packages="$files"
  # No repositories: nothing is downloaded, and apk must be told that
  # packages without one are fine.
  repos="--force-non-repository"
  echo "installing from $APK_DIR (no download)"
fi
mkdir -p "$root"
# shellcheck disable=SC2086
apk add --root "$root" --arch riscv64 --initdb --no-scripts --no-cache \
  --keys-dir /usr/share/apk/keys/riscv64 $repos $packages

if [ -n "${APK_DIR:-}" ]; then
  # Make apk's records match an install from the mirror, so both ways
  # give the same tree: the world file pins versions (not file hashes),
  # and the repository index lists noarch packages under riscv64.
  # apk sorts the world file by name.
  grep -v '^#' "$lock" | grep . | LC_ALL=C sort -t '=' -k1,1 > "$root/etc/apk/world"
  sed -i 's/^A:noarch$/A:riscv64/' "$root/lib/apk/db/installed"
fi

# What busybox's install script would do: one symlink per applet.
while read -r path; do
  path="${path#/}"
  mkdir -p "$root/$(dirname "$path")"
  [ -e "$root/$path" ] || [ -L "$root/$path" ] || ln -s /bin/busybox "$root/$path"
done < "$root/etc/busybox-paths.d/busybox"

# gcc is a wrapper that runs TinyCC with gcc's usual flags; cc is the
# same, so the exercise Makefile (CC ?= cc) gets it too.
install -m 0755 "$here/guest/gcc" "$root/usr/bin/gcc"
ln -sf gcc "$root/usr/bin/cc"

# man and its pages. The script stands before mandoc's man in PATH. less
# needs only the descriptions of a few terminals.
install -m 0755 "$here/guest/man" "$root/usr/local/bin/man"
sh "$here/man_pages.sh" "$root" "$(sed -n '/^P:mandoc$/,/^$/s/^V://p' "$root/lib/apk/db/installed")"
for f in "$root"/etc/terminfo/*/*; do
  case "${f##*/}" in ansi|dumb|linux|screen|screen-256color|vt100|xterm|xterm-256color) ;; *) rm "$f" ;; esac
done
find "$root/etc/terminfo" -type d -empty -delete

# Users: root runs clmux and run-job, student runs the exercises, learner
# runs the terminal's shell. /home is a tmpfs: rc makes their home
# directories.
echo 'student:x:1000:1000:student:/home/student:/bin/sh' >> "$root/etc/passwd"
echo 'student:x:1000:' >> "$root/etc/group"
echo 'student:!::0:::::' >> "$root/etc/shadow"
echo 'learner:x:1001:1001:learner:/home/learner:/bin/sh' >> "$root/etc/passwd"
echo 'learner:x:1001:' >> "$root/etc/group"
echo 'learner:!::0:::::' >> "$root/etc/shadow"

# /etc/codeladder/clmux is compiled and added by the clmux step of
# image/build.sh, from the files kept in $SYSROOT below.
install -d "$root/etc/codeladder" "$root/work" "$root/home"
install -m 0755 "$here/guest/rc" "$here/guest/run-job" "$root/etc/codeladder/"
install -m 0644 "$here/guest/inittab" "$root/etc/inittab"
install -m 0644 "$here/guest/profile" "$root/etc/profile"
echo codeladder > "$root/etc/hostname"
chmod 1777 "$root/tmp"

if [ -n "${SYSROOT:-}" ]; then
  rm -rf "$SYSROOT"
  mkdir -p "$SYSROOT/lib"
  cp -a "$root/usr/include" "$SYSROOT/include"
  cp "$root/usr/lib/crt1.o" "$root/usr/lib/crti.o" "$root/usr/lib/crtn.o" \
     "$root/usr/lib/libc.a" "$SYSROOT/lib/"
fi

# Trim what a headless exercise box never needs (apk.log has timestamps,
# which would make every build differ). libc.a (28 MB, over the
# 25 MiB per-file limit of the host) is only for static linking; tcc links
# against libc.so.
rm -rf "$root/var/cache/apk" "$root/lib/apk/db/scripts.tar" "$root/lib/apk/db/scripts.tar.gz" \
       "$root/usr/share/doc" "$root/usr/share/info" "$root/usr/share/licenses" \
       "$root/usr/lib/libc.a" "$root/var/log/apk.log"

if [ -n "${SOURCE_DATE_EPOCH:-}" ]; then
  apk add --no-cache coreutils >/dev/null
  find "$root" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
fi

if [ -n "$repos_out" ] && [ -n "${APK_DIR:-}" ] && [ -f "$APK_DIR/repos.txt" ]; then
  cp "$APK_DIR/repos.txt" "$repos_out"
elif [ -n "$repos_out" ]; then
  : > "$repos_out"
  for repo in main community; do
    wget -qO- "$mirror/$repo/riscv64/APKINDEX.tar.gz" | tar -xzO APKINDEX \
      | sed -n 's/^P://p' | sort -u > "/tmp/index-$repo"
  done
  sed -n 's/^P://p' "$root/lib/apk/db/installed" | while read -r name; do
    if grep -qx "$name" /tmp/index-main; then echo "$name main"
    elif grep -qx "$name" /tmp/index-community; then echo "$name community"
    else echo "$name unknown"; fi
  done >> "$repos_out"
fi
