#!/bin/sh
# Collect the corresponding source of the Alpine packages in the guest, and
# the exact binary packages. Runs inside an x86_64 Alpine container (see
# the "sources" step of build.sh).
#
#   fetch_sources.sh INSTALLED REPOS LOCK OUT
#
# INSTALLED: the guest's lib/apk/db/installed. REPOS: "name repository"
# lines written by assemble_rootfs.sh. LOCK: image/packages.lock.
# For every package origin, at the aports commit its binary was built from
# (the "c:" field), this writes
#   OUT/aports/<repo>/<origin>/   the build recipe (APKBUILD) and patches
#   OUT/distfiles/                the upstream source archives the recipe
#                                 names, checked against its sha512sums
# and, for every "name=version" line of LOCK,
#   OUT/apk/<name>-<version>.apk  the signed riscv64 binary package
# with its signature checked against Alpine's riscv64 keys, plus
#   OUT/apk/repos.txt             a copy of REPOS
# (build.sh --apk-dir=OUT/apk installs from these instead of the mirror).
set -eu
installed="$1"
repos="$2"
lock="$3"
out="$4"
mirror="https://dl-cdn.alpinelinux.org/alpine/edge"
export DISTFILES_MIRROR="https://distfiles.alpinelinux.org/distfiles/edge"

apk add --no-cache abuild curl alpine-keys >/dev/null
mkdir -p "$out/aports" "$out/distfiles" "$out/apk"

# "repository origin commit", once per origin.
awk -F: -v repos="$repos" '
  BEGIN { while ((getline line < repos) > 0) { split(line, a, " "); repo[a[1]] = a[2] } }
  /^P:/ { p = substr($0, 3) }
  /^o:/ { o = substr($0, 3) }
  /^c:/ { r = (p in repo) ? repo[p] : "main"; print r, o, substr($0, 3) }
' "$installed" | sort -u > /tmp/origins

while read -r repo origin commit; do
  echo "recipe and sources: $repo/$origin @ $commit"
  dest="$out/aports/$repo/$origin"
  rm -rf "$dest"
  mkdir -p "$dest"
  curl -fsSL --retry 3 \
    "https://gitlab.alpinelinux.org/alpine/aports/-/archive/$commit/aports-$commit.tar.gz?path=$repo/$origin" \
    | tar -xz -C "$dest" --strip-components=3
  [ -f "$dest/APKBUILD" ] || { echo "error: no APKBUILD for $repo/$origin" >&2; exit 1; }
  # verify downloads the remote sources into SRCDEST (from Alpine's copy
  # of the upstream files first, then the recipe's URL) and checks every
  # source against the recipe's sha512sums. Upstream servers come and go,
  # so try a few times.
  tries=0
  until (cd "$dest" && SRCDEST="$out/distfiles" abuild -F verify); do
    tries=$((tries + 1))
    [ "$tries" -lt 3 ] || { echo "error: cannot fetch the sources of $repo/$origin" >&2; exit 1; }
    sleep 10
  done
  rm -rf "$dest/src"
done < /tmp/origins

grep -v '^#' "$lock" | grep . | while IFS== read -r name version; do
  repo="$(awk -v n="$name" '$1 == n { print $2 }' "$repos")"
  file="$name-$version.apk"
  echo "binary package: ${repo:-main}/$file"
  curl -fsSL --retry 3 -o "$out/apk/$file" "$mirror/${repo:-main}/riscv64/$file"
  # The signature must be one of Alpine's riscv64 keys.
  apk verify --keys-dir /usr/share/apk/keys/riscv64 "$out/apk/$file"
done
cp "$repos" "$out/apk/repos.txt"
