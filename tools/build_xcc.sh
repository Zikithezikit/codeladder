#!/usr/bin/env bash
# Build the in-browser C compiler (xcc, https://github.com/tyfkda/xcc, MIT)
# at the commit pinned in tools/xcc.sha and pack it into vendor/xcc.
# Same steps as .github/workflows/build-xcc.yml, for running locally.
#
# Needs: git, gcc, make, node >= 20, llvm-ar (set LLVM_AR if it has a
# version suffix, e.g. LLVM_AR=llvm-ar-21).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
sha="$(cat "$root/tools/xcc.sha")"
work="${XCC_WORKDIR:-$(mktemp -d)}"
ar="${LLVM_AR:-llvm-ar}"

if [ ! -d "$work/xcc-src/.git" ]; then
  git clone https://github.com/tyfkda/xcc.git "$work/xcc-src"
fi
git -C "$work/xcc-src" checkout --quiet "$sha"
cd "$work/xcc-src"
make -j"$(nproc)" wcc AR="$ar" || make -C libsrc CC=../wcc AR="$ar" wcc-libs
make wcc-gen2
node "$root/tools/pack_xcc.mjs" "$work/xcc-src" "$root/vendor/xcc" "$sha"
