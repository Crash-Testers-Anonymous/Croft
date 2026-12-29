---
name: croft-install
description: Use when somebody wants to install, update, move or back up Croft, the self-hosted stream bot, with Docker Compose or Helm, or asks about its environment variables, addresses, reverse proxy or platform logins.
---

# Installing and updating Croft

Read the page for the task before you give commands. Names of settings change between versions.

| Task | Page |
|---|---|
| Docker Compose, first login | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/install/docker-compose.md |
| Kubernetes, Helm | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/install/kubernetes.md, https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/install/helm-values.md |
| A setting | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/install/environment-variables.md |
| Connect Twitch, YouTube, TikTok, Kick | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/connect/twitch.md and its neighbours |
| Everything after that, step by step | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/install/setup-guide.md |
| Backup, restore, rotate keys, roll back | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/operate/runbooks.md |

## What to know

- Compose is for one computer, Helm for a cluster. Without a reason for Kubernetes, use Compose.
- Six secrets are required, each its own random value. Have the person run the `openssl` lines on their own
  computer. Never ask them to paste a secret into the chat, and never print `.env`.
- `SECRETS_KEY` encrypts the stored logins. Without it a database backup cannot be used: keep both, apart.
- One address does everything. The dashboard also answers for the overlays and the viewers' pages, WebSockets
  included. A reverse proxy needs one name, pointed at the dashboard on port 3000.
- Before the dashboard is reachable from the internet, make the first account: whoever opens a fresh install
  first becomes the owner.
- Twitch and Google compare the redirect address letter by letter: set `DASHBOARD_PUBLIC_URL` first.

## Update

Make a database backup, read the notes of the
[releases](https://github.com/Crash-Testers-Anonymous/Croft/releases) in between, then `make up` or `helm upgrade`.
Not during a stream. The menu of the dashboard shows the version that runs.

Do not run `make clean`: it deletes the data. For an older Postgres, see "Moving an older database" in the runbooks.
