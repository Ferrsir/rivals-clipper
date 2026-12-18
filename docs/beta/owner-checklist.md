# Owner beta checklist

The beta channel uses **workflow_dispatch Actions artifacts only**, never GitHub Releases or v* tags. package.json remains 0.5.1. Workflow assigns 0.5.2-beta.<run_number>, a separate appId/product/installer name/profile/default media root. Stable's installer matcher excludes beta names; beta disables stable updater checks/installation. Updates stay in beta by manually installing only later beta artifacts. No auto-update feed exists.

1. Review/merge the draft only with separate owner approval. No build or distribution has been authorized by this document alone.
2. Before sharing a minimal-build binary, retain and verify every archive in `scripts/ffmpeg/sources.json` and `runtime-sources.json`, the build scripts and oneVPL patch, and the packaged executable hash/configure receipt. Source release: <https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-sixstack-lgpl-1>. Confirm Windows CI/package validation and source completeness before distribution. The previous Gyan release is historical and remains incomplete; previously distributed Gyan binaries retain their written offer. No purchases required.
3. Actions → Private beta artifact → Run workflow on the reviewed commit/ref. This creates no release. Download SixStack-private-beta-<run_number> from the successful run (14-day retention). Confirm Windows tests/package validation pass; inspect installed notices/licenses and record exact commit, run URL and installer SHA-256.
4. Smoke-test the exact unsigned installer on disposable Windows: distinct directory/profile, first-run consent, logging off/on/off, local feedback ZIP with/without screenshot/logs, manual beta-over-beta upgrade and stable data untouched. Check SmartScreen wording. Do not substitute CI for physical acceptance.
5. Share the installer, checksum, tester guide and corresponding source/offer privately with only the owner + 2–3 invited testers. Actions access may require repository access; owner can download and transfer through an agreed private channel. Do not grant repository access merely for downloads. Keep recipients/build hashes in a private record.
6. Collect reviewed ZIPs privately and record physical acceptance/known failures using docs/release/acceptance.md. The packaging workflow does not deploy the optional Community service. Feedback ZIPs remain a private manual handoff.

### Private Community checks

- Recording, Library and Studio must work locally while signed out. All implemented Pro features are unlocked in beta. Each tester supplies their own AI provider account if using AI tools.
- Follow the [Aurora setup guide](../community/deploy-aurora.md) separately. Register the Discord callback, keep `COMMUNITY_PUBLIC_DISCOVERY=0`, add each invited Discord ID to `COMMUNITY_ALLOW` and put the owner on both the invitation and staff lists. An empty invitation list denies everyone. Google is optional. SixStack has no separate password.
- Confirm that a stranger is denied, each invited member completes their own display name, 13+, terms and privacy step, and a returning member goes straight to the feed. Verify the local kill-feed name choice independently from sharing consent.
- Use a synthetic clip to verify the 60-second cap and per-user 5 GB allowance within the 45 GB pool. Auto-share starts off, top five, Unlisted. Public clips appear in the members' feed, Unlisted clips do not. Anyone with either link can watch and see the uploader's display name. Check signed-out discovery is denied and unpublishing revokes the link.

Remaining gates: complete-source availability and offer fulfillment; exact Windows installer/package/upgrade smoke test; physical gameplay/audio/performance; NVDA/scaling/usability; game/publisher rights decisions; explicit owner approval before wider distribution. Unsigned private testing does not satisfy public launch gates.

## Minimal LGPL FFmpeg candidate

Use the installer built with the `minimal-ffmpeg-windows-x64` CI artifact. Verify the installed `native/ffmpeg-buildconf.txt` has `--disable-gpl --disable-nonfree`, and both ffmpeg.exe and ffprobe.exe are present. Check game-window capture with NVENC/AMF/QSV where available, then force Windows Media Foundation and verify capture, save, game/mic tracks, preview and full Studio exports (captions, images, transitions, voice and music). Compare zoom/shake, grade and blur visually and record render time. The software fallback uses bitrate targets and may differ from x264.

Before distribution, confirm the source release at https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-sixstack-lgpl-1 includes all manifest tarballs, the exact build scripts, toolchain/runtime source receipt and the actual binary buildconf. Do not mark the complete-source gate closed until Windows CI, package verification and all source pins pass. Previously shared Gyan binaries still require fulfillment of their original offer.
