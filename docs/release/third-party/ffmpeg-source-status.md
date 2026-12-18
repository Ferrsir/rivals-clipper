# FFmpeg 9.0.2 Gyan full_build source collection — INCOMPLETE

This public repository/release hosts only third-party source and build evidence, independently of the app updater. No app binary is published here. Source downloads are free and require no account. Sources retain their upstream licenses; license/build files are inside each archive. Repository-generated metadata/scripts are MIT licensed.

## Downloads and integrity

Download `sources.tar`, `manifest.json`, `SHA256SUMS.txt` and this file from the release. Verify the outer download with `sha256sum -c SHA256SUMS.txt` (or Windows `Get-FileHash sources.tar -Algorithm SHA256`). Extract `sources.tar`, then run `sha256sum -c SHA256SUMS.txt` inside the extracted directory to verify individual source archives and metadata. Hashes are computed from downloaded bytes, not claimed upstream signatures. The manifest records origin URLs, full GitHub commits where resolved, exact README version strings and archive SHA-256s. Generated GitHub snapshots are used for commit-based sources; official release archives are used where selected. The manifest does not prove which packager patches were used.

Binary: `9.0.2-full_build-www.gyan.dev`; FFmpeg revision `946fcce07b`.
Archive SHA-256: `759d0a9831c436a0eb331ad36f236c06cb04aaa0005da46571f0e9d3d9206f6b`.
Executable SHA-256: `589e50b766d251afdf181dd664d40bd94407e200b019989fd7468c7d118a28d0`.

Collected **73 archives**: FFmpeg, **71 libraries**, and one packager build-script reference snapshot. The version appendix has 79 library entries; 11 additional enabled dependencies without versions are recorded as gaps. **19 entries remain uncollected**, and **10 collected archives declare submodules whose source closure is unverified**. `complete` remains `false`.

## Missing exact sources

| Component | Packager version | Gap |
| --- | --- | --- |
| cairo | 1.18.5 | Official release URL returned 404; GitLab archive fetch returned 403. Exact source not retained. |
| libcaca | 0.99. | Truncated version in packager README; exact revision unknown. |
| libcdio-paranoia | 10.2 | README says 10.2, but upstream archives encode a second libcdio version; exact pairing unknown. |
| OpenCL-Headers | not stated | Exact source origin/revision not established; no substitute selected. |
| SVT-AV1 | v4.2.0-cqp-extended-52-g0c1c4deca | Exact source origin/revision not established; no substitute selected. |
| VAAPI | 2.25.0. | Truncated version in packager README; exact revision unknown. |
| x264 | v0.165.3223 | Exact source origin/revision not established; no substitute selected. |
| x265 | 4.3-45-g116b875 | Official Bitbucket archive unavailable (HTTP 404); requested commit not found in VideoLAN GitHub mirror. Exact source not retained. |
| bzlib | not stated | Enabled in packager README but exact version/source revision is absent. |
| gmp | not stated | Enabled in packager README but exact version/source revision is absent. |
| gnutls | not stated | Enabled in packager README but exact version/source revision is absent. |
| iconv | not stated | Enabled in packager README but exact version/source revision is absent. |
| libmysofa | not stated | Enabled in packager README but exact version/source revision is absent. |
| libxml2 | not stated | Enabled in packager README but exact version/source revision is absent. |
| lzma | not stated | Enabled in packager README but exact version/source revision is absent. |
| libfontconfig | not stated | Enabled in packager README but exact version/source revision is absent. |
| zlib | not stated | Enabled in packager README but exact version/source revision is absent. |
| libcdio | not stated | Enabled in packager README but exact version/source revision is absent. |
| libmfx | not stated | Enabled in packager README but exact version/source revision is absent. |

## Submodule/transitive source closure

AviSynthPlus, freetype, libbluray, libilbc, libjxl, libplacebo, opus, snappy, srt, zimg. Their `.gitmodules` contents are recorded in the manifest; snapshots do not include submodule contents. Some may be tests or optional inputs, but none has been assumed unnecessary. The full transitive closure (for example fontconfig/expat, TLS/crypto dependencies, image/compression dependencies and any linked runtime libraries) has not been established.

## Build recipe and Windows evidence

Packager reference: <https://github.com/GyanD/media-autobuild_suite/tree/05070f3f3151140a5c644ccd175c824cbf3513c9>, archived here. It describes a Windows/MSYS2/MinGW build environment. This snapshot is **not established as the recipe for the shipped binary**. Do not run it expecting a matching build: its downloads/options may drift. The exact revision, local changes, library patches, configure options, compiler/runtime versions and instructions required to recreate the packager build remain missing. See the upstream request and packager response at <https://github.com/GyanD/codexffmpeg/issues/260#issuecomment-7057531903>; that request is about essentials, not confirmation for full_build. No request has been sent on behalf of the owner by this work.

The mirrored build README contains FFmpeg's feature configuration and the version appendix. The app beta workflow now executes `ffmpeg.exe -version` and `-buildconf` against the packaged executable after verifying the pinned hash. It uploads `ffmpeg-9.0.2-version.txt`, `ffmpeg-9.0.2-buildconf.txt` and `ffmpeg-9.0.2-build-info.json` with each beta Actions artifact, including app commit/run URL. Windows output has **not yet been generated or added to this public release**. Retain that output for the exact distributed installer and add it here after the Windows run.

## Distribution gate

This is a partial source collection, **not complete corresponding source** and not fulfillment of a GPL source offer. Do not share the bundled beta binary until all exact-source/build-input gaps are resolved and the distributor can honor its written offer. Retain the sources and required build/install instructions for the offer's lifetime (at least three years after last distribution and while required support continues). Upstream links alone are insufficient. The app's private-beta invitation does not restrict rights granted by third-party source licenses.
