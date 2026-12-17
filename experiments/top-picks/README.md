# Top Picks • offline eligibility preview

**Try it:** open the supplied `Top-Picks.html` locally. Turn on **Enable local preview**, check **Last stand on the lift** and **The bridge retake**, then try **Maximum picks: 1**. To see the weekly window add **Overtime anchor**. These are fabricated examples. They read no real clip files, make no network requests, use no persistent settings and publish nothing. Turning it off clears every approval.

## Boundary with the real app
- Reference: `Ferrsir/rivals-clipper` #46 head `734c4da92336c9b2e7d091c29b6113f4f229b420`; reviewed snapshot tree `0a1fcdee814a395fc1222c2607d1416c3cacc960`.
- The existing `ClipSidecar` has local media paths, events, a numeric score, tags and some optional AI metadata. It is not a record of consent to public sharing. A `kill` label or score alone is not proof of final-hit accuracy. Do not infer either from a filename, rating, AI tag or default.
- This patch is isolated under `experiments/top-picks`: no edits to the library renderer, capture, sidecar format, update channel, database, or installer. It does not collide with the paging or minimum-final-hit work (#48/#50). **“Capture a streak” and “include one of my clips in a public shortlist” are independent permissions.** The preview is not a release or upstream PR.
- `rank.cjs` is pure JavaScript, usable under Node or a browser. Use local, opaque clip IDs. A future trusted adapter must associate the current owner, available media revision, exact auditable final-hit evidence and a separately recorded consent event. Both the explicit per-clip intended audience and the grant must say public. **Unknown/legacy values stay private.** No existing data migration, file lookup, provider code, account handshake, telemetry or social write is included.
- The return value includes only opaque clip ID, confirmed count and timestamp. It contains no media path, bytes, title, audio, match, player detail, caption or account ID. The public setting in this demo expresses the sample clip's eligibility: it never changes a real visibility setting.
- No retention or deletion policy is connected. Rejected or non-picked clips remain in the local library. Manual capture and existing exports are unchanged.

## Selection contract
- Global opt-in must be literal true; limit is an integer 1–10; previous completed UTC calendar day or Monday–Sunday week. An invalid setting yields no picks; there is no silent fallback. Fewer eligible clips means fewer picks.
- Each approved clip binds owner + clip ID + **current media revision** to its allowed audience and the chosen purpose. Duplicated clip IDs or grants fail closed rather than keeping an arbitrary copy. Missing state, inaccessible media, blocked clips, uncertain final-hit evidence and fewer than one confirmed final hit are excluded.
- Order is confirmed finals descending, then earlier capture timestamp, then ASCII clip ID. A five-final private scrim cannot outrank an eligible two-final public candidate. Input order, playbacks, stars and inferred engagement cannot change the result.
- A current period, future clip, expired grant for a previous revision or deleted file cannot enter the shortlist. On revocation recompute immediately. No background task runs; the shortlist is **not** an upload queue.

## Production gates and the leaderboard
1. Implement and separately review explicit per-clip permission, account ownership and revision-bound approval in the real desktop library; validate true-final evidence against representative consented gameplay, not mocks. Preview audio track/voice consent separately before releasing media. Require rights/publishing clearance and default no audience escalation. Local-only must remain fully useful without signing in.
2. If an opt-in uploader is later authorized, start from a **closed completed period** with a durable capped selection and idempotent per-account/per-period ledger. Recheck current consent, account, revision and limits immediately before publication and on retry. Never upload replacements continually as new scores arrive; choose an explicit daily/weekly rule, handle edits/deletions and remove a revoked clip where promised. Design limits for cadence changes so switching rules cannot trigger two submissions for the same clip. Prove cancel, failure, retry, unshare and account switch in tests first.
3. Clip of the Day is an independent opt-in contest, not the first private shortlist result. Define eligibility/window and published judging criteria; use currently public, moderated submissions with valid contest consent. Use gameplay/product quality signals validated against reviewer judgments rather than labelling a final-hit count an AI quality score. Withdrawn or blocked entries leave public listings.
4. Most Viewed is a **different** leaderboard: only consented, still-public clips and server-validated eligible views inside a stated window. Exclude owner previews, autoplay/prefetch, immediate repeats and obvious automated activity; deduplicate without retaining raw identity/IP longer than necessary. Eligibility never depends on a user uploading more footage, playing longer, or keeping more local clips. No fabricated viewer numbers or public winner are shown.

## Reproduce
```
node --test experiments/top-picks/rank.test.cjs
python3 experiments/top-picks/build.py
# Optional: local Python Playwright and an installed compatible Chromium
TEST_BROWSER=/path/to/chromium python3 experiments/top-picks/browser_test.py
```
No network or install step is required by the preview. Browser tests write to a temporary directory unless TOP_PICKS_EVIDENCE points to an isolated destination. Tests use generated data only. No performance, user or gameplay detection claim follows from them.
