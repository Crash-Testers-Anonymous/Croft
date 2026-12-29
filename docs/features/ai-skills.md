# AI skills

Skills teach an AI assistant how Croft works, so that it can help you with it. They are in
[`ai-skills`](https://github.com/Crash-Testers-Anonymous/Croft/tree/main/ai-skills) and come as a plugin for Claude
Code. In Claude Code, type:

```text
/plugin install croft --marketplace Crash-Testers-Anonymous/Croft
```

| Skill | Helps with |
|---|---|
| `croft-install` | installing, updating, addresses, connecting platforms |
| `croft-actions` | commands, timers, reactions to follows, subs and channel points |
| `croft-overlays` | your look, OBS, and overlays of your own |
| `croft-troubleshoot` | finding out why something does not work |

You do not have to call them. Ask "make a command that ..." and the assistant picks the right one. Each is one
`SKILL.md` file with plain text, so other assistants that read such files can use them too.

With [AI access](ai-access.md) the assistant can also look at your Croft, and change things if you allow it.
