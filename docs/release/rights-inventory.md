# Current FFmpeg migration status (2026-12-17)

The candidate replaces the Gyan full build with FFmpeg 9.0 LGPL-2.1-or-later. All seven library/header input tarballs are SHA-256 pinned in `scripts/ffmpeg/sources.json`; build and feature verification are in `scripts/ffmpeg`. FreeType uses FTL, HarfBuzz/NVIDIA/AMF/oneVPL use MIT, zlib uses its zlib license. `ffmpeg-static` is removed from dependencies and packaging; Linux tests use distro FFmpeg. Windows uses Media Foundation in place of x264 and LGPL filters in place of perspective/eq/boxblur. See `ffmpeg-features.md`.

Source release: https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0-sixstack-lgpl-1 . **Complete-source gate remains open until the Windows binary, exact runtime/toolchain sources and verification receipt are published and checked.** Previous Gyan distributions retain their source-offer obligation. The historical audit below describes the old installer and is retained as evidence, not as the candidate inventory.

---

# RIGHTS-01: license and distribution inventory (Windows build)

Date: 2026-12-17 · App version inventoried: 0.5.1 (`package.json`, unchanged) · Branch `sixstack/rights-01-20261217`

**This is an engineering inventory, not legal advice.** Statements are labelled **[verified]** (read from a primary
source or file on the date shown), **[from repo]**, or **[unverified/from memory]**. Anything needing the owner or a
lawyer is in section 8.

## 1. Summary

| # | Finding | Severity |
| --- | --- | --- |
| 1 | The installer ships `ffmpeg.exe` from the Gyan.dev **full_build**, which is **GPLv3** (libx264, libx265 and ~100 other libs). Redistribution obliges a GPLv3 license text (shipped) **and a source offer for the whole binary (not shipped)**. | Blocker for public release |
| 2 | `ffmpeg-static` (**GPL-3.0-or-later**) is a production dependency and `require`d at runtime as a fallback, though its `.exe` is excluded from the package. A GPL JS module inside an MIT app is a separate license question; removing the dependency is cheap. | High |
| 3 | No signing. Unsigned installers show SmartScreen "Windows protected your PC"; EV no longer avoids that. Cheapest compliant route is Microsoft Artifact Signing (US/Canada individuals) or the Store. | High (distribution) |
| 4 | Marvel Rivals terms found are NetEase's generic Terms of Use (last updated 2024-12-15): no explicit grant or ban for a recording/clip tool; **no trademark license**; a changed version is announced for 2027-01-07. No publisher creator/fan-content policy was found. | Owner/legal decision |
| 5 | Exported videos burn in a **Windows system font** (Segoe UI Black / Arial Bold / Impact) found on the user's PC. Font EULAs and embedding in video are unreviewed. | Medium |
| 6 | No custom app icon in the repo, so the installer presumably uses Electron's default icon. | Low–medium |
| 7 | `THIRD_PARTY_NOTICES` did not exist; Electron/Chromium notice files were never asserted by CI. Both are fixed or drafted in this PR (section 5). | Done / draft |
| 8 | `rc-audio.exe` is built with `/MD` (dynamic MSVC runtime), so a clean PC may need the VC++ redistributable. Not a license problem, a distribution one. | Medium |

## 2. Bundled binaries and runtime

| Component | Version / pin | License | Where in package | Source / notice obligation | Present today? |
| --- | --- | --- | --- | --- | --- |
| FFmpeg (Gyan.dev `full_build`) | 9.0.2, FFmpeg commit `946fcce07b`; archive SHA-256 `759D0A98…06F6B`, exe SHA-256 `589E50B7…28D0` (pinned in `scripts/prepare-window-capture.ps1`) | **GPL v3** (packager statement; `--enable-gpl` libs libx264 v0.165.3223, libx265 4.3 present) | `resources/native/ffmpeg.exe` | GPLv3: ship license text, state copyright, give or offer **complete corresponding source** (FFmpeg commit + every statically linked library at the versions in the build README), not just FFmpeg's. Offer must stay valid ≥3 years or accompany the binary. | License text **yes** (`ffmpeg-LICENSE.txt`). Source offer **no**. Build config not shipped. |
| Electron | 45.2.2 (devDependency, runtime is copied into the app) | MIT | exe + `*.dll/.pak` | Ship `LICENSE.electron.txt`. | Written by electron-builder; **not asserted before this PR** |
| Chromium (inside Electron) | per Electron 45.2.2 | many (BSD, MIT, Apache-2.0, MPL, LGPL, …) | same | Ship `LICENSES.chromium.html`. | Same |
| `rc-audio.exe` | repo 0.5.1, `cl /O2 … ole32.lib` | MIT (own code) + Windows SDK headers | `resources/native/rc-audio.exe` | None beyond project license. Dynamic MSVC runtime not bundled (see 1.8). | n/a |
| Tesseract OCR engine | via `tesseract.js` 7.0.0 / `tesseract.js-core` | Apache-2.0 [from lockfile/unverified for the wasm's internals: Leptonica BSD-style] | `app.asar.unpacked/node_modules` | Keep license/notice files. | Files travel with packages (asar-unpacked) |
| OCR model `eng.traineddata` | `@tesseract.js-data/eng` 1.0.0, `4.0.0_best_int` | MIT per npm metadata; upstream tessdata_best is Apache-2.0 [unverified] | `app.asar.unpacked/node_modules/@tesseract.js-data/eng/4.0.0_best_int/` | Attribution in notices. | Now in `THIRD_PARTY_NOTICES.md` |
| npm production deps | 34 packages | see table in section 3 | `app.asar(.unpacked)` | Keep each LICENSE file; list in notices. | Yes (unpacked); list now generated |

Not bundled (checked against `package.json` `build.files`, `scripts/verify-package.cjs`): **Overwolf** (`@overwolf/*` are
devDependencies; CI asserts no Overwolf in the asar), `ffmpeg-static`'s `ffmpeg.exe` (excluded), Tesseract
`@tesseract.js-data/eng/4.0.0` (excluded).

### 2.1 FFmpeg configuration, exactly as published by the packager

Source of truth: the `README.txt` inside the pinned archive, mirrored byte-for-byte (SHA-256
`e7db3470…3dcb1`) in `docs/release/third-party/ffmpeg-9.0.2-gyan-full_build-README.txt` (read from the zip over
HTTP range requests on 2026-12-17; the zip's `LICENSE` is GPLv3 text, SHA-256 `8ceb4b9e…b903`). Excerpt **[verified]**:

- "FFmpeg 64-bit static Windows build from www.gyan.dev · Version: 9.0.2-full_build-www.gyan.dev · License: GPL v3 ·
  Source Code: https://github.com/FFmpeg/FFmpeg/commit/946fcce07b"
- External libraries include libx264, libx265, libvpx, libopus, libmp3lame, libass, libplacebo, libdav1d, SVT-AV1, librav1e,
  libaom, libvmaf, libzimg, whisper.cpp 1.9.4, gnutls, libxml2, openal, mediafoundation, and ~90 more (full list in the mirror).
- The README gives the build's feature table and component versions (x264 v0.165.3223, x265 4.3-45-g116b875, …).
  **It does not print the literal `./configure` line.** The exact flags of the shipped exe can be read with
  `ffmpeg.exe -hide_banner -version` (prints `configuration:`) on the pinned binary — an item for the first Windows run
  (see 8, D-FF-3). I did not run the Windows binary here.
- No `--enable-nonfree` / libfdk_aac appears in the README (grep, 2026-12-17), so the build is redistributable under GPL.
- FFmpeg's own legal page (read 2026-12-17, <https://ffmpeg.org/legal.html>): enabling GPL parts makes the whole of
  FFmpeg GPL; LGPL builds must avoid `--enable-gpl`/`--enable-nonfree` and GPL libs such as libx264; distributors must
  provide matching source and the configure line; and the project says it cannot rule patent claims in or out for codecs
  such as H.264 and that commercial use is where patent holders pursue fees.

**Why this build:** `gfxcapture` (Windows Graphics Capture, game-window-only recording) and libx264. An LGPL build with
the same features does not appear to be available without self-building [unverified]; decide whether to (a) keep GPL and
fulfil the source obligation, or (b) build/obtain an LGPL FFmpeg with only hardware encoders (NVENC/AMF/QSV) + software fallback
via Media Foundation, and drop libx264/x265.

**GPL and the app's license.** The app launches `ffmpeg.exe` as a separate process (command line, pipes). Under the common
reading (FSF GPL FAQ "aggregate"/"arms-length" guidance) that does not make the MIT app a derivative work [unverified, ask
counsel]. The JS wrapper `ffmpeg-static` is different: it is GPL-3.0-or-later code loaded into the app (see 8, D-FF-2).

### 2.2 Downloaded at runtime (user's PC, not shipped by us)

[from repo `src/main/studio/tools.ts`] Optional Studio features download on first use:

| Item | URL pinned in code | License | Note |
| --- | --- | --- | --- |
| whisper.cpp `whisper-bin-x64.zip` v1.7.6 | `github.com/ggml-org/whisper.cpp/releases` | MIT [from code comment; unverified] | |
| ggml speech models (e.g. `ggml-base.en.bin`) | `huggingface.co/ggerganov/whisper.cpp` (`main` branch, **unpinned**) | MIT (OpenAI Whisper weights) [unverified] | Unpinned `resolve/main` = content can change; no checksum |
| Piper `piper_windows_amd64.zip` 2023.11.14-2 | `github.com/rhasspy/piper` | Piper MIT; the Windows zip contains **eSpeak-NG (GPL-3.0)** [unverified, from memory] | `tools.ts` comment says only "MIT" — correct it after checking the zip |
| Piper voices (8 listed in `PIPER_VOICES`) | `huggingface.co/rhasspy/piper-voices` (`main`, unpinned) | **Per voice** (each has a MODEL_CARD; some datasets are non-commercial/attribution) [unverified] | Must verify each of the 8 before offering them for commercial use of the exported audio |

These are not redistributed by us, so source/notice duties mostly stay with upstream, but the app triggers the download and
the user's exports contain the generated audio, so voice licenses matter.

## 3. npm production dependencies (generated)

Regenerate: `node scripts/generate-license-inventory.cjs --write` (offline, reads `package-lock.json`; `--check` is
CI-friendly). "Production" = lockfile entries not marked `dev`. Flagged: `ffmpeg-static` (GPL) and `parse-cache-control`
(**no `license` field in the lockfile; upstream repo states MIT [unverified]** — confirm from the installed package).

<!-- BEGIN GENERATED: npm-production-licenses -->
Generated by `node scripts/generate-license-inventory.cjs --write` from `package-lock.json` (app version 0.5.1). Do not edit by hand.

Production packages: **34**. By license: MIT ×25, Apache-2.0 ×5, GPL-3.0-or-later ×1, ISC ×1, UNKNOWN ×1, BSD-2-Clause ×1.

Needs review (unknown / copyleft / missing license file): `ffmpeg-static@5.3.0` (GPL-3.0-or-later); `parse-cache-control@1.0.1` (UNKNOWN).

| Package | Version | License (lockfile SPDX) | Direct | Optional | LICENSE file in node_modules |
| --- | --- | --- | --- | --- | --- |
| @derhuerst/http-basic | 8.2.4 | MIT |  |  | n/a (not installed) |
| @tesseract.js-data/eng | 1.0.0 | MIT | yes |  | n/a (not installed) |
| @types/node | 10.17.60 | MIT |  |  | n/a (not installed) |
| agent-base | 6.0.2 | MIT |  |  | n/a (not installed) |
| bmp-js | 0.1.0 | MIT |  |  | n/a (not installed) |
| buffer-from | 1.1.2 | MIT |  |  | n/a (not installed) |
| caseless | 0.12.0 | Apache-2.0 |  |  | n/a (not installed) |
| concat-stream | 2.0.0 | MIT |  |  | n/a (not installed) |
| debug | 4.4.3 | MIT |  |  | n/a (not installed) |
| env-paths | 2.2.1 | MIT |  |  | n/a (not installed) |
| ffmpeg-static | 5.3.0 | GPL-3.0-or-later | yes |  | n/a (not installed) |
| http-response-object | 3.0.2 | MIT |  |  | n/a (not installed) |
| https-proxy-agent | 5.0.1 | MIT |  |  | n/a (not installed) |
| idb-keyval | 6.3.0 | Apache-2.0 |  |  | n/a (not installed) |
| inherits | 2.0.4 | ISC |  |  | n/a (not installed) |
| is-url | 1.2.4 | MIT |  |  | n/a (not installed) |
| ms | 2.1.3 | MIT |  |  | n/a (not installed) |
| node-fetch | 2.7.0 | MIT |  |  | n/a (not installed) |
| opencollective-postinstall | 2.0.3 | MIT |  |  | n/a (not installed) |
| parse-cache-control | 1.0.1 | UNKNOWN |  |  | n/a (not installed) |
| progress | 2.0.3 | MIT |  |  | n/a (not installed) |
| readable-stream | 3.6.2 | MIT |  |  | n/a (not installed) |
| regenerator-runtime | 0.13.11 | MIT |  |  | n/a (not installed) |
| safe-buffer | 5.1.2 | MIT |  |  | n/a (not installed) |
| string_decoder | 1.1.1 | MIT |  |  | n/a (not installed) |
| tesseract.js | 7.0.0 | Apache-2.0 | yes |  | n/a (not installed) |
| tesseract.js-core | 7.0.0 | Apache-2.0 |  |  | n/a (not installed) |
| tr46 | 0.0.3 | MIT |  |  | n/a (not installed) |
| typedarray | 0.0.6 | MIT |  |  | n/a (not installed) |
| util-deprecate | 1.0.2 | MIT |  |  | n/a (not installed) |
| wasm-feature-detect | 1.9.0 | Apache-2.0 |  |  | n/a (not installed) |
| webidl-conversions | 3.0.1 | BSD-2-Clause |  |  | n/a (not installed) |
| whatwg-url | 5.0.0 | MIT |  |  | n/a (not installed) |
| zlibjs | 0.3.1 | MIT |  |  | n/a (not installed) |
<!-- END GENERATED: npm-production-licenses -->

Many of the long-tail packages (`@derhuerst/http-basic`, `env-paths`, `https-proxy-agent`, `agent-base`, `progress`, `caseless`,
`http-response-object`, `concat-stream`, `parse-cache-control`, `@types/node@10`, …) look like they exist only because of `ffmpeg-static`
(from lockfile names; the chains were not traced exhaustively). Removing it would delete the GPL entry and roughly a dozen packages.

## 4. Fonts, icons, sound and music

| Asset | Status |
| --- | --- |
| UI font | `Segoe UI Variable Text/Segoe UI/system-ui` by CSS name (`renderer/style.css`). Not bundled. No issue. |
| **F-1 Caption/export font** | `findFont()` (`src/main/studio/pipeline.ts`) picks `seguibl.ttf`, `segoeuib.ttf`, `arialbd.ttf` or `impact.ttf` from `%WINDIR%\Fonts`, **copies it to a work dir** and burns glyphs into exported videos. Microsoft's font license/EULA terms for embedding in distributed video are not reviewed here. Safer: bundle an SIL OFL font (owner chooses face) and ship its `OFL.txt`. |
| App icon / images | No `.ico`/`.png` asset in the repo besides `docs/ui/*.png` screenshots; no `build/icon.ico`, so electron-builder uses its default (Electron) icon. Provide an owned icon before release. |
| Sounds / music | None bundled. Music is user-supplied or from Openverse (filtered to CC0/PDM/CC BY/CC BY-SA, `openverse.ts`); credit text is generated by `creditFor()`. Residual risks: Openverse metadata can be wrong; **platform Content-ID can still flag CC music**; CC BY-SA on a reel's soundtrack may impose share-alike on that edit [unverified]. Keep "trending/commercial music = user's own responsibility". |
| ML models | OCR traineddata (bundled, above); whisper/Piper models downloaded (2.2). No other weights in the repo. AI helpers call the user's own Claude/ChatGPT login via local CLIs [from README]; no model is redistributed. |

## 5. Notices and attribution that must ship, and current state

| Requirement | Basis | Before this PR | In this PR |
| --- | --- | --- | --- |
| License text of FFmpeg (GPLv3) with the binary | GPLv3 §4–6 | yes (`native/ffmpeg-LICENSE.txt`) | asserted in `verify-package.cjs` |
| FFmpeg copyright + source offer (all statically linked libs) | GPLv3 §6 | **no** | **drafted** in `THIRD_PARTY_NOTICES.md` with the upstream commit; hosting/offer text is an owner action (D-FF-1) |
| Configure line / build README | FFmpeg legal checklist | no | README mirrored in `docs/release/third-party/`; shipping it with the app is optional (large) |
| Electron MIT text and Chromium notices | Electron/Chromium licenses | produced by electron-builder; **never verified** | `verify-package.cjs` now fails if `LICENSES.chromium.html` or the Electron license is missing |
| Third-party notices file in the installed app | good practice / BSD/MIT/Apache attribution | none | `THIRD_PARTY_NOTICES.md` and the app `LICENSE` added to `extraResources` (`resources/THIRD_PARTY_NOTICES.md`, `resources/LICENSE.txt`) |
| Per-package LICENSE files | MIT/ISC/BSD/Apache | travel with `node_modules` (asar-unpacked) | `generate-license-inventory.cjs` reports packages with no license file when `node_modules` is installed |
| Apache-2.0 NOTICE files (Tesseract) | Apache-2.0 §4(d) | travel with packages | listed in notices |
| In-app "About / licenses" entry or link | recommended; FFmpeg checklist suggests mentioning FFmpeg in about/EULA | none [from repo] | **action item A-3** (UI change out of scope) |
| README states "`ffmpeg-static` … GPL licensed" | accuracy | stale (bundled exe is Gyan build) | action item (README wording) |
| CC credits for Openverse media | CC BY / BY-SA | generated in app | no change |

Installer: NSIS currently has no license page; adding one is optional [A-4].

## 6. Code signing, SmartScreen, updater

Primary sources read 2026-12-17:

- Microsoft Learn, *SmartScreen reputation for Windows app developers* (page `updated_at` 2026-08-17):
  SmartScreen uses **publisher reputation** and **file-hash reputation**; unsigned and self-signed behave the same (warning,
  must choose "Run anyway"); OV/EV signed shows the publisher name but still warns until reputation accumulates;
  "**EV certificates no longer bypass SmartScreen**" and a premium for EV solely for SmartScreen "is no longer justified";
  reputation "can take several weeks and hundreds of clean installs"; there is no submission mechanism for consumers;
  Microsoft Store apps get no warning; signed releases from the same identity can carry reputation forward, unsigned files
  start from zero every version; Windows 11 Smart App Control may block unsigned executables outright.
- Microsoft Learn, *Quickstart: Set up Artifact Signing* (`updated_at` 2026-11-20): public-trust certificates for
  organizations in US, Canada, EU, UK, Australia, NZ, Japan, South Korea, Singapore, Switzerland, Norway, Israel;
  **individual developers must be located in the US or Canada**; individual validation uses an Azure billing account of type
  Individual and a government ID; organization validation takes **1–30 business days**.
- Microsoft Learn SmartScreen page quotes Artifact Signing "Starts at $9.99/month". Basic $9.99/mo (5,000 signatures) and
  Premium $99.99/mo (100,000) come from a search summary of Microsoft's pricing page and third-party comparisons; **re-check
  <https://azure.microsoft.com/pricing/details/artifact-signing/> before buying** [partly secondary].

| Option | Rough cost | Fit / notes |
| --- | --- | --- |
| **Microsoft Artifact Signing** (formerly Trusted Signing), Basic | ≈ $120/yr ($9.99/mo) [see above] | No hardware token, works in GitHub Actions, short-lived certs managed by Microsoft; needs identity validation (US/Canada individual, or a legal organization elsewhere); does not issue EV. **Best fit for CI** if the owner is eligible. |
| OV code-signing cert from a public CA | roughly $100–$400/yr [unverified, vendor prices vary; check CA pages] | Since 2023 the CA/B Forum requires private keys on hardware or a managed HSM, so CI needs a cloud-signing service or token [unverified, check vendor]. |
| EV code-signing cert | roughly $250–$600+/yr [unverified] | Higher vetting; no SmartScreen advantage per Microsoft (above). Only for enterprise procurement. |
| Microsoft Store (MSIX or store listing) | one-time developer registration fee (check Partner Center; I did not verify the current amount) | No SmartScreen warning; changes packaging and the in-app updater model; store policy review. |
| Stay unsigned | $0 | SmartScreen warning each version, Smart App Control blocks; only suitable for a hand-delivered owner pilot (matches `docs/release/acceptance.md`). |

**Auto-updater implications** [from repo `src/main/updater.ts`, `electron-builder` config]:
- The app has its own updater: it polls the GitHub Releases API, downloads `RivalsClipper-Setup-x.y.z.exe`, requires a GitHub
  SHA-256 `digest`, then runs the installer silently. It does **not** verify an Authenticode signature, so a digest from the same
  GitHub release only proves integrity relative to GitHub, not publisher identity.
- Once signing exists: (1) sign the installer **and** `Rivals Clipper.exe`, `ffmpeg.exe` is third-party and stays unsigned or is
  re-signed by us (re-signing breaks the pinned SHA-256 check, so pin the signed hash or verify before signing); (2) consider
  verifying the Authenticode publisher before launching a downloaded installer; (3) keep the same signing identity across releases
  so reputation carries over; (4) a silent installer launched by a non-Store, unsigned parent can still raise SmartScreen/Defender
  prompts. The upgrade CI check (`verify-windows-upgrade`) is unsigned today and should be re-run after signing.
- `electron-builder` 26 supports Azure signing via `win.azureSignOptions` [unverified; check docs when implementing].

## 7. Game rights: Marvel Rivals footage, names, HUD

Context: the tool records the user's own gameplay locally, detects kills by reading the screen (OCR of the kill feed/HUD),
stores clips, and edits TikTok/Reels/Shorts exports. Marketing would use the game's name and screenshots/clips.

Sources actually found and read on 2026-12-17:

1. **NetEase "Terms of Use"**, linked from the marvelrivals.com footer
   (<https://protocol.unisdk.easebar.com/release/latest_v487.html>), header "LAST UPDATED: December 15, 2024". The text is
   NetEase's general terms; it does not name Marvel Rivals, so applicability is **inferred** from the footer link. Relevant text:
   - §4.5(a): no "cheats, automation software (bots), hacks, mods, or any other unauthorized third-party software" that modifies,
     scrapes or connects to the Services. Screen reading is not named; "scrape information from" is the nearest wording. Our tool
     reads pixels from the game window and does not inject into or hook the game, but whether NetEase treats this as allowed (and
     whether its anti-cheat flags the capture method) is **not answerable from the text**.
   - §3.2(b)(1): no hosting or streaming the Services/Software "unless permitted"; the terms do not address recording or streaming
     personal gameplay separately. §3.1: licence is for "internal and personal purposes".
   - §4.3: content you upload to NetEase gives NetEase a broad license; you warrant you hold the rights.
   - §9.1: "no right or license with respect to any of the trademarks, service marks or logos"; §4.4(f): no content infringing others'
     trademark or copyright.
   - The page was truncated after ~100,000 of 115,605 characters in my fetch; the final sections (e.g. 11.x) were not read.
2. **Third-party tournament guideline**, official site <https://www.marvelrivalsesports.com/20260603/42831_1302721.html> (2026-06-03):
   "Do not use NetEase, Disney, Marvel, or Marvel Rivals logos, trademarks, or key visuals without explicit written approval";
   game assets may not be modified; a "not endorsed, approved or sponsored by NetEase Games or Marvel" disclaimer; event names may
   not contain "Marvel", "Official", etc. Scope is tournaments, **not** creator tools, but it is the clearest published statement of
   how NetEase treats the marks.
3. **Secondary only (not primary):** a third-party blog reports updated Terms of Use effective **2027-01-07** (§4.3 changes:
   NetEase may feature player content in its marketing, opt-out via support). Press coverage (GameSpot, 80.lv, May 2024) says the
   closed-alpha creator contract had a non-disparagement clause that NetEase apologised for and said it would revise. I did **not**
   find a current public "content creator / fan content" policy for Marvel Rivals or a Marvel Games policy page.
   **Uncertainty: such a policy may exist behind the creator program or on a page my search did not reach.**

What this means [engineering reading, not legal advice]:

| Use | Reading | Confidence |
| --- | --- | --- |
| Recording your own gameplay locally and making clips | Not addressed as prohibited; common industry practice | Low–medium; no explicit publisher grant found |
| Posting gameplay clips to social platforms (the product's purpose) | Rights belong with the publisher/Marvel; platforms' own policies and publisher tolerance apply; no written license found | **Open: needs owner decision / counsel** |
| Using HUD, hero names, kill-feed text in the app UI and detection | Reading the kill feed with OCR uses text only inside the user's session; no game files are redistributed | Medium |
| Selling a tool that depends on the game | No explicit permission or prohibition found; trademarks cannot be used without approval (§9.1, tournament guide) | **Open** |
| Marketing: "for Marvel Rivals" nominative reference | Describing compatibility in plain text is the lowest-risk phrasing; **no logos, key art, character art or official screenshots/clips** without written approval; add the not-affiliated disclaimer | Medium |
| Marketing with real gameplay clips or character images | Likely needs permission (Marvel/Disney character IP) | **Open** |
| Product name | Owner chose **SixStack** (2026-12-17). It is a text wordmark only (no logos, key art or game fonts), it does not contain "Marvel" or "Rivals", and Settings → About says it is independent and not affiliated with NetEase, Marvel or Disney. Internal ids keep the old name (appId, profile folder, installer file `RivalsClipper-Setup-*.exe`, `Rivals Clipper.exe`) so v0.5.1 users upgrade; those are not shown as the product name except in file names. `package.json` description still says "Marvel Rivals" (nominative use). | **Open**: no trademark clearance search for "SixStack" has been done; counsel/owner to confirm |
| Monetizing exported videos | Creator's decision under platform rules; no publisher monetization policy was found | **Open** |
| Anti-cheat | Capture uses Windows Graphics Capture and a pixel reader; no injection | Needs physical validation (ACCEPT-01/AUDIO-01) |

## 8. Open items and owner decisions

Owner/legal decisions (D-): 

- **D-FF-1** Accept GPLv3 redistribution of the Gyan full build and take on the source offer (host the FFmpeg commit + library sources, or a
  written 3-year offer with a contact), **or** move to an LGPL-only FFmpeg. Block public release until decided.
- **D-FF-2** Remove `ffmpeg-static` (recommended: guard `src/main/studio/ffmpeg-bin.ts` so non-Windows dev/CI still works through PATH or `FFMPEG_PATH`).
  Left unchanged here: it changes runtime behavior and Linux CI.
- **D-FF-3** On the first Windows run, record `ffmpeg.exe -version` output (configure line) into this document and CI.
- **D-SIGN** Pick the signing route (Artifact Signing if eligible, Store, or stay unsigned for pilot). Purchases are the owner's.
- **D-GAME-1** Decide with counsel whether to seek written permission from NetEase/Marvel for a clip tool and for marketing visuals; until then
  use text-only game references plus a not-affiliated disclaimer.
- **D-GAME-2** Contact NetEase (the marvelrivals.com page lists `marvel_rivals@global.netease.com`) to ask for a creator/fan-content policy and
  third-party-tool position; review the 2027-01-07 Terms revision when published.
- **D-FONT** Choose an OFL font to bundle (F-1) or confirm Microsoft font terms.
- **D-ICON** Provide an owned app icon and name check.
- **D-TTS** Verify per-voice licenses of the 8 Piper voices and the eSpeak-NG GPL inside the Piper zip before exporting voiced reels commercially.

Engineering follow-ups (A-):

- A-1 Pin Hugging Face model URLs to commit revisions and add SHA-256 checks (`tools.ts`).
- A-2 Build `rc-audio.exe` with `/MT` or ship the VC++ redistributable; test on a clean Windows 10/11 VM.
- A-3 Add an in-app "About / Open-source licenses" entry that opens `resources/THIRD_PARTY_NOTICES.md`.
- A-4 Optional NSIS license page.
- A-5 Run `node scripts/generate-license-inventory.cjs --check` in CI after `npm ci` (not wired here: kept the PR to inventory and notices).
- A-6 Correct README line "from the `ffmpeg-static` package, GPL licensed" once D-FF-2 is decided; correct the `tools.ts` Piper "MIT" comment.
- A-7 Check the published CI installer artifact to confirm `resources/THIRD_PARTY_NOTICES.md`, `LICENSE.txt`, `LICENSES.chromium.html` and Electron license are present (the new `verify-package.cjs` asserts it on the next Windows CI run; I could not run Windows here).

## 9. What was verified here

- Read: repo files named above; Gyan archive `README.txt` and `LICENSE` extracted from the pinned release (hashes in 2.1); FFmpeg legal
  page; Microsoft Learn pages (dated above); NetEase Terms (partial); official tournament guideline.
- Not run: Windows build, installer, signing, `ffmpeg.exe -version`. `node_modules` is not installed here, so the package table's
  "LICENSE file" column reads "n/a (not installed)"; run the script after `npm ci` for that column.

## FFmpeg source-offer implementation update (2026-12-17)

The source collection is hosted separately from app updates at <https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-gyan-full-build>. `ffmpeg-source-manifest.json` and `ffmpeg-source-status.md` beside this inventory list collected archives and unresolved exact sources/build inputs. This supersedes earlier “no source offer”/“not shipped” statements above: the written offer now ships, but **fulfillment remains blocked**. The packager README is not a complete dependency lockfile. Beta CI now records `-version` and `-buildconf` from the hash-verified packaged executable; this Linux change has not generated Windows evidence. No claim of complete corresponding source or reproducible build is made.
