Newer versions: [GitHub releases](https://github.com/Crash-Testers-Anonymous/Croft/releases).

### Version 0.13.1

- Merge pull request #85 from Crash-Testers-Anonymous/fix/STREAM-118-behaviour
- test: poll entries are picked up while it runs
- fix: make unused settings work and fix platform bugs
- Merge pull request #84 from Crash-Testers-Anonymous/feat/STREAM-121-docs-site
- Merge pull request #83 from Crash-Testers-Anonymous/fix/STREAM-114-hosting
- docs: the docs website inside the dashboard (STREAM-121)
- chore: merge the hosting fixes (STREAM-121)
- docs: load an older database over the new tables (STREAM-117)
- docs: move an older database on Kubernetes (STREAM-117)
- docs: one docs folder with a website and API docs (STREAM-121)
- fix: a new install works and keeps to itself (STREAM-114)
- Merge pull request #82 from Crash-Testers-Anonymous/docs/STREAM-113-docs-and-wiki
- docs: leave the example login empty (STREAM-113)
- docs: bring docs and wiki up to date with the code (STREAM-113)

### Version 0.13.0

- Merge pull request #81 from Crash-Testers-Anonymous/fix/STREAM-109-twitch-reliability
- ci: build only the images that changed (STREAM-110)
- feat(overlays): every ball of the games (STREAM-108)
- feat(overlays): choose the ball for each Pokemon (STREAM-108)
- feat(overlays): this is not an airport, with !airport (STREAM-80)
- feat(overlays): a party of six pokeballs (STREAM-108)
- fix(db): one row per platform account (STREAM-106)
- fix(twitch): clean up after a failed connection (STREAM-112)
- fix(twitch): use version 2 of the hype train events (STREAM-109)

### Version 0.12.2

- Merge pull request #80 from Crash-Testers-Anonymous/fix/STREAM-105-bot-mod-check
- fix(twitch): connecting a bot no longer stops chat (STREAM-105)

### Version 0.12.1

- Merge pull request #79 from Crash-Testers-Anonymous/fix/STREAM-105-twitch-bot-connect
- fix: save and use the Twitch bot account (STREAM-105)

### Version 0.12.0

- Merge pull request #78 from Crash-Testers-Anonymous/fix/review-bot-findings
- test: no real milliseconds in timing tests (STREAM-79)
- feat(core): log a wave too old to start panic mode (STREAM-79)
- Merge remote-tracking branch 'origin/fix/late-panic-start' into fix/review-bot-findings
- fix: wheel chain, boss pool, viewer clean-up, podium cache (STREAM-79)
- fix(dashboard): only uploads may be large, emptied numbers (STREAM-79)
- fix: vertical title field, note and length (STREAM-79)
- fix(helm): startup probe for the wait on migrations (STREAM-79)
- fix(core): start no game effect once the stream has ended
- fix: no event in queue errors, emotes behind the guard (STREAM-79)
- fix(events): failed storage, ack pause, no stolen entries (STREAM-79)
- fix(core): no database query for a plain chat line (STREAM-79)
- Merge remote-tracking branch 'origin/main' into fix/late-panic-start
- test: test servers listen on 127.0.0.1 only (STREAM-77)
- fix(core): no late automatic panic start (STREAM-78)

### Version 0.11.1

- Merge pull request #76 from Crash-Testers-Anonymous/fix/panic-detector-load
- Merge remote-tracking branch 'origin/fix/retry-failed-events' into fix/panic-detector-load
- fix(events): order of late stream events, longer for support (STREAM-75)
- test(core): first-time chatters in the raid load test (STREAM-76)
- fix(core): hate raid detector under load (STREAM-76)
- fix(events): trust memory only about our own marker (STREAM-75)
- fix(events): review round for retried events (STREAM-75)
- Merge remote-tracking branch 'origin/main' into fix/retry-failed-events
- Merge pull request #74 from Crash-Testers-Anonymous/fix/event-ack-and-viewers-test
- Merge pull request #73 from Crash-Testers-Anonymous/fix/guest-isolation-test
- fix(events): retry an event whose handler failed (STREAM-75)
- docs: what happens when an event handler fails (STREAM-75)
- fix(core): batched viewer touch uses the app clock (STREAM-73)
- fix(events): survive a failed event ack (STREAM-74)
- test: close connections cleanly in the guest isolation test (STREAM-71)

### Version 0.11.0

- Merge pull request #72 from Crash-Testers-Anonymous/feat/vertical-title
- Merge pull request #71 from Crash-Testers-Anonymous/fix/startup-after-migration
- Merge pull request #70 from Crash-Testers-Anonymous/feat/public-api-for-website
- feat: separate YouTube title for the vertical stream (STREAM-70)
- fix(test): give the tests their own temp folder (STREAM-65)
- fix(db): wait for the migrations before querying (STREAM-68)
- feat(public-api): show viewers only commands they can use (STREAM-69)
- feat(public-api): command list at /chat-commands (STREAM-69)

### Version 0.10.0

- Merge pull request #67 from Crash-Testers-Anonymous/worktree-STREAM-55
- Merge stream-batch-2; fit in, no e-mails in public API (STREAM-55, STREAM-67)
- Merge pull request #69 from Crash-Testers-Anonymous/stream-batch-2
- fix: review of game effects, payments, undo and guests (STREAM-55)
- Merge origin/main (PR 68) into stream-batch-2
- feat: one migration and one seen-viewers table for the seven lanes
- Merge origin/main into stream-batch-2
- Merge STREAM-34 into stream-batch-2 (STREAM-34, STREAM-20, STREAM-40, STREAM-64)
- Merge worktree-STREAM-39 into stream-batch-2 (STREAM-39, STREAM-38, STREAM-45)
- Merge worktree-STREAM-48 into stream-batch-2 (STREAM-48, STREAM-54, STREAM-53, STREAM-58)
- Merge worktree-STREAM-29 into stream-batch-2 (STREAM-29, STREAM-46, STREAM-47, STREAM-49)
- Merge worktree-STREAM-31 into stream-batch-2 (STREAM-31, STREAM-30, STREAM-32, STREAM-37)
- Merge STREAM-22 into stream-batch-2 (STREAM-22, STREAM-50, STREAM-25)
- Merge STREAM-24 into stream-batch-2 (STREAM-24, STREAM-23, STREAM-26, STREAM-33)
- fix: a new start time never moves another stream (STREAM-20)
- fix: toy timing, OBS restore, canvas, pronoun queue (STREAM-53)
- fix: PR 64 review findings (STREAM-34, STREAM-20, STREAM-40, STREAM-64)
- fix: viewer review findings (STREAM-31, STREAM-30, STREAM-32, STREAM-37)
- fix: review findings for captions, lights and now playing
- feat: game effects, more games and guest streamers (STREAM-55)
- fix: gift counts and bombs, alert volume, opt-in filter (STREAM-22)
- Merge origin/main and fix PR 65 review findings
- fix: seed commands off, keep removals, safer Q&A (STREAM-48)
- test: cover the info overlay review fixes (STREAM-29)
- feat: captions, room lights, now playing (STREAM-39, 38, 45)
- fix: never give out chat older than two hours (STREAM-48)
- fix: handheld creature and clipped buttons (STREAM-53, STREAM-48)
- docs: highlight, Q&A, badges and screen toys (STREAM-48)
- docs: go-live posts, stream title and mirror (STREAM-34)
- feat: Discord mirror of chat and events (STREAM-40)
- feat: one title for every platform, YouTube scheduling (STREAM-20)
- feat: highlight, badge and toy dashboard pages (STREAM-48)
- feat: barrel roll and camera pictures through OBS (STREAM-53)
- feat: go-live posts to Bluesky and Mastodon (STREAM-34)
- fix: review findings for info overlays (STREAM-29, STREAM-46)
- fix: readable stream screens and money format (STREAM-49, STREAM-47)
- feat: starting soon, BRB and ending screens (STREAM-49)
- feat: event list and latest supporter labels (STREAM-47)
- feat: follower, sub, bits and tip goals with joke mode (STREAM-46)
- feat: subathon timer (STREAM-29)
- feat: highlight, toys, canvas overlays and chat themes (STREAM-54)
- feat: overlay settings, snapshots and pronoun lookup (STREAM-54)
- feat: read /clear from chat, drop the EventSub ban sub (STREAM-58)
- feat: dashboard API for highlight, Q&A, badges, toys (STREAM-48)
- docs: alerts, emote effects and shoutout card setup (STREAM-22)
- feat: highlight, Q&A, pixel, toy and badge steps (STREAM-48)
- feat: shoutout card with a clip, one at a time (STREAM-25)
- feat: chat feature storage and chat.clear event (STREAM-48)
- feat: emote effects, kappagen, combos and confetti (STREAM-50)
- feat: alert box variants, sounds and amount tiers (STREAM-22)
- feat: viewer features (STREAM-31, STREAM-30, STREAM-32, STREAM-37)
- fix: !checkvip only repeats a Twitch username (STREAM-33)
- fix: unanswered Twitch calls are not refusals, tidy checkboxes
- Merge remote-tracking branch 'origin/main' into worktree-STREAM-24
- docs: raid out, ad breaks, panic button and temporary VIP
- feat: temporary VIP with slots, stacking and !checkvip (STREAM-33)
- feat: hate raid panic button with one-click undo (STREAM-26)
- feat: ad break warning, countdown overlay and ad events (STREAM-23)
- feat: raid out by hand or by chat vote (STREAM-24)

### Version 0.9.0

- Merge pull request #68 from Crash-Testers-Anonymous/stream-batch-1
- fix(overlays): no missing picture on a cancelled or test round
- fix: Kick chat replies, game lanes on the new run engine (STREAM-61)
- feat(db): one migration for the screen games and points games
- Merge worktree-STREAM-41 (STREAM-41, STREAM-51, STREAM-52, STREAM-60)
- Merge STREAM-42-screen-games (STREAM-42, STREAM-43, STREAM-44)
- fix: points games review findings, overlay paths (STREAM-41, STREAM-60)
- fix: screen game review findings (STREAM-42, STREAM-43, STREAM-44)
- fix(games): asset paths, emote images, viewer limits (STREAM-41)
- feat(games): guessing games, wiring and dashboard (STREAM-52)
- feat(games): boss fight, heist, slots and fishing (STREAM-51)
- feat(games): points game foundation and prize wheel (STREAM-41)
- feat: screen games use shared overlay settings (STREAM-42)
- fix: screen game overlay assets, avatar labels, docs
- feat: stream avatars with outfits, hugs and on-screen limit (STREAM-44)
- feat: parachute and plinko drop game (STREAM-43)
- feat: Pokemon catching game (STREAM-42)

### Version 0.8.0

- feat: action flow, run history, timers, OBS, mark the moment (STREAM-35, STREAM-27, STREAM-28, STREAM-36) (#57)

### Version 0.7.0

- feat: Twitch permissions and overlay settings groundwork (STREAM-23) (#56)
- ci: container-ci v2.6.1, images get scanned and signed (#55)

### Version 0.6.2

- chore(deps): update dependency node to v26 (#52)
- fix(deps): update minor and patch updates (#51)

### Version 0.6.1

- fix(deps): minor/patch and OpenTelemetry updates, lock regenerated (#50)

### Version 0.6.0

- feat(ai): add Flipt feature flags with a moderation-assist kill switch (#49)

### Version 0.5.0

- feat: desktop overlay installers, TTS playback, pokeball overlay (STREAM-11, 16, 18) (#48)

### Version 0.4.0

- feat: report errors to GlitchTip (OBS-94) (#45)

### Version 0.3.9

- fix(deps): update dependency undici to v8 (#43)
- chore(deps): update testcontainers-node monorepo to v12.2.3 (#41)

### Version 0.3.8

- fix(deps): update dependency p-limit to v7 (#40)

### Version 0.3.7

- fix(deps): update dependency music-metadata to v13 (#39)
- fix(deps): update dependency jsonpath-plus to v11 (#38)

### Version 0.3.6

- fix(deps): update dependency iron-session to v9 (#37)

### Version 0.3.5

- fix(deps): update dependency ioredis to v6 (#36)

### Version 0.3.4

- fix(deps): update dependency gaxios to v8 (#35)

### Version 0.3.3

- fix(deps): update dependency bcryptjs to v3 (#33)
- chore(deps): update postgres docker tag to v19 (#31)

### Version 0.3.2

- fix(deps): update dependency @googleapis/youtube to v42 (#32)
- chore(deps): update dependency eslint to v10.17.0 (#30)
- chore(deps): update redis docker tag to v8 (#23)

### Version 0.3.1

- fix(dashboard): OIDC callback lost its PKCE verifier (#29)
- chore(deps): update testcontainers-node monorepo to v12.2.2 (#26)
- fix(overlays): own Redis connection for the /ready check (#28)

### Version 0.3.0

- feat(dashboard): LOCAL_LOGIN_ENABLED switch for OIDC-only installs (#27)
- chore(deps): update dependency eslint to v10 (#13)
- chore(deps): update dependency electron to v45 (#16)
- chore(deps): update dependency @types/multer to v2 (#10)

### Version 0.2.5

- fix(deps): update react monorepo to v19.3.1 (#9)

### Version 0.2.4

- fix(deps): update nextjs monorepo to v16.4.5 (#17)

### Version 0.2.3

- fix(overlays): guard upload cleanup and hide write token from mods (#18)

### Version 0.2.2

- fix: five verified correctness bugs from the 2026-11-06 review (#20)
- fix(deps): bump multer, undici, body-parser, follow-redirects, zod (#19)

### Version 0.2.1

- chore(deps): update testcontainers-node monorepo to v12.2.1 (#6)
- fix(deps): update nextjs monorepo to v16.4.2 (#5)

### Version 0.2.0

- fix(docker): drop npm from the runtime images (#2)
- ci: move CI from Woodpecker to GitHub Actions (#1)
- docs: mirror the wiki into a wiki/ directory for GitHub mirroring
- fix: fixes for minor bugs found so far
- Merge pull request 'feat(observability): traces/metrics/logs/profiles/RUM rollout + engagement metrics' (#79) from feat/observability-pyroscope-faro-rum into main
- style: fix formatting on pre-existing tracked test artifacts (CI lint)
- style: fix biome formatting (CI lint failure)
- feat(observability): add local Alloy collector, centralize OTLP Basic Auth
- ci: add optional CI-metrics-to-Mimir push step
- feat(observability): layered log levels, OTel logs export, Pyroscope profiling, Faro RUM, engagement metrics

### Version 0.1.32

- feat(integrations): give user integrations their own volume, separate from plugins/

### Version 0.1.31

- Merge pull request 'fix: on-air auto-recovery, OBS connection diagnostics, counter labeling' (#73) from fix-on-air-obs-counters into main

### Version 0.1.30

- Merge pull request 'Engineering review: High/Medium fixes + CI hardening (H2-H6, M2-M16)' (#71) from fix/high-medium-h5 into main

### Version 0.1.29

- fix: address Critical findings C3-C9 from engineering review (#70)

### Version 0.1.28

- fix(shared): C2 async-watchdog for code.execute sandbox; add full test coverage

### Version 0.1.27

- docs: add CODEMAP.md, brought fully current

### Version 0.1.26

- docs: mark D4/D7/D8 done in feature backlog — only D2 (contests) remains open

### Version 0.1.25

- docs: mark D3 (auto-moderation) done in feature backlog

### Version 0.1.24

- fix: removed Streamer backlog

### Version 0.1.23

- Merge pull request 'Standard chat games — duel, votekick, bingo (#31)' (#63) from feature/chat-games-duel-votekick-bingo into main

### Version 0.1.22

- Merge pull request 'Dashboard users with permission levels (#30)' (#62) from feature/dashboard-user-roles into main

### Version 0.1.21

- Merge pull request 'docs(backlog): mark #27 done' (#61) from docs/backlog-27-done into main

### Version 0.1.20

- Merge pull request 'Discord bot-authenticated replies + channel-purpose mapping (#28)' (#56) from feature/discord-bot-replies-and-channels into main

### Version 0.1.19

- Merge pull request 'Testing coverage, observability, and structural cleanup (review follow-up)' (#54) fromtesting-observability-hardening into main

### Version 0.1.18

- Merge pull request 'StreamElements-style Overview stat cards' (#53) from claude/project-agent-breakdown-71db3e into main

### Version 0.1.17

- Merge pull request 'Live-polling home feed with full event-type coverage' (#52) from claude/project-agent-breakdown-71db3e into main

### Version 0.1.16

- Merge pull request 'docs(setup): document built-in chat commands and link filter' (#45) from claude/project-agent-breakdown-71db3e into main

### Version 0.1.15

- Merge pull request '!songrequest and mod-only !skipsong' (#43) from claude/project-agent-breakdown-71db3e into main

### Version 0.1.14

- fix: bump biome schema to 2.5.7 and apply formatting fixes

### Version 0.1.13

- fix(ci): stop bcrypt cost=12 from starving the whole vitest worker pool in CI

### Version 0.1.12

- docs: update backlog — #10 fully resolved (ci-templates when: fix + reordering)

### Version 0.1.11

- fix: repair OAuth login redirect URIs, plugins page, TikTok status; auto-migrate DB on boot

### Version 0.1.10

- fix: repair local-dev auth/session bugs, chat command output, and add reconnect-without-restart

### Version 0.1.9

- fix(db): make db-migrate/db-push actually work, not just on the author's machine

### Version 0.1.8

- feat: derived chat command list, in-chat !help, dashboard Commands page, public API

### Version 0.1.7

- docs(helm): correct stale scheduler re-entrancy claim in hpa.core comment

### Version 0.1.6

- Merge pull request 'feat: wire up chat/event log writers, stream sessions, and retention pruning (DB6)' (#31) from feat/event-chat-logging into main

### Version 0.1.5

- fix: add real health/readiness probes, internal request timeouts, graceful shutdown

### Version 0.1.4

- Merge pull request 'docs: add full setup guide (secrets, platform OAuth, integrations, Compose/Helm)' (#16) from docs/setup-guide into main

### Version 0.1.3

- Merge pull request 'fix(ci): serialize docker-build-push steps after build to stop checkout race' (#15) from fix/woodpecker-checkout-race into main

### Version 0.1.2

- Merge pull request 'feat(twitch): Phase 3 — Twitch connector (EventSub, chat, moderation, predictions/polls/hype train)' (#1) from feat/phase3-twitch-connector into main

### Version 0.1.1

- ci: retrigger after master node core bump (3->4 cores each)

