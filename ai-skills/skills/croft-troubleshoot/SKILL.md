---
name: croft-troubleshoot
description: Use when something in Croft does not work - the bot does not answer in chat, a command or alert does not run, an overlay stays empty in OBS, a platform will not connect, or a service keeps restarting.
---

# When something in Croft does not work

Known problems and answers: https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/faq.md. Procedures, and what the logs and metrics mean: https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/operate/runbooks.md.

Find the first place where it goes wrong, then fix that one. An event goes
platform -> its service (`twitch`, `youtube`, `tiktok`, `kick`) -> `core` -> overlays, `tts` and `integrations`.

| What they see | Look here first |
|---|---|
| Nothing reacts | **Platforms**: is the account connected? Then the log of that platform's service |
| Bot reads but does not write | Is a bot account connected, and may it write in the channel? |
| One command does nothing | **Run History**. No entry: trigger, cooldown or permission. An entry: the step that failed |
| An alert is missing | Is it muted (`!alerts on`)? Does **Test fire** show it? |
| Overlay is empty in OBS | The same link in a browser. 401: copy the link again, with its token |
| Song or speech is silent | The TTS page: is something waiting, or is speech paused by the panic button? |
| Dashboard shows an error | The log of `core`: it applies the database changes when it starts |

With Compose: `make ps`, then `docker compose logs --tail 100 <service>`. With Kubernetes: `kubectl get pods`, then
`kubectl logs`. With the Croft MCP server: `find_api` "action runs" gives the run history.

- Logs can hold names and messages of viewers. Copy only the lines you need, and no tokens.
- Do not switch off a login, a token check or a limit to see whether it helps. Find out why it says no.
- Restarting a service loses nothing that waits: events are kept. Deleting a volume loses everything.
- A bug? https://github.com/Crash-Testers-Anonymous/Croft/issues, with the version from the menu.
