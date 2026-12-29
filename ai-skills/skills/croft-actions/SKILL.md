---
name: croft-actions
description: Use when somebody wants Croft to do something - a chat command, a timer, a reaction to follows, subs, bits, channel points or a spoken word, or several steps in a row such as a sound, an OBS scene and a chat message.
---

# Commands and actions in Croft

An **action** is a list of steps. Its **trigger** says when it runs. A chat command is an action whose trigger
matches the command's name.

Read first: https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/features/actions-and-triggers.md, and https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/features/action-steps.md for the steps and their
parameters. Commands that already exist: https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/features/chat-commands.md. Spoken words:
https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/features/voice-triggers.md.

## Before you build

1. Is it there already? Croft brings about 80 commands, and most games are off until they are switched on.
2. For a command that only answers with text, a moderator can type
   `!command add socials Follow me at ...` in chat.

## With the Croft MCP server

Use `find_api` for the routes and `call_api` to call them. Everything here is on the service `core`.

1. `POST /actions` with `{ "name": "!socials", "enabled": false }`. Leave it off while you build.
2. `PUT /actions/{id}/steps` with **all** steps, in order: it replaces the list.

   ```json
   { "steps": [{ "stepType": "chat.send", "params": { "message": "Find me on ..." } }] }
   ```

3. `PUT /actions/{id}/trigger`. For a command:

   ```json
   {
     "triggerType": "event",
     "conditionTree": {
       "kind": "and",
       "children": [
         { "kind": "clause", "clause": { "kind": "eventType", "values": ["chat.command"] } },
         { "kind": "clause", "clause": { "kind": "keyword", "field": "command", "pattern": "socials" } }
       ]
     },
     "cooldownMs": 10000,
     "cooldownScope": "global"
   }
   ```

   The name has no `!`. Moderators only: one more child,
   `{ "kind": "clause", "clause": { "kind": "userLevel", "min": "moderator" } }`.
4. Read it back, tell the person what it will do, and switch it on with `POST /actions/{id}` when they agree.

Without the server, give the person the same as clicks: **Commands** for a command, **Actions** for the rest.

## What goes wrong

- Parameters are used as written. There is no placeholder for a viewer's name. Only actions of a voice trigger
  have `{word}` and `{said}`.
- A step that fails ends the action. **Run History** on the dashboard shows which one and why.
- A timer has no chat behind it: `chat.send` then needs `"platform"`.
- Command names are matched whole, other `keyword` conditions anywhere in the text.
- A channel point reward is the event `redeem`, plus a `keyword` on the field `rewardTitle`.
- Testing an action really runs it. On a live stream, ask first.
