# ECON-01 — competitor and unit economics, December 2026

Prepared 2026-12-17 for backlog item ECON-01
([master status](master-status.md), brief §12–13). **Options and estimates, not a
pricing decision.** No vendor account was created and nothing was purchased. All
prices are USD, list prices on the dates stated, and will drift.

## How to read the evidence

- **P** = fetched from the vendor's own page on 2026-12-17.
- **S** = secondary review/aggregator seen in a search result only; the vendor page
  did not show it (JS-rendered, 403/404, or price not listed). Treat as a lead to
  re-check, never as a quote.
- **A** = SixStack assumption with no public source. Every A input is a named
  parameter in [`scripts/econ-model.py`](../../scripts/econ-model.py).
- Nothing here is measured SixStack usage. There are no real users, no upload
  service and no ad network quote yet; the model shows where the money goes, not
  what it will be.

## 1. Competitor table

| Product | What it does (Marvel Rivals relevance) | Free tier | Paid tier / price | Storage limits | Ads | Source |
| --- | --- | --- | --- | --- | --- | --- |
| **Medal** | Capture + auto-clip, cloud share, editor, mobile/web; Marvel Rivals auto-clip listed (S) | "Download, clip, edit, upload, share" (P); 1080p upload cap (P); 20 min clips, 1080p60, watermark + outro (S) | Premium ≈ **$9.99/mo or $7.99/mo annual** (S; vendor page showed only a 14-day trial, no price). Removes ads and watermark, 4K/144 upload, unlimited cloud, links never expire, subtitles | Premium "unlimited cloud storage" (P); free cloud limit not stated (P) | **Yes on free**: "Ads help keep Medal free… remove them with Premium" (P) | [medal.tv/premium](https://medal.tv/premium) (P); price/limits [dor.gg review](https://clip.dor.gg/en/blog/medal-free-vs-premium), [hamirev](https://hamirev.com/medal-tv-pricing-and-review/) (S) |
| **Outplayed (Overwolf)** | Local recorder + event-based auto highlights; **Marvel Rivals listed with Auto Highlights** (P). Windows, needs Overwolf client (S) | Free "Core"; includes ads (P) | Premium removes ads (P); price not on page (P). S sources conflict: $8.99/mo vs $2.99/mo vs unpublished | Free shared-clip hosting "no expiration" (P) — conflicts with an S claim of 3-month free hosting | **Yes on free** (P) | [outplayed.tv/download](https://outplayed.tv/download) (P) |
| **Allstar** | Cloud auto-clip/highlight service, FACEIT/CS2/LoL/Fortnite/Dota focus; **no evidence of Marvel Rivals** (S) | Reported ~5 clips/mo, 720p30, watermark (S) | Tiers seen: $4.79 Pro, $9.59 Platinum (staging page, S); iOS IAP $0.99–$12 monthly (S); older $3.19/$7.99/$19.99 (2023, S) | Reported 10 stored clips on free (S) | Not established | [allstar.gg](https://allstar.gg/) (homepage tagline only); [staging2.allstar.gg/pro](https://staging2.allstar.gg/pro) (S) |
| **SteelSeries Moments** (GG app) | Free, Windows, no SteelSeries hardware needed; Marvel Rivals auto-clip for **Overtime and Multi-KO (3+ eliminations)** only (S, from a SteelSeries support/blog result; support page returned 403) | Free (S) | None seen | Local clips, user-chosen folder; max 5-min clip (S); no cloud found | No evidence | [SteelSeries Marvel Rivals clipping article](https://support.steelseries.com/hc/en-us/articles/33748999805453-Auto-Clipping-for-Marvel-Rivals) (403 to fetcher; search snippet only) |
| **NVIDIA App (Instant Replay + Highlights)** | Driver-level DVR; Highlights auto-saves "clutch kills / match-winning plays" (P). Marvel Rivals support not stated on page (P) | Free with a GeForce GPU (P: price not listed; S: free) | None | Local only; Instant Replay "last 30 seconds" on that page (P; configurable length per S) | None | [nvidia.com ShadowPlay page](https://www.nvidia.com/en-us/geforce/geforce-experience/shadowplay/) (P) |
| **AMD Adrenalin (Instant Replay)** | Radeon-only DVR, up to ~20 min buffer (S). AMD page timed out | Free, bundled with driver (S) | None | Local only | None | Not verified from a vendor page (fetch timed out) |
| **OBS Studio / Steam recording** | General recorders, no Marvel Rivals auto-highlights | Free | None | Local | None | Not fetched; mentioned only in a Steam forum answer (S) |

**What this means for pricing (still hypotheses):**

1. The market anchor for a cloud-clip subscription is roughly **$8–$10/month** (Medal, S). Brief range $4.99–$9.99 is in line; a lower price needs to be justified by features, not hosting.
2. **Ads on the free tier are normal** for Medal and Outplayed (both P). GPU-vendor recorders and SteelSeries are ad-free but carry no community or editing value.
3. Unlimited cloud on the paid tier is the competitor norm, which means storage is a cost the paid tier has to absorb; see section 2 for how small that is per user.
4. Marvel Rivals auto-clipping exists in three forms already (Medal S, Outplayed P, SteelSeries Moments S, limited to two events). Final-hit/streak quality is the differentiator, which is DETECT-01's job, not this document's.
5. Re-check Medal, Outplayed Premium and Allstar prices from the logged-in apps/checkout before any public comparison; three of the five key numbers above are S.

## 2. Unit cost model

### 2.1 Price inputs (dated)

| Input | Value | Model default | Source (2026-12-17) |
| --- | --- | --- | --- |
| Object storage, Cloudflare R2 Standard | $0.0185/GB-mo; egress free via R2 direct; 10 GB free; existing PAYG accounts keep $0.015 until 2027-03-15 | $0.0185 | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) (P) |
| Object storage, Backblaze B2 | from $6.95/TB-mo; free egress up to 3× stored; $0.01/GB over | not used | [B2 pricing](https://www.backblaze.com/cloud-storage/pricing) (P) |
| CDN egress, Bunny Standard Network | $0.01/GB EU/NA, $0.03 Asia/Oceania, $0.045 S. America, $0.06 MEA; $1/mo minimum | $0.01 (conservative; R2 direct would be $0) | [Bunny CDN](https://bunny.net/pricing/cdn/) (P) |
| Managed video, Cloudflare Stream | $5/mo per 1,000 min stored, $1 per 1,000 min delivered, encoding free | comparison only (§2.3) | [Stream pricing](https://developers.cloudflare.com/stream/pricing/) (P) |
| Transcode, AWS Elemental MediaConvert | Basic tier US East (Ohio) $0.0075/normalised min; HD AVC 2× ⇒ ≈ $0.015/output min (page tables did not render; from its worked example) | $0.015 | [MediaConvert pricing](https://aws.amazon.com/mediaconvert/pricing/) (P, derived) |
| Image moderation, AWS Rekognition | ≈ $0.0010/image, $0.10/min stored video (from worked examples) | 6 frames/clip × $0.0010 | [Rekognition pricing](https://aws.amazon.com/rekognition/pricing/) (P, derived) |
| LLM tagging/editing, Anthropic API | Haiku 5.5 $0.10 in / $0.50 out per MTok; Sonnet 5.5 $2 / $10; Batch −50%; newer tokenizer ≈ +30% tokens | Tagging: Haiku, 12,000 in + 300 out ⇒ ≈ $0.0014/clip. Edit plan: Sonnet, 20,000 in + 2,000 out ⇒ $0.06/edit | [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing) (P) |
| Payments, Stripe | 2.9% + $0.30 domestic card; Billing +0.7% of subscription volume; international surcharge not on page | exactly these | [Stripe pricing](https://stripe.com/pricing) (P) |
| AWS S3 / egress | $0.09/GB cited for Ireland transfer-out; first 100 GB/mo free; us-east-1 storage table did not load | not used | [S3 pricing](https://aws.amazon.com/s3/pricing/) (P, partial) |

Not found from a primary page this session, therefore pure assumptions: ad eCPM, human moderator
cost per review, support cost per ticket, hosting floor for database/auth/queue, views per clip, retention.
The OpenAI/other-vendor inference rows in [research-2026-12-17.md](research-2026-12-17.md) are rights
checkpoints, not prices.

### 2.2 Per-unit costs (default assumptions)

One shared clip = 30 s, 1080p, 6 Mbps ⇒ **22.5 MB** + 1 MB thumbnail/preview.

| Unit | Computation | Cost |
| --- | --- | --- |
| Local clip (current product) | on the user's disk, SixStack pays nothing per clip | **$0** |
| Storage per shared clip per month | 23.5 MB × $0.0185/GB | $0.00042 (≈ 0.04 ¢) |
| Storage for 12 months (Pro retention) | × 12 | ≈ $0.005 |
| Egress per view | 22.5 MB × 0.8 watched × $0.01/GB | $0.00018; 12 views ≈ $0.002 |
| Transcode per clip | 0.5 min × $0.015 | $0.0075 |
| Automated moderation per clip | 6 × $0.0010 | $0.006 |
| Human review (1% of uploads × $0.25, **A**) | | $0.0025 |
| Server-side AI tag (Haiku 5.5) | 12k in + 300 out | $0.0014 |
| **All-in per uploaded clip (3-month life, 12 views)** | | **≈ $0.02** |
| One AI edit plan (Sonnet 5.5) | 20k in + 2k out | **$0.06** |
| Payment on a $6.99 monthly sub | 2.9% + $0.30 + 0.7% | ≈ $0.55 (7.9%) |
| Support (**A**) | $2.50 × 0.01 tickets/MAU (local) or 0.02 (cloud) | $0.025 / $0.05 per MAU-month |

Read-across: **a stored/served clip is about two cents; one AI edit is three times that;
a single support ticket costs more than a hundred clips.** Hosting video is not the
risk at these assumptions; unmetered LLM calls, moderation labour/legal exposure,
support, and abuse (hotlinking, spam uploads) are. Pessimistic views per clip (25) are
in the low case below.

### 2.3 Managed-video comparison (self-assembled vs Stream)

For 30 s clips (0.5 min), Cloudflare Stream costs about $0.0025 stored/month +
$0.0005 per delivered view. At the base 12 views and 3-month retention that is ≈ $0.0135 per clip,
versus ≈ $0.0075 transcode + $0.0013 storage + $0.002 egress ≈ $0.011 self-assembled. They are
effectively equal at this scale, so the choice should follow operational simplicity and
moderation hooks, not price. Both need an owner-approved account before any use.

## 3. Scenarios, 100 → 1M registered users

Funnel assumptions (all **A**): MAU/registered 60% → 25% as the base grows
(0.60, 0.50, 0.40, 0.30, 0.25); DAU = 30% of MAU; **paying = 3% of MAU** (1.5% low, 5% high).
The three cases differ in pay rate, share rate (low = 25% heavy sharers, high = 10%),
ad eCPM ($0.50 / $2 / $4) and views per clip (25 / 12 / 8) — "low" is bad for revenue and
heavy on cost, "high" the reverse. Price $6.99/mo or $59.99/yr (40% annual), a model
input, not a recommendation. Ads: free users only, website/library/community surfaces,
4 impressions per free MAU per month for local-first and 30 with a community feed, 35% ad-block, 70% fill.
Subscription revenue is net of nothing; payment fees are in costs. No founder/staff salary,
legal, tax, trust-and-safety headcount or app-signing costs are included.

**How the numbers were produced:** `python3 scripts/econ-model.py` (stdlib only, no network).
Override anything with `--set key=value` or `--assumptions file.json`; `--dump-assumptions`
lists all inputs; `--update-doc docs/product/economics-2026-12.md` regenerates the block
below and `--check` verifies it. Output as of this commit:

<!-- econ-model:begin -->
**Local-first (current) — low case**

| Registered | MAU | DAU | Paying | Sub revenue | Ads | Total cost | Net / month | Cost per MAU | Break-even paying % of MAU |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 60 | 18 | 1 | $5.57 | $0.05 | $16.15 | -$10.52 | $0.27 | 4.85% |
| 1,000 | 500 | 150 | 8 | $46.45 | $0.45 | $61.23 | -$14.33 | $0.12 | 2.05% |
| 10,000 | 4,000 | 1,200 | 60 | $372 | $3.59 | $420 | -$44.66 | $0.10 | 1.71% |
| 100,000 | 30,000 | 9,000 | 450 | $2,787 | $26.89 | $3,084 | -$270 | $0.10 | 1.67% |
| 1,000,000 | 250,000 | 75,000 | 3,750 | $23,226 | $224 | $25,627 | -$2,176 | $0.10 | 1.67% |

**Local + optional cloud/community — low case**

| Registered | MAU | DAU | Paying | Sub revenue | Ads | Total cost | Net / month | Cost per MAU | Break-even paying % of MAU |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 60 | 18 | 1 | $5.57 | $0.40 | $50.47 | -$44.49 | $0.84 | 16.13% |
| 1,000 | 500 | 150 | 8 | $46.45 | $3.36 | $127 | -$77.43 | $0.25 | 4.56% |
| 10,000 | 4,000 | 1,200 | 60 | $372 | $26.89 | $738 | -$339 | $0.18 | 3.17% |
| 100,000 | 30,000 | 9,000 | 450 | $2,787 | $202 | $5,275 | -$2,286 | $0.18 | 3.00% |
| 1,000,000 | 250,000 | 75,000 | 3,750 | $23,226 | $1,681 | $43,664 | -$18,757 | $0.17 | 2.98% |

**Cost breakdown per month, cloud architecture — low case**

| Registered | fixed infra | support | payment fees | pro ai edits | installer egress | storage | view egress | transcode | moderation | server tagging | stored GB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | $40.72 | $3.00 | $0.37 | $4.09 | $0.07 | $0.15 | $0.42 | $0.72 | $0.81 | $0.13 | 8 |
| 1,000 | $46.00 | $25.00 | $3.10 | $34.05 | $0.59 | $1.23 | $3.49 | $5.96 | $6.76 | $1.07 | 66 |
| 10,000 | $88.00 | $200 | $24.78 | $272 | $4.69 | $9.82 | $27.95 | $47.70 | $54.06 | $8.59 | 531 |
| 100,000 | $400 | $1,500 | $186 | $2,043 | $35.16 | $73.65 | $210 | $358 | $405 | $64.40 | 3,981 |
| 1,000,000 | $3,040 | $12,500 | $1,549 | $17,025 | $293 | $614 | $1,747 | $2,981 | $3,379 | $537 | 33,176 |

**Local-first (current) — base case**

| Registered | MAU | DAU | Paying | Sub revenue | Ads | Total cost | Net / month | Cost per MAU | Break-even paying % of MAU |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 60 | 18 | 2 | $11.15 | $0.21 | $17.01 | -$5.65 | $0.28 | 4.80% |
| 1,000 | 500 | 150 | 15 | $92.91 | $1.77 | $68.38 | $26.29 | $0.14 | 2.00% |
| 10,000 | 4,000 | 1,200 | 120 | $743 | $14.12 | $477 | $280 | $0.12 | 1.66% |
| 100,000 | 30,000 | 9,000 | 900 | $5,574 | $106 | $3,513 | $2,167 | $0.12 | 1.62% |
| 1,000,000 | 250,000 | 75,000 | 7,500 | $46,452 | $883 | $29,200 | $18,135 | $0.12 | 1.61% |

**Local + optional cloud/community — base case**

| Registered | MAU | DAU | Paying | Sub revenue | Ads | Total cost | Net / month | Cost per MAU | Break-even paying % of MAU |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 60 | 18 | 2 | $11.15 | $1.59 | $50.52 | -$37.79 | $0.84 | 15.48% |
| 1,000 | 500 | 150 | 15 | $92.91 | $13.24 | $128 | -$21.55 | $0.26 | 3.85% |
| 10,000 | 4,000 | 1,200 | 120 | $743 | $106 | $742 | $108 | $0.19 | 2.47% |
| 100,000 | 30,000 | 9,000 | 900 | $5,574 | $794 | $5,302 | $1,067 | $0.18 | 2.30% |
| 1,000,000 | 250,000 | 75,000 | 7,500 | $46,452 | $6,620 | $43,886 | $9,186 | $0.18 | 2.27% |

**Cost breakdown per month, cloud architecture — base case**

| Registered | fixed infra | support | payment fees | pro ai edits | installer egress | storage | view egress | transcode | moderation | server tagging | stored GB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | $40.72 | $3.00 | $0.74 | $4.57 | $0.07 | $0.14 | $0.14 | $0.49 | $0.56 | $0.09 | 7 |
| 1,000 | $46.00 | $25.00 | $6.19 | $38.10 | $0.59 | $1.13 | $1.16 | $4.12 | $4.67 | $0.74 | 61 |
| 10,000 | $88.00 | $200 | $49.56 | $305 | $4.69 | $9.03 | $9.26 | $32.94 | $37.33 | $5.93 | 488 |
| 100,000 | $400 | $1,500 | $372 | $2,286 | $35.16 | $67.75 | $69.48 | $247 | $280 | $44.47 | 3,662 |
| 1,000,000 | $3,040 | $12,500 | $3,097 | $19,050 | $293 | $565 | $579 | $2,059 | $2,333 | $371 | 30,517 |

**Local-first (current) — high case**

| Registered | MAU | DAU | Paying | Sub revenue | Ads | Total cost | Net / month | Cost per MAU | Break-even paying % of MAU |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 60 | 18 | 3 | $18.58 | $0.41 | $18.15 | $0.85 | $0.30 | 4.73% |
| 1,000 | 500 | 150 | 25 | $155 | $3.46 | $77.91 | $80.39 | $0.16 | 1.93% |
| 10,000 | 4,000 | 1,200 | 200 | $1,239 | $27.66 | $553 | $713 | $0.14 | 1.59% |
| 100,000 | 30,000 | 9,000 | 1,500 | $9,290 | $207 | $4,085 | $5,413 | $0.14 | 1.55% |
| 1,000,000 | 250,000 | 75,000 | 12,500 | $77,421 | $1,729 | $33,965 | $45,185 | $0.14 | 1.55% |

**Local + optional cloud/community — high case**

| Registered | MAU | DAU | Paying | Sub revenue | Ads | Total cost | Net / month | Cost per MAU | Break-even paying % of MAU |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 60 | 18 | 3 | $18.58 | $3.11 | $51.47 | -$29.78 | $0.86 | 14.89% |
| 1,000 | 500 | 150 | 25 | $155 | $25.93 | $136 | $45.19 | $0.27 | 3.20% |
| 10,000 | 4,000 | 1,200 | 200 | $1,239 | $207 | $805 | $641 | $0.20 | 1.80% |
| 100,000 | 30,000 | 9,000 | 1,500 | $9,290 | $1,556 | $5,775 | $5,071 | $0.19 | 1.63% |
| 1,000,000 | 250,000 | 75,000 | 12,500 | $77,421 | $12,968 | $47,835 | $42,553 | $0.19 | 1.61% |

**Cost breakdown per month, cloud architecture — high case**

| Registered | fixed infra | support | payment fees | pro ai edits | installer egress | storage | view egress | transcode | moderation | server tagging | stored GB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | $40.72 | $3.00 | $1.24 | $5.22 | $0.07 | $0.16 | $0.08 | $0.43 | $0.48 | $0.08 | 9 |
| 1,000 | $46.00 | $25.00 | $10.32 | $43.50 | $0.59 | $1.32 | $0.66 | $3.54 | $4.02 | $0.64 | 71 |
| 10,000 | $88.00 | $200 | $82.59 | $348 | $4.69 | $10.55 | $5.32 | $28.35 | $32.13 | $5.10 | 570 |
| 100,000 | $400 | $1,500 | $619 | $2,610 | $35.16 | $79.10 | $39.87 | $213 | $241 | $38.27 | 4,275 |
| 1,000,000 | $3,040 | $12,500 | $5,162 | $21,750 | $293 | $659 | $332 | $1,772 | $2,008 | $319 | 35,629 |
<!-- econ-model:end -->

### Reading the tables

- Local-first is the **cheapest architecture at every scale** (≈ $0.12/MAU/month; at 100k registered, AI edit calls are ≈ 65% of cost, support ≈ 21%, payment fees ≈ 11%) and breaks even at about **1.6–2% of MAU paying** (base). The 100-user row loses a few dollars a month only because of the fixed floor.
- Optional cloud/community roughly adds $0.05–0.07/MAU/month in base and raises break-even to **~2.3–2.5%**. Its direct video costs (storage, egress, transcode, moderation, tagging) are only ≈ 13% of its total at 100k registered; **AI edit calls, support and fixed infra dominate.**
- Free-user AI edits are the biggest controllable item: at 1 free edit per free MAU per month, Sonnet-class edit plans cost more than all video hosting. Cap them, use Haiku/local models, or make them a Pro feature.
- Ads at 4 impressions/month (local) are worth ≈ $0.004 per free MAU; even with a 30-impression community feed they are ≈ $0.03 per free MAU. **At these assumptions ads do not fund anything and are a retention risk; base subscriptions bring ≈ $0.19 per MAU against ≈ $0.004–0.03 from ads.** An actual network quote would replace the $2 eCPM guess.
- The low case (1.5% paying, heavy sharing, $0.50 eCPM, 25 views) loses money at every scale in **both** architectures: local-first is just under break-even (−$270/month at 100k; break-even 1.67% vs 1.5% assumed), cloud loses ≈ $2.3k/month at 100k and ≈ $18.8k at 1M. The high case nets ≈ $5.1k (cloud) to $5.4k (local) per month at 100k registered. Conversion rate, not infrastructure, decides the outcome; a 1–2% paying rate is the knife edge.

## 4. Free vs Pro options (options only)

Fixed constraints from the brief: local recording/storage/library stays free; uploads are
opt-in; no intrusive ads during gameplay or recording; do not purchase infrastructure
or finalize price without approval; the free tier should not be intentionally frustrating.

| | **A. Local-first, no cloud (lowest risk)** | **B. Free community, Pro editing and extras** | **C. Free local, paid cloud** |
| --- | --- | --- | --- |
| Free | Capture, auto-clip, library, titles/favorites, local matches, basic Studio, export, all local scoring | A + public profile, share limited clips (e.g. 10 live at 720p–1080p, 3-month retention), view/react/comment | Capture, library, Studio basics; **no hosted sharing** other than via a direct export/link to an external platform the user chooses (YouTube etc. via existing publish code) |
| Pro (suggest $4.99–$7.99/mo, annual discount) | Advanced AI editing/montage, batch, premium templates and music-sync, higher AI quota, creator analytics offline | B-free + larger AI quota, 1080p/60 uploads, longer retention (12 mo), ad-free community, templates, analytics | Cloud backup/sharing with a storage cap (e.g. 25 GB), AI quota, templates, ad-free |
| Server cost exposure | Lowest: updates, auth, payments, API AI | Middle: storage/egress/moderation scale with *free* sharers too | Highest per payer but only payers cost money |
| Ads | Only on website and non-gameplay surfaces; can be none | Community feed / clip pages; none in app capture or overlay | None needed; keep website/library clean |
| Main risk | Weak network effect, no "Clips You're In" | Free-tier abuse/moderation burden before revenue | Smaller reach; users share via competitors' hosting |
| Fits brief phases | Phases 1–3 | Phases 4–5 (needs COMMUNITY-01 gates) | Phase 4 with strict cost cap |

Common guardrails for any option: per-user monthly AI call and upload quotas enforced
server-side, hard retention/size caps on free uploads, all uploads opt-in and deletable,
no ad code in the capture process or any overlay, and an "ads off" setting for all
users who report capture-time impact. A recommended order of work, still subject to
owner approval: ship option A as the revenue baseline; run COMMUNITY-01 as a *consented small
pilot* using self-hosted Aurora storage (no paid vendor) before choosing B or C.

## 5. Decisions needed from the owner

1. Is the target price band $4.99–$7.99, or keep the full $4.99–$9.99 until a willingness-to-pay test exists?
2. Which option (A/B/C) to design toward first; recommendation: A now, decide B vs C after a small community pilot.
3. Approval to obtain an ad-network quote or sponsorship test (no sign-up has been made).
4. Whether free users get any server-side AI (cap it, or local/Haiku only, or none).
5. Approval to open throwaway vendor accounts for a measured pilot (R2/Stream, one moderation API); expenses remain gated.

## 6. Limits and next measurements

- Replace A inputs with measured ones from the owner pilot: clips per active user/week, share rate, views per clip, file sizes, support tickets, AI calls per project.
- Re-fetch Medal, Outplayed Premium, Allstar and AMD from vendor pages or logged-in apps; those rows are S/unverified.
- Add legal/compliance (privacy, DMCA/notice handling, minors, tax/VAT) and moderation staffing, which are not costed here and may exceed all infrastructure costs.
- Pricing pages change; the model's defaults are dated 2026-12-17 and should be re-read before any commitment.
