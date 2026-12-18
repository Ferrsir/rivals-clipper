# SixStack

Development source of truth: [full product brief](docs/product/master-product-brief.md),
[verified gap matrix and prioritized backlog](docs/product/master-status.md).
New: [local match references](docs/product/local-match-references.md) organize private
clips with user-provided labels; they do not verify match or player identities.
New: [titles, descriptions and favorites](docs/product/library-details-favorites.md) are local
Library notes and shortcuts; they never change captured evidence, scores or media.

Auto-clips your Marvel Rivals kills and streaks, keeps a ranked highlight library, and turns clips into TikTok, Reels, Shorts and YouTube edits. This is a working prototype undergoing gameplay validation.

The app runs on standard Electron with its own screen detector, GPU replay buffer and Windows audio helper. No Overwolf installation, account, signing keys, monetization or ads are required. It uses screen capture and Windows audio APIs rather than game memory. See [local-mode.md](docs/local-mode.md) for setup and current detection limitations.

**No Overwolf? Local mode.** When Overwolf's packages can't load (an unsigned build, or you'd rather not use it), the app finds kills by watching the screen (KO list, kill feed, streak banners, match bar) and records with your graphics card (NVENC on GeForce, AMF on AMD), with game audio and mic on separate tracks as usual. Screen capture only: it never touches the game. See [docs/local-mode.md](docs/local-mode.md) for how it works and where it falls short of Overwolf.

For the review candidate’s exact lineage, validation limits and hardware/distribution gates, see [release lineage](docs/release/2026-12-17-lineage.md) and [acceptance checklist](docs/release/acceptance.md). The separate SixStack owner pilot remains offline and isolated.

## Implemented features

Built-in screen detection currently provides KOs, streaks, victim names, and map/result information when recognized. It does not yet provide player hero, ultimate usage or alive-player counts, so filters and tags requiring that metadata remain incomplete. The lists below describe the shared clip format and available editing features, not measured detection accuracy. See [standalone validation](docs/standalone-validation.md).

- **Replay buffer** of the game while Marvel Rivals is running (60 s in memory, nothing written until something happens).
- **Streak clips:** the first kill saves the last 12 s, and every kill within 5 s of the previous one extends the same clip, so a triple kill is one clip, not three. Capped at 90 s.
- **Manual clip** hotkey (F9 by default) for plays that aren't kills.
- **Separate audio tracks:** game sound on track 1, mic on track 2 (optional). Per-clip "mic in reels" switch, and one-click exports with or without mic.
- **Game-only audio** by default, so Discord and Spotify stay out of your clips.
- **Event sidecar** next to every clip (`<clip>.json`): each kill with victim, victim's hero and role, your hero, teammates alive, enemies alive, ult usage, map, mode, and match result.
- **Scoring and tags:** double/triple/quad, fast, clutch, healer-hunt, ult, match-winner (where supported by metadata; team wipes require explicit evidence), plus your 1 to 5 star rating.
- **Raw event log** of everything GEP reports, in `logs/gep-YYYY-MM-DD.jsonl`, so we can tune detection from real matches.
- Everything is stored under **`F:\RivalsClips`** (changeable in the app). If F: isn't available it falls back to `Videos\RivalsClips` and tells you.

```
F:\RivalsClips\
  clips\        2026-11-04_21-14-03_0k_Magik.mp4 + .json
  exports\      game-only and with-mic exports
  logs\         gep-2026-11-04.jsonl
  settings.json
  hero-roles.json
```

## Install (Windows)

Download `RivalsClipper-Setup-x.y.z.exe` from the [Releases page](../../releases) (or the latest "Build Windows installer" run under Actions), run it, and open SixStack from the Start menu or desktop.

**Updating:** Settings, Updates, **Check for updates**, then **Update**. The app downloads the newest release's installer from GitHub (checked against GitHub's SHA-256), waits until Marvel Rivals is closed and no clip is saving, closes itself, installs silently into the same folder and reopens. Clips, reels and settings live in your library folder (F:\RivalsClips by default), which the installer never touches. It checks by itself at start and every 6 hours and puts a dot on the Settings tab when there is a new version, but it only installs when you press Update. A Windows permission prompt can appear if you installed for all users.

On first launch you can **Continue locally without AI** or optionally sign in with **Claude** or **ChatGPT**. That runs through the official Claude Code or Codex app on your PC: you log in on Anthropic's or OpenAI's own page, and SixStack never sees your password. If the helper app isn't installed yet, the button installs it in a visible PowerShell window. You can skip sign-in; clipping works without it.

The app has three tabs: **Clipper** (live status and your ranked clips), **Studio** (the reel editor), and **Settings** (recording options and your account).

## Run from source (developers)

1. Install [Node.js 22 LTS](https://nodejs.org/) and [Git](https://git-scm.com/download/win).
2. In a terminal:
   ```
   git clone <this repo>
   cd rivals-clipper
   npm install
   npm start
   ```
3. Launch Marvel Rivals. The status bar turns green when the replay buffer is running.
4. Play a match. Clips appear in the list as they're saved.

Built-in screen detection is the default. Set your in-game name under Settings, Final detection, and select the monitor where you play. The installer includes the audio helper; source builds need `npm run build:native` with Visual Studio C++ tools.

To build an installer locally: `npm run dist` (output in `release/`). GitHub Actions builds it on every push to `main` and publishes a Release named after `package.json`'s version when that version has no Release yet, so bump the version to ship an update to the in-app updater. The installer uses standard Electron and can be shared without Overwolf registration. Windows signing and reputation are separate distribution concerns.

## The Studio (reel maker)

Open the **Studio** tab to turn clips into a TikTok, Reel, Short or YouTube edit.

1. **Clips**: add clips from your library (filter by hero, map, mode, kills or your star rating), or press *Fill with best* (or *AI pick*) to fill the reel to the format's ideal length.
2. **Music**: press *Add music* or drop MP3/WAV/M4A/FLAC files into `F:\RivalsClips\music`. Each song is analysed for tempo, beats and the drop. Suggestions change with the format and the edit style, with links to safe sources (YouTube Audio Library, NCS, StreamBeats, Pixabay, TikTok's sound library).
3. **Style**: pick a preset (Story edit, Velocity, Beat cuts, Cinematic, Raw) or type a change in plain English and the AI adjusts the recipe. Every kill and cut lands on a beat, and your best kill lands on the drop.
4. **Clip**: trim, nudge kill markers, drag the vertical crop box, punch in, and turn **your mic on or off per clip** (it lives on its own audio track).
5. **Text**: a hook card at the start (by default the picture sits in a strip across the middle with big text under it, like the reference edits), with up to 4 hook lines that show one after another. Then story captions that change on the beat, optional end text over the last seconds ("Comment who wins"), and an AI-written post caption.
6. **Preview** renders a quick low-res version. **Export** saves full-quality files to `F:\RivalsClips\exports\reels`, or any folder you pick with *Change folder* in the export window, for several formats at once if you like, plus an optional copy without music so you can add the same song inside TikTok or Instagram (the app tells you where the song should start).

### Reel ideas

The **Ideas** tab suggests reels in the style of the reference edits (hook card, short story in captions, the best play on the drop). *Quick ideas* works instantly from your clip tags. *Get AI ideas* asks Claude or ChatGPT (your own sign-in) for five different angles, and you can type your own idea first. Each idea picks clips from your library, ordered so the best play comes last, and says what kind of song and hook picture fit. *Find music* and *Find picture* search free sources for them, and *Make this reel* builds the whole project in one go.

### Free music and pictures

*Find free music* (Music tab) and *Find a picture* (Text tab, hook card) search [Openverse](https://openverse.org) for Creative Commons and public-domain songs and images. Only licences that allow commercial use and editing are shown (CC0, public domain, CC BY, CC BY-SA). CC BY and BY-SA need a credit, so the Studio shows it under the post caption and adds it when you upload. Trending songs are still best added inside TikTok or Instagram, using the copy without music.

### Uploading (optional, for later)

Exporting to a folder is all you need. If you want one-click uploads later, each exported file can also get an upload button. The platforms only allow uploads through a developer app of your own, which is free to make. Open **Accounts** in the Studio for step-by-step setup. Your keys and sign-ins are stored on this PC, encrypted by Windows.

| Platform | What it does | What you need |
| --- | --- | --- |
| YouTube | Uploads videos and Shorts straight to your channel | A Google Cloud project with the YouTube Data API and an OAuth "Desktop app" client. While the project is in testing, Google asks you to sign in again about once a week. |
| TikTok | *Send to drafts* (recommended) puts the video in your TikTok inbox to add a sound and post. *Post directly* posts it, but stays private until TikTok audits your app. | A TikTok developer app with Login Kit and the Content Posting API, approved by TikTok (can take a few days). |
| Instagram | Posts a Reel | An Instagram Creator or Business account linked to a Facebook Page, and a Meta app (it works for you as the app's admin without review). Sign-in lasts about 60 days. |

Tick *Upload when it's done* in the export window to upload as soon as the export finishes. Without accounts set up, *Post on…* opens the platform's upload page, shows the file and copies your caption.

**Undo / redo**: Ctrl+Z and Ctrl+Shift+Z (or Ctrl+Y), or the buttons in the top bar. Space plays the preview, Delete removes the selected clip.

Cancelling a render stops its FFmpeg jobs. Closing the app cancels and waits for active Studio renders while finishing captured clip saves. MP4 exports are only published under their final names after conversion succeeds.

Exports use the ffmpeg build bundled with the app (minimal LGPL FFmpeg built from pinned sources; see `scripts/ffmpeg/README.md`), and can use your graphics card (NVENC, AMF or Quick Sync) when available.

## Settings worth knowing

See [docs/resolution-guide.md](docs/resolution-guide.md) for why recording at 1440p or above matters for vertical TikTok/Reels crops, and when to use 120 fps.

## Development

```
npm run typecheck
npm test
```

Code map:

| File | What it does |
| --- | --- |
| `src/main/main.ts` | Wires detected events to clipping, recovery, shutdown and UI handlers |
| `src/main/streak.ts` | Decides when a clip starts and stops (pure, tested) |
| `src/main/match-state.ts` | Live match picture from GEP: roster, ult charge, kill feed (tested) |
| `src/main/scoring.ts` | Score and tags for a clip (tested) |
| `src/main/capture/` | Built-in replay buffer, GPU recording, Windows audio and recovery |
| `src/main/vision/` | HUD detection, local OCR, event fusion and labelled-video harness |
| `src/main/recorder.ts` | Legacy Overwolf adapter retained in source |
| `src/main/clip-store.ts` | Clip sidecar JSON read/write |
| `src/main/ffmpeg.ts` | Exports with or without the mic track |
| `src/main/studio/` | The Studio: beat detection (`beats.ts`), edit planner (`planner.ts`), ffmpeg graph builder (`render.ts`, `pipeline.ts`), music library and suggestions, reel ideas (`ideas.ts`), free media search (`openverse.ts`), uploads (`publish/`), AI helpers, IPC (`register.ts`) |
| `renderer/studio/` | The Studio screen (plain ES modules) |
| `renderer/` | The app window |

## Roadmap

Implemented: standalone recording, event logging, a sidecar-backed Library index with filters and ranking, AI style tags, beat-synced Studio editing, reel ideas and multi-format exports. Automated tests include real FFmpeg renders on Windows and Linux.

Remaining: measured full-match kill accuracy and Practice Range suppression, local hero/ultimate metadata, gameplay performance and audio-isolation checks, display/device-change and HDR tests, real-account AI/upload validation, clean-PC installation and Windows signing. See [the validation checklist](docs/standalone-validation.md). Upload integrations are optional and remain parked pending account testing.

## License

MIT

## Overwolf packages not loading?

Current builds use the built-in recorder and do not need Overwolf packages. The old Overwolf integration remains in source for compatibility, with development-only type packages; it is not bundled in the standalone installer.
