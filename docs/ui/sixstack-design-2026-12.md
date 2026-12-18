# SixStack design direction — 2026-12

Status: proposal plus the low-risk parts applied in the design/QA branch, and the owner's open-item decisions (2026-12-17, §7). The QA evidence is in [qa-2026-12/](qa-2026-12/README.md).
Source requirements: [master brief §11](../product/master-product-brief.md#11-uiux-and-product-design).
This document covers the desktop app shell and the rules the Studio should converge on. It is not an approved full redesign.
Items marked **Owner** need a taste or business decision.

## 1. Brand direction

**Name.** The product is *SixStack* (owner decision, 2026-12-17); a “six-stack” is a full six-player team queueing together.
Visible everywhere: window title, wordmark (welcome and sidebar), Start-menu/desktop shortcut, the Apps & Features entry, update
dialog, Settings → About, docs and tester guide. **Kept on purpose** so v0.5.1 installs upgrade in place and keep their data: `appId`
`com.ferris.rivalsclipper`, `productName` (it names the executable `Rivals Clipper.exe`, the install folder and the Electron profile
folder), the installer file `RivalsClipper-Setup-x.y.z.exe` (the updater's asset match and the upgrade CI), the beta's
`RivalsClipperBeta` profile/library folders, and the repo URL. Renaming those needs a profile/library migration and an updater that
accepts both names; that is a separate, tested change. The rights inventory records the trademark position (text wordmark only,
not-affiliated note in About; no clearance search yet).

**Wordmark (text only).** “SIX” in `--text-strong`, “STACK” in the brand gradient. Heavy italic uppercase (`--fw-black`, italic,
+0.02em tracking), which is the treatment the current “RIVALS CLIPPER” wordmark already uses. Pair it with the existing angular
logo tile (gradient square rotated −6°). Do not use Marvel, Marvel Rivals or NetEase logos, character art, key art, fonts or
UI screenshots in branding, store pages or the app chrome. Hero names and map names appear only as factual clip metadata.
Gameplay thumbnails are the user’s own footage, shown in their library.

**Voice.** Short, direct, honest about uncertainty: “2 hits (unverified)”, not “Double kill!”. Celebrate the user’s clip, not the
detector. Never claim an outcome (team wipe, MVP, rank) that the app has not verified.

**Feel.** A dark gaming consumer product (Medal / Discord / Steam class), not a dev tool. Energy comes from one warm accent
and the user’s own thumbnails, not from decoration.

## 2. Tokens

Defined at the top of `renderer/style.css`. Legacy names (`--bg`, `--panel`, `--line`, `--muted`, `--accent`, …) stay because
`renderer/studio/studio.css` reads them. New CSS uses the semantic names.

### Color (dark only)

| Token | Value | Use | Contrast |
| --- | --- | --- | --- |
| `--surface-0` | `#0a0b14` | App background | – |
| `--surface-1` | `#141729` | Panels, cards | – |
| `--surface-2` | `#1b1f35` | Raised controls, buttons | – |
| `--surface-overlay` | `#181c33` | Menus, toasts | – |
| `--text-strong` | `#eef0fa` | Primary text | 15.6:1 on surface-1 |
| `--text-muted` | `#8e96b5` | Secondary text | 6.1:1 on surface-1 |
| `--stroke-subtle` | `#262b45` | Dividers only (decorative) | – |
| `--stroke-strong` | `#6b7396` | Control outlines, empty stars, switch tracks | 3.8:1 (non-text ≥ 3:1) |
| `--brand` / `--focus` | `#ffc83d` | One accent: primary action, selection, focus ring | 11.5:1 |
| `--brand-ink` | `#1a1200` | Text on brand fills | – |
| `--success` / `--danger` / `--info` / `--highlight` | `#3ee08f` / `#ff5d6c` / `#5b8cff` / `#ff4d7d` | Status only, never decoration alone | – |

Rules: one brand accent per view region. Gradient (`--grad`) only on the primary action, the wordmark and the 5+ hit badge.
Status color always comes with text or an icon. Light theme: not planned for beta.

### Type

System UI stack (`Segoe UI Variable` on Windows). No bundled display font until the rights review closes the font question.

| Token | px | Use |
| --- | --- | --- |
| `--fs-display` | 38 | Welcome wordmark only |
| `--fs-2xl` | 22 | Page titles |
| `--fs-xl` | 18 | Section headers (Library) |
| `--fs-lg` | 16 | Card titles, dialog titles |
| `--fs-md` | 14 | Body, controls |
| `--fs-sm` / `--fs-xs` | 12 / 11 | Meta, captions, uppercase labels (+0.08em) |

Weights: 400 body, 600 controls and nav, 700 headings, 800 wordmark and stat values. Numbers use `tabular-nums`.

### Space, radius, size

4 px base: `--space-1…12` = 4, 8, 12, 16, 20, 24, 32, 48. Radius: 14 (`--radius`, cards and panels), 9 (`--radius-sm`, inputs),
999 (pills and chips). Minimum pointer target is `--target-min` 24 px (WCAG 2.2 AA); primary actions are ≥ 36 px tall.
Motion is 150–220 ms ease-out, and everything is disabled under `prefers-reduced-motion`.

## 3. Component rules

- **Buttons.** One `primary` (gradient) per view region. Secondary actions use `surface-2` with a stroke; destructive actions
  use danger text in menus and always confirm. Never show an enabled control that cannot work. Hide it, or disable it with the
  reason visible *before* the user tries it (Studio “Make reel” without AI).
- **Feedback.** No `alert()`. Use the shell toast region (`#toasts`, `toast(message, kind)`). Errors persist for 9 s and are
  announced assertively, carry the handler’s own sentence (strip Electron’s “Error invoking remote method” prefix), and can be dismissed.
  Long operations (export) show a pending toast, then the result. Inline status lines beside forms stay for settings and dialogs.
- **Empty states.** Every empty state says why it is empty and offers the next action: no clips → hotkey + setup; filtered →
  Clear filters; load failure → Try again.
- **Menus.** A `details.more` menu closes on outside click and on Escape, which also returns focus to its button. Only one menu is open at a time.
- **Dialogs.** Native `<dialog>` with `showModal()`. Focus starts in the first field, Escape cancels unless a save is in flight,
  and errors keep the user’s input.
- **Focus.** A 2 px `--focus` outline on every interactive control via `:focus-visible`. Headings receive programmatic focus on
  navigation (for screen readers) and show no ring.
- **Icon-only controls.** They keep a text name (visually hidden span or `aria-label`) plus a `title` tooltip. Never `display:none` the only label.
- **Honest data.** Hit counts read “(unverified)”, wipe tags read “(unverified)”, and scores are labelled “rule score” until SCORE-01
  lands. The Studio uses the same words (see §7).
- **Responsive.** Library and Settings work from 400 px up: stats go 2-up below 1100 px, settings go single-column below 980 px, and
  navigation is icon-only below 860 px. The Studio editor needs ≥ 900 px. Below 1180 px the shell sidebar collapses on the Studio tab.
  The window minimum is 960×640.

## 4. Navigation and information architecture

Shipped beta navigation, with no dead or “coming soon” entries:

| Nav | Contains | Notes |
| --- | --- | --- |
| **Clips** (Library) | Setup checklist, stats, filters, clip grid, player, details/match/favorite editors | Today’s home. Owner decision: the nav label stays “Clips”; the list under it is headed “Library” |
| **Studio** | Reel projects, create-from-prompt (AI), manual editing, export, optional uploads | |
| **Settings** | Recording, clip rules, AI tagging consent, timing, detection, updates, AI account | The beta-kit work adds feedback, diagnostics and consent here; this pass did not restructure Settings |

Next additions, in order, only when each has a working production path:

1. **Home** (when capture status and recent clips justify a separate page): recording state, last session’s clips, setup
   progress. Until then, Clips stays the landing page and the status pill carries capture state.
2. **Matches**: after MATCH-02 provides permitted match evidence. Today’s local match references stay a Library filter.

Coming later. These stay out of the shipped navigation, with no placeholder entries or disabled tabs, and each needs
COMMUNITY-01 consent, moderation and account work first:

| Future area | Slot | Prerequisite |
| --- | --- | --- |
| Community feed / Discover | Nav after Studio | Accounts, explicit public upload, visibility/deletion, report/block |
| Leaderboards | Nav after Community | Permitted game-data source (rights); separates official, personal and community numbers |
| Clip of the Day | A Home/Community module, not its own nav item | Community uploads + moderation + human or validated ranking |
| Clips You’re In / Profile | Under a profile menu in the sidebar footer (today’s account badge slot) | Accounts + identity linking that never infers identity from names |

The sidebar footer’s account badge (today “Local mode · AI off”, which opens Settings) is the anchor for a future profile menu.

## 5. First-run flow for beta testers

1. **Install** (tester distribution is in the beta-kit scope) → the app opens on **Welcome**.
2. **Welcome**: wordmark, one sentence on what the app does locally, one primary button, **Continue locally without AI**.
   A separate “Optional: connect an AI account” section follows, with consent fine print. Nothing is sent anywhere by default.
3. **Clips, first run**: the setup checklist opens automatically: (1) review folder and audio, (2) open the game and wait for the
   green replay-buffer pill, (3) play or press the hotkey, then check playback. The empty state repeats the hotkey and links to
   recording settings.
4. **First clip** arrives live (`clip-saved`), and the grid refreshes. Testers rate, favorite and open the player. The player has Show file
   for playback problems.
5. **Studio**: without AI, the reason is shown up front, and testers add clips by hand and export. With AI, Make reel works from a prompt.
6. **Feedback**: provided by the beta-kit session (not designed here). Put the entry point in the sidebar footer or Settings, never
   as a modal during capture.

Success signals to watch in the beta: time to first saved clip, the share of testers who open the player, and the share who export a reel.

## 6. Applied in this branch vs. proposed

Applied (low risk): token layer; star target size and contrast; switch strokes; heading focus ring; welcome hierarchy; stat grid;
toasts replacing `alert()`; card-menu Escape; export progress; empty-state actions; first-run checklist auto-open; hidden
local-only dead AI action; account badge; folder-change hint; one-option engine select removed; Studio Preview/Export state;
Make-reel messaging and opacity; Studio sidebar collapse; named icon navigation.

Proposed, not applied: Home page; compact stats row and a “More filters” disclosure once filter usage is known.

## 7. Owner decisions applied (2026-12-17)

1. **Name: SixStack** — visible name only; upgrade identifiers kept (§1).
2. **“Finals”** (final hits = kills, what SixStack tracks) in Studio and Library: stat “Finals”, “2 Finals (unverified)”, filters “2+ Finals”,
   Studio markers and labels. Screen readers hear “final hits”. “(unverified)” stays wherever detection is unverified. “Kill feed” is the
   game’s own term and is unchanged.
3. **Studio ruler**: plain seconds (`0s`, `5s`, `12.5s`; `1:05` above a minute). The playhead readout uses the same format.
4. **Minimum window**: 960×640.
5. **Settings auto-save**: choices save at once, typed values after a 0.7 s pause; invalid values (hotkey, timings, HUD) show the reason beside
   the field and are not sent; a sticky bar shows “Saved” or the error with **Retry**. The duplicate Save buttons are gone. A changed library
   folder is checked (absolute, creatable, writable) before the app switches; if it fails the old folder stays and the field reverts. Clips in
   the old folder are not moved. A hotkey another app owns is refused with a message.
6. **Nav label “Clips”** stays.
7. **In-app confirm dialogs** (`renderer/confirm.js`, `window.sixConfirm`) replace native `confirm()`: destructive ones start on Cancel and
   Escape cancels.
