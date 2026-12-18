# MATCH-02: where Marvel Rivals match/player data can legitimately come from

Research date: **2026-12-17**. Read-only; no sign-ups, accounts, purchases or game runs. This is
engineering research, **not legal advice**. Quality labels: **(P)** = primary source read this session;
**(S)** = secondary/third-party description, treat as unverified.

## 1. Findings

### 1.1 Overwolf GEP (Game Events Provider) for Marvel Rivals (P)

Source: [Marvel Rivals GEP page](https://dev.overwolf.com/ow-electron/live-game-data-gep/supported-games/marvel-rivals/)
(no page date; shows GEP versions 269.0–312.0; © 2026).

| Feature | Data |
| --- | --- |
| `match_info` info keys | `roster_0..11` (name, uid, character_name, character_id, team, is_teammate, kills, deaths, assists, ult_charge (teammates only), is_local, elo_score, is_disconnected), `match_id` (e.g. `5664983_1735659917_267_11001_50`), `game_type`, `game_mode(_id)`, `map`, `player_stats` (local: damage, block, accuracy, healing), `match_outcome`, `banned_characters`, `selected_character`, `objective_progress`, ability cooldowns |
| `match_info` events | `match_start/end`, `round_start/end`, `kill`, `death`, `assist` (running totals), `kill_feed` (attacker + victim names, heroes, teammate flags, for **every** death) |
| `game_info` | `scene` (Lobby/Ingame), `player_name`, `player_id` |

Caveats stated by the page: in Competitive at Diamond 3+ names show as hidden until round start (unless players
enabled hidden names); roster slots are indexed 0–11 and can move; unmapped values return `UNKNOWN`.
**Compliance (P):** NetEase policy prohibits giving users confidential data (damage/healing stats, selective hero
banning, predicting opponent ultimates); apps that severely undermine fairness are treated as cheating software.
Overwolf's per-game requirements page ([link](https://dev.overwolf.com/ow-electron/guides/game-compliance/per-game-requirements))
does **not** list Marvel Rivals (checked 2026-12-17), so only the general rules are documented.

**Code reality:** `src/main/match-state.ts` already consumes exactly these fields; `recorder.ts` is the retained Overwolf
adapter; README says the standalone installer currently bundles no Overwolf packages and `@overwolf/ow-electron`
is still in package.json. `ClipEvent.finalHit` today comes only from local HUD evidence; GEP `kill` is a running total,
not an atomic final-hit attribution (the kill_feed *does* name attacker/victim, which is potential final-hit evidence
once a real payload is validated).

### 1.2 ow-electron: can SixStack (Electron) adopt it? (P)

Sources: [Guidelines & Requirements](https://dev.overwolf.com/ow-electron/getting-started/guidelines-and-requirements/),
[Become a developer](https://dev.overwolf.com/ow-electron/getting-started/become-a-developer),
[Release your app](https://dev.overwolf.com/ow-electron/getting-started/release-your-app/),
[Developer Terms](https://legal.overwolf.com/docs/overwolf/developers/developer-terms/) (header "Last updated Nov 15 2026"; footer says Nov 16, an internal conflict).

- **Yes technically**: ow-electron is a drop-in Electron build; apps are standalone and can use their own installer.
- **Approval gates:** app *idea* must be approved/whitelisted before Overwolf APIs can be used; a QA review of a build
  (needs at least one desktop window) must pass before the console unlocks release/listing. Name becomes permanent on
  submission. Some publishers need their own approval "before opening your developer account" — no NetEase position is documented.
- **Signing:** without a signed exe the gaming packages (GEP, overlay, recorder) "do not load at runtime in a distributed build." Matches the repo's RIGHTS-01 signing blocker.
- **Money:** every app must use Overwolf ads and/or Overwolf subscriptions (Tebex); third-party monetization is not approved; from 2026-11-01
  only Overwolf-monetized apps approved; existing apps must integrate by 2026-12-31 unless agreed otherwise (Dev Terms §2.5–2.6).
  Ads: Overwolf keeps 30% of revenue received (70% to dev), $200 min payout, 60-day wire (§6.2). Subscriptions: no Overwolf share; Tebex 5% + fees.
  One-time $20 account fee for accounts created on/after 2026-11-01, refunded with first payout (§2.7). **Conflicts** with the current product stance ("no ads, no Overwolf") and any own-billing plan (see ECON-01).
- **Privacy:** developer must publish its own privacy policy (collection/use/sharing/retention/deletion), disclose sharing of email/SSO/ad data with Overwolf, breach notification (§16.3, Exh. A).
- **Termination/lock-in:** 12-month auto-renewing term; Overwolf may suspend at any time (§15). Must have rights to all content (§4.1).
- **Store vs standalone:** store listing is optional per the ow-electron release page, but the Guidelines page says apps must be built for release to all players, not personal/closed-group use. Whether non-store distribution is allowed with approval is **not documented clearly**; ask Overwolf.
- **Unknown (not documented):** whether GEP loads in dev mode before approval; review timeline; whether GEP data may be uploaded to our backend/shared publicly (Terms don't address game-event data redistribution except Overwolf-provided metrics, §3.7).

### 1.3 Official NetEase / Marvel Rivals data (P unless noted)

- **No official public stats/match API found.** I found no NetEase developer portal, data program or tracker policy.
  (S) several third-party sites say the same and that trackers rely on profile scraping, community submissions or network monitoring; a December 2026 source says there is still no official stats API. Treat as unconfirmed absence.
- **Terms of Use** ([Steam EULA copy](https://store.steampowered.com/eula/2139460_eula_0), last updated 2024-12-15): §4.5(a) forbids cheats, bots/automation, hacks, mods or unauthorized third-party software, including software that scrapes information from the Services;
  §2.1: "You shall not collect or harvest any personal data of any user of the Services or the Software, including account names"; §4.5(c) restricts collecting other users' information. The quote was truncated by the fetch; re-read the full clause before relying on it.
- **Prohibited software list** ([2025-02-26](https://www.marvelrivals.com/guide/20250226/41348_1214569.html)): names debuggers/memory tools (Cheat Engine, Process Hacker, x64dbg…), macros, VMs, client file edits, and "Blitz, etc." under third-party plugins. It does not mention Overwolf or overlays and lists **no permitted tools**.
- **Implications:** unofficial profile scraping and crawling other users' account names are ToS-risky for a commercial service; a public "12 player identities per match" database collides with §2.1 unless NetEase approves. **Never recommend memory reading, packet sniffing, injection or private endpoints.**
- **Existing trackers:** (S) [MarvelRivalsAPI.com](https://marvelrivalsapi.com/) describes itself as an unofficial REST API (fetch failed 2026-12-17, 502; claims are from search summaries). Its terms, rate limits and licensing for commercial use were **not verified**. Not recommended as a dependency until read in full and cleared.

### 1.4 Local vision (already in code; `docs/local-mode.md`, `src/main/vision/`)

Reads the monitor via Windows Desktop Duplication + local Tesseract. Provides: your KO/assist (KO list), your deaths and your/others' kill-feed rows (needs your name), streak banners, in-match flag, map, VICTORY/DEFEAT, victim names. Does **not** provide: match id, roster, heroes (own or victim, partially), teammates/enemies alive, ult usage. Detection lags 1–2 s; HUD scale/patch changes can break it; accuracy on Practice Range vs. real matches not yet measured (DETECT-01). Anti-cheat posture: screen pixels only, no game process access.

## 2. Option matrix

Legend: ✔ unlocks, ◐ partial/unverified, ✖ no.

| Option | Data | Reliability | Legal / ToS risk | Cost | Effort | Final-hit accuracy | Match-id grouping | Clips You're In | Leaderboards | Impact rating | Match review |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **A. Local vision only (today)** | Own KO/assist/death, feed rows, map, outcome | Medium; patch-fragile; unmeasured | Lowest (screen pixels only) | $0 | Done; tuning ongoing | ◐ (own kills; evidence field exists, precision unmeasured) | ✖ (user reference only) | ✖ | ✖ | ◐ (fewer tags: no hero/alive/ult) | ✖ |
| **B. Overwolf GEP via ow-electron** | `match_id`, roster (uid, heroes, K/D/A, elo), kill_feed, outcome, map, own stats | Likely high when GEP healthy (P: documented; payload quality unverified) | Medium: Overwolf approval + NetEase unclear; uid/name data is other users' personal data; compliance rules on confidential stats | $20 one-time (refundable); 30% of ad revenue or Tebex 5%; signing cert; privacy policy | Medium–high (adapter exists; adoption, signing, review, monetization rewrite) | ✔ potential (kill_feed attacker/victim) — must be validated | ✔ but IDs are *observed*, per-user; same id from several users ⇒ strong evidence, still not "confirmed" without policy | ◐ needs backend + identity consent; uid sharing is the risky bit | ◐ only from users' own submitted data | ✔ hero/alive/ult context returns | ◐ lightweight overview |
| **C. Official NetEase API/data deal** | Unknown | n/a | Lowest if exists | Unknown | Business dev | ✔ if offered | ✔ | ✔ | ✔ | ✔ | ✔ |
| **D. Third-party community stats API / scraping profiles** | Public profile ranks/stats (S) | Unknown; sampling gaps (S) | **High** (§4.5(a), §2.1); terms unread | Unknown/free | Low–medium | ✖ | ✖ (no per-clip match join) | ✖ | ◐ rank only | ✖ | ✖ |
| **E. Memory reading / packet capture / injection** | — | — | **Prohibited — never.** Anti-cheat ban risk for users | — | — | — | — | — | — | — | — |
| **F. User-provided (manual refs, imports)** | Free-text reference (LOCAL-MATCH-01), later user-pasted ids | User-dependent | Low | $0 | Done | ✖ | ◐ self-grouping only | ✖ | ✖ | ✖ | ✖ |

## 3. Recommended path

1. **Now (no approvals): keep A + F.** Finish DETECT-01 evidence; keep `localMatch` as personal grouping only.
2. **Spike B read-only, behind a flag, local-only:** use GEP solely as an *additional local evidence source* alongside vision, storing an observed-unverified record (see the typed adapter in `src/shared/match-evidence.ts`, disabled). Do **not** upload roster uids/names or build a public identity database until NetEase's position and Overwolf's data terms are written down.
3. **In parallel, the owner asks** Overwolf (app proposal) and NetEase (written position) the questions in §5. These unblock or kill B in days, not engineering weeks.
4. Keep C as the long-term goal (ask NetEase for a data/creator program). D/E are out.
5. Product consequence: until B is approved, **Clips You're In, match pages and cross-user leaderboards should not be built**; ship clip-level features (impact rating from local evidence) and per-user private match grouping. Cross-user association needs the same provider match id *plus* a second corroborating signal (e.g. timestamp and map) and is a "probable" status, never "confirmed", until the owner defines confirmation.

## 4. Spike plan: ow-electron GEP prototype (needs owner approvals first)

**Blocked until:** the owner (a) submits an app proposal / is whitelisted, (b) chooses a signing route, (c) accepts Overwolf's monetization requirement or gets a written exception. Nothing in this repo can do that.

Steps (est. 3–5 dev days after approval, on a Windows machine with the game):

1. Dev-mode ow-electron run of the existing `recorder`/GEP path (`match-state.ts`) with the flag on; log raw `match_info` + events (existing `logs/gep-*.jsonl`).
2. Capture 10+ real matches across Quick/Competitive/Arcade. Fill in the real payload for hidden names, disconnects, rejoins, slot moves, `UNKNOWN` mappings.
3. Feed snapshots through `parseGepMatchInfo` (flag on locally); add fixtures from real logs (scrubbed).
4. Compare `kill_feed` attacker/victim vs. local HUD `finalHit` on the same matches (scores vs. labeled set from DETECT-01).

**Acceptance criteria** (all must hold, measured, not guessed):
- A1. `match_id` present and stable for ≥ 95% of in-match sessions (report n); documented behaviour on rejoin/reconnect.
- A2. Same match played by two accounts (owner + tester) yields the same `match_id` in ≥ 90% of matches (report n).
- A3. kill_feed-derived final-hit events match human labels with reported precision/recall and latency; must meet or beat local HUD on the same labeled matches before replacing it.
- A4. Hidden-name and unknown cases never produce a fabricated identity (unit-tested; already covered for the adapter).
- A5. No other player's uid/name is persisted or transmitted by default; the record stays local; privacy review recorded.
- A6. Overwolf QA submission accepted (or a written statement of what blocks it), and a written NetEase/Overwolf answer on data use.
- A7. Build with packages loading is signed; gaming packages load in the distributed build; FPS/frame-time impact measured and ≤ the owner-approved budget.
- Kill criteria: A1 or A2 fails, or either party declines data use ⇒ stay on option A/F.

## 5. Owner decisions / approvals required

1. **Overwolf**: app-idea proposal/whitelisting; accept or negotiate Overwolf monetization (ads 30% share or Tebex subscriptions) versus the "no Overwolf, no ads" stance; ask whether non-Appstore distribution is allowed and whether GEP can run in dev mode pre-approval.
2. **NetEase / Marvel Rivals**: written position on (a) a clip tool using GEP/screen capture, (b) storing/showing other players' account names/uids and match ids in a database (§2.1), (c) any data/creator program. Do not launch Clips You're In, match pages or leaderboards without it.
3. **Signing route** (shared with RIGHTS-01) and privacy policy/DPA obligations.
4. **Definition of "confirmed" match association** and consent model for identity features.
5. Approve spending $20 refundable fee and 3–5 dev days for the spike once 1–3 are answered.

## 6. What was added in code

`src/shared/match-evidence.ts` (+ `test/match-evidence.test.ts`): pure typed `ObservedMatchEvidence` from a GEP `match_info` snapshot;
provider-namespaced, `observed-unverified` only, hidden names stay `hidden`, other players' identities dropped by default,
`MATCH_EVIDENCE_IMPORT_ENABLED = false` makes parsing a no-op. Not imported anywhere; no behaviour change; no new dependency; version stays 0.5.1.
