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

