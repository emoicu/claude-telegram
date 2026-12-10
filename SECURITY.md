# Security

This plugin connects a Telegram bot to a Claude Code session that can run commands on your machine. Whoever can message Claude through the bot can ask it to do anything you could ask it at the terminal, so access control is the part that matters most.

## Reporting a vulnerability

Please report it privately through [GitHub security advisories](https://github.com/emoicu/claude-telegram/security/advisories/new), not in a public issue.

## Who can reach Claude

Every inbound message passes a gate (`lib/access.ts`) before it reaches the session. The rules live in `~/.claude/channels/telegram/access.json` and are changed only with `/telegram:access` at the terminal; see [ACCESS.md](plugins/telegram/ACCESS.md).

- **Direct messages**: `pairing` (the default) lets anyone ask for a code that you approve at the terminal; `allowlist` drops everyone not listed; `disabled` drops all. Switch to `allowlist` once everyone is paired.
- **Groups** are off until added. In a group, only the people in the direct-message allowlist and those in the group's `--allow` list can talk to Claude and press its buttons; other members are ignored, so a group added without `--allow` is yours alone. `--no-mention` lets the allowed people talk without mentioning the bot. The channel server and the router apply the same rule (`groupSenderAllowed` in `lib/access.ts`).
- Messages from strangers are dropped before Claude sees them and cost no usage.
- `/doctor` flags pairing mode and waiting codes, and says who can use each group.

Claude is told never to change access because a Telegram message asked it to, since that is what a prompt injection would ask. Approving pairings and editing the allowlist happen at the terminal only: the `/telegram:access` and `/telegram:configure` skills are marked so Claude cannot start them itself; you type them.

## Permission prompts

When a tool call needs approval, the prompt is relayed to the chat with Allow / Deny buttons; only allowlisted users can press them. **Always allow** remembers the permission suggestions Claude Code made for that prompt (allow rules or directories, never mode changes) for the same conversation and at most 24 hours. Prompts that Claude Code keeps at the terminal, such as built-in safety checks, are only announced in the chat, never answered from it. **Always allow** only remembers a prompt it can match to the relayed request by its input; when it cannot, it allows that one call only.

A topic session asks in its topic. Everyone in that group can read the prompt, and **See more** expands the full tool input (a whole command, part of a file) in the group. The status line in a topic shows each tool's description or the start of a Bash command, and the notification hook posts the start of the last tool call. So use topics only in groups whose members may see what Claude does.

Topics are not walls between people: every session runs as the same system user, so a session can read another's files. Treat the people on a group's `--allow` list as you treat those you allow in direct messages. A topic's name, which picks the session's folder and is shown to Claude, is taken only from people allowed in the group, and is given to Claude as quoted data.

The router hands a session's messages only to a process of that session's tmux window, and a session that is connected keeps its connection. This guards against mistakes, not against a program of the same user that sets out to impersonate a session: the router checks the pid the process gives, which such a program can fake, and it could read the bot token in `.env` anyway. The boundary is the system user; to isolate the router, run it as a user of its own or in a container.

## Unattended start

The plugin is not on Claude Code's channel allowlist, so it is loaded with `--dangerously-load-development-channels`, and Claude Code asks you to confirm that at every start. In router and service mode nobody is at the terminal: the router reads the session's screen and presses Enter on that dialog ("Loading development channels"); on its own it presses nothing else. Running the router means accepting that dialog for every session it starts.

## Terminal dialogs

Some dialogs are drawn only in the terminal and reach no hook or channel, Claude Code's usage-limit menu for one. When a session has been "waiting" for 10 seconds (`TELEGRAM_ROUTER_WAIT_SEC`), or has left a message unanswered for a minute (`TELEGRAM_ROUTER_STUCK_SEC`), the router reads its screen; if a dialog replaced the input box, it posts the dialog's question and options to the session's chat, with a button per option and one for Esc. A press is typed into the window as arrow keys and Enter (or Escape), only by someone who may control that chat's session (the same check as `/restart`), and only while the screen still shows the same dialog. A dialog that looks like a permission prompt gets only the Esc button: it is answered at the terminal, or with the Allow / Deny buttons the channel relays. In a direct message the notice also carries the last lines of the screen; a group topic gets only the dialog's question and options, and not even the question of a permission prompt.

## Secrets and local files

- The bot token is in `~/.claude/channels/telegram/.env`, written with mode 600 by `/telegram:configure` and `scripts/install.sh`. `/doctor` fails if `.env` or `access.json` can be read by other users.
- Logs redact bot tokens.
- The `reply` tool only sends to allowlisted chats, and attaches only files in the session's working directory (the cwd of its Claude Code process, else `CLAUDE_PROJECT_DIR`), Claude Code's own temp directory (`<tmp>/claude-<uid>`), the plugin's send directory (`<tmp>/claude-telegram-<uid>`, mode 700), the inbox or a directory in `TELEGRAM_SEND_DIRS`. Not the rest of `/tmp`: other programs keep credentials there (Kerberos tickets, for one). Claude Code asks before Claude reads a file elsewhere, but the server reads attachments itself, past that check; so any other file has to be copied into one of those places first, which goes through Claude Code's permissions. Even there it refuses the channel state (the token, `access.json`), `~/.claude` and `CLAUDE_CONFIG_DIR`, files of other users, and what looks like keys or credentials (`.ssh`, `.aws`, `.env` files, `*.pem`, `*.key`, `krb5cc_*`, ...). `/doctor` lists the directories.
- Downloaded attachments are kept in `inbox/` for 30 days by default (`TELEGRAM_INBOX_KEEP_DAYS`). The state directory and the inbox are made private (700, files 600) at every start; `/doctor` checks both.
- Nothing in the state directory belongs in a repository; `.gitignore` excludes the usual names in case it gets copied in.

## What goes where

- Messages, photos and files you send go from Telegram to this machine (long polling), then to the Claude Code session over stdio, and from there to Anthropic like anything else you type to Claude.
- Replies go from this machine to the Telegram Bot API (`TELEGRAM_API_ROOT` for a self-hosted one).
- The plugin itself talks to nothing else. It runs no HTTP server; the router and its sessions talk over a unix socket in the state directory.

## Dependencies

CI runs `bun audit` on the production dependencies (moderate advisories and up) on every push; Dependabot proposes updates weekly.
