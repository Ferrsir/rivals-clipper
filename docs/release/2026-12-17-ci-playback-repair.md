# Library playback CI repair

Failure: PR #54, head `4142e5806d24a9a2f3375e152e9e0f13a386c8c7`,
[run 50177882429, Ubuntu job 154742721296](https://github.com/Ferrsir/rivals-clipper/actions/runs/50177882429/job/154742721296).
The player reported `Playback failed` instead of the one-second duration.

## Reproduced cause

The Ubuntu 26.04 image `20261129.15.1` preinstalls Chromium 158.0.8127.0.
Its [browser installation script](https://github.com/actions/runner-images/blob/ubuntu26/20261129.15/images/ubuntu/scripts/build/install-google-chrome.sh)
links a chromium-browser-snapshots build to `/usr/bin/chromium`.
The harness's `shutil.which('chromium')` silently selected that build instead
of the Chrome 160.0.8195.19 installed by Playwright 1.66.0 in the preceding step.

Downloaded that exact Chromium 158 snapshot (revision 1727463) into a temporary
directory and reproduced the original failure locally on Ubuntu 24.04 with
FFmpeg 6.1.1. The synthetic H.264/yuv420p MP4 was unchanged. Diagnostic results:

- Chromium 158: H.264 `canPlayType` returned an empty string, media error code 4
  (`MEDIA_ERR_SRC_NOT_SUPPORTED`), readyState 0, currentTime 0, video frames 0.
- Playwright Chrome 160: H.264 `probably`, no media error, readyState 4,
  currentTime 0.2687 seconds, video frames 7.

This reproduces the failure without CI's FFmpeg 8.0.1, HTTP transport, or changes
to the production file-URL player. Both runs used offline contexts and generated
fixtures; no account, personal media, or capture hardware was accessed.

## Repair and validation

Default to Playwright's installed browser; retain explicit `TEST_BROWSER` overrides.
Keep the duration assertion and additionally require playback time >= 0.25 seconds,
the expected video dimensions, no media error, and at least two video frames.
Print browser selection and media diagnostics so future failures identify the cause.
No fixture codec or production playback code changed.

Validation with the fixed harness:

- Put the incompatible snapshot's `chromium` symlink first on PATH, leave
  `TEST_BROWSER` unset: Playwright Chrome 160 selected, entire paging harness
  passed (201 clips, 9 pages, 31 queries, max 24 items, zero external requests).
- Explicitly set `TEST_BROWSER` to Chromium 158: original playback assertion
  still failed, with media error 4 and zero frames. Unsupported playback cannot
  produce a passing test.
- `git diff --check` passed. The production app was unchanged, so the already
  passing full unit suite was not rerun locally. Hosted checks will run on push;
  their result remains pending until recorded by CI.

These are synthetic renderer checks, not real Windows hardware acceptance.
