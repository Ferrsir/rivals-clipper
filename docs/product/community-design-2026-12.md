# COMMUNITY-01: community design (December 2026)

Design only. No backend, accounts, uploads, vendor sign-ups or purchases exist or were made. Engineering
design, **not legal advice**. Companion code: `src/shared/community.ts` + `test/community.test.ts` (pure
types/rules, not imported by any runtime code, `COMMUNITY_ENABLED = false`).

Inputs read: [master brief §6–9, 14](master-product-brief.md), [master status](master-status.md),
[ECON-01](economics-2026-12.md), [rights inventory](../release/rights-inventory.md) §7, and MATCH-02
(`match-data-2026-12.md`, PR #60, branch `sixstack/match-02-research-20261217`).
`docs/ui/` currently holds only reference PNGs and no published design tokens, so wireframes below are
structural text and name no colors/sizes; restyle with tokens when the design session publishes them.

## 0. The split, and why

MATCH-02 found no official NetEase API and NetEase's Terms of Use (§2.1, §4.5) bar harvesting other players'
account names. Anything that stores or shows **other players' identities** (Clips You're In, match pages,
player leaderboards) is blocked until NetEase answers in writing. Everything that is about **SixStack's own
users and their own clips** needs no game data and is buildable now.

| | Phase A: buildable now | Phase B: gated on written data permission |
| --- | --- | --- |
| Identity | SixStack account the user opted into; display name the user chooses | Other players' in-game names/uids, rosters, match ids |
| Content | Clips the user explicitly publishes | Clips discovered by "who is in them" or "which match" |
| Features | Profile, feed, reactions, comments, follows, Clip of the Day, clip leaderboards (by SixStack votes/views per hero/week), report/block/moderate, delete/retention | Clips You're In, match pages, player/hero stat leaderboards, human-benchmarked impact rating, match review |
| Data source | SixStack's own data only | Overwolf GEP and/or NetEase deal (MATCH-02 options B/C) |
| Gate | Rights review of UGC hosting (§8) + owner decisions (§13) | NetEase written position (MATCH-02 §5.2), Overwolf approval, "confirmed association" definition |

**Hard rule for Phase A:** the community backend never ingests roster uids, other players' names from
`kill_feed`, or game-provider match ids. The upload API has no field for them and rejects unknown fields.
Hero (the user's own, a fixed list) and map/mode are the only game facts; they are user-confirmed labels, not
"verified stats". The local `localMatch` reference stays local and is **not** uploaded.

Display of other players' names *inside* a clip's pixels (kill feed in the video) cannot be prevented; that is
disclosed in the consent text (§9) and handled by reports and takedown.

## 1. User flows (Phase A)

1. **Opt in / account.** App works fully signed-out. "Join community" (Settings or Library banner) shows what
   an account is, the privacy summary, then sign-in (§5). Declining changes nothing; no nag.
2. **Publish own clip.** Library → clip → **Share to community** → title (prefilled), hero (prefilled from
   sidecar, editable), visibility (Public / Unlisted), consent checkboxes → upload with progress → status
   *Processing → In review → Live* (or *Not accepted* with reason + appeal). Nothing uploads before the final
   confirm; there is no auto-upload and no default-public.
3. **Browse.** Community tab: Clip of the Day, Feed (Recent / Top this week / Hero filter), Following.
   Signed-out visitors may view public clip pages; reacting/commenting needs an account.
4. **React / comment / follow / vote.** Vote = "Clip of the Day vote" (one per clip, max 3/day, §3.2). Reactions
   are a fixed emoji-free set (🔥-style icons optional): Hype, GG, Clean. Comments are text only, 300 chars.
5. **Report / block.** On every clip, comment and profile: Report (reason + optional note) and Block. Block hides
   that account's content from you and prevents their reactions/comments on yours.
6. **Manage / delete.** Profile → My clips: change visibility, edit title, **Unpublish**, **Delete from community**
   (removes cloud copy, comments, votes; local file untouched). Settings → **Delete account** (§8).
7. **Staff.** Staff console (web, allow-listed accounts): review queue, report queue, staff pick, suspend/restore.

## 2. Screens (wire-level)

```
Community (desktop tab / web home)
+--------------------------------------------------------------+
| Clip of the Day                       [community vote] [staff]|
| [ 16:9 player ......................]  Title · @owner · Hero   |
|                                        [Hype][GG][Clean] [Vote]|
+--------------------------------------------------------------+
| Feed:  (Recent | Top this week | Following)   Hero [All v]     |
| [thumb] title  @owner  Hero  ♥ 12  views 140   [...]          |
| [thumb] ...                                                    |
| (load more)                                                    |
+--------------------------------------------------------------+

Share to community (dialog)
  Clip: <thumb>  Title [__________] 0/100   Hero [Storm v]
  Visibility (•) Public  ( ) Unlisted (link only)
  [ ] I own this footage and any music in it.
  [ ] I understand the video may show other players' names and that
      I can delete this clip at any time.
  Terms/Privacy links         [Cancel] [Publish]

Clip page (web + app)       Profile
  player                      avatar · display name · joined
  title · owner · hero        bio (200 chars)
  reactions · Vote            tabs: Clips | Top | Following
  comments (newest first)     [Follow] [Block] [Report]
  [Report] [Block owner]

Leaderboards (Phase A)
  Scope [This week v]  Hero [All v]  Rank by (Votes | Views)
  1. <thumb> title @owner  votes 41  views 900
  Footer: "Ranked by SixStack community votes and views. Not game stats."

My clips / Moderation notices
  title · status (Live | In review | Limited | Removed: reason) · Unpublish · Delete · Appeal
```

Empty states are explicit ("No clips yet. Be the first"); Phase B tabs (Clips You're In, Matches, Players)
are **not shown at all**, not greyed out (status rule: no placeholder navigation). Keyboard/screen-reader
requirements mirror the shell: every control reachable, reaction/vote state announced, 44 px targets.

## 3. Feature rules

### 3.1 Feed
Ranking inputs are SixStack-only: recency, votes, unique views. Default "Recent" is chronological (no
opaque algorithm in the pilot). "Top this week" = weighted votes in the trailing 7 days. Only
`visibility=public AND moderation=approved AND owner not suspended` clips appear (`isFeedEligible`).
Unlisted clips are reachable by link, never listed or ranked. Cursor pagination, 20/page.

### 3.2 Clip of the Day (community vote + staff pick)
Two slots, both shown, clearly labeled; the staff pick is also the fallback if no clip qualifies.
- **Community-voted:** votes within a UTC day on clips published in the last 48 h; winner computed once at
  00:05 UTC and frozen (`rankClipOfDay`).
- **Staff pick:** a human picks one approved clip daily; recorded with who/when; never auto-promoted.
- **Anti-gaming (implemented and tested in `community.ts`):** no self-votes; voter account ≥ 3 days old
  (weight 0 before, ramps to full at 14 days, floor 0.25; voters who published a clip ramp faster); must have
  watched ≥ 5 s; one vote per voter per clip; max 3 counted votes per voter per day; a winner needs ≥ 3
  distinct voters, else staff pick only; deterministic tie-break (score, distinct voters, earlier publish, id).
  Operational: IP/device-fingerprint is **not** collected in the pilot; instead rate limits per account and
  per IP at the edge, vote-velocity alert (≥ 10 votes on one clip from accounts created within an hour),
  staff can void votes or disqualify a clip, and winners from voided clips are recomputed. Raw vote totals
  are hidden until the day closes to reduce bandwagoning.
- No prizes or money in the pilot (avoids contest/sweepstakes rules and incentive to cheat).

### 3.3 Community clip leaderboards
By votes or unique views, per hero, per week/month/all-time, ranking **clips** (and optionally creators by
sum of their clips' votes) using SixStack data only (`rankClipLeaderboard`). Labeled "community-ranked, not
game stats". No kills/damage/rank/impact numbers, so none of it depends on game data.

### 3.4 Moderation, report, block
See §7. Reaction/comment/vote rate limits: 30 reactions/min, 10 comments/hour for accounts < 7 days old.

## 4. Data model (Postgres; ids are ULIDs; times are UTC epoch ms)

```
accounts(id, auth_provider, auth_subject, email_hash?, display_name UNIQUE CI, avatar_key?,
         bio, created_at, status[active|suspended|deleted], deleted_at?, role[user|staff])
consents(id, account_id, kind[publish|terms|privacy], text_version, accepted_at, ip_country?)
clips(id, owner_id, title, hero?, duration_ms, width, height, visibility[private|unlisted|public],
      moderation[pending|approved|limited|removed], moderation_reason?, storage_key, thumb_key,
      created_at, published_at?, deleted_at?, source_sidecar_id)   -- NO roster/uid/match_id/opponent names
reactions(clip_id, account_id, kind[hype|gg|clean], created_at)  PK(clip_id,account_id)
comments(id, clip_id, account_id, body, created_at, state[visible|hidden|removed], deleted_at?)
votes(clip_id, voter_id, at, watched_seconds, counted bool)      PK(clip_id,voter_id)
views(clip_id, viewer_key, day)       -- viewer_key = account id or daily-rotating salted hash; unique/day
follows(follower_id, followee_id, created_at)
blocks(blocker_id, blocked_id, created_at)
reports(id, reporter_id, target_type[clip|comment|account], target_id, reason, note, state[open|actioned|dismissed],
        created_at, handled_by?, handled_at?)
mod_actions(id, actor_id, target_type, target_id, action, reason, at)   -- append-only audit log
cotd(day PK, community_clip_id?, staff_clip_id?, staff_by?, frozen_at)
notifications(id, account_id, kind, ref, created_at, read_at?)
```
Mapped TypeScript contracts: `ClipVisibility`, `ModerationState`, `ReportReason`, `PublishConsent`,
`PublishClipRequest`, `VoteInput`, `CandidateClip`, `ClipLeaderboardRow` in `src/shared/community.ts`.
Phase B tables (`matches`, `match_participants`, `player_identities`, `clip_presence`) are **not created**
and need a separate design after NetEase's answer; MATCH-02's `ObservedMatchEvidence` is the starting point.

## 5. API surface (HTTPS JSON, `/v1`, bearer session token; all writes idempotent via `Idempotency-Key`)

| Method / path | Purpose | Notes |
| --- | --- | --- |
| `POST /auth/start` `/auth/callback` `DELETE /auth/session` | Sign in/out | OAuth (Discord/Google) or email magic link; no passwords stored |
| `GET /me` `PATCH /me` `DELETE /me` | Profile, delete account | DELETE starts §8 flow |
| `POST /clips` | Create upload (returns signed PUT URL, clip id) | Body = `PublishClipRequest`; unknown fields rejected; consent version checked |
| `POST /clips/{id}/complete` | Finish upload, start processing | Server probes the file (container, codec, ≤ 60 s, ≤ 100 MB) |
| `PATCH /clips/{id}` `DELETE /clips/{id}` | Edit title/visibility; delete | `canChangeVisibility` |
| `GET /clips/{id}` `GET /feed?scope&hero&cursor` | Read | Hides blocked accounts and non-eligible clips |
| `PUT/DELETE /clips/{id}/reaction` · `POST /clips/{id}/vote` · `POST /clips/{id}/view` | Engage | Vote returns counted/not-counted reason only to the voter |
| `GET/POST /clips/{id}/comments` · `DELETE /comments/{id}` | Comments | Owner can remove comments on own clip |
| `PUT/DELETE /follows/{accountId}` · `PUT/DELETE /blocks/{accountId}` | Social | |
| `POST /reports` | Report clip/comment/account | Rate-limited |
| `GET /cotd?day` · `GET /leaderboards/clips?scope&hero&by` | Daily + leaderboards | Cacheable 60 s |
| `GET /staff/queue` `POST /staff/{moderate,cotd,suspend}` | Moderation | Staff role, audit-logged |

Rate limits: 60 req/min/account, 20 uploads/day, plus per-IP edge limit. Errors use a stable
`{code, message}`; no endpoint exists for roster, uid, or match-id queries.

## 6. Minimal backend stack and pilot cost

**Recommendation (Phase A pilot):** one small VPS or an Aurora-hosted container running a single TypeScript/
Node API + a worker, **Postgres** (same box, nightly dump to object storage), **Cloudflare R2** for clip
objects (or Aurora object storage if that is the owner's no-vendor route), ffmpeg on the worker for probe,
transcode to a 1080p H.264 MP4 and thumbnail (reusing the repo's existing ffmpeg knowledge; avoid MediaConvert
until volume justifies), **web player via signed R2 URLs/CDN**, OAuth login via a hosted library (no custom
password system), error tracking + uptime ping. No queue service, no microservices, no managed video.

Costs, reusing [ECON-01](economics-2026-12.md) numbers (estimates from public prices and assumptions,
not measurements): fixed infra floor **≈ $41/month** at 100 registered (≈ $46 at 1,000); per uploaded
clip all-in **≈ $0.02** (3-month life, 12 views: storage $0.0004/mo, transcode $0.0075 if outsourced,
moderation $0.006 + $0.0025 human, egress ≈ $0.002); a 30 s clip is 22.5 MB.

| Stage | People | Clips (est.) | Stored | Monthly estimate |
| --- | --- | --- | --- | --- |
| Closed beta | 2–3 testers + owner | ≤ 100 | < 3 GB | **~$0–$10** (R2 10 GB free; reuse owner's box; transcoding on own worker; no paid moderation API, humans review all) |
| Pilot | ~100 registered, ~60 MAU | ~8 GB (ECON-01 100-user row) | ≈ 8 GB | **≈ $41 fixed + ≈ $2 per 100 clips** (ECON-01: $40.72 infra, $0.15 storage, $0.42 egress, $0.81 moderation, $0.72 transcode) |
| 1,000 registered | | ≈ 66 GB | 66 GB | ≈ $46 fixed + ≈ $20 variable (ECON-01 cloud rows) |

Risks to costs: free-tier abuse before revenue (ECON-01 Option B), human moderation time, and an owner
decision on who pays at all (§13). Build moderation tooling before opening beyond the beta.

## 7. Moderation and safety plan

- **Pre-publish gates:** consent (§9), file probe, size/length caps, hash check against a banned-hash list,
  automated image check on 6 frames (Rekognition-class, ≈ $0.006/clip) only after beta; in beta a human
  approves every clip (`moderation=pending` until approved; nothing live unreviewed).
- **Reports:** reasons spam / harassment / cheating-or-exploit promotion / copyright / NSFW / doxxing / other;
  clip auto-`limited` (removed from feeds, still visible to owner) after 3 reports from distinct accounts
  pending review; staff target < 24 h in pilot (owner-defined SLA).
- **Doxxing and names:** the product never collects other players' names, but videos can show them. Rule:
  remove clips that call out, harass or reveal real-world personal info of anyone; report reason `doxxing` is
  highest priority. Hidden names in game stay hidden: we never add overlays of names.
- **Cheating content:** clips that advertise cheats/exploit tools are removable; game ToS context in §8.
- **Blocks and harassment:** blocks are enforced server-side; repeat offenders get suspension; the owner of a
  clip can disable comments.
- **Copyright/takedown:** designated contact + notice form (counsel to confirm DMCA agent registration if
  hosting publicly); counter-notice flow; licensed/unknown music is a risk: Content-ID style flags are
  possible, so uploads with the user's own music show a warning; Openverse credit text stays in description.
- **Minors:** account terms require the user to meet the minimum age in the Terms (counsel decides 13/16);
  no DMs in Phase A; no precise location, no email shown publicly.
- **Appeals and audit:** every action recorded in `mod_actions`; removal notice shows reason; one appeal.
- **Security:** signed upload URLs scoped to one object, content-type allow-list, server-side re-encode (never
  serve user bytes as uploaded), CSP/`X-Content-Type-Options`, comment text escaped, rate limits, secrets in env,
  dependency audit in CI, backups tested before beta opens.

## 8. Privacy, deletion, retention

- **Collected:** auth subject + email (private), display name, bio, avatar, clips you publish, reactions/
  comments/votes you make, coarse view counts. **Not collected:** microphone/game audio outside uploaded clips,
  local library contents, game account ids, other players' names/uids, precise device/IP profiling (IPs only
  in short-lived edge logs, ≤ 30 days).
- **Local-first preserved:** the desktop app never uploads without the explicit Share action; local sidecars,
  `localMatch`, scores and AI-tag data are not sent unless the user picks them (title/hero only in Phase A).
- **Deleting a clip:** immediate removal from feeds/pages; objects and thumbnails deleted from storage within
  24 h; CDN cache purged; comments/votes/reactions on it deleted; counts recomputed. Moderation evidence for
  reported clips retained ≤ 30 days (hash + reason), then purged unless legally required.
- **Deleting an account:** content and profile removed (≤ 30-day grace to undo, then hard delete within a
  further 30 days incl. backups rotation); comments authored by you are deleted; `mod_actions` keep the
  account id as an opaque tombstone for abuse prevention.
- **Retention:** unpublished/private uploads cleaned if never completed in 24 h; free retention default
  **12 months from publish** (owner decides vs ECON-01's 3-month cost basis, §13); inactive account
  (24 months, with email notice) deleted.
- **Data export:** JSON of profile and clip metadata on request (can be manual in the pilot).
- A privacy policy and Terms are required before the first non-owner uploads; counsel reviews. If the app ever
  moves to Overwolf (MATCH-02), Overwolf's own privacy-policy obligations (§16.3) add to this.

## 9. Consent wording (draft for counsel, `community-publish-1`)

**Joining:** "A SixStack account lets you publish clips to the SixStack community. SixStack still works
without one. We store your sign-in email privately and the display name, bio and clips you choose to publish.
You can delete any clip or your account at any time."

**Publishing dialog (two required checkboxes):**
1. "I own this footage and any music, voice or other material in it, and I'm allowed to share it."
2. "I understand this video may show other players' names (for example in the kill feed), that anyone can
   view a Public clip, and that I can remove it at any time."

**Under the Publish button:** "Publishing uploads this clip, its title and hero to SixStack's servers. Your
local file isn't changed. SixStack is not affiliated with or endorsed by NetEase or Marvel." (matches the
rights inventory disclaimer rule). The text version string is stored with each publish
(`CONSENT_TEXT_VERSION`); any wording change forces re-consent.

## 10. Phase B (design intent only, not buildable now)

Prerequisites (any one missing = do not start): (1) NetEase written position on storing other players'
names/uids and match ids (MATCH-02 §5.2); (2) Overwolf approval and data-use answer, or an official NetEase
data program; (3) owner definition of "confirmed" vs "probable" association; (4) identity consent model.

| Feature | Dependency | Design constraint |
| --- | --- | --- |
| Clips You're In | Player identity + match id | *Presence in a clip* is distinct from *participation in a match*; never infer identity from reused display names; opt-in claim + dispute/opt-out by the named player; "probable" until confirmed |
| Match pages | Provider match id + corroborating signal (timestamp/map) | Provider-namespaced ids, `observed-unverified` records from `ObservedMatchEvidence`; hidden names stay hidden |
| Player/hero stat leaderboards | Permitted stats source | Separate "official/permitted data" from "SixStack community counts" visually and in schema |
| Impact rating with human benchmark | Consented, labeled held-out clips (SCORE-01, DETECT-01) | Two scores (Impact, Content); show evidence and uncertainty, no arbitrary number; rating UI collects human 1-5 ratings with the same consent flow; compare to deterministic baseline first |
| Match review | Match page + own clips | Lightweight overview only; no coaching |

Phase A is shaped so B can be added without migration pain: clips already have owner-controlled visibility and
deletion, and an optional `claims` table (clip ↔ player identity, with dispute state) can be added later.

## 11. Rollout

1. **Gate 0 (owner decisions §13 + rights/privacy docs).** No code that uploads before this.
2. **Closed beta (2–3 testers + owner, ~2 weeks):** invite-only allow-list, feature flag, every clip
   human-approved, daily check of the report queue, weekly debrief. Success: ≥ 80% of publish attempts complete;
   median time to live < 10 min; zero unreviewed public clips; deletion verified end-to-end (objects gone);
   at least 3 testers say they would publish again. Kill criteria: any case where private/unlisted content is
   exposed, deletion fails, or moderation load exceeds what the owner can staff.
3. **Pilot (~30–100 invited, 4–6 weeks):** turn on votes, Clip of the Day, clip leaderboards; measure clips/
   user/week, share rate, views/clip, support tickets, cost per clip vs ECON-01.
4. **Decide** public launch vs staying local-first from measured demand; Phase B only on written permission.

## 12. Implementation backlog (Phase A slices) with acceptance criteria

| ID | Slice | Acceptance criteria |
| --- | --- | --- |
| COM-A0 | Gate: owner decisions, ToS/Privacy drafts, rights check of UGC hosting, takedown contact | Written owner answers to §13; counsel-reviewed policies exist; recorded in status |
| COM-A1 | Backend skeleton: API, Postgres migrations, health, CI, staging deploy, backups | Migrations apply on empty DB; `/health`; restore-from-backup drill passes; secrets not in repo |
| COM-A2 | Accounts + auth + profile + delete account | Sign in/out; session expiry; display-name uniqueness/profanity filter; delete removes all rows+objects (test); signed-out app unaffected |
| COM-A3 | **First slice recommended:** publish/unpublish/delete own clip, private-by-default, consent record, signed upload, probe, human approval queue, public clip page | Nothing uploads without both checkboxes; consent version stored; unknown fields rejected; unlisted never listed; delete purges object within 24 h (verified in test env); private clips unreachable by URL; local file untouched |
| COM-A4 | Desktop UI: Share dialog, My clips/status, signed-in state | Keyboard + screen-reader operable; offline/failed upload shows retry; cancel mid-upload leaves no cloud clip; copy matches §9 |
| COM-A5 | Feed + clip pages + views | Only `isFeedEligible` clips listed; cursor paging; blocked accounts hidden; unique-view counts dedupe per day |
| COM-A6 | Reactions, comments, follows, block, report | Rate limits enforced; block is symmetric in visibility; report creates queue item; owner can remove comments |
| COM-A7 | Moderation console + audit log | Approve/limit/remove/suspend; every action in `mod_actions`; removal notice shows reason; appeal queue |
| COM-A8 | Votes, Clip of the Day, staff pick | `rankClipOfDay` rules used server-side with the shared module; frozen daily result; vote voiding recomputes; ≥ 3 voters else staff pick |
| COM-A9 | Clip leaderboards (per hero/week) | Uses `rankClipLeaderboard`; labeled not game stats; cached; excludes ineligible clips |
| COM-A10 | Closed-beta run + measurement report | §11 success/kill criteria evaluated with real numbers; ECON-01 inputs updated |

Each slice ships behind `COMMUNITY_ENABLED` / a server flag, adds tests, no placeholder navigation, and keeps the
local-first app fully working without a network.

## 13. Owner decisions needed

1. **Go/no-go on hosting public user content** and who pays (ECON-01 Option B/C); free retention length (3 vs 12 months).
2. **Auth providers** (Discord / Google / email link) and minimum age; counsel for ToS, privacy policy, DMCA agent.
3. **Hosting route:** Aurora self-host vs a paid vendor (R2 + small VPS); approval to open throwaway accounts (ECON-01 §5.5).
4. **Moderation staffing:** who reviews the queue and the SLA; whether any automated image-moderation API is approved after beta.
5. **Beta testers** (2–3 names) and approval of the consent text (§9).
6. **NetEase/Overwolf questions** from MATCH-02 §5 (still the only unlock for Phase B); also whether to ask NetEase about a community-clip-hosting position now (rights inventory D-GAME-1/2).
7. Whether Clip of the Day winners get any reward (default: none).
