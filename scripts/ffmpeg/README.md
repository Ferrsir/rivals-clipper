# SixStack minimal Windows x64 FFmpeg

Source release: https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0-sixstack-lgpl-1

Build under MSYS2 MINGW64: install make, patch, mingw-w64-x86_64-{gcc,cmake,ninja,pkgconf,python,nasm}; run `bash scripts/ffmpeg/build.sh` from the repository root. The GitHub workflow `.github/workflows/ffmpeg.yml` performs this build and publishes an artifact; it does not create application releases. Copy that artifact to `native/bin` before packaging.

`sources.json` authenticates all seven upstream tarballs with SHA-256 before extraction. `python scripts/ffmpeg/fetch.py CACHE` authenticates library sources; add `scripts/ffmpeg/runtime-sources.json` as a second argument to authenticate the compiler/runtime source packages. Place the published tarballs in `.ffmpeg-build/sources` to rebuild offline. No external codec implementations are linked. NVENC and AMF use published headers and dynamically load the user's driver; oneVPL includes its MIT dispatcher. Windows Media Foundation, D3D11 and the system runtime are OS components. No GPU driver is redistributed.

FFmpeg is LGPL-2.1-or-later; FreeType is used under FTL (portions copyright the FreeType Project, www.freetype.org); HarfBuzz, NVIDIA headers, AMF headers and oneVPL are MIT; zlib uses its zlib license. License texts ship in `ffmpeg-licenses` and `ffmpeg-LICENSE.txt`. The app invokes executables as separate processes; users may replace them with compatible builds. No fonts are redistributed: drawtext uses a local Windows font through an explicit fontfile.

The recipe and input sources are pinned. Toolchain package versions are recorded in `ffmpeg-toolchain.txt`; MSYS2 updates mean byte-for-byte reproducibility across different toolchain snapshots is not claimed. `ffmpeg-buildconf.txt`, `ffmpeg-version.txt` and binary SHA-256 sums accompany every build. Exact GCC and MinGW CRT/header/pthread source packages (including their recipes and patches) are pinned in `runtime-sources.json` and published with the library tarballs. The build rejects runtime versions that differ from those pins. A small oneVPL MinGW compatibility patch is applied from `patches/libvpl-mingw.patch`.

Feature inventory and behavior changes: `docs/release/ffmpeg-features.md`. FFmpeg-static is removed entirely; Linux developer/CI integration tests use the distribution's FFmpeg and libx264. Neither those binaries nor x264 are shipped in Windows installers.
