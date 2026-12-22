<div align="center">

# claude-telegram

**Drive Claude Code from Telegram: chat with your sessions, watch them work, and steer them from your phone.**

[![test](https://github.com/emoicu/claude-telegram/actions/workflows/test.yml/badge.svg)](https://github.com/emoicu/claude-telegram/actions/workflows/test.yml)
[![version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Femoicu%2Fclaude-telegram%2Fmain%2Fplugins%2Ftelegram%2F.claude-plugin%2Fplugin.json&query=%24.version&label=version&color=blue)](plugins/telegram/.claude-plugin/plugin.json)
[![license](https://img.shields.io/badge/license-Apache--2.0-green)](LICENSE)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-channel%20plugin-d97757)](https://docs.claude.com/en/docs/claude-code)
[![Bun](https://img.shields.io/badge/runtime-Bun-black)](https://bun.sh)

[Features](#features) · [Quick start](#quick-start) · [Usage](#usage) · [Multi-session router](#multi-session-router) · [Configuration](#configuration) · [Changes from upstream](#changes-from-upstream)

</div>

---

A personally maintained fork of the official [Claude Code Telegram channel plugin](https://github.com/anthropics/claude-plugins-official/tree/main/external_plugins/telegram). The upstream plugin forwards your messages to Claude and lets Claude reply. This fork turns it into a full remote control: live status, a Stop button, progress checklists, questions and permission prompts as buttons, rich formatting, and one bot that drives many sessions, one per forum topic.

## Features

**💬 Conversation**
- Send text, photos, files and voice messages; get back text, photos and files, with several photos grouped into one album
- Nothing gets lost: locations, contacts, dice, polls, checklists and rich messages reach Claude as text, and a photo that could not be downloaded (after two retries) is reported instead of silently missing
- Very long replies arrive as a `.md` file with the opening paragraph as caption instead of a wall of messages; replies can be silent and hide link previews
- Rich replies in GitHub-flavored Markdown: headings, tables, code blocks, task lists, collapsible sections (up to 32k characters)
- Quote-reply context: Claude sees which message you replied to or quoted, including the photo or file in it
- Quick bursts join: a few texts sent in a row, a long paste Telegram split, an album, or a screenshot and the question after it reach Claude as one message, so it answers once
- Times rendered in each reader's own time zone

**👀 Live work status**
- Reactions on your message track it: 👀 received → ✍ working → 👍 done
- For longer turns, a status line (elapsed time · step · current action) with a **Stop** button
- Progress checklists that update in place instead of flooding the chat, with a 🎉 effect when done
- Choice lists as native Telegram polls: tick what you want, tap Vote, and Claude gets your picks

**🕹️ Control from your phone**
- `AskUserQuestion` prompts arrive as buttons; permission prompts as **Allow / Deny**, plus **Always allow** to stop asking for the same kind of call in this conversation
- Reaction shortcuts: 👍 go ahead, 👎 try another way, 🤔 explain simpler, 🔥 just do it, 🙏 pause…
- Session commands without touching the terminal: `/new`, `/model`, `/effort`, `/usage`, `/session`, `/doctor`
- English or Chinese interface (`/language`)
- A notice when the terminal is waiting for someone, and buttons for menus only the terminal shows (such as the usage-limit menu)
- Scheduled messages and reminders (`schedule` tool), one-off or daily / weekly, sent on time by the plugin itself at no Claude usage
- An alert when a turn fails on a rate or usage limit, API overload, expired login or billing problem

**🗂️ Many sessions, one bot**
- Direct messages go to an always-on main session
- Each topic of a forum group is its own Claude Code session, started on demand and resumed later
- Idle sessions are stopped, new ones are capped by free memory and CPU
- Sessions and the router restart themselves when Claude Code or the plugin is updated

**🔒 Safe by default**
- Pairing and allowlists from upstream; only approved users reach Claude
- Polls only in the session that loaded it as a channel, so other sessions never steal the bot
- Long polling: no public port, no webhook, no domain needed

> **Upgrading from 1.13 or earlier:** a group added without `--allow` is no longer open to every member, only to the people in the direct-message allowlist. See the 1.14.0 note in [CHANGELOG.md](CHANGELOG.md).

## Quick start

**Requirements:** [Claude Code](https://docs.claude.com/en/docs/claude-code), [Bun](https://bun.sh) (`curl -fsSL https://bun.sh/install | bash`), and a Telegram account.

**1. Create a bot.** Message [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the token it gives you.

**Shortcut:** steps 2–4 in one go, on Linux or macOS (add `-s -- --service` after `bash` to run it as a service on a server, see [Running as a service](#running-as-a-service)):

```sh
curl -fsSL https://raw.githubusercontent.com/emoicu/claude-telegram/main/scripts/install.sh | bash
```

It installs the plugin, checks the token with Telegram and saves it (mode 600), and adds a `claude-telegram` launcher. Read [the script](scripts/install.sh) first if you like; it is short.

**2. Install the plugin** (inside a `claude` session):

```
/plugin marketplace add emoicu/claude-telegram
/plugin install telegram@emoicu-plugins
/plugin disable telegram@claude-plugins-official
```

**3. Save the token:**

```
/telegram:configure 123456789:AAHfiqksKZ8...
```

**4. Restart Claude Code with the channel loaded.** This fork is not on the channels allowlist, so use the development flag (Claude Code asks for confirmation on every start):

```sh
claude --dangerously-load-development-channels plugin:telegram@emoicu-plugins
```

**5. Pair.** DM your bot; it answers with a 6-character code. In Claude Code:

```
/telegram:access pair <code>
/telegram:access policy allowlist
```

That's it: your next message reaches Claude. Send `/doctor` to the bot to check the setup. For groups and multi-user setups, see [ACCESS.md](plugins/telegram/ACCESS.md); if something does not work, [troubleshooting](docs/troubleshooting.md).

## Usage

Send messages, photos or files to the bot as you would to a person. Reply to a message to point at it.

### Commands

| Command | What it does |
| --- | --- |
| `/help` | Guide to everything this install supports |
| `/session` | Model, effort, context size, cost and versions of the current session |
| `/doctor` | Health check: who can reach Claude, file permissions, recent errors in the logs, hooks, reminders, disk |
| `/language` | Language of the bot's own messages: English or Chinese (中文) |
| `/new` | Start a fresh conversation |
| `/model [name]` | Switch model; without a name, shows buttons |
| `/effort [level]` | Change thinking effort; without a level, shows buttons |
| `/usage` | Plan usage |
| `/sessions` | All running sessions and their memory (router mode) |
| `/restart` | Restart this chat's session and resume its conversation (router mode); asks first while Claude is replying |
| `/status` | Pairing status |

`/new`, `/model`, `/effort` and `/usage` need a [command helper](#configuration); the bundled one works when Claude Code runs inside tmux.

### Reaction shortcuts

React to one of the bot's messages to send Claude an instruction about it:

| | | | |
| --- | --- | --- | --- |
| 👍 go ahead | 👌 take your recommendation | 👎 try another approach | 🤔 explain more simply |
| 👀 more detail | ✍ write it down | ❤ remember this preference | 🔥 do it without asking |
| 🙏 pause (interrupts the turn) | 🎉 wrap up | | |

❤ and 🔥 act on their own, so they wait 10 seconds before reaching Claude: remove the reaction in that time and nothing happens. Removed within 30 minutes after that, Claude is asked to undo what it did (delete the memory, revert the change); later, removing a reaction does nothing.

Customise them in `reactions.json` in the state directory (`"hold": true` makes another shortcut wait the same way).

## Multi-session router

`router.ts` lets one bot drive many sessions. Turn on topics in a Telegram group, add the bot as an admin so it sees every message, allow the group with `/telegram:access group add <id>`, and run the router inside tmux:

```sh
tmux new-session -s claude 'bun ~/.claude/plugins/cache/emoicu-plugins/telegram/<version>/router.ts'
```

- Direct messages → the `main` session, always running
- Each forum topic → its own session in a tmux window, resuming its previous conversation
- A topic named like a folder in `TELEGRAM_ROUTER_PROJECTS` works in that folder
- Closing a topic stops its session; `/sessions` lists them all
- A topic session hears every message in its topic, with or without a mention
- Each session is started with `--dangerously-load-development-channels`, and the router confirms Claude Code's "Loading development channels" dialog for it, since nobody is at the terminal (see [SECURITY.md](SECURITY.md#unattended-start))

Run it from a loop with `TELEGRAM_ROUTER_SELF_UPDATE=1` and it restarts from the newest installed copy after `claude plugin update`, or let the service below do all of this. All settings are documented in the header of [`router.ts`](plugins/telegram/router.ts); they can also go in `~/.claude/channels/telegram/.env`, next to the token. Sessions started by the router handle `/new`, `/usage`, `/model` and `/effort` with the bundled helper unless `TELEGRAM_COMMAND_HELPER` says otherwise.

### Running as a service

On a Linux server with systemd, the install script can run the router around the clock:

```sh
curl -fsSL https://raw.githubusercontent.com/emoicu/claude-telegram/main/scripts/install.sh | bash -s -- --service
```

It asks which folder Claude works in (default `~/projects`, saved as `TELEGRAM_ROUTER_MAIN_CWD` in `.env`), and sets up two systemd user services that start at boot:

- `claude-telegram-tmux` holds the tmux session `claude` the sessions run in (`tmux attach -t claude` to look at them)
- `claude-telegram` runs a small supervisor that keeps the router running from the installed plugin version and starts it again from the new one after `claude plugin update`. When a new version's router fails three times right after starting, it goes back to the last version that ran fine and tells you on Telegram. It refuses to start while another router uses the bot.

Restarting `claude-telegram` restarts the router only; the sessions keep running. The supervisor is copied out of the plugin (to `~/.claude/channels/telegram/service/`), so a broken plugin update cannot break it; it takes the newer copy from a plugin version only after that version has run for 10 minutes, and its launcher puts the previous copy back if the new one keeps failing. Enabling lingering (so the services start without logging in) may ask for your sudo password once. Claude Code must be signed in, and must trust the working folder: nobody is there to answer those prompts for a session the service starts, so the script stops if you are not signed in, and opens Claude Code in the folder once for you to answer the trust question if it has not been asked yet.

```sh
systemctl --user status claude-telegram        # is it running?
journalctl --user -u claude-telegram -f        # supervisor and router output
systemctl --user restart claude-telegram       # restart the router
bash install.sh --remove-service               # stop and remove both services (ends the sessions)
```

Without systemd (a container, WSL without systemd), `--service` prints the two tmux commands that start the same supervisor by hand.

## Configuration

Everything is optional; set variables in `~/.claude/channels/telegram/.env` or the environment.

| Variable | Default | Purpose |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | — | Bot token (written by `/telegram:configure`) |
| `TELEGRAM_STATE_DIR` | `~/.claude/channels/telegram` | State directory; use one per bot |
| `TELEGRAM_COMMAND_HELPER` | off | `builtin` or a path; enables `/new`, `/model`, `/effort`, `/usage` |
| `TELEGRAM_STATUS` | on | `off` disables live status, Stop and the activity hook |
| `TELEGRAM_STATUS_STYLE` | draft in DMs | `message` uses a status message everywhere |
| `TELEGRAM_STATUS_AFTER_SEC` | 30 | Delay before the status line appears |
| `TELEGRAM_REACTION_STATUS` | on | `off` falls back to a static acknowledgement reaction |
| `TELEGRAM_QUICK_BUTTONS` | off | `dm` or `all`: shortcut buttons under the latest reply |
| `TELEGRAM_TABLE_MAX_WIDTH` | 50 | Rich replies send a table as a list when its widest row is longer than this many columns (CJK characters and emoji count two), since a phone squeezes it into narrow columns (`0`: keep every table) |
| `TELEGRAM_REPLY_SPACING` | on | Rich replies get blank lines between list items and around section titles, so they do not look cramped on a phone; more than 8 short items stay compact (`off`: send replies as written) |
| `TELEGRAM_REACTION_HOLD_SEC` | 10 | How long ❤ and 🔥 wait before reaching Claude, so removing the reaction takes them back (`0`: send at once) |
| `TELEGRAM_REACTION_UNDO_MIN` | 30 | How long after that removing the reaction asks Claude to undo it (`0`: never) |
| `TELEGRAM_ASK` | on | `off` keeps `AskUserQuestion` in the terminal |
| `TELEGRAM_NOTIFY` | on | `off` disables the terminal-prompt notice and failure alerts |
| `TELEGRAM_CONTEXT_WINDOW` | — | Context size in tokens, to show usage as a percentage |
| `TELEGRAM_INBOX_KEEP_DAYS` | 30 | Delete downloaded files older than this (`0` keeps all) |
| `TELEGRAM_SEND_DIRS` | | More directories `reply` may attach files from, `:`-separated (besides the working directory, Claude Code's temp directory, `<tmp>/claude-telegram-<uid>` and the inbox; `/doctor` lists them) |
| `TELEGRAM_FILE_REPLY_CHARS` | 12000 | Text and MarkdownV2 replies longer than this many characters, and rich replies longer than one rich message, go as a `.md` file (`0`: only when Claude passes `as_file`; empty: the default) |
| `TELEGRAM_DOWNLOAD_RETRY_MS` | 2000,5000 | Waits in ms before trying a failed file download again (connection dropped, 5xx or 429, which also waits as long as Telegram asks); a download that timed out is not retried; empty: no retries |
| `TELEGRAM_BURST_MS` | 300 | Quiet window in ms after which a burst of texts, photos and files from one sender goes to Claude as one message (`0`: each on its own; pieces of a long paste still join) |
| `TELEGRAM_CHANNEL_MODE` | auto | `always` / `never` override channel-only polling |
| `TELEGRAM_API_ROOT` | `https://api.telegram.org` | Bot API base URL, for a self-hosted Bot API server (the tests point it at a fake one) |
| `TELEGRAM_LANG` | — | `en` or `zh`: language of the bot's messages, overriding `/language` |
| `TELEGRAM_LOG_LEVEL` | info | `debug`, `info`, `warn` or `error`; `debug` also shows errors that are expected and ignored |

Put a `help.md` (or `help.<lang>.md`, e.g. `help.zh.md`) in the state directory to replace the `/help` text.

## How it works

```
Telegram ──long polling──▶ router.ts ──unix socket──▶ server.ts (MCP) ──▶ Claude Code session
   ▲                           │                          │
   └──────── Bot API ◀─────────┴──────────────────────────┘
```

Without the router, `server.ts` polls Telegram itself for a single session. With it, the router is the only poller and hands each update to the session that owns the chat or topic. Replies always go straight to the Bot API. More in [docs/architecture.md](docs/architecture.md); who can reach Claude and what is stored where in [SECURITY.md](SECURITY.md).

Releases and what changed in each: [CHANGELOG.md](CHANGELOG.md).

## Development

```sh
cd plugins/telegram
bun install
bun run check   # strict type check (tsc), lint (Biome), unit and end-to-end tests
```

Pure helpers live in `plugins/telegram/lib/` with tests next to them, stateful parts of the server in `plugins/telegram/core/`. End-to-end tests in `plugins/telegram/test/` run `server.ts` and the hooks against a fake Bot API server (`test/harness.ts`) and drive them as Claude Code would over MCP: inbound gating and pairing, the reply, progress and schedule tools, permission buttons including Always allow, reaction shortcuts and the hooks. No bot token or network is needed. CI runs the same checks on every push, plus `bun audit` of the production dependencies; Dependabot proposes dependency updates weekly. `scripts/check-upstream.sh` lists upstream changes since the fork base. See [CLAUDE.md](CLAUDE.md) for repository conventions.

## Changes from upstream

Based on upstream plugin v0.0.7 (commit `b5b01ac`); the latest upstream change to the plugin, `1e96c6b` of 2026-08-13, is included. The first commit is the unmodified upstream code, and every local change is marked `LOCAL PATCH` in the code.

<details>
<summary>Full list of changes</summary>

- **Quote-reply context**: inbound messages carry `reply_to_message_id`, `reply_to_user` and `reply_to_text` when the user replies to or quotes a message. When that message has a photo, it is downloaded at that moment and passed as `reply_to_image_path`; any other file is named by `reply_to_attachment_kind`, `reply_to_attachment_file_id` and `reply_to_attachment_name`, for `download_attachment` to fetch when needed.
- **Burst joining**: texts, photos and documents one sender sends in quick succession reach Claude as one message (`lib/burst.ts`), with `message_ids`, `image_paths` and `attachment_file_ids` listing every part. Every message of a chat goes through one lane, so a photo still downloading is overtaken neither by the sender's next text nor by another member's message nor by a "yes <code>" permission answer. Only a text of 4000 to 4096 characters counts as a piece of a split paste. Timings follow OpenClaw's Telegram inbound debounce: 300 ms for text, 500 ms for files, 1.5 s after a piece of a split paste, at most 12 messages, 50,000 characters and 7.5 s per batch. A voice note, audio, video or sticker goes at once, together with the waiting batch, so a comment and the clip after it (a forward with a comment) arrive as one, as Hermes pairs them; a command goes alone, after the batch.
- **Every kind of message**: locations, venues, contacts, dice, polls, checklists, stories, games and rich messages, which the upstream plugin drops, reach Claude as text (`lib/inbound-text.ts`); a rich message keeps its headings, lists, tables and links as Markdown-like text. Service messages are ignored.
- **Download retries**: a photo or attachment download that fails at Telegram's end is tried again after 2 s and 5 s, as in Hermes. A photo that still could not be fetched sets `image_download_failed` (`reply_to_image_download_failed` for a replied-to one), so Claude says so instead of answering from the caption alone.
- **Reply options**: `silent` sends without a sound; `link_preview: false` hides the preview card (worth it for private links, since Telegram fetches a link to preview it); `as_file` sends the text as a `.md` file, which very long replies do on their own (`lib/long-reply.ts`).
- **Channel-only polling**: the plugin connects to Telegram only when its Claude Code process loaded it as a channel. Other sessions on the same host (for example `claude --bg`) no longer take over the bot. Override with `TELEGRAM_CHANNEL_MODE=always|never`.
- **Live work status**: while Claude is busy, the bot keeps the typing indicator alive and, for longer turns, shows a one-line status (elapsed time · step count · current step), plus one short line of what Claude last wrote. The message is deleted when the turn ends. Busy/idle comes from Claude Code's session file and steps from the transcript, both internal formats, so an activity hook (`hooks/activity-telegram.ts` on `UserPromptSubmit`, `PreToolUse`, `PostToolUseFailure`, `Stop`, `StopFailure`) also reports the turn through documented hooks: its steps are preferred, and it decides busy/idle when the session file cannot be read. It adds about 10–60 ms to each tool call. Disable with `TELEGRAM_STATUS=off`; preset the target chat with `TELEGRAM_STATUS_CHAT`.
- **Host-handled session commands**: when `TELEGRAM_COMMAND_HELPER` points at an executable, `/new`, `/usage`, `/model [name]` and `/effort [level]` are handled by the plugin, which runs `<helper> <command> [arg]` instead of forwarding the message to Claude. The commands are added to the bot menu, and the message gets a 👌 reaction as acknowledgement. Arguments are limited to letters, digits and `. _ : -`. A bare `/model` or `/effort` gets inline buttons under the message (with a Cancel button); picking one runs the helper with that option.
  - `TELEGRAM_COMMAND_HELPER=builtin` uses the bundled [`helpers/tmux-session-helper.ts`](plugins/telegram/helpers/tmux-session-helper.ts). It needs Claude Code running inside tmux: it waits until the session is idle, types the command into the session's pane (found via `~/.claude/sessions/<pid>.json`), reads the result from the screen and reports it to the chat.
  - Any other value is treated as the path of your own executable. It receives `TELEGRAM_HELPER_CLAUDE_PID`, `TELEGRAM_HELPER_CHAT_ID`, `TELEGRAM_BOT_TOKEN` and `TELEGRAM_STATE_DIR` in its environment and must return quickly (it is killed after 30 seconds).
- **Languages**: everything the bot itself shows (menus, `/help`, status line, checklists, buttons, permission prompts, alerts, `/doctor`, router notices) is translated; `/language` switches between English and Chinese for the server, the router, the hooks and the command helper at once, and the command menu follows. Claude's own answers are in whatever language you write. Text meant for Claude and the logs stay in English. Translations live in `plugins/telegram/locales/`; adding a language is one file plus a line in `lib/i18n.ts`, and a test checks that every key and placeholder is there.
- **`/doctor` command**: checks access (who can use each group, pairing mode, waiting codes), that `.env` and `access.json` are private, warnings and errors in the server and router logs of the last 24 hours, that the activity hook reports, overdue scheduled messages and free disk space, and answers with a one-line verdict plus every check. Checks are in `lib/doctor.ts`.
- **Retries**: Bot API calls that hit a rate limit (429) wait the `retry_after` Telegram asks for (up to 60 s); server errors back off 1, 2, 4 s; dropped connections are retried only for calls that are safe to repeat, never for sends. Applies to the channel server and the router.
- **`/session` command**: replies with the owning session's model, effort, permission mode, context size (prompt tokens of the latest API call), message count, API-equivalent cost so far, working directory and versions, read from local files without a model turn. Set `TELEGRAM_CONTEXT_WINDOW` (tokens) to also show context as a percentage.
- **Terminal-prompt notice**: a `Notification` hook (`hooks/notify-telegram.ts`) messages the chat when Claude Code waits for someone at the terminal, for example a built-in safety check that is never relayed to channels. It only notifies, never answers; prompts already relayed with Allow/Deny buttons are skipped. Runs only in the channel session; disable with `TELEGRAM_NOTIFY=off`.
- **Terminal dialogs as buttons** (router): some dialogs fire no hook at all, such as Claude Code's usage-limit menu, and the session sits there while every message queues behind it. A session that has been waiting for 10 seconds (`TELEGRAM_ROUTER_WAIT_SEC`), or has left a message unanswered for a minute (`TELEGRAM_ROUTER_STUCK_SEC`), has its screen read; a dialog in place of the input box is posted to its chat as a card (session, what it is stuck on, for how long, messages waiting, when a usage limit resets) with its question, its options with the cursor marked, a button per option number, Esc and Refresh, and the full screen folded underneath in direct messages. A press checks that the same dialog is still on screen, then moves the cursor there with arrow keys and presses Enter. Permission prompts get only Esc. See [SECURITY.md](SECURITY.md#terminal-dialogs).
- **Scheduled messages**: the `schedule` tool queues a message (rich Markdown, `{{time:…}}` tokens work) for a time up to a year ahead, optionally repeating daily or weekly; `scheduled` lists or cancels them. Each one is a file in `~/.claude/channels/telegram/scheduled/`. The process that polls Telegram checks every 15 s and sends them: the router in router mode (so a stopped topic session still gets its reminder), the channel server otherwise. The allowlist is checked again at send time; a failed send is retried a minute later, up to 5 times.
- **Always allow**: the channel's permission verdict only covers one call, so a `PermissionRequest` hook (`hooks/permission-telegram.ts`) records each prompt's permission suggestions. Pressing **Always allow** marks them as remembered, and the hook then allows later prompts with the same suggestions (same allow rules or directories; the exact same call when Claude Code suggests none) in the same conversation for up to 24 hours, passing them to Claude Code as session rules. Mode changes are never remembered. The hook prints nothing otherwise, so the normal prompt and its relay go ahead. State lives in `~/.claude/channels/telegram/permissions/`.
- **Failure alerts**: a `StopFailure` hook (`hooks/failure-telegram.ts`) messages the chat when a turn ends on an API error (rate or usage limit, overload, expired login, billing, ...), with the error text and what to do. The same error in the same session is reported at most once every 10 minutes. Runs only in the channel session; disable with `TELEGRAM_NOTIFY=off`.
- **Live draft and Stop**: in direct messages the work status is a streamed draft (`sendMessageDraft`) showing the current step and what Claude last wrote, with Telegram's stop button; in groups it is a status message with a ⏹ Stop button. Stopping presses Escape in the session's tmux pane, like a user at the terminal. Outside tmux the activity hook ends the turn instead: the next tool call is refused and the turn stops (`continue: false`). `TELEGRAM_STATUS_STYLE=message` keeps the old status message everywhere.
- **Reaction status**: the user's message shows where it is: 👀 received, ✍ while Claude works on it (messages sent mid-turn join the running turn), 👍 once the turn is over, cleared if it was stopped. Needs the live status; `TELEGRAM_REACTION_STATUS=off` falls back to the static `ackReaction`. With it on, the live status line only appears for turns longer than 30 seconds (otherwise 3 s for drafts, 8 s for status messages); `TELEGRAM_STATUS_AFTER_SEC` sets that delay.
- **Albums**: when `reply` attaches two or more photos (or two or more documents), they go as one album of up to 10 instead of one message each.
- **Message effects**: in direct messages, the reply right after a progress checklist finishes plays 🎉; `reply` also takes `effect` (🎉 🔥 👍 ❤️, or `none` to skip). If Telegram rejects an effect the message is sent without it.
- **Rich replies**: `reply` and `edit_message` accept `format: "rich"`, sent as a Bot API 10.1 rich message written in GitHub-flavored Markdown (tables, fenced code, task lists, collapsible `<details>`), up to 32768 characters per message. A table with long rows is sent as a list instead (see `TELEGRAM_TABLE_MAX_WIDTH`), because a phone squeezes it into narrow columns. List items and sections (a line that is all bold, and what follows it) get room between them (`lib/spacing.ts`, `TELEGRAM_REPLY_SPACING`); code, tables and quotes are sent as written. If Telegram rejects it, the text goes out as plain chunks instead.
- **Carrying on after an interrupted turn** (router mode): a session that dies while Claude is working is brought back and asked to carry on, with a notice in the chat; only once within 10 minutes, and never for sessions stopped on purpose.
- **Delivery check**: a session that is still starting has been seen to drop a channel message (one resumed after its last turn was cut off). For messages handed to Claude in the first 90 seconds after the server starts, the server looks for the message in the session transcript 10 seconds later (`TELEGRAM_DELIVERY_CHECK_MS`) and hands it over once more if it is missing. Each message handed over is logged with its id.
- **Leveled logs**: the server and router log with a time and level to stderr and to `logs/server-<slot>.log` and `router/router.log` in the state directory (rotated at 1 MiB, bot tokens redacted). Errors the code deliberately carries on after are logged too: a missing file at debug level, anything else as a warning. Set `TELEGRAM_LOG_LEVEL` to change the level.
- **Inbox cleanup**: downloaded photos and files in `inbox/` older than `TELEGRAM_INBOX_KEEP_DAYS` (default 30, `0` keeps everything) are deleted at startup and every six hours.
- **Progress checklists**: a `progress` tool posts a task checklist (rich task list, plain text as a fallback) and edits that one message as steps start and finish, instead of sending new messages. Claude passes the whole step list each call (`todo`, `doing`, `done`, `failed`, `skipped`); a call after everything is done, or with `new: true`, starts a fresh one. The current checklist per chat is kept in `progress.json` in the state directory, so a restarted session keeps editing it.
- **Local times**: in `reply` and `edit_message`, `{{time:VALUE}}` or `{{time:VALUE|FORMAT}}` becomes a Telegram date_time entity (Bot API 9.5), shown in the reader's own time zone. VALUE is ISO-8601 with a zone, Unix seconds, or `now` / `now+30m` / `now-2h`; FORMAT is Telegram's (`t`, `T`, `d`, `D`, `w`, combined like `wDT`, or `r` for relative). Works with `markdownv2` and `rich`; plain text gets a UTC time.
- **Reaction shortcuts**: reacting to one of the bot's messages sends Claude a short instruction quoting that message, e.g. 👍 go ahead, 👌 take your recommended option, 👎 try another approach, 🤔 explain more simply, 👀 more detail, ✍ write it down, ❤ remember this preference, 🔥 do it without asking, 🙏 pause (also interrupts the running turn), 🎉 wrap up. The same shortcuts can also appear as buttons under the latest reply (👍 👎 🤔 🔥 and ⋯ for the rest): off by default, `TELEGRAM_QUICK_BUTTONS=dm` shows them in direct messages, `all` also in groups. Override or extend the map in `reactions.json` in the state directory: `{"emoji": "meaning"}` or `{"emoji": {"meaning": "…", "label": "…"}}`, `null` removes one. Held shortcuts (❤ 🔥, or any with `"hold": true`) wait `TELEGRAM_REACTION_HOLD_SEC` (10 s) before they reach Claude; removing the reaction during the wait drops them, and removing it within `TELEGRAM_REACTION_UNDO_MIN` (30 min) afterwards sends Claude an undo request. Quick buttons are not held. Pending and delivered shortcuts are kept in memory, so a restart forgets them.
- **Questions as buttons**: a `PreToolUse` hook (`hooks/ask-telegram.ts`) catches `AskUserQuestion` in the channel session and posts each question to the chat with a button per option (multi-select questions get a Done button) instead of the terminal picker. Once every question is answered, the answers reach Claude as a channel message; typing a free-form answer works too. If nothing can be sent, the terminal picker is used as usual. Disable with `TELEGRAM_ASK=off`.
- **Full `/help`**: the help command sends a guide (rich message) built from what the install has turned on: talking to Claude, reaction shortcuts, the available commands and topics (router mode). Put a `help.md` in the state directory to send your own text instead, e.g. a translation.
- **Unlisted groups**: messages from a group that is not allowlisted are still dropped, but its id and title are recorded in `unlisted-groups.json` in the state directory, so you can find the id for `/telegram:access group add`.
- **Multi-session router (experimental)**: `router.ts` lets one bot drive many sessions. Direct messages go to an always-on `main` session; each topic of a forum group gets its own Claude Code session in a tmux window, started on demand with `--resume` of the topic's previous conversation, stopped after 30 idle minutes, and capped by free memory (with a reserve) and CPU load. Sessions run `server.ts` in router mode (`TELEGRAM_ROUTER_SOCKET`): it receives its topic's updates over a unix socket and posts into its topic. `/restart` restarts the session of the chat or topic it is sent in and resumes its conversation: at once when Claude is idle, otherwise with buttons to wait for the current reply or stop it now (a session that ignores SIGTERM is killed after 15 s). `/sessions` lists them, and first forgets topics that were deleted in Telegram (bots get no event for that; reopening an open topic is used as a no-op probe). Once Claude Code or this plugin has been updated on disk, sessions still on the old version are restarted after five quiet minutes (main resumes right away and says so in the chat, followed by what changed in Claude Code from its changelog, translated by the session when the bot's language is not English); sessions start with `--system-prompt-snapshot off` so a resumed conversation gets the current plugin instructions, and with `TELEGRAM_ROUTER_SELF_UPDATE=1` the router exits for its supervisor loop to start the new copy. Bot API requests time out instead of hanging, and the getUpdates offset is kept on disk so a restart does not handle an update twice. A session that has not connected two minutes after starting is reported in its chat with the last lines of its terminal and restarted once; messages waiting for a session are kept on disk across router restarts. See the header of `router.ts` for settings.
- `zod` is declared as a direct dependency.

</details>

## License

Apache-2.0, same as upstream. See [LICENSE](LICENSE).
