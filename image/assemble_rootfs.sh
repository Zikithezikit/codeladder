#!/bin/sh
# Assemble the guest root filesystem in $1 from riscv64 Alpine packages and
# the files in guest/. Runs inside an x86_64 Alpine container: nothing in
# the riscv64 tree is executed here.
set -eu
root="$1"
here="$(cd "$(dirname "$0")" && pwd)"
repos="-X https://dl-cdn.alpinelinux.org/alpine/edge/main -X https://dl-cdn.alpinelinux.org/alpine/edge/community"

apk add --no-cache alpine-keys >/dev/null
mkdir -p "$root"
# shellcheck disable=SC2086
apk add --root "$root" --arch riscv64 --initdb --no-scripts --no-cache \
  --keys-dir /usr/share/apk/keys/riscv64 $repos \
  alpine-baselayout busybox musl musl-dev tcc tcc-libs strace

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

# Trim what a headless exercise box never needs.
rm -rf "$root/var/cache/apk" "$root/lib/apk/db/scripts.tar" "$root/usr/share/man" \
       "$root/usr/share/doc" "$root/usr/share/info"
