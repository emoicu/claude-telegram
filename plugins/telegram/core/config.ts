// Configuration shared by the channel server's modules: where state lives,
// the .env file, logging, and how this process was started (channel mode,
// router slot, forum topic). Importing it loads .env into process.env.

import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { claudeAncestor } from '../lib/ancestor.ts'
import { apiRoot, CLAUDE_DIR, ENV_FILE, loadEnvFile, STATE_DIR } from '../lib/env.ts'
import { translator } from '../lib/i18n.ts'
import { createLogger, parseLevel } from '../lib/log.ts'

const ACCESS_FILE = join(STATE_DIR, 'access.json')
const APPROVED_DIR = join(STATE_DIR, 'approved')

// Load ~/.claude/channels/telegram/.env into process.env. Real env wins.
// Plugin-spawned servers don't get an env block — this is where the token lives.
let envError: unknown
try {
  // Token is a credential — lock to owner. No-op on Windows (would need ACLs).
  chmodSync(ENV_FILE, 0o600)
  loadEnvFile()
} catch (err) {
  envError = err
}

// Leveled log to stderr and ~/.claude/channels/telegram/logs/server-<slot>.log.
// TELEGRAM_LOG_LEVEL=debug also shows errors that are expected and ignored.
const log = createLogger('telegram channel', {
  level: parseLevel(process.env.TELEGRAM_LOG_LEVEL),
  file: join(STATE_DIR, 'logs', `server-${process.env.TELEGRAM_SLOT || 'main'}.log`),
})
if (envError) log.debug(`could not read ${ENV_FILE}`, envError)

/** Log an error that the code deliberately carries on after. A missing file is
 *  normal (debug); anything else is worth a warning. */
function ignored(what: string, err: unknown): void {
  const code = (err as { code?: unknown })?.code
  if (code === 'ENOENT' || code === 'ESRCH') log.debug(what, err)
  else log.warn(what, err)
}

const TOKEN = process.env.TELEGRAM_BOT_TOKEN
const STATIC = process.env.TELEGRAM_ACCESS_MODE === 'static'
const INBOX_DIR = join(STATE_DIR, 'inbox')
const PID_FILE = join(STATE_DIR, 'bot.pid')

// LOCAL PATCH: only poll Telegram when this session actually loaded us as a
// channel. The plugin is enabled user-wide, so every Claude Code session on
// the host (background `claude --bg` sessions, an ad-hoc `claude` over SSH…)
// spawns this server too. Without this check each of them would SIGTERM the
// real channel's poller below and steal the bot token.
//
// Detection walks up the process tree to the owning Claude Code process and
// looks for `--channels` / `--dangerously-load-development-channels` naming
// this plugin. TELEGRAM_CHANNEL_MODE=always|never overrides; if no Claude
// ancestor is found we fall back to polling (upstream behaviour).
function detectChannelMode(): { poll: boolean; reason: string; claudePid?: number } {
  const override = process.env.TELEGRAM_CHANNEL_MODE
  if (override === 'always') {
    // TELEGRAM_CLAUDE_PID names the owning Claude Code process when it cannot be found (tests).
    const pid = Number(process.env.TELEGRAM_CLAUDE_PID) || undefined
    return { poll: true, reason: 'TELEGRAM_CHANNEL_MODE=always', ...(pid ? { claudePid: pid } : {}) }
  }
  if (override === 'never') return { poll: false, reason: 'TELEGRAM_CHANNEL_MODE=never' }
  const claude = claudeAncestor()
  if (!claude) return { poll: true, reason: 'no Claude Code ancestor found, polling as upstream does' }
  const { pid, isChannel } = claude
  return {
    poll: isChannel,
    reason: isChannel ? `channel enabled in claude pid=${pid}` : `claude pid=${pid} did not load telegram as a channel`,
    claudePid: pid,
  }
}
const channelMode = detectChannelMode()

// LOCAL PATCH: router mode. With TELEGRAM_ROUTER_SOCKET set, router.ts is the
// only process polling Telegram; it starts one Claude Code session per forum
// topic (plus `main` for direct messages) and forwards each session the raw
// updates for its topic over a unix socket. This server then feeds them to
// grammy with bot.handleUpdate() instead of polling, so every handler below
// works unchanged. Sending still goes straight to the Bot API.
//   TELEGRAM_SLOT          name of this session's slot (default "main")
//   TELEGRAM_TOPIC_CHAT    forum group this session is bound to
//   TELEGRAM_TOPIC_THREAD  message_thread_id of its topic
const ROUTER_SOCKET = process.env.TELEGRAM_ROUTER_SOCKET || undefined
const SLOT = process.env.TELEGRAM_SLOT || 'main'
const TOPIC_CHAT = process.env.TELEGRAM_TOPIC_CHAT || undefined
const TOPIC_THREAD = Number(process.env.TELEGRAM_TOPIC_THREAD) || undefined
const routed = channelMode.poll && !!ROUTER_SOCKET

const API_ROOT = apiRoot()

export {
  ACCESS_FILE, API_ROOT, APPROVED_DIR, channelMode, CLAUDE_DIR, ENV_FILE, ignored, INBOX_DIR, log, PID_FILE, ROUTER_SOCKET, routed, SLOT,
  STATE_DIR, STATIC, TOKEN, TOPIC_CHAT, TOPIC_THREAD,
}

/** Translator for what the bot shows in the chat (lib/i18n.ts, /language). */
export const t = translator(STATE_DIR)
