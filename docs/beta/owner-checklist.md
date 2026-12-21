# Owner beta checklist

The beta channel uses **workflow_dispatch Actions artifacts only**, never GitHub Releases or v* tags. package.json remains 0.5.1. Workflow assigns 0.5.2-beta.<run_number>, a separate appId/product/installer name/profile/default media root. Stable's installer matcher excludes beta names; beta disables stable updater checks/installation. After verification, follow the [private update instructions](../community/beta-updates.md) to publish the installer to signed-in testers. Beta 4 and earlier need the owner-shared installer once.

1. Review/merge the draft only with separate owner approval. No build or distribution has been authorized by this document alone.
2. Before sharing a minimal-build binary, retain and verify every archive in `scripts/ffmpeg/sources.json` and `runtime-sources.json`, the build scripts and oneVPL patch, and the packaged executable hash/configure receipt. Source release: <https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-sixstack-lgpl-1>. Confirm Windows CI/package validation and source completeness before distribution. The previous Gyan release is historical and remains incomplete; previously distributed Gyan binaries retain their written offer. No purchases required.
3. Follow the encrypted download procedure below for the reviewed commit. Confirm Windows validation passed, inspect the installed notices and licenses, and record the commit, run URL and installer SHA-256.
4. Smoke-test the exact unsigned installer on disposable Windows: distinct directory/profile, first-run consent, logging off/on/off, local feedback ZIP with/without screenshot/logs, manual beta-over-beta upgrade and stable data untouched. Check SmartScreen wording. Do not substitute CI for physical acceptance.
5. Share the decrypted installer, its checksum, tester guide and corresponding source/offer privately with only the owner and 2–3 invited testers. Keep recipients and build hashes in a private record. Never share the decryption key.
6. Collect reviewed ZIPs privately and record physical acceptance/known failures using docs/release/acceptance.md. The packaging workflow does not deploy the optional Community service. Feedback ZIPs remain a private manual handoff.

### Private Community checks

- Recording, Library and Studio must work locally while signed out. All implemented Pro features are unlocked in beta. Each tester supplies their own AI provider account if using AI tools.
- Follow the [Aurora setup guide](../community/deploy-aurora.md) separately. Register the Discord callback, keep `COMMUNITY_PUBLIC_DISCOVERY=0`, add each invited Discord ID to `COMMUNITY_ALLOW` and put the owner on both the invitation and staff lists. An empty invitation list denies everyone. Google is optional. SixStack has no separate password.
- Confirm that a stranger is denied, each invited member completes their own display name, 13+, terms and privacy step, and a returning member goes straight to the feed. Verify the local kill-feed name choice independently from sharing consent.
- Use a synthetic clip to verify the 60-second cap and per-user 5 GB allowance within the 45 GB pool. Auto-share starts off, top five, Unlisted. Public clips appear in the members' feed, Unlisted clips do not. Anyone with either link can watch and see the uploader's display name. Check signed-out discovery is denied and unpublishing revokes the link.

Remaining gates: complete-source availability and offer fulfillment; exact Windows installer/package/upgrade smoke test; physical gameplay/audio/performance; NVDA/scaling/usability; game/publisher rights decisions; explicit owner approval before wider distribution. Unsigned private testing does not satisfy public launch gates.

## Encrypted beta download

The repository is public. Assume anyone can see workflow inputs, logs and artifacts. Keep the owner identity file offline and out of Git. This workflow requires only the public recipient. It creates no release.

1. Use age v1.4.0 locally. Run `age-keygen -y owner.key` on your existing private identity and copy just the single public line beginning with `age1` or `age1pq1`.
2. In Actions → Private beta artifact → Run workflow, select the reviewed ref and paste that public line into `recipient`. Verify it belongs to the intended owner before submitting. A different valid key would encrypt the package for someone else.
3. Download `SixStack-private-beta-<run_number>` within 14 days and extract the Actions wrapper. Expect only `SixStack-Beta.zip.age` and `SHA256SUMS.txt`. The separate minimal FFmpeg job produces its own public build artifacts.
4. Compare `Get-FileHash SixStack-Beta.zip.age -Algorithm SHA256` with the outer checksum. Decrypt locally with `age --decrypt --identity owner.key --output SixStack-Beta.zip SixStack-Beta.zip.age`. Stop on any mismatch or decryption failure.
5. Extract the inner ZIP. Check the source commit, run URL, version and passing result in `release/beta-receipt.json`. Compare the installer SHA-256 against both the receipt and `release/SHA256SUMS.txt`. Use this inner checksum when sharing the installer privately. The ZIP also contains the beta guides and minimal FFmpeg build records.

The Windows check silently installs the exact unsigned candidate, checks the installer and installed app icons, and opens and closes the GUI twice with synthetic profile and library checks. Manual beta upgrades, consent flows and gameplay still need separate testing.

## Minimal LGPL FFmpeg candidate

Use the installer built with the `minimal-ffmpeg-windows-x64` CI artifact. Verify the installed `native/ffmpeg-buildconf.txt` has `--disable-gpl --disable-nonfree`, and both ffmpeg.exe and ffprobe.exe are present. Check game-window capture with NVENC/AMF/QSV where available, then force Windows Media Foundation and verify capture, save, game/mic tracks, preview and full Studio exports (captions, images, transitions, voice and music). Compare zoom/shake, grade and blur visually and record render time. The software fallback uses bitrate targets and may differ from x264.

Before distribution, confirm the source release at https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-sixstack-lgpl-1 includes all manifest tarballs, the exact build scripts, toolchain/runtime source receipt and the actual binary buildconf. Do not mark the complete-source gate closed until Windows CI, package verification and all source pins pass. Previously shared Gyan binaries still require fulfillment of their original offer.
