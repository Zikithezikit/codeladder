# clangd for the browser

Built by `image/clangd/build.sh` from the LLVM 21.1.8 source release
(https://github.com/llvm/llvm-project/releases/download/llvmorg-21.1.8/llvm-project-21.1.8.src.tar.xz, sha256 `4633a23617fa31a3ea51242586ea7fb1da7140e426bd62fc164261fe036aa142`)
with the patches in `image/clangd/`, using emscripten/emsdk:4.0.22@sha256:a08b927777707813e64af195db105f935bd554f5825606b2048031151a9635f5.

- `clangd.js`, `clangd.wasm.gz`: clangd (Apache-2.0 WITH LLVM-exception, see LICENSE.TXT)
- `include/`: clang's freestanding headers (same license)
- `musl/`: the guest's /usr/include (musl-dev, MIT; see ../linux/SOURCES.md)
