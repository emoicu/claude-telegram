# Changelog

All notable changes to this plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/) from 1.0.0 on.

## [1.19.0] - 2026-12-22

### Added

- **Rich replies have room to breathe.** Claude tends to write lists and section titles without blank lines, which Telegram draws as one dense block on a phone. Rich replies, edits and scheduled messages now get a blank line between list items and an empty line before each section (a line that is all bold) and before the text after a list. A list of more than 8 items that each fit on one line stays compact, sub-items stay with their item, and short replies, code, tables and quotes are sent as written. Text that is spaced already is not spaced again. `TELEGRAM_REPLY_SPACING=off` turns it off.

### Changed

- Code that existed in several copies is shared now, with no change in behaviour: state paths, `.env` and the token (`lib/env.ts`), finding the Claude Code process (`lib/ancestor.ts`), the scheduled-message loop, fenced-code tracking, and the checks in front of commands and router buttons.

### Security

- `cross-spawn` (used by the MCP SDK) goes from 7.1.0 to 7.1.1, which fixes a command injection on Windows (GHSA-w3gc-668g-rf8f).

## [1.18.1] - 2026-12-10

### Fixed

- **`/usage` closes its panel again on Claude Code 2.1.341.** That version writes its key hints in lower case ("esc to close"), so the helper no longer recognised the open panel, left it open and the session sat "waiting" with every later message queued behind it. The panel is now recognised whatever the case.

## [1.18.0] - 2026-12-10

### Changed

- **A dialog reaches the chat within seconds.** A session that Claude Code marks "waiting" has its screen read after 10 seconds instead of a minute (`TELEGRAM_ROUTER_WAIT_SEC`), so a menu that blocks it shows up as a card almost at once. A session that has left a message unanswered without going "waiting" is still looked at after a minute (`TELEGRAM_ROUTER_STUCK_SEC`), since a long turn is not a stuck one.

## [1.17.0] - 2026-12-09

### Changed

- **The terminal-dialog notice is a status card.** A monospaced block gives the session, what it is stuck on (usage-limit menu, permission prompt, another menu), for how long, how many messages wait behind it, and for the usage-limit menu when it resets and how long that is from now. Below it come the question and the options with the cursor marked, and in a direct message the screen folded underneath. The buttons are the option numbers and Esc in one row.

### Added

- **🔄 Refresh screen** on that card reads the screen again and redraws the card in place, or closes it when the dialog has gone.

## [1.16.0] - 2026-12-09

### Added

- **Menus only the terminal shows reach the chat as buttons.** Claude Code's usage-limit menu fires no hook and is never relayed to a channel: the session sat there and every message from Telegram queued behind it, with nothing in the chat to say why. The router now reads the screen of a session that has been "waiting", or has left a message unanswered, for a minute (`TELEGRAM_ROUTER_STUCK_SEC`, default 60). When a dialog has replaced the input box, it posts the dialog's question and options to the session's chat with a button per option and an Esc button, and in a direct message the last lines of the screen folded underneath. A press is typed into the window as arrow keys and Enter, only while the screen still shows that dialog, and the message then says what was chosen; answered at the terminal instead, the message says so and loses its buttons. Permission prompts get only Esc; a group topic never gets the screen itself. See SECURITY.md, "Terminal dialogs".

## [1.15.5] - 2026-12-04

### Fixed

- **Text cleared from the input line is no longer quoted in a group.** Before running `/new`, `/usage`, `/model` or `/effort`, the helper clears text left in the session's input line and reports it. A topic session reports into its group topic, which every member of the group reads, and that text may be a draft typed in the terminal. In a group chat the helper now gives only the number of characters it cleared (or could not clear); a private chat still shows the text.
- **`/usage` says at once when its panel stays open.** The helper recognises the panel by Claude Code's wording; if that wording changes, the panel stays open and every later command waited ten minutes for an idle session before reporting it as busy. After pressing Escape the helper now checks that the session leaves the "waiting" state, and if it does not, tells the chat to press Esc in the terminal.
- **The service no longer refuses to start beside a router on its way out.** A router whose main thread has exited no longer shows as `router.ts`, so the supervisor did not wait for it, found its socket still answering, and exited with 75, which the service does not restart. The supervisor now gives the socket up to five seconds to go quiet before it decides another router is running (supervisor version 4).

## [1.15.4] - 2026-12-04

### Fixed

- **`/usage` closes its panel again.** While the settings panel that `/usage` opens is on screen, Claude Code marks the session "waiting" rather than idle, and since 1.15.0 the helper presses Escape only while idle, so the panel stayed open. Every later `/new`, `/usage`, `/model` or `/effort` then waited ten minutes for an idle session and gave up. The helper now also presses Escape while the session is waiting, but only when the screen shows that panel (its tab row and the "Esc to close" footer), never another dialog such as a permission prompt.

## [1.15.3] - 2026-12-04

### Fixed

- **`/new`, `/usage`, `/model` and `/effort` clear the input line first.** Text left in Claude Code's input box was run together with the command (`<leftover>/clear`), so the helper rightly did not press Enter, but the command never ran. That is how a stuck session stayed stuck: when the API refuses a prompt, Claude Code puts it back into the box, and `/new` from Telegram could not get past it. The helper now empties the box (every line of it) while the session is idle and tells the chat what it removed; at the terminal, ctrl+y brings the last of it back.
- **The helper says why a command did not run.** It used to say the session stayed busy whenever a command was not run; it now says so only when that is true, and names text in the input line it could not clear.

## [1.15.2] - 2026-12-03

### Fixed

- **The service supervisor takes over reliably after it was killed.** Taking over from a killed supervisor, it stops the router left running, but went on before that router's socket had closed: a Bun process looks gone (its main thread a zombie) while its other threads still exit and hold the socket. The new supervisor then took it for another router and exited with 75, which the service does not restart, leaving the bot offline until restarted by hand. It now waits until the process and its threads are gone and the socket no longer answers. Seen as a flaky CI test; the supervisor copy updates itself (version 3).

## [1.15.1] - 2026-12-03

Fixes from the third outside review, of 1.15.0.

### Security

- **`reply` no longer attaches from all of `/tmp`.** Other programs keep credentials there (Kerberos tickets, for one) that Claude Code asks before Claude reads. Of the temp directory only Claude Code's own (`<tmp>/claude-<uid>`, where the scratchpad lives) and the plugin's send directory (`<tmp>/claude-telegram-<uid>`, made with 700) are allowed now. Files of other users and `krb5cc_*` are refused too, and so is the directory `CLAUDE_CONFIG_DIR` points to, like `~/.claude`.
- **The working directory comes from the session's own Claude Code**: the cwd in its session file, then `CLAUDE_PROJECT_DIR`. With several Claude setups on one machine, that variable can be missing or inherited from another session. `/doctor` lists the directories `reply` attaches from.
- **`reply` sends the file it checked**: the resolved path, so a link swapped after the check does not change what goes out.
- **A connected session keeps its connection.** A hello naming a session whose server is still connected is refused. The check in 1.15.0 uses the pid the process gives, which a program of the same user can fake: it guards against mistakes, not against such a program, which could read the bot token anyway. SECURITY.md says so now; 1.15.0 claimed more.

### Fixed

- `install.sh --service` quotes the paths in the router unit too (`ExecStart`, `PATH`, `CLAUDE_CONFIG_DIR`).

## [1.15.0] - 2026-12-03

Fixes from the extended outside review (code the earlier reviews had not read).

### Security

- **`reply` attaches only safe files.** It used to attach any file except the channel's state, reading it past Claude Code's permission checks (for example `~/.ssh` keys). Now only files in the session's working directory, a temp directory, the inbox or `TELEGRAM_SEND_DIRS` go, never `~/.claude` or what looks like keys or credentials; anything else has to be copied there first, which Claude Code asks about.
- **The command helper presses keys only while the session is idle.** `/model`, `/effort`, `/usage` and `/new` type into the session's terminal; a turn starting meanwhile could have had its permission prompt answered by the helper's Enter. Every Enter and Escape now checks that the session is still idle, Enter runs only when the input line holds exactly the command, and the "Switch model?" dialog is confirmed only when it follows that command.
- **Topic names come only from people allowed in the group.** The name picks the session's folder and is shown to Claude; it used to be taken from whoever opened the topic. It now reaches Claude quoted, on one line, as a label. A rename also sticks now: a later message no longer brings back the topic's first name.
- **The router checks who says hello.** A process outside a session's tmux window could connect to the router's socket under that session's name and take its messages; such a hello is now refused.
- `/telegram:access` and `/telegram:configure` can only be started by you, not by Claude (`disable-model-invocation`).
- The state directory and the inbox are made private (700, files 600) at every start, downloads are saved that way, `/telegram:configure` creates the directory with 700, and `/doctor` checks both.

### Fixed

- The router runs on macOS: free memory comes from `vm_stat` when there is no `/proc/meminfo`.
- A MarkdownV2 part Telegram cannot parse is sent as plain text instead of failing the reply half way.
- Question buttons (AskUserQuestion) answer for 24 hours; older question records are deleted.
- A held reaction shortcut is one person's: in a group, someone else removing the same emoji no longer cancels it.
- The router closes the connection of a session that has stopped reading once 64 MiB wait for it.
- `install.sh --service` quotes the paths in the tmux unit (spaces, `%`).
- CI: read-only token for the test workflow, actions pinned to commits.

## [1.14.1] - 2026-12-03

Fixes from a second outside review, of 1.14.0.

### Fixed

- The router keeps updates for a session that is not running only from people who may use that chat, checked the same way as the channel server does, for every kind of update: edits, reactions and messages in plain groups from others are no longer kept. In pairing mode a stranger gets one new message kept (enough for a code), and at most 20 strangers in all, apart from the 200 updates kept for everyone else. When those 200 are full, a dropped message is answered with "send it again in a minute" instead of being lost silently.
- **Always allow** compares previews character by character again: only the characters Claude Code really swaps (look-alikes shown as "·", invisible ones as a space) are allowed to differ, so two commands that differ only in Chinese or other non-ASCII text are no longer taken for one. When several recorded prompts match and they would remember different things, the call is allowed once.
- Poll votes in a group follow the group rule of 1.14.0 (the global allowlist plus the group's list), and so do the buttons of a question Claude asks in a group; a group member can answer only a question asked in that group.
- The router's log names how many queued updates it restored and how many were over the limit.

### Changed

- `/doctor` says that the people in the direct-message allowlist can use a group with its own list too; the channel server logs, at start, each group that has no list of its own (see the upgrade note of 1.14.0).

## [1.14.0] - 2026-12-03

Fixes from an outside code review.

> **Upgrade note.** A group added without `--allow` used to let every member talk to Claude. From 1.14.0 on, only the people in the direct-message allowlist can use it, and other members are ignored without a reply. To let others in, add them: `/telegram:access group add <id> --allow <ids>`. There is no "everyone" setting any more.

### Changed

- **Who can use a group** is one rule everywhere (`groupSenderAllowed` in `lib/access.ts`): the people in the direct-message allowlist plus those in the group's `--allow` list. A group added without `--allow` no longer lets every member talk to Claude or press its buttons; the channel server, the button gate and the router used to disagree on this. `/doctor` now says who can use each group.
- A topic session (router mode) hears every message in its own topic without a mention. Telegram makes a plain message in a topic a reply to the topic's opening message, so with the default `requireMention` such messages used to be dropped.
- `/help` shows the guide only to paired users; someone not paired yet gets the `/start` text.

### Fixed

- A direct message from a stranger no longer changes where the router sends a carry-on request or a translated changelog: only allowlisted users count.
- The router keeps at most 200 updates for a session that is not running, and none from strangers unless pairing is on, so strangers cannot fill its memory and disk while a session restarts.
- **Always allow** no longer guesses: it used to take the only unanswered prompt of a tool when the preview did not match, which could remember the wrong call. Previews are now matched in Claude Code's `{ "key": value }` form too, including ones with stretches cut out; with no match, the call is allowed once and a warning is logged.
- `scripts/install.sh` checks the token with the URL on curl's stdin, so it does not show up in `ps`.

### Documentation

- SECURITY.md: the router confirms Claude Code's "Loading development channels" dialog for the sessions it starts, and **See more** on a permission prompt in a topic shows the full tool input to the whole group.

## [1.13.2] - 2026-12-03

### Changed

- grammy 1.46 → 1.48 (Bot API 10.5). Development tools: Biome 2.6.9, @types/bun 1.4.5 and TypeScript 7. The bot's username is optional in the new Bot API types; an unknown one is treated as empty, as before the first getMe.

## [1.13.1] - 2026-12-03

### Fixed

- Messages of a chat reach Claude in the order they came, whoever sent them: a question from another group member, or a "yes <code>" permission answer, no longer overtakes a photo still downloading. Each chat now has one lane instead of one per sender.
- A text over 4096 characters (a long rich message turned into text) is no longer taken for a piece of a split paste, so the next message is not glued to its last sentence.
- A photo download that timed out is not tried again (one stuck file used to hold the sender's later messages for minutes); a 429 waits as long as Telegram asks; a failed response's connection is released at once.
- At shutdown, messages still being prepared get a second to join their batch before it goes; any left over are logged.
- A live location shared until stopped reads "until stopped" instead of millions of minutes.
- An empty `TELEGRAM_FILE_REPLY_CHARS` means the default instead of turning automatic file replies off.
- In an ordinary supergroup, a reply to the first message of a reply thread keeps its reply context (and the photo or file in it); only in forum topics is the reply to the topic itself dropped.
- Dependency audit: cross-spawn 7.0.6 → 7.1.0 (GHSA-ghv9-86vm-4v8m, Windows only), which had been failing CI.
- The README version badge reads the version from `plugin.json` instead of a fixed 1.7.2.

## [1.13.0] - 2026-12-03

### Added

- Locations, venues, contacts, dice, polls, checklists, forwarded stories, games and rich formatted messages reach Claude as text instead of being dropped. A rich message keeps its headings, lists, tables, quotes and links as Markdown-like text; its media are named. Service messages (members joining, pins, topics) are still ignored.
- `reply` takes `silent: true` to send without a sound, and `link_preview: false` to hide the link preview card (also on `edit_message`).
- Very long replies go as a `.md` file with their first paragraph as the caption: text and MarkdownV2 replies over `TELEGRAM_FILE_REPLY_CHARS` (default 12000) and rich replies over one rich message. `as_file: true` asks for it at any length; `TELEGRAM_FILE_REPLY_CHARS=0` sends a file only when asked.

### Changed

- A file download that fails at Telegram's end (a dropped connection, 5xx or 429) is tried again after 2 s and 5 s (`TELEGRAM_DOWNLOAD_RETRY_MS`), for photos and for `download_attachment`. A photo that still could not be fetched is reported with `image_download_failed` (or `reply_to_image_download_failed`), so Claude tells the user instead of answering from the caption alone.
- A voice note, audio, video, video note or sticker sent right after a text goes to Claude together with it at once, instead of as two messages: a comment and the clip it is about (a forward with a comment) arrive as one, as Hermes pairs them.

## [1.12.0] - 2026-12-03

### Added

- Replying to an earlier message brings its photo or file along, so Claude sees what "this" refers to. A photo in the replied-to message is downloaded when the reply arrives and passed as `reply_to_image_path`; a document, audio, video, voice note, video note or sticker is passed as `reply_to_attachment_kind`, `reply_to_attachment_file_id` and `reply_to_attachment_name`, for `download_attachment` to fetch when needed.

## [1.11.0] - 2026-12-03

### Added

- Messages one sender sends in quick succession reach Claude as one, so Claude answers the whole burst once: a few texts, a long paste Telegram split into pieces (joined back whole), an album, or a screenshot followed by the question about it. The tag lists every part in `message_ids`, `image_paths` and `attachment_file_ids`. Ordinary text waits 300 ms for the next message, photos and files 500 ms, a piece of a split paste 1.5 s; a batch holds at most 12 messages and goes out 7.5 s after its first at the latest. Voice notes, videos, stickers, commands and answers to permission prompts send the waiting batch first and go alone. The timings follow OpenClaw's Telegram inbound debounce. `TELEGRAM_BURST_MS` sets the text window; `0` sends each message on its own.

## [1.10.0] - 2026-12-02

### Added

- `reply` takes `caption: true` to send the text as the caption of its one attached file, so a picture and its text arrive as one message (the usual channel post: picture on top, text below). Works with format `text` or `markdownv2`; Telegram allows up to 1024 characters of caption.

## [1.9.0] - 2026-12-01

### Changed

- The changelog sent after a Claude Code update follows the bot's language: in a language other than English, the router hands the new versions' entries to the main session, which reads them and sends a translation (most relevant changes first). In English, or with a plugin too old to be asked, the entries are posted as they are.

## [1.8.0] - 2026-12-01

### Added

- After restarting main for a Claude Code update, the router also sends what changed: the new versions' entries from Claude Code's CHANGELOG.md, in a collapsed quote, cut with a link to the full changelog when too long. `TELEGRAM_ROUTER_CHANGELOG` sets where the changelog is read from, or `off` to not send it.

## [1.7.2] - 2026-11-20

### Changed

- After restarting main for a plugin or Claude Code update, the router says when the session is back ("✅ Restarted, same conversation resumed · plugin 1.7.2"), with sound, so the chat knows the restart finished. Before, only the "restarting" notice was sent.

## [1.7.1] - 2026-11-20

### Fixed

- Security: a typed `yes abcde` permission reply now needs a sender in the global `allowFrom`, like the buttons. Before, a group member allowed only by the group's own `allowFrom` could approve tool calls by typing.
- Security: "Always allow" is remembered per tool. Allowing a Read in a folder no longer lets a later Write, Edit or Bash with the same folder through on its own (answers remembered before are forgotten once). A prompt that was already answered is no longer remembered in place of a newer one.
- Router: topics are told apart by group as well as by number, so the same topic number in two forum groups no longer shares one session (and one conversation).
- Router: a message sent while its session is shutting down (`/restart`, idle stop, updates) is kept for the next session instead of being lost.
- Router: at capacity, extra messages no longer each stop another idle session while the first one is still exiting.
- Router: messages to and from sessions are no longer cut inside a character (Chinese, emoji) when the socket is busy, and a line split across reads is put back together.
- Router: when a session cannot be started (tmux fails), the chat is no longer told "starting" every 3 seconds; the router backs off, gives up after 3 tries and says so once.
- Router: checks no longer overlap when Telegram is slow (duplicate notices).
- Router: only allowed senders can revive a session that kept crashing, and a poll vote from someone not allowed no longer wakes a stopped session. Commands addressed to another bot (`/sessions@otherbot`, `/restart@otherbot`) are ignored.
- Carrying on after an interrupted turn: a session waiting for the user (a permission prompt, a question) is not asked to carry on; a session that came back as a new conversation, one in a topic closed meanwhile, or one the router restarted for not connecting is not asked either; a crash loop no longer announces a recovery before giving up; the 10-minute "only once" guard only covers the carried-on turn; the notices no longer hold up the router; main carries on in the direct message chat it last heard from; the carried-on turn shows typing and the status line.
- Questions (AskUserQuestion): quick taps on several questions or options no longer lose answers or deliver them twice, and a tap while the questions are still being sent no longer says "expired".
- The ⏹ Stop button and quick buttons work in plain groups for allowed members (they always said "not authorized").
- 👀 on a message in one chat no longer stays forever when another chat writes at the same time.
- `reply` with files and no text sends the files (it failed before sending anything).
- A photo whose download fails is skipped instead of being handed to Claude as an error page.
- A long rich reply that fails partway only sends the missing parts as plain text instead of repeating everything.
- The "Paired!" confirmation is sent once, not by every session.
- Scheduled messages: a repeating message no longer drifts a minute per failed send, and an outage skips that occurrence instead of deleting the whole series. A network error no longer causes a second, plain copy.
- Long text without spaces is never split inside an emoji.
- Command helper (`/new`, `/model`, `/usage`…): a long job no longer loses its lock to the next one, and a job that never gets the lock no longer runs anyway.

## [1.7.0] - 2026-11-20

### Added

- Carrying on after an interrupted turn (router mode): when a session dies while Claude is working (killed, crashed, or the host restarted), the router says so in the chat, brings the session back, and once it connects asks Claude to work out where the task stood and carry on, then tells the chat it is doing so. Claude is told not to blindly rerun a command that may have caused the interruption. Only once: a session cut off again within 10 minutes of carrying on does not carry on by itself, and the chat is told to send a message instead. Sessions that were idle, or that were stopped on purpose (`/restart`, idle stop, updates), are not asked to carry on. Sessions say what they understand in their hello (`can: ["resume"]`); for an older plugin the chat is asked to nudge Claude.

### Fixed

- `/restart` no longer restarts a session forever when the new process keeps failing or never connects: it starts it again once, then the usual crash and start-timeout handling (and its notice) takes over.
- A `/restart` question nobody answered, or one whose message could not be sent, no longer blocks every later `/restart` with "already restarting". A `/restart` sent while the session was stopping anyway now restarts it instead of leaving the status message at "Restarting".
- `/restart` and `/sessions` ignore edited messages: editing an old message into `/restart` restarted the session.
- Supervisor: after the supervisor was killed (SIGKILL, out of memory) its router kept running, and the next supervisor took it for another router and stopped the service. It now stops the router it left behind and carries on.
- Supervisor: a missing tmux session no longer restarts the tmux unit while its tmux server runs (which ended the sessions); the session is created in the running server, and the unit is restarted only when there is no server.
- Supervisor: the supervisor's own settings (`TELEGRAM_SUPERVISOR_*`) no longer reach the router and the Claude Code sessions.
- Supervisor: a version is remembered as good once its router has run a minute, not only when it exits by itself, so a service restart or stop no longer loses the version to fall back to.
- Launcher: Ctrl-C or SIGTERM stops it and the supervisor when run by hand (the supervisor now exits with 130 or 143 on those signals).
- `install.sh --service`: the tmux unit only ends a tmux session it created itself, so removing the service no longer ends someone else's `claude` session. Works from shells without `XDG_RUNTIME_DIR` (su, sudo -u) when the service is already running; honours `CLAUDE_CONFIG_DIR`; keeps the last line of a `.env` without a final newline intact; `claude auth status` no longer reads the piped script.
- Rich replies keep a wide table that has a header but no rows instead of dropping it.

## [1.6.1] - 2026-11-20

### Fixed

- `install.sh` checks that Claude Code is signed in (`claude auth status`). With `--service` it stops if not: a session the service starts would wait at the login screen, and before pairing nobody could be told on Telegram. Without `--service` it only warns.
- `install.sh --service` makes sure Claude Code trusts the working folder (or a folder above it). If it does not, the script opens Claude Code there once to answer the trust question; without a terminal it stops and says what to run.

## [1.6.0] - 2026-11-20

### Added

- Running as a service: `install.sh --service` sets up two systemd user services that start at boot: `claude-telegram-tmux` holds the tmux session the sessions run in, and `claude-telegram` runs `service/supervisor.ts`, which keeps the router running from the installed plugin version. A version whose router fails three times right after starting is replaced by the last version that ran fine, with a Telegram notice, until another version is installed. The supervisor refuses to start beside another supervisor or router, makes sure the tmux session exists, and is copied out of the plugin; it updates itself from a plugin version that has run for 10 minutes, and its launcher (`service/launcher.sh`) puts the previous copy back if a new one keeps failing. Restarting the service leaves the sessions running. `install.sh --remove-service` removes it.
- The router reads its settings from `.env` in the state directory too (the real environment wins), and sessions it starts use the bundled command helper unless `TELEGRAM_COMMAND_HELPER` is set.
- End-to-end tests for the supervisor and launcher (`test/supervisor.e2e.test.ts`).

## [1.5.1] - 2026-11-20

### Fixed

- A message that woke a stopped session could be lost: a session resumed after its last turn was cut off dropped the channel message it got while starting. For messages handed to Claude in the first 90 seconds after the server starts, the server now checks the session transcript 10 seconds later and hands the message over once more if it is not there. Nothing is resent when the transcript cannot be read.
- Every message handed to Claude is logged with its id, so a lost one shows where it went missing.

## [1.5.0] - 2026-11-20

### Added

- `/restart` (router mode) restarts the session of the chat or topic it is sent in and resumes its conversation, e.g. to load a plugin update right away or to unstick a session. An idle session restarts at once; while Claude is replying, buttons offer to wait for the reply to finish or to stop it now. The status message is edited to say when the session is back and which plugin version it runs. A session that ignores SIGTERM is killed after 15 seconds. Only allowlisted users can use it.
- End-to-end tests for the router (`test/router.e2e.test.ts`): a fake Bot API, a private tmux server and a stand-in for Claude Code. Skipped where tmux is not installed.

### Fixed

- The router reads tmux's output without a UTF-8 locale too. With `LANG` unset tmux printed the tabs of its format strings as `_`, so the router could not find the process of a session window. It now runs tmux with `-u`.

## [1.4.3] - 2026-11-20

### Changed

- Rich replies send a table as a list when its widest row is over 50 columns (CJK characters and emoji count two): on a phone, such a table was squeezed into narrow, hard-to-read columns. Two-column tables become `- **first**: second`, wider ones list the other cells as `header: cell` sub-items. Set the limit with `TELEGRAM_TABLE_MAX_WIDTH` (`0` keeps every table).

## [1.4.2] - 2026-11-20

### Changed

- The router looks for a newer plugin or Claude Code every 30 seconds instead of every 10 minutes, so it switches to a new version within half a minute of `claude plugin update`. Sessions still wait until they have been idle for five minutes. Where the `claude` path does not show the version, `claude --version` still runs at most every 10 minutes.

## [1.4.1] - 2026-11-20

### Fixed

- The router restarts a session whose process has exited but is still a zombie (not yet collected by tmux). It used to take the zombie for a running session and wait for it forever, so direct messages went unanswered until the router was restarted. On Linux the process state in `/proc/<pid>/stat` is now checked too (`lib/proc.ts`).

## [1.4.0] - 2026-11-20

### Added

- **`choose` tool**: Claude asks the user to pick from 2 to 12 options with a native Telegram poll (several answers by default, `multiple: false` for one). The vote reaches Claude as a channel message listing what was picked and what was not; withdrawing the vote is reported too. Works in direct messages and forum topics: each session keeps the polls it sent in `polls[-<slot>].json`, and the router hands a vote to the session that sent the poll, starting it if needed. Logic in `lib/polls.ts`.

## [1.3.2] - 2026-11-20

### Fixed

- Rich messages no longer turn "#1 merged" at the start of a line, list item or quote into a big heading. Telegram's rich Markdown, unlike GitHub's, needs no space after `#`; the plugin now escapes such a `#` (`escapeTightHashes` in `lib/format.ts`) in replies, edits, checklists and its own messages. Real headings and code blocks are unchanged.

## [1.3.1] - 2026-11-20

### Changed

- Dependencies: `@modelcontextprotocol/sdk` 1.32.0 → 1.32.2, `grammy` 1.41.1 → 1.46.0, `zod` 4.6.6 → 4.6.7. TypeScript stays on 5.x for now.
- CI uses `actions/checkout@v7`.
- Photo and document albums are built with their own types, which grammy 1.46 requires; an end-to-end test covers them.

## [1.3.0] - 2026-11-19

### Added

- **Take back a reaction shortcut** by removing the reaction. ❤ (remember) and 🔥 (do it without asking) wait 10 seconds before they reach Claude; removing the reaction in that time drops them. Removed within 30 minutes after that, Claude is asked to undo what it did; later, removing a reaction does nothing. `TELEGRAM_REACTION_HOLD_SEC` and `TELEGRAM_REACTION_UNDO_MIN` set the times, `"hold": true` in `reactions.json` holds other shortcuts too, and `/help` explains it. Logic in `lib/holds.ts`.

## [1.2.2] - 2026-11-19

### Changed

- No headings in rich messages: titles and section names are bold lines with an empty line around them (a blank Braille character, since Telegram drops blank lines), instead of headings, which show very big in Telegram (`/start`, `/help`, `/session`, `/doctor`, `/usage`, `/sessions`, the progress checklist).

## [1.2.1] - 2026-11-19

### Fixed

- `/sessions` is in the command menu (direct messages and topics) when the router runs. The router always answered it, but it never showed up in the menu.

## [1.2.0] - 2026-11-19

### Changed

- Longer command answers are spaced-out rich messages with headings and bold values, falling back to plain text: `/start`, `/help`, `/session` (with a context bar), `/doctor` (what needs attention first, passing checks folded away), `/usage` and `/sessions`. Short answers (`/status`, pickers, confirmations, pairing) stay plain text.
- `/usage` (built-in command helper) answers with a rich message: a bar and a 🟢 🟡 🔴 level per limit, translated titles, and reset times shown in the reader's own time zone with a countdown, instead of the panel's raw UTC text. Parsing and formatting are in `lib/usage.ts`.

## [1.1.0] - 2026-11-19

### Added

- **Chinese interface** and the groundwork for more languages: everything the bot itself shows (menus, `/help`, status line, checklists, buttons, permission prompts, failure alerts, `/doctor`, router and command-helper notices) is translated. `/language` switches it with buttons, for the server, the router, the hooks and the helper at once, and the command menu follows; `TELEGRAM_LANG` overrides it. Translations are in `plugins/telegram/locales/`.
- `help.<lang>.md` in the state directory replaces `/help` for one language.

## [1.0.0] - 2026-11-19

The first stable release. From here on, a breaking change to configuration, state files or tools means a new major version.

### Added

- **Failure alerts**: a `StopFailure` hook tells the chat when a turn ends on an API error (rate or usage limit, overload, expired login, billing...) with the error text and what to do, at most once every 10 minutes per error.
- **Always allow** on relayed permission prompts: the same kind of call is allowed for the rest of the conversation (up to 24 hours) through a `PermissionRequest` hook. Mode changes are never remembered.
- **Scheduled messages and reminders**: `schedule` and `scheduled` tools, one-off or daily / weekly, sent on time by the router (or the polling server) at no Claude usage.
- **Activity hook** for the live status and Stop: steps come from documented hooks as well as Claude Code's internal files, and Stop works outside tmux by ending the turn at the next tool call.
- **Retries** for Bot API calls on 429 (waiting `retry_after`), 5xx and, for calls that are safe to repeat, dropped connections.
- **`/doctor`** health check: access, file permissions, recent log errors, hooks, reminders, disk.
- **Leveled logging** to `logs/server-<slot>.log` and `router/router.log` with rotation and token redaction; `TELEGRAM_LOG_LEVEL`.
- `TELEGRAM_API_ROOT` for a self-hosted Bot API server.
- End-to-end tests against a fake Bot API server, strict type checking, Biome lint and a dependency audit in CI; Dependabot.

### Changed

- The progress tool also accepts `status` with todo-list names (`pending`, `in_progress`, `completed`).
- Server internals split into `core/` modules (configuration, access, permission relay, inbox, doctor) and pure helpers in `lib/`.
- Version numbers follow semver instead of `0.0.7-emoicu.N`.

### Fixed

- Errors that were silently swallowed (36 empty `catch` blocks) are logged.

### Security

- Upgraded dependencies with 76 known advisories (1 critical, 17 high), all in the MCP SDK's HTTP server transport, which this plugin does not use; `bun audit` now reports none.

## 0.0.7-emoicu.1 – 0.0.7-emoicu.42 - 2026-11-16 to 2026-11-18

Development versions on top of the upstream plugin v0.0.7.

- Quote-reply context, polling only in the session that loaded the plugin as a channel.
- Live work status (typing, status line or draft, Stop button), reaction status, progress checklists, rich replies, photo albums, message effects, times in the reader's time zone.
- Session commands from the chat: `/new`, `/model`, `/effort`, `/usage`, `/session`, `/help`; model and effort pickers.
- Questions (`AskUserQuestion`) and terminal-only prompts relayed to the chat.
- Reaction shortcuts and quick buttons.
- The multi-session router: one Claude Code session per forum topic, started on demand, resumed, stopped when idle, restarted after updates.
- Inbox pruning, Bot API timeouts, update pickup in running sessions, unit tests.

[1.7.0]: https://github.com/emoicu/claude-telegram/releases/tag/v1.7.0
[1.6.1]: https://github.com/emoicu/claude-telegram/releases/tag/v1.6.1
[1.6.0]: https://github.com/emoicu/claude-telegram/releases/tag/v1.6.0
[1.5.1]: https://github.com/emoicu/claude-telegram/releases/tag/v1.5.1
[1.5.0]: https://github.com/emoicu/claude-telegram/releases/tag/v1.5.0
[1.4.3]: https://github.com/emoicu/claude-telegram/releases/tag/v1.4.3
[1.4.2]: https://github.com/emoicu/claude-telegram/releases/tag/v1.4.2
[1.4.1]: https://github.com/emoicu/claude-telegram/releases/tag/v1.4.1
[1.4.0]: https://github.com/emoicu/claude-telegram/releases/tag/v1.4.0
[1.3.2]: https://github.com/emoicu/claude-telegram/releases/tag/v1.3.2
[1.3.1]: https://github.com/emoicu/claude-telegram/releases/tag/v1.3.1
[1.3.0]: https://github.com/emoicu/claude-telegram/releases/tag/v1.3.0
[1.2.2]: https://github.com/emoicu/claude-telegram/releases/tag/v1.2.2
[1.2.1]: https://github.com/emoicu/claude-telegram/releases/tag/v1.2.1
[1.2.0]: https://github.com/emoicu/claude-telegram/releases/tag/v1.2.0
[1.1.0]: https://github.com/emoicu/claude-telegram/releases/tag/v1.1.0
[1.0.0]: https://github.com/emoicu/claude-telegram/releases/tag/v1.0.0
