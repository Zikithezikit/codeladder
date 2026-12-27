#!/bin/sh
# The guest's manual pages. Runs inside the x86_64 Alpine container, from
# assemble_rootfs.sh, once the packages are installed in ROOT:
#
#   man_pages.sh ROOT MANDOC_VERSION
#
# - drops the pages of commands that are not in the guest, the POSIX pages
#   of headers and C functions, and mandoc's pages about its C library
# - puts the POSIX pages of the commands that are, and of the shell's own
#   (cd, trap), into man1p, where man looks after man1
# - gives every busybox command a page of its own (busybox_pages.awk)
# - adds the pages of the guest's gcc and of the shell's ulimit (guest/*.1)
# - writes mandoc.db, the index man reads. mandoc has the same format on
#   every machine, so the container's own mandoc writes it.
#   MANDOC_VERSION is the guest's; Alpine's newest does as well once that
#   one is gone from the mirror.
set -eu
root="$1"
version="$2"
here="$(cd "$(dirname "$0")" && pwd)"
man="$root/usr/share/man"
work="$(mktemp -d)"

# man-pages' own tools, for writing manual pages: they need bash and groff.
for f in "$root"/usr/bin/*; do
  [ ! -f "$f" ] || [ -L "$f" ] || ! head -n 1 "$f" | grep -aq '^#!.*bash' || rm "$f"
done

in_guest() {
  for dir in bin sbin usr/bin usr/sbin; do
    if [ -e "$root/$dir/$1" ] || [ -L "$root/$dir/$1" ]; then return 0; fi
  done
  return 1
}

for f in "$man"/man1/*.1.gz "$man"/man8/*.8.gz; do
  name="$(basename "$f" | sed 's/\.[18]\.gz$//')"
  case "$name" in intro|ld.so|ld-linux*) continue ;; esac
  in_guest "$name" || rm "$f"
done
rm -f "$man"/man3/mandoc*.3.gz "$man"/man3/mansearch.3.gz "$man"/man3/mchars_alloc.3.gz "$man"/man3/tbl.3.gz

builtins=" alias bg break cd colon command continue dot eval exec exit export fg getopts hash jobs
  read readonly return set shift times trap type ulimit umask unalias unset wait "
builtins="$(echo $builtins | sed 's/^/ /; s/$/ /')"
mkdir -p "$man/man1p"
for f in "$man"/man1/*.1p.gz; do
  name="$(basename "$f" .1p.gz)"
  case "$builtins" in *" $name "*) mv "$f" "$man/man1p/"; continue ;; esac
  if in_guest "$name"; then mv "$f" "$man/man1p/"; else rm "$f"; fi
done
rm -rf "$man"/man0 "$man"/man3/*.3p.gz
ls "$man/man1p" | sed 's/\.1p\.gz$//' > "$work/posix"

# The functions, for the commands of the same name to point to: man opens
# kill(1) for "kill", and in a C lesson kill(2) is often the one to read.
# (stty(2) is a system call that Linux doesn't have.)
ls "$man/man2" "$man/man3" | sed -n 's/\.\([23]\)\.gz$/ \1/p' | grep -v '^stty ' > "$work/functions"

# The busybox commands: section 8 for the system's, 1 for the rest. (init
# is a system command too, but other pages know it as init(1).)
while read -r path; do
  [ "$(readlink "$root/$path")" = /bin/busybox ] || continue
  name="${path##*/}"
  case "$path" in
    sbin/init) echo "$name 1" ;;
    sbin/*|*/sbin/*|*/mount|*/umount|*/netstat|*/ping|*/ping6|*/lsof) echo "$name 8" ;;
    *) echo "$name 1" ;;
  esac
done < "$root/etc/busybox-paths.d/busybox" | sort -u > "$work/commands"
mkdir -p "$work/man1" "$work/man8"
# busybox 1.38's own slips: options that stat, ln and fdisk refuse, and half a
# sentence in tail's text.
gunzip -c "$man/man1/busybox.1.gz" | sed -e 's/^stat \[\\-ltf\]/stat [\\-Ltf]/' \
  -e 's/^ln \[\\-sfnbtv\]/ln [\\-sfnbTv]/' -e 's/\\-T PARTTYPE/\\-t PARTTYPE/' \
  -e 's/ (or stdin) to\.$/ (or stdin)./' > "$work/busybox.1"
awk -f "$here/busybox_pages.awk" -v out="$work" -v commands="$work/commands" -v posix="$work/posix" \
  -v functions="$work/functions" -v extra="$here/busybox_pages.txt" "$work/busybox.1"
cp "$here/guest/gcc.1" "$here/guest/ulimit.1" "$work/man1/"
gzip -9n "$work"/man1/* "$work"/man8/*
cp "$work"/man1/*.gz "$man/man1/"
cp "$work"/man8/*.gz "$man/man8/"

# Other names of the same commands.
ln -sf gcc.1.gz "$man/man1/cc.1.gz"
ln -sf make.1.gz "$man/man1/gmake.1.gz"
ln -sf grep.1.gz "$man/man1/egrep.1.gz"
ln -sf grep.1.gz "$man/man1/fgrep.1.gz"
ln -sf hostname.1.gz "$man/man1/dnsdomainname.1.gz"
ln -sf test.1p.gz "$man/man1p/[.1p.gz"
ln -sf test.1p.gz "$man/man1p/[[.1p.gz"

# In these two a comma stands between the names and the dash, and the index
# would have no description for them.
for name in printf pthread_getattr_default_np; do
  gunzip -c "$man/man3/$name.3.gz" > "$work/page"
  sed -i ':a;N;$!ba;s/, *\n*\\-/ \\-/;T
    s/\n\.TH /\n.\\" CodeLadder, December 2026: took the last comma out of NAME.&/' "$work/page"
  grep -q '^\.\\" CodeLadder' "$work/page" || {
    echo "$name.3 no longer has that comma: leave it out here and in build.sh (SOURCES.md)" >&2
    exit 1
  }
  gzip -9n < "$work/page" > "$man/man3/$name.3.gz"
done

apk add --no-cache "mandoc=$version" "mandoc-apropos=$version" >/dev/null \
  || apk add --no-cache mandoc mandoc-apropos >/dev/null
makewhatis -T utf8 "$man"

# Every command has a page.
missing=
for dir in bin sbin usr/bin usr/sbin; do
  for f in "$root/$dir"/*; do
    name="${f##*/}"
    man -M "$man" -w "$name" >/dev/null 2>&1 || missing="$missing $name"
  done
done
echo "manual pages: $(find "$man" -type f -name '*.gz' | wc -l) files, $(find "$man" -type l | wc -l) links;" \
  "commands without one:${missing:- none}"
[ -z "$missing" ] || exit 1
rm -rf "${work:?}"
