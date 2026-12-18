# Third-party notices — SixStack

> **Owner review inventory (RIGHTS-01, 2026-12-17).** SixStack's own code is MIT
> (see `LICENSE`). The Windows installer bundles the third-party components below. Full inventory, evidence
> and open decisions: `docs/release/rights-inventory.md`.

SixStack is an independent tool. It is **not endorsed, approved or sponsored by NetEase, Marvel, Disney or
Overwolf**. "Marvel", "Marvel Rivals" and related names belong to their respective owners and are used only to
say which game the tool works with.

## FFmpeg (bundled `resources/native/ffmpeg.exe` and `ffprobe.exe`)

FFmpeg 9.0.2, copyright the FFmpeg developers (https://ffmpeg.org), built as SixStack's minimal LGPL distribution with `--disable-gpl --disable-nonfree`. License: GNU LGPL version 2.1 or later; full text is installed as `native/ffmpeg-LICENSE.txt`. The actual configure line is installed as `native/ffmpeg-buildconf.txt`.

Matching source tarballs, SHA-256 manifest and build scripts: https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-sixstack-lgpl-1 . Build instructions and source manifest also ship in `native/ffmpeg-build-README.txt` and `native/ffmpeg-sources.json`. See the release's verification status before distributing a build.

Included libraries/headers: FreeType 2.13.3 under FTL (portions copyright (c) 1996–2024 The FreeType Project, www.freetype.org; all rights reserved), HarfBuzz 10.2.0 (MIT), nv-codec-headers 12.1.14.0 (MIT), AMD AMF headers 1.5.3 (MIT), Intel oneVPL 2.17.0 (MIT), zlib 1.3.1 (zlib license). Their notices are installed under `native/ffmpeg-licenses`. Static GCC runtimes are GPL-3.0 with the GCC Runtime Library Exception; MinGW CRT/headers/pthreads use their component licenses. Exact source packages are listed in `native/ffmpeg-runtime-sources.json`, with installed runtime notices under `native/ffmpeg-licenses`. No GPU drivers or fonts are redistributed.

The app invokes FFmpeg as a separate executable and does not link its libraries. Users may replace these executables with compatible builds; reverse engineering to debug modifications to LGPL components is permitted. Windows system fonts are read locally for captions. No x264, x265, SVT-AV1 or FDK AAC is included.

This replacement does not extinguish the source offer for any previously distributed Gyan GPL binary. The historic inventory and full-build README remain in the repository for that purpose.

## Previously distributed Gyan full_build binaries (historical offer)

The following applies only to the previous GPL distribution. Its obligations survive the replacement.

- **Source downloads (free, no account required):** <https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-gyan-full-build>. Download `sources.tar`, `manifest.json` and `SHA256SUMS.txt`. The manifest identifies upstream revisions and archive SHA-256s. **This collection is incomplete:** consult `SOURCE-STATUS.md` in that release for missing exact sources, transitive dependencies and packager build inputs. It does not yet fulfill the complete-source offer. Do not distribute this beta binary until those gaps are closed and the source is retained. Exact packaged executable `-version` / `-buildconf` output and build identity accompany each beta Actions artifact.
- **Written source offer (GPLv3 §6(b), private beta):** Ferrsir, distributor of this beta, offers anyone possessing this binary a copy of its complete corresponding machine-readable source, including FFmpeg commit `946fcce07b` (<https://github.com/FFmpeg/FFmpeg/commit/946fcce07b>), all statically linked libraries, modifications and scripts/instructions needed to build and install it. Request through <https://github.com/Ferrsir/rivals-clipper/issues> (title “FFmpeg corresponding source request”) or directly through the private channel used to receive this beta. No credentials or footage are needed. Source will be supplied electronically without charge. This offer is valid for at least three years after the last distribution of this binary and for as long as the distributor offers spare parts or customer support for this product model. The distributor must retain and be able to deliver the complete source before sharing the beta; upstream links alone do not fulfill this offer.
- SixStack runs this program as a separate process (command line); it does not link FFmpeg libraries.

## Electron and Chromium (runtime)

- Electron © OpenJS Foundation and Electron contributors, MIT. Text: `LICENSE.electron.txt` next to the executable.
- Chromium and its dependencies carry many licenses (BSD, MIT, Apache-2.0, MPL, LGPL, …). Text:
  `LICENSES.chromium.html` next to the executable. (Both files are written by Electron's distribution; the CI
  package check asserts they are present — see `scripts/verify-package.cjs`.)

## Audio helper `resources/native/rc-audio.exe`

Own code (`native/rc-audio/rc-audio.cpp`, MIT). Uses Windows system APIs only (WASAPI/MMDevice); no third-party code.

## Text recognition (OCR)

- `tesseract.js` (Apache-2.0) and `tesseract.js-core` (Apache-2.0; WebAssembly build of Tesseract, Apache-2.0, and
  Leptonica, BSD-2-Clause-style), © their authors.
- Language data `eng.traineddata` from `@tesseract.js-data/eng` ("tessdata_best" integer model, Apache-2.0).

## npm packages bundled in the installer

The production dependency tree (see current lockfile, mostly MIT/Apache-2.0/ISC/BSD) is listed with versions and
SPDX identifiers in `docs/release/rights-inventory.md` (generated by `scripts/generate-license-inventory.cjs`).
Each package's own license/notice file stays with it under `resources/app.asar.unpacked/node_modules/<package>/`.

## Downloaded on the user's PC on first use (not bundled, not redistributed by us)

Optional Studio features download tools from their publishers into the user's library folder:
whisper.cpp (MIT) and its ggml speech models (MIT, OpenAI Whisper weights), Piper (MIT) with eSpeak-NG (GPL-3.0)
inside its Windows zip, and Piper voice models whose licenses are per-voice (see each voice's model card).
Free music/pictures come from Openverse and keep their Creative Commons licenses; the app shows the required credit.

## Fonts, icons, music

No font, icon or music files are bundled. Studio captions currently use a Windows system font found on the user's PC
(see rights inventory, open item F-1).

## DejaVu Sans Bold (logo glyph outlines)

- The "6S" in the SixStack app icon (`build/icon.*`, `docs/brand/*.svg`, in-app logo) uses glyph outlines from
  DejaVu Sans Bold, converted to vector paths. No font file is distributed.
- DejaVu fonts: © Bitstream, Inc. and Tavmjong Bah; licensed under the Bitstream Vera / DejaVu free license, which
  permits use, modification and redistribution (including embedding glyph outlines) with this notice retained.
  <https://dejavu-fonts.github.io/License.html>
