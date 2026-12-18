# Release and real-hardware acceptance

Status: candidate for review; public launch is blocked. Record exact commit,
installer/ZIP SHA-256, machine/GPU/driver/Windows version, test date and tester for
each result. Leave untested items **pending**. Never substitute simulated events
or synthetic clips for physical gameplay results.

## Owner pilot handoff

1. Use the preserved encrypted artifact and its build receipt from run 50131105210.
   Owner decrypts locally with their existing age identity. Keep that identity out
   of chat, source control, logs and CI. Verify decrypted ZIP hash against receipt:
   `3073cb3725c81314ccc9b76a336abf2309730ed0cb863531edf61e4e2b0695d9`.
2. Extract the portable pilot. Confirm SixStack Pilot identity, isolated library,
   empty initial clips, no account/update/publishing routes, no hotkey or capture
   before explicit enablement. Snapshot stable profile/settings/media hashes.
3. Enable capture; verify only the Marvel Rivals window and game audio are captured,
   with no microphone. Save a replay, play it, import footage into local Studio,
   export and decode output. Disable capture, restart and check it stays off.
4. Recheck stable hashes. Record evidence/failure detail without personal footage
   or credentials in a public issue. Pilot build is unsigned and owner-only;
   redistribution remains blocked pending signing and license review.

## Stable candidate on Windows hardware

Use `scripts/collect-windows-acceptance.ps1 -Installer <path> -Output <report.json>`
to create a local machine/installer receipt and pending acceptance fields. It does
not launch/install anything or change capture settings. Review before sharing.

| Area | Required evidence |
| --- | --- |
| First launch | Local-only entry with no helper installed; folder/audio review; optional provider setup; consent is not inferred from login |
| Library | 201+ clips, last page/oldest playback; filters, tie/empty summaries, retry, external deletion and keyboard focus |
| Studio | Local import/trim/playback/music/export; portrait/landscape caption-safe layouts; no verified-wipe claim from generic hit counts or old tags |
| Accessibility | Keyboard-only onboarding/navigation/settings/dialog close; visible focus; NVDA labels/status/errors; 100/150/200% scaling; reduced-motion setting |
| Capture | Real Practice Range and held-out full matches; game start/exit, alt-tab, death/respawn/replay/round boundaries; native/stretched/aspect/HUD scale and mid-session resolution change |
| Audio | Game-only excludes simultaneous Discord/music; desktop mode includes them only when chosen; mic opt-in on separate track, drift/sync, unplug/default-device changes; pilot cannot validate mic |
| Performance | NVENC, AMF and CPU fallback; FPS/frame-time distributions with/without recording, dropped frames, CPU/GPU/RAM/disk; SDR/HDR and multi-monitor/device changes |
| Upgrades | Exact v0.5.1 -> higher candidate in custom and default directories; settings, media, metadata and Studio projects retained; clean relaunch; explicit update/cancel/busy/game/shutdown paths; locked/tampered cache rejected |

### Capture measurement protocol

Keep representative held-out sessions separate from tuning data. Label frame times
of the local player's final hits, assists, deaths and boundaries before evaluating.
Match each prediction at most once to a truth event within a declared tolerance;
report TP, FP, FN, precision = TP/(TP+FP), recall = TP/(TP+FN), and median/p95
latency. Use **N/A** for zero denominators, include sample sizes and confidence
intervals, and review misses/duplicates/death-screen detections. Report Practice
Range separately. Hero/ultimate/alive-player metadata coverage must be reported
separately from hit accuracy. Proposed accuracy targets are not measured results.
Do not enable strict multikill filtering or claim wipes until supported by this
physical evidence and explicit review.

## Distribution and launch gates

- [ ] Owner decrypts and accepts the exact offline pilot on actual Windows hardware.
- [ ] Current-head Linux/Windows suites, package/OCR and hosted higher-version
      manual upgrade pass; inspect the upgrade receipt, not just workflow green.
- [ ] Actual automatic-updater dispatch, custom/default install destinations and
      relaunch pass on disposable Windows with explicit opt-in. Hosted manual
      NSIS upgrade alone does not satisfy this item.
- [ ] Representative hardware capture/audio/performance and labeled accuracy
      acceptance completed, with links to evidence and known limitations.
- [ ] Product owner approves SixStack identity and offline scope. The owner chose
      **SixStack** as the visible product name (2026-12-17): window title, wordmark, shortcut,
      uninstall entry, About and docs. The appId, profile folder, installer file name and
      `Rivals Clipper.exe` keep the old name so v0.5.1 upgrades in place. Not covered: a
      trademark clearance search for "SixStack".
- [ ] NVDA/zoom/usability acceptance with real clips and a non-author tester.
- [ ] Choose signing/distribution route; verify publisher identity and Windows
      reputation. Checksums provide byte integrity, not publisher signing.
- [ ] Inventory exact FFmpeg build/configuration, licenses, copyright notices and
      corresponding-source obligations; resolve before wider binary distribution.
- [ ] Document backup/restore, install/uninstall, support and known limitations.
- [ ] Real provider/account/AI and upload integrations require separate user-approved
      account acceptance. No community backend or public leaderboard is available.
- [ ] Explicit owner approval to merge/release/publish. This PR authorizes none.
