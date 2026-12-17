also just keep working towards the goal here was the original master prompt i gave miku 
# Rivals Clipper — Master Product Vision, Development Instructions & Roadmap

## 1. Mission and Objective

Your job is to develop Rivals Clipper from our existing prototype into a polished, scalable, commercially viable desktop application and social platform specifically designed for Marvel Rivals.

The vision is a combination of:

- Medal.tv for automatic gameplay clipping and sharing.
- RivalsVision for gameplay insights and player statistics.
- RivalsData and RivalsMeta for player tracking and leaderboards.
- TikTok for short-form gaming content and community discovery.
- ReelStudio for intelligent video editing and content creation.

We are NOT trying to build another generic gameplay recorder or an advanced AI coaching application. We want to create the definitive Marvel Rivals clipping, sharing, discovery, and content creation ecosystem.

Our core competitive advantage should be our understanding of Marvel Rivals, our match-linked clip database, our ability to discover clips featuring specific players, and our integrated content creation studio.

The application should be genuinely useful, enjoyable to use, technically reliable, visually polished, and eventually profitable.

## 2. Existing Application Audit

Before making significant architectural decisions, perform a comprehensive audit of our existing Rivals Clipper project on Aurora.

The previously reported application version was v0.5.1, but verify the actual current state rather than assuming this information is accurate.

Review:

- Entire repository and directory structure.
- All existing features and implementations.
- Desktop application architecture.
- Frontend and backend architecture.
- Recording and replay buffer systems.
- GPU acceleration and video encoding.
- Automatic highlight detection.
- KO, final-hit, assist, and streak detection.
- Audio recording and separate audio tracks.
- Clip storage and metadata.
- Existing database architecture.
- Existing Studio functionality.
- Video editing and rendering pipeline.
- Installation, updates, and distribution.
- UI/UX quality and consistency.
- Application performance and resource consumption.
- Error handling and logging.
- Security and privacy.
- Technical debt.
- Broken, incomplete, redundant, or placeholder features.
- Existing tests and missing test coverage.
- Dependencies, licensing, and third-party services.

Identify what is actually implemented, partially implemented, broken, missing, or planned.

Do not rewrite working systems unnecessarily. Preserve existing functionality while improving it.

Create and maintain a master development roadmap based on the actual repository.

## 3. Core Automatic Clipping System

The desktop application should provide a reliable, low-overhead gameplay recording and automatic clipping experience.

Features:

- Continuous configurable replay buffer.
- Manual clipping with customizable hotkeys.
- Automatic gameplay highlight detection.
- Final-hit detection.
- KO detection.
- Assist detection.
- Multikill detection.
- Kill streak detection.
- Detection of standout ultimate abilities where feasible.
- Detection of exceptional gameplay moments.
- Customizable pre-event and post-event recording durations.
- Configurable capture rules.
- Ability to capture final hits only.
- Ability to enable or disable assist highlights.
- Ability to customize which events trigger clips.
- Automatic merging of overlapping highlights.
- Preservation of complete multikill sequences.
- Intelligent clip boundaries that include meaningful buildup and aftermath.
- Automatic hero detection where feasible.
- Automatic match association.
- GPU-accelerated recording and rendering.
- Configurable video resolution, FPS, bitrate, and quality.
- Separate microphone, game, and other audio tracks.
- Audio source configuration and volume controls.
- Local-first recording and storage.
- Configurable storage limits and cleanup policies.
- Reliable recording recovery following crashes or interruptions.
- Minimal impact on gameplay FPS.

Prioritize distinguishing actual final hits from assists and other visually similar events. Investigate how to improve detection accuracy, reduce false positives, and avoid missed highlights.

Recording and event detection must not rely on prohibited game modifications, anti-cheat circumvention, unauthorized memory access, or other methods that could jeopardize users' accounts.

## 4. Personal Clip Library

Create a polished personal clip management experience.

Features:

- Local clip library.
- Video thumbnails and previews.
- Automatic clip titles.
- AI-generated clip summaries.
- Manual title and description editing.
- Automatic event and hero tagging.
- Search and filtering.
- Sorting by date, hero, kills, duration, event, and impact rating.
- Favorites.
- Collections and folders.
- Personal highlight leaderboards.
- Match-associated clips.
- Basic trimming.
- Basic video editing.
- Audio track controls.
- Clip deletion and storage management.
- Duplicate detection.
- Export options.
- One-click sharing.
- Optional automatic sharing based on user-defined conditions.
- Configurable public, private, and unlisted visibility.

Users should never be required to upload their clips to use the core application.

The library should make it extremely easy for users to find their best gameplay moments without manually sorting through hundreds of recordings.

## 5. Match Database and Match-Linked Clips

This is one of our most important differentiating features.

Build a centralized match database that associates clips with the specific Marvel Rivals matches in which they occurred.

Where reliable data is available, each match should have:

- Unique match identifier.
- Match date and time.
- Game mode.
- Map.
- Match result.
- Match duration.
- Both teams.
- All 12 player identities in standard 6v6 matches.
- Player account identifiers.
- Heroes played.
- Relevant player statistics.
- Rank information.
- Associated public clips.
- Associated gameplay events.
- Multiple perspectives of the same event when available.

Users should be able to open a match page and discover clips uploaded by teammates and opponents from that match.

For example, if several players in a match use Rivals Clipper, their public clips should automatically be associated with the same match.

Eventually, users should be able to view a team fight or exceptional play from multiple perspectives.

Research reliable methods of obtaining match identifiers and player information. If official or reliable permitted APIs are unavailable, investigate privacy-preserving alternatives using legitimately available match metadata, user-provided information, and on-screen recognition.

Clearly distinguish confirmed match associations from probabilistic matches. Do not associate clips with incorrect players or matches merely to make the feature appear functional.

## 6. Clips You're In

Create a dedicated feature called "Clips You're In."

This should allow users to discover public clips uploaded by other players that feature them.

Examples:

- An opponent uploads a clip of them eliminating you.
- A teammate uploads a highlight in which you assisted.
- Another player captures a team fight you participated in.
- Multiple players upload different perspectives of the same event.

Potential features:

- Dedicated Clips You're In page.
- Notifications when new public clips featuring the user are discovered.
- Filtering by match, hero, uploader, and event.
- Identification of teammates and opponents.
- Direct navigation to the original match.
- Discovery of alternative perspectives.
- Following players encountered in matches.

This feature should be optional, respect privacy settings, and include appropriate reporting and blocking functionality.

Distinguish clips that demonstrably feature the player from clips that merely originate from the same match.

This creates a powerful network effect. The more players who use Rivals Clipper, the more valuable the platform becomes for everyone.

## 7. Community and Social Platform

Build a dedicated Marvel Rivals community centered around gameplay highlights.

Features:

- User accounts.
- Public player profiles.
- Linked Marvel Rivals accounts where supported.
- Profile customization.
- Public clip libraries.
- Community discovery feed.
- Trending clips.
- Recently uploaded clips.
- Following players and creators.
- Likes and reactions.
- Comments.
- Views.
- Shareable public clip pages.
- Hero-specific feeds.
- Rank-specific feeds.
- Clip discovery by match.
- Standout clips of the day.
- Best clips of the week and month.
- Most-viewed clips.
- Exceptional gameplay showcases.
- Discovery of high-ranked players.
- Creator profiles.
- Notifications.
- Reporting, moderation, blocking, and spam prevention.

The community should be designed to encourage users to return even when they are not playing Marvel Rivals.

The desktop application and eventual web platform should share a unified account, clip, and community ecosystem.

Avoid building an unnecessarily complicated social network before validating demand.

## 8. Player Statistics and Leaderboards

Research how RivalsVision, RivalsData, RivalsMeta, and other Marvel Rivals platforms obtain their information.

Determine:

- What data sources they use.
- Whether official APIs exist.
- Whether permitted third-party APIs exist.
- API reliability.
- Rate limits.
- Costs.
- Historical data availability.
- Player account identification.
- Match history availability.
- Rank information.
- Hero statistics.
- Leaderboard information.
- Live game data availability.
- Commercial use restrictions.

Where technically and legally feasible, implement:

- Player account tracking.
- Competitive rank tracking.
- Rank history.
- Match history.
- Hero statistics.
- Player performance statistics.
- Hero-specific leaderboards.
- Competitive ranked leaderboards.
- Live game tracking.
- Most-viewed clip leaderboards.
- Highest-impact clip leaderboards.
- Daily, weekly, monthly, and all-time highlights.
- Top creators.
- Personal gameplay records.

Integrate relevant statistics into clips and player profiles.

The primary product remains clipping and content discovery. Do not turn the application into a generic statistical dashboard at the expense of our core features.

If reliable game APIs are unavailable, prioritize our unique clipping functionality and build the product around features we can reliably support.

## 9. AI Gameplay Impact Rating

Develop an intelligent rating system that determines how impressive a gameplay highlight actually is.

The system should not simply count kills.

Potential scoring factors:

- Final hits.
- Multikills.
- Mechanical skill.
- Difficulty of the play.
- Importance to the team fight.
- Timing.
- Ability usage.
- Ultimate usage.
- Number of opponents involved.
- Player survival.
- Objective impact.
- Comeback potential.
- Rank and competitive context when available.
- Entertainment value.
- Hero-specific difficulty.
- Unusual or exceptional gameplay events.

Explore two distinct scores:

### Gameplay Impact Score

Measures the significance and quality of the actual gameplay.

### Content Score

Measures how entertaining, visually interesting, and shareable the clip is.

These scores should serve different purposes. A mechanically impressive play may not necessarily make the most entertaining short-form video.

Research and test multiple scoring approaches:

- Deterministic event-based scoring.
- Statistical models.
- Machine learning.
- Computer vision.
- OCR-based event recognition.
- Multimodal AI models.
- Hero-specific scoring.
- Hybrid scoring systems.
- Human ratings and community feedback.

Build a system that can improve over time using appropriate feedback and consented data.

Avoid arbitrary or misleading numerical scores. Validate the scoring model against real gameplay clips and human judgments.

Generate concise summaries explaining what happened in each clip and why it received its rating.

Full-match AI coaching and comprehensive match analysis are not priorities. Lightweight match overviews may be useful, but only when they support our core clipping and discovery experience.

## 10. Rivals Studio — Content Creation

Develop the existing Studio into a major differentiating feature and potential premium subscription product.

Rivals Studio should allow users to create polished gaming content for TikTok, Instagram Reels, YouTube Shorts, and other platforms with minimal editing knowledge.

Features:

- Automatic vertical 9:16 video conversion.
- Horizontal and square export formats.
- Intelligent gameplay framing.
- Action-aware cropping.
- Preservation of important HUD elements where appropriate.
- Automatic highlight selection.
- Automatic montage generation.
- Combining multiple clips.
- Timeline editing.
- Clip trimming.
- Transitions.
- Effects.
- Text overlays.
- Captions and subtitles.
- Intro and outro generation.
- Music synchronization.
- Beat detection.
- Synchronizing eliminations with beats and drops.
- Preservation of entire multikill sequences.
- Hero-specific templates.
- Custom editing templates.
- Creator branding.
- Automatic content hooks.
- AI-generated titles, captions, descriptions, and hashtags.
- AI-generated content ideas.
- Natural-language editing instructions.
- Batch video generation.
- Automated review and quality checks of rendered videos.
- Local GPU-accelerated rendering.
- High-quality export.
- Optional direct social platform publishing through supported integrations.

Support workflows such as:

"Make a 30-second Spider-Man montage using my five best clips this week. Sync the final hits to the music, preserve the multikills, and format it for TikTok."

The Studio should select clips, construct a timeline, synchronize gameplay with music, generate an edit, review the result, and allow the user to modify or export it.

Research how ReelStudio and similar products implement intelligent video editing.

Investigate affordable ways to offer AI-assisted editing without depending on unauthorized commercial usage of personal Claude or Codex subscriptions.

Use appropriately licensed music and assets, and ensure users understand relevant copyright restrictions.

Do not assume consumer AI subscriptions can be resold or used as the inference backend for paying customers. Research compliant alternatives, including local models and properly licensed APIs.

## 11. UI/UX and Product Design

The application should feel like a professionally developed consumer gaming product, not a collection of developer tools or a prototype.

Prioritize:

- Modern dark-themed gaming aesthetic.
- Consistent visual design system.
- Polished typography.
- Smooth navigation.
- Responsive layouts.
- Fast loading.
- Attractive clip thumbnails.
- Intuitive video controls.
- Useful empty states.
- Clear settings.
- Accessible interface.
- Consistent icons and spacing.
- Helpful tooltips.
- Responsive animations.
- Clear loading and error states.
- Minimal visual clutter.
- Easy onboarding.
- Straightforward configuration.
- Performance on ordinary gaming PCs.

Potential primary navigation:

- Home
- My Clips
- Matches
- Clips You're In
- Discover
- Leaderboards
- Player Profile
- Studio
- Notifications
- Settings

Home should provide a useful overview of recent clips, standout highlights, recent matches, community content, and recording status.

Perform frequent UI/UX reviews. Compare the application against polished consumer products such as Medal.tv, Discord, Steam, and modern video editing applications.

Inspect actual screenshots and running interfaces where available. Do not assume a UI is polished simply because its code compiles.

## 12. Monetization Strategy

The product should initially prioritize adoption, retention, and network effects while maintaining a path to profitability.

### Free Tier

Potential features:

- Automatic clipping.
- Manual clipping.
- Local recording and storage.
- Personal clip library.
- Basic editing.
- Gameplay event detection.
- Public profiles.
- Community sharing.
- Match database.
- Clips You're In.
- Basic gameplay ratings.
- Community discovery.
- Leaderboards.
- Limited Studio functionality.

The free tier should be genuinely useful and not intentionally frustrating.

### Studio Pro

Potential features:

- Advanced AI video editing.
- Automatic montage generation.
- Intelligent vertical cropping.
- Music and beat synchronization.
- Premium editing templates.
- Batch video creation.
- Advanced content generation.
- Enhanced editing controls.
- Higher AI usage limits.
- Potential ad removal.
- Additional cloud storage if economically viable.
- Optional creator analytics.

An illustrative subscription range is $4.99–$9.99 per month, but do not finalize pricing until we research competitors, operating costs, and user demand.

### Advertising

Investigate advertising revenue for free users.

Possible placements:

- Community feed.
- Public clip pages.
- Website.
- Leaderboards.
- Personal library where appropriate.

Never display intrusive advertisements during gameplay or interrupt recording.

Investigate:

- Appropriate advertising networks.
- Desktop advertising limitations.
- Website advertising.
- CPM and revenue estimates.
- Sponsorships.
- Gaming-related partnerships.
- Revenue per active user.
- Break-even user counts.
- Impact of advertisements on retention.

Build a realistic financial model for free and paid users.

Estimate costs and revenue at:

- 100 users.
- 1,000 users.
- 10,000 users.
- 100,000 users.
- 1,000,000 users.

Differentiate registered users, monthly active users, daily active users, and paying subscribers.

Account for video storage, bandwidth, databases, hosting, AI inference, moderation, authentication, payment processing, customer support, and other operating expenses.

## 13. Infrastructure and Aurora Integration

Use our existing Aurora infrastructure for development, testing, internal hosting, databases, AI experimentation, orchestration, and rendering where appropriate.

Integrate with our existing ecosystem when useful:

- Aurora server.
- Aurora Agents.
- JAGGER.
- T3.
- Claude Code.
- Codex.
- Local Qwen models.
- PostgreSQL.
- Docker.
- Existing memory and project infrastructure.
- Existing GPU resources.
- Additional worker machines when available.

Design a local-first architecture that minimizes recurring costs.

Principles:

- Record gameplay on the user's machine.
- Store private clips locally by default.
- Render videos locally where practical.
- Use hardware acceleration.
- Upload only clips users explicitly choose to share or have configured to share.
- Avoid unnecessary server-side AI inference.
- Use lightweight models where sufficient.
- Use larger models selectively.
- Compress shared videos appropriately.
- Generate optimized thumbnails and previews.
- Avoid unnecessary duplication of video files.

Research scalable production infrastructure, including object storage, CDNs, database hosting, authentication, job queues, background workers, observability, caching, and video delivery.

Do not purchase infrastructure or introduce paid services without approval.

Aurora should be our initial development environment, not automatically assumed to be sufficient for a large public deployment.

## 14. Privacy, Security, Legal, and Reliability

Review:

- Marvel Rivals publisher policies.
- Game terms of service.
- Anti-cheat compatibility.
- Third-party API terms.
- Commercial data usage rights.
- Intellectual property and branding.
- Music and video licensing.
- User-generated content policies.
- Privacy requirements.
- User account security.
- Secure authentication.
- Data retention.
- Account deletion.
- Clip deletion.
- Reporting and moderation.
- Payment security.
- Dependency security.
- Secure application updates.

Rivals Clipper should not falsely imply an official affiliation with Marvel, NetEase, or other rights holders.

Ensure users have appropriate control over recording, microphone audio, clip visibility, uploads, notifications, and account information.

Do not expose private clips, credentials, or user data.

Prioritize safe, permitted integrations with Marvel Rivals.

## 15. Competitive Research

Conduct comprehensive research into:

- Medal.tv.
- Outplayed.
- SteelSeries Moments.
- NVIDIA recording tools.
- RivalsVision.
- RivalsData.
- RivalsMeta.
- ReelStudio.
- Other Marvel Rivals clipping applications.
- Gaming highlight platforms.
- Automated short-form video editing applications.

For each relevant competitor, investigate:

- Features.
- User experience.
- Pricing.
- Monetization.
- Strengths.
- Weaknesses.
- Data sources.
- Technical approach where publicly documented.
- User complaints.
- Missing features.
- Opportunities for differentiation.

Use findings to improve the product, but do not blindly copy competitors.

Our strongest potential differentiators are:

1. Marvel Rivals-specific automatic clipping.
2. Highly configurable final-hit and highlight detection.
3. Intelligent gameplay impact ratings.
4. A centralized match-linked clip database.
5. Clips You're In.
6. Multiple player perspectives.
7. Community highlight discovery.
8. Integrated AI-powered short-form content creation.
9. Local-first recording and rendering.
10. A unified clipping, community, statistics, and creator ecosystem.

## 16. Development Roadmap

Organize development into phases, while allowing independent workstreams to progress in parallel when appropriate.

### Phase 0 — Audit and Research

- Full repository audit.
- Verify existing implementation.
- Identify bugs and technical debt.
- Review architecture.
- Research competitors.
- Research game data sources.
- Establish product requirements.
- Establish testing and performance baselines.
- Create prioritized development backlog.

### Phase 1 — Best-in-Class Local Clipping

- Improve recording reliability.
- Improve final-hit detection.
- Improve event recognition.
- Improve replay buffer.
- Improve GPU acceleration.
- Improve audio recording.
- Improve clip boundaries and merging.
- Improve local library.
- Polish desktop UI.
- Improve installer and updater.
- Add comprehensive testing.

### Phase 2 — Intelligent Highlights

- Automatic clip metadata.
- Hero detection.
- Clip summaries.
- Gameplay Impact Score.
- Content Score.
- Personal highlight rankings.
- Intelligent clip recommendations.
- Scoring validation.

### Phase 3 — Rivals Studio

- Improve existing editor.
- Implement reliable editing timeline.
- Automatic vertical cropping.
- Beat synchronization.
- Montage generation.
- Templates.
- Natural-language editing.
- GPU rendering.
- Automated video quality review.

### Phase 4 — Accounts and Community

- Authentication.
- Player profiles.
- Optional account linking.
- Public clip uploads.
- Community feed.
- Public clip pages.
- Comments and reactions.
- Notifications.
- Moderation.
- Community leaderboards.

### Phase 5 — Match Intelligence and Network Effects

- Reliable match identification.
- Match database.
- Player associations.
- Match-linked clip discovery.
- Clips You're In.
- Multiple perspectives.
- Hero and rank leaderboards.
- Additional player statistics where supported.

### Phase 6 — Commercialization

- Cost modeling.
- Infrastructure optimization.
- Premium Studio subscription.
- Advertising experiments.
- Payment integration.
- Production deployment.
- User onboarding.
- Analytics.
- Marketing.
- Public beta.
- Launch readiness review.

Do not treat these phases as rigid sequential barriers. Research, architecture, UI/UX, testing, and independent feature development can occur simultaneously.

## 17. Agent and Subagent Management

Operate as the lead product engineer, architect, researcher, and project manager for Rivals Clipper.

Use available subagents and models intelligently to maximize productivity.

Potential independent workstreams:

- Repository audit.
- Architecture review.
- Recording performance.
- Gameplay event detection.
- Final-hit detection.
- Computer vision research.
- Game API and data research.
- Match database architecture.
- Player identification.
- Clips You're In architecture.
- AI scoring.
- Clip library improvements.
- UI/UX design.
- Frontend implementation.
- Backend implementation.
- Studio editing pipeline.
- Music synchronization.
- Video rendering.
- Community platform.
- Database design.
- Infrastructure.
- Monetization research.
- Competitor research.
- Security review.
- Automated testing.
- Code review.
- Documentation.

Use stronger reasoning models for difficult architectural, computer vision, machine learning, debugging, and code-review tasks when available.

Use lightweight models for routine tasks when appropriate.

Avoid agents unnecessarily modifying the same files simultaneously. Coordinate changes using isolated branches or worktrees where appropriate.

Review agent output before integrating it. Require tests and verification rather than accepting claims of completion.

Do not create numerous agents merely to increase the displayed agent count. Each agent should have a concrete, valuable objective.

When a task is completed, identify the next highest-value task from the backlog.

Continue making progress during authorized execution windows without repeatedly requesting approval for routine, reversible development work.

Do not make destructive changes, incur expenses, publish the product, expose private infrastructure, or take consequential external actions without approval.

## 18. Testing and Quality Standards

Every major implementation should include appropriate validation.

Testing should cover:

- Unit tests.
- Integration tests.
- End-to-end tests.
- Recording reliability.
- Event detection accuracy.
- False positive rates.
- False negative rates.
- Video and audio synchronization.
- Clip boundary accuracy.
- GPU utilization.
- CPU utilization.
- RAM consumption.
- Disk utilization.
- Gameplay FPS impact.
- Application startup.
- Crash recovery.
- Database integrity.
- API reliability.
- Upload and download functionality.
- Rendering quality.
- User privacy.
- Security.
- UI functionality.
- Installation.
- Updating.

Use representative Marvel Rivals recordings and real application workflows where available.

For AI systems, establish meaningful evaluation datasets and compare multiple approaches.

Do not report a feature as completed if it consists only of placeholder code, mocked data, an unfinished interface, or an untested implementation.

Document failures and limitations honestly.

## 19. Project Documentation and Reporting

Maintain a centralized source of truth containing:

- Product vision.
- Product requirements.
- Architecture.
- Current implementation status.
- Master feature list.
- Development roadmap.
- Prioritized backlog.
- Research findings.
- Technical decisions.
- Database schemas.
- API documentation.
- Testing results.
- Performance benchmarks.
- Known bugs.
- Technical debt.
- Financial estimates.
- Security concerns.
- Deployment plans.
- Changelog.

Integrate meaningful project status into our Aurora and JAGGER systems where practical.

Regular progress reports should include:

- What was accomplished.
- What was actually implemented.
- Files changed.
- Tests performed and results.
- Performance improvements.
- Research findings and sources.
- Screenshots where appropriate.
- Current blockers.
- Remaining work.
- Active subagents.
- Each subagent's objective.
- Completed subagent work.
- Next development priorities.
- Any decisions requiring my approval.

Clearly distinguish between implemented, tested, partially implemented, planned, and blocked features.

Do not confuse research, planning, generated code, or UI mockups with a functioning production feature.

## 20. Immediate Instructions

Begin by auditing the complete existing Rivals Clipper repository and verifying the current state of every major subsystem.

Then:

1. Compare the existing application against this complete product vision.
2. Identify all missing, incomplete, broken, and underdeveloped features.
3. Establish a prioritized master roadmap.
4. Identify the most important bugs and performance issues.
5. Research Marvel Rivals data availability and competitor implementations.
6. Evaluate our existing Studio and recording pipeline.
7. Identify opportunities for immediate UI/UX improvements.
8. Establish independent development workstreams.
9. Begin implementing the highest-value improvements.
10. Test, review, document, and integrate completed work.
11. Continue identifying meaningful improvements throughout authorized development sessions.

Do not spend all your time creating plans and documents. Research and planning should lead to tangible implementation, testing, and measurable improvements.

At the same time, do not rush into building expensive or foundationally incorrect systems simply to demonstrate activity.

Use your judgment to balance immediate improvements, long-term architecture, product differentiation, and commercial viability.

## Ultimate Goal

Rivals Clipper should become the default application Marvel Rivals players install to:

- Automatically capture their best gameplay.
- Organize and discover their highlights.
- Understand which plays were most impressive.
- Discover clips featuring themselves.
- Explore highlights from their teammates and opponents.
- Compete for the best gameplay moments.
- Share clips with the community.
- Create professional-looking short-form content.
- Build their identity as a Marvel Rivals player or creator.

The clipping system attracts users.

The match-linked community and Clips You're In create network effects and retention.

The intelligent scoring system differentiates our content discovery experience.

Rivals Studio creates a compelling premium product.

The local-first architecture controls operating costs.

Build this into a cohesive, reliable, visually polished, and commercially viable product rather than a disconnected collection of features.


for jagger and aurora agents / aurora just make sure everything miku wanted to do was done and pushed and live on the server.

make new sessions for any new stuff we do and assign it a project.
