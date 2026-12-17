# SixStack offline pilot | one public Windows validation run

This is a detached trial branch, not a release branch. The source and test logs are public. The only downloadable build artifact is an age-encrypted ZIP intended for the approved recipient. The decryption identity is never sent to GitHub. No plain ZIP, installers, release, invites, auto-updates, account integration or publishing features.

The build runs once when the authorized repository owner creates this exact branch. Before creating it, verify the sanitized source, confirm the branch does not already exist, and verify `PILOT-RECIPIENT.pub` contains only the approved public recipient. If the configuration is absent or invalid, the run must fail before building. A later push, manual dispatch, or rerun cannot start a build. Do not delete and recreate the branch to retry; a new run needs explicit authorization.

The Windows smoke validates a clean packaged startup and OCR with synthetic fixtures. It does not verify physical capture or real gameplay accuracy. The app remains offline and begins with capture off; enabling it starts game-only replay capture on detection. Library, Studio, and local export need no account or payment. The normal installation and data remain separate.

## Data and licenses
The source snapshot omits the earlier UI screenshots and replaces earlier video-derived test inputs with generated timing video, drawn countdown indicators and a synthetic OCR word. The app is MIT-licensed and carries Electron and Chromium notices. The separate pinned FFmpeg executable carries its own license; verify corresponding source and applicable notices before any onward binary distribution. This is an unofficial project, not affiliated with Marvel or NetEase. If OS policy blocks the executable, do not bypass it.
