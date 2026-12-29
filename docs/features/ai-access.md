# AI access (MCP)

Lets an AI assistant, such as Claude, look at your Croft and help you set it up. It connects over MCP, the
Model Context Protocol, to `/api/mcp` on the dashboard's address.

## Switch it on

It is off until you make a token. As the owner, open **AI Access** at the bottom of the menu, choose whether the
token may also change things, and press **Make a token**. The page shows the command to connect Claude Code, and the
address for other programs. The token is shown once.

## How it is protected

- Every request needs the token. Without the right one the endpoint answers 401 and nothing else, not even
  what it can do.
- A token can only read, unless you allow changes. Allowing them includes running actions, sending chat
  messages and deleting.
- There is one token. A new one replaces it at once, and **Remove** switches the endpoint off.
- Croft keeps only a hash of the token. Wrong tokens are logged, and slowed down after 20 in a minute.
- Tokens, passwords and keys in Croft's answers are replaced by `[hidden]`.
- What an assistant changes is logged: the route, not the content.

Treat the token like a password: whoever has it has this access. Viewers write names and chat messages, and an
assistant reads them: a token that can only read is the safe choice for one that works by itself.

## What it can do

| Tool | |
|---|---|
| `find_api` | finds routes of the [API](../develop/rest-api.md) by words |
| `call_api` | calls one of `core`, `overlays`, `tts` and `ai` |

Ask it things like "which commands have a cooldown", "make a command !socials that says ..." or "why did my follow
alert not run". The [skills](ai-skills.md) teach an assistant how Croft works.
