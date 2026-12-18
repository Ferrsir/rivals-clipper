# Private beta tester guide

For the owner and 2–3 invited testers only. Get the owner-shared beta installer and SHA256SUMS.txt; compare the installer with `Get-FileHash <installer> -Algorithm SHA256`. This verifies bytes, not publisher identity. Builds are unsigned: Windows may show “Windows protected your PC” / unknown publisher. Only if you trust the owner and verified the file, use More info → Run anyway. Do not disable Defender. Stop and ask the owner if Windows blocks the file or hashes differ.

Install SixStack Beta in its own directory, never the stable installation directory. Beta has its own app identity, profile and default video library. Do not point it at your stable library. Back up any footage first. Never run stable and beta simultaneously (capture/hotkeys conflict).

On first launch read the consent dialog. Error logging defaults off. No analytics or feedback uploads occur. Review Settings, library path, game audio and microphone before playing. New beta libraries start with microphone recording off; enable it only if wanted. Choose whether SixStack may save visible kill-feed names locally. You can decline and keep recording. To change this later, use Settings → Privacy & feedback.

**Local use and Pro tools.** Record, browse your Library and edit in Studio without a Community account. All built Pro features are unlocked during the beta. AI features require your own provider account and remain subject to that provider’s limits.

**Joining Community.** Ask the owner to invite your Discord user ID. Open Community → Continue with Discord and sign in through your browser. Google appears only if configured. Each person needs an individual invitation and account. There is no separate SixStack password. Choose a display name, optionally add your private Rivals username, confirm you are 13 or older and review the terms and privacy summary. Use the same provider next time.

**Sharing.** Your library stays local. Each member can host up to 5 GB, with a 60-second limit per clip. Review footage, names and audio before confirming both sharing statements. Public clips appear in the members’ feed. Unlisted clips stay out of the feed. Anyone with either link can watch and see your display name. Auto-share starts off and defaults to your top five clips as Unlisted if enabled. Unpublish to revoke the link. Deleting your account hides its clips immediately and gives you 30 days to undo deletion by signing in again.

Test manual replay, Practice Range exclusion, own kills/assists/death and spectating behavior, game start/exit/alt-tab, game-only sound with Discord/music playing, mic settings, Library playback/favorites/editing and a local Studio import/trim/export. Report expected versus actual behavior, steps, frequency, and approximate time. Follow docs/release/acceptance.md for hardware evidence; synthetic tests do not establish gameplay accuracy.

Settings → Send feedback / Report bug accepts text, an optional PNG you choose, and separately optional recent error logs. Save the ZIP locally. Open it and inspect every file before sending it directly to the owner through your agreed private channel. Community never receives your feedback ZIP. System info contains app/version, OS version and architecture, not hostname or user name. Text/logs have best-effort credential/home-path redaction; screenshots have none. Never attach tokens, private chats or other people's footage. Logs are bounded to 64 KB; disabling logging deletes the local error file. Delete ZIPs yourself after sending.

Updates are manual: close beta and install the next owner-shared **beta** artifact in the same beta directory. Beta never checks/downloads stable releases. To uninstall, use Windows Installed apps; media/profile files remain for manual backup or deletion. Beta profile: `%APPDATA%/RivalsClipperBeta`; default media: your Videos/RivalsClipperBeta folder.

Known issues: unsigned installer warnings; native hard crashes may leave no error record; redaction is best effort; assists/HDR/unusual HUD layouts and hardware audio/performance remain unverified. Detection is heuristic; do not rely on it for every kill. See docs/local-mode.md for capture limitations. Do not redistribute beyond invited testers or post gameplay without permission.

## Minimal LGPL FFmpeg candidate

Use the installer built with the `minimal-ffmpeg-windows-x64` CI artifact. Verify the installed `native/ffmpeg-buildconf.txt` has `--disable-gpl --disable-nonfree`, and both ffmpeg.exe and ffprobe.exe are present. Check game-window capture with NVENC/AMF/QSV where available, then force Windows Media Foundation and verify capture, save, game/mic tracks, preview and full Studio exports (captions, images, transitions, voice and music). Compare zoom/shake, grade and blur visually and record render time. The software fallback uses bitrate targets and may differ from x264.

Before distribution, confirm the source release at https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-sixstack-lgpl-1 includes all manifest tarballs, the exact build scripts, toolchain/runtime source receipt and the actual binary buildconf. Do not mark the complete-source gate closed until Windows CI, package verification and all source pins pass. Previously shared Gyan binaries still require fulfillment of their original offer.
