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
set -eu
root="$1"
lock="${2:-}"
repos_out="${3:-}"
here="$(cd "$(dirname "$0")" && pwd)"
mirror="https://dl-cdn.alpinelinux.org/alpine/edge"
repos="-X $mirror/main -X $mirror/community"
packages="alpine-baselayout busybox musl musl-dev tcc tcc-libs strace"

apk add --no-cache alpine-keys >/dev/null
if [ -n "$lock" ] && [ -s "$lock" ]; then
  packages="$(grep -v '^#' "$lock" | grep .)"
  echo "installing the versions pinned in $(basename "$lock")"
fi
mkdir -p "$root"
# shellcheck disable=SC2086
apk add --root "$root" --arch riscv64 --initdb --no-scripts --no-cache \
  --keys-dir /usr/share/apk/keys/riscv64 $repos $packages

# What busybox's install script would do: one symlink per applet.
while read -r path; do
  path="${path#/}"
  mkdir -p "$root/$(dirname "$path")"
  [ -e "$root/$path" ] || [ -L "$root/$path" ] || ln -s /bin/busybox "$root/$path"
done < "$root/etc/busybox-paths.d/busybox"

# cc is TinyCC.
ln -sf tcc "$root/usr/bin/cc"

# Users: root runs the agent, student runs the exercises.
echo 'student:x:1000:1000:student:/home/student:/bin/sh' >> "$root/etc/passwd"
echo 'student:x:1000:' >> "$root/etc/group"
echo 'student:!::0:::::' >> "$root/etc/shadow"

install -d "$root/etc/codeladder" "$root/work" "$root/home"
install -m 0755 "$here/guest/rc" "$here/guest/agent" "$root/etc/codeladder/"
install -m 0644 "$here/guest/inittab" "$root/etc/inittab"
install -m 0644 "$here/guest/profile" "$root/etc/profile"
echo codeladder > "$root/etc/hostname"
chmod 1777 "$root/tmp"

# Trim what a headless exercise box never needs (apk.log has timestamps,
# which would make every build differ). libc.a (28 MB, over the
# 25 MiB per-file limit of the host) is only for static linking; tcc links
# against libc.so.
rm -rf "$root/var/cache/apk" "$root/lib/apk/db/scripts.tar" "$root/lib/apk/db/scripts.tar.gz" \
       "$root/usr/share/man" "$root/usr/share/doc" "$root/usr/share/info" \
       "$root/usr/lib/libc.a" "$root/var/log/apk.log"

if [ -n "${SOURCE_DATE_EPOCH:-}" ]; then
  apk add --no-cache coreutils >/dev/null
  find "$root" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
fi

if [ -n "$repos_out" ]; then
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
