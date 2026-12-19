# Features and beta entitlements (2026-12-17)

One module decides what a build unlocks: [`src/shared/entitlements.ts`](../../src/shared/entitlements.ts)
(`FEATURES`, `isFeatureEnabled`, `entitlementsFor`, `betaDefaultSettings`). Tests: `test/entitlements.test.ts`.

**Owner decision:** beta builds unlock every feature (including the Pro candidates) for beta testers. **Shipped
stable builds are unchanged**: nothing is gated today, so `stable` simply records what a stable build already does,
and a test pins that list so any change is deliberate. There is no billing, price or paywall anywhere; "Pro
candidate" only means the [product brief](master-product-brief.md) lists the feature as a possible paid one.

| Feature | Tier | Built | Stable | Beta |
| --- | --- | --- | --- | --- |
| Local recording and auto-clips, library, local scoring, basic Studio | free | yes | on | on |
| Advanced AI editing (prompt-driven, your signed-in AI) | Pro candidate | yes | on | on |
| Automatic montage | Pro candidate | yes | on | on |
| Intelligent vertical cropping | Pro candidate | yes | on | on |
| Music and beat synchronization | Pro candidate | yes | on | on |
| Premium editing templates | Pro candidate | yes | on | on |
| Advanced content generation | Pro candidate | partly | on | on |
| Enhanced editing controls (timeline hand edits) | Pro candidate | yes | on | on |
| **Community sharing**: feed, reactions, comments, up-votes, Clip of the Day, leaderboards | free | yes | **off** | **on** (needs server URL, sign-in, consent) |
| **Community hosting allowance** (5 GB per user on the beta server) | Pro candidate | yes | off | on |
| **Local kill-feed text evidence** (OCR on your screen, stays on the PC) | free | yes | **off** | **on by default on a fresh beta install**, after the beta consent screen |
| Batch video creation | Pro candidate | **no** | off | nothing to unlock |
| Higher AI usage limits | Pro candidate | **no** (no quota system exists) | off | nothing to unlock |
| Creator analytics | Pro candidate | **no** (per-clip views/votes/comments show in "My clips") | off | nothing to unlock |

## What "on by default" means for the two beta settings

- The Community tab appears automatically in beta builds. Opening it contacts the default Aurora HTTPS
  origin for available providers. A server override can be set with `SIXSTACK_COMMUNITY_URL` or
  `community/community.json`. Invited members choose their own display name, confirm 13+, accept the Terms
  and acknowledge Privacy. Publishing requires separate rights and visibility confirmations.
- Fresh beta settings enable `localScreenEvidence` as a proposed choice. A separate consent record gates
  the detector. Only **Allow local names and continue** permits saving visible kill-feed names locally.
  **Continue without saving names** disables it. Legacy consent to diagnostics alone never authorizes name
  storage. The choice can be changed under Settings → Privacy & feedback. Stable defaults remain unchanged.

## Community feature list (Phase A part 2)

Feed (Newest / Top today / Top this week, hero filter, 20 per page with infinite scroll), clip cards (sharer cover or server
thumbnail, title, hero, Finals and Assists, uploader, views/votes/comments), a vertical one-clip-at-a-time feed (autoplay, like, comments sheet, share link, vote, three reactions HYPE/GG/L (L is a downvote),
vote, comments with edit/delete/report, report and block), views (deduped per account/session per day), up-votes,
Clip of the Day (community + staff pick, archive), leaderboards by votes or views per hero per day/week/all-time
("Ranked by SixStack community votes and views. Not game stats."), sharing and "My clips", auto-share (off, top 5,
Unlisted), account creation/sign-in/deletion, staff web console. Not built: follows, profiles pages, notifications,
Phase B (anything needing other players' identities or game stats).
