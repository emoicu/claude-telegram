#!/usr/bin/env bun
/**
 * Multi-session router for the Telegram channel plugin.
 *
 * One bot, many Claude Code sessions: direct messages go to the `main`
 * session, and each topic of a forum group gets a session of its own. The
 * router is the only process polling Telegram (one token allows one poller).
 * It starts sessions on demand in tmux windows, resumes the topic's previous
 * conversation with --resume, stops sessions that sit idle, and caps how many
 * run at once from the host's free memory and CPU load.
 *
 * Sessions run server.ts in router mode (TELEGRAM_ROUTER_SOCKET): it
 * connects back over a unix socket, says which slot it is, and receives the
 * raw Telegram updates for that slot. Sending goes straight to the Bot API.
 *
 * Run inside a tmux session (sessions open as windows of it):
 *   tmux new-session -s claude 'bun router.ts'
 *
 * Environment (all optional):
 *   TELEGRAM_ROUTER_TMUX        tmux session for the windows (default: current, else "claude")
 *   TELEGRAM_ROUTER_CLAUDE      command that starts Claude Code with this plugin as a channel
 *                               (default: claude --dangerously-load-development-channels plugin:telegram@emoicu-plugins)
 *   TELEGRAM_ROUTER_MAIN_CWD    working directory of the main session (default: cwd)
 *   TELEGRAM_ROUTER_PROJECTS    a topic named like a folder in here works in that folder (default: main cwd)
 *   TELEGRAM_ROUTER_IDLE_MIN    stop a topic session idle this long (default 30)
 *   TELEGRAM_ROUTER_MAX         hard cap on running sessions (default: no cap besides resources)
 *   TELEGRAM_ROUTER_RESERVE_MB  memory always left free (default: max(1024, 20% of RAM))
 *   TELEGRAM_ROUTER_SESSION_MB  memory per session until one is measured (default 500)
 *   TELEGRAM_ROUTER_PROMPT_SNAPSHOT  passed as --system-prompt-snapshot (default off, so a resumed
 *                               conversation gets the current plugin instructions; empty: Claude's default)
 *   TELEGRAM_ROUTER_SELF_UPDATE 1: exit once a newer version of this plugin is installed, for a
 *                               supervisor loop that restarts the router from the newest copy
 *                               (service/supervisor.ts)
 *   TELEGRAM_ROUTER_WAIT_SEC    a session "waiting" this long has its screen read; a dialog only the terminal
 *                               shows (the usage-limit menu, say) is sent to the chat with a button per option
 *                               (default 10)
 *   TELEGRAM_ROUTER_STUCK_SEC   the same for a session that has left a message unanswered without going
 *                               "waiting" (default 60)
 *   TELEGRAM_ROUTER_CHANGELOG   where to read Claude Code's changelog, sent to the chat after main
 *                               restarts for a Claude Code update, translated by the session when
 *                               the bot's language is not English (default: the CHANGELOG.md of
 *                               github.com/anthropics/claude-code; "off": do not send it)
 * These can also be set in the state dir's .env. Sessions get the TELEGRAM_* settings, and
 * TELEGRAM_COMMAND_HELPER defaults to builtin there.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, homedir, loadavg } from 'node:os'
import { basename, join } from 'node:path'
import type { Socket } from 'bun'
import { createLogger, parseLevel } from './lib/log.ts'
import { mdList, mdSpaced, plainMarkdown } from './lib/format.ts'
import { type Key, translator } from './lib/i18n.ts'
import { retryDelayMs } from './lib/retry.ts'
import { deliverDue, scheduleDir, scheduledSender } from './lib/schedule.ts'
import { pollFileSlot } from './lib/polls.ts'
import { descendsFrom, isAlive, memInfoMB, parentsFromPs } from './lib/proc.ts'
import { isNewer } from './lib/version.ts'
import { groupSenderAllowed } from './lib/access.ts'
import { changelogMessage, releasesBetween } from './lib/changelog.ts'
import { type DialogKind, dialogKind, hasInputBox, html, keysFor, menuKey, readScreen, resetOf, rowsOf, type Screen } from './lib/menu.ts'

// ---- config ---------------------------------------------------------------

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
const STATE_DIR = process.env.TELEGRAM_STATE_DIR ?? join(CLAUDE_DIR, 'channels', 'telegram')
// Settings can live in the state dir's .env next to the token (real env
// wins), so a service needs no wrapper script to set them.
try {
  for (const line of readFileSync(join(STATE_DIR, '.env'), 'utf8').split('\n')) {
    const m = /^(\w+)=(.*)$/.exec(line)
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!
  }
} catch {
  // No .env: readToken() below says so if the token is missing too.
}
const ROUTER_DIR = join(STATE_DIR, 'router')
/** Translator for what the router posts (/language). */
const t = translator(STATE_DIR)
const SOCKET = join(STATE_DIR, 'router.sock')
const SLOTS_FILE = join(ROUTER_DIR, 'slots.json')
const QUEUE_FILE = join(ROUTER_DIR, 'queue.json')
/** Updates kept per session while it is not running; more are dropped. */
const QUEUE_MAX = 200
/** Of those, at most this many from strangers (pairing mode, one each). */
const STRANGERS_MAX = 20
const LOG_FILE = join(ROUTER_DIR, 'router.log')
const OFFSET_FILE = join(ROUTER_DIR, 'offset')

const CLAUDE_CMD = (
  process.env.TELEGRAM_ROUTER_CLAUDE ??
  'claude --dangerously-load-development-channels plugin:telegram@emoicu-plugins'
).split(/\s+/).filter(Boolean)
// tmux runs the command without a shell, so resolve it against our PATH now.
CLAUDE_CMD[0] = Bun.which(CLAUDE_CMD[0]!) ?? CLAUDE_CMD[0]!
const MAIN_CWD = process.env.TELEGRAM_ROUTER_MAIN_CWD ?? process.cwd()
const PROJECTS = process.env.TELEGRAM_ROUTER_PROJECTS ?? MAIN_CWD
const IDLE_MS = Number(process.env.TELEGRAM_ROUTER_IDLE_MIN ?? 30) * 60_000
const MAX_SESSIONS = Number(process.env.TELEGRAM_ROUTER_MAX ?? 0)
const SESSION_MB_DEFAULT = Number(process.env.TELEGRAM_ROUTER_SESSION_MB ?? 500)
const TICK_MS = 3000
const QUICK_EXIT_MS = 60_000 // a session that dies sooner than this "crashed quickly"
const MAX_QUICK_EXITS = 3 // then stop restarting it and tell the user
const DIALOG_WINDOW_MS = 120_000 // look for the development-channels dialog this long
const START_TIMEOUT_MS = 120_000 // a session that has not connected by then is stuck
const WAIT_MS = (Number(process.env.TELEGRAM_ROUTER_WAIT_SEC) || 10) * 1000 // a session "waiting" this long gets its screen looked at
const STUCK_MS = (Number(process.env.TELEGRAM_ROUTER_STUCK_SEC) || 60) * 1000 // so does one that left a message unanswered this long
const START_RETRY_MAX_MS = 5 * 60_000 // longest wait between attempts to open a session's tmux window
const START_FAILURES_TOLD = 3 // then stop trying to open a session's window and tell its chat
const MAX_SOCKET_LINE = 16 * 1024 * 1024 // a session's line longer than this is dropped
// The two update timings can be shortened for tests.
const UPDATE_CHECK_MS = Number(process.env.TELEGRAM_ROUTER_UPDATE_CHECK_MS) || 30_000 // how often to look for a newer plugin or Claude Code on disk
const VERSION_RUN_MS = Number(process.env.TELEGRAM_ROUTER_VERSION_RUN_MS) || 10 * 60_000 // how often to run `claude --version` when its path does not tell
const UPDATE_IDLE_MS = Number(process.env.TELEGRAM_ROUTER_UPDATE_IDLE_MS ?? 5 * 60_000) // restart an outdated session only after this much quiet
// Claude Code records a conversation's system prompt (plugin instructions
// included) once and replays it on --resume; off renders it fresh, so a
// session resumed after a plugin update follows the new instructions.
// Measured: the prompt cache still hits across resumes with it off.
const PROMPT_SNAPSHOT = process.env.TELEGRAM_ROUTER_PROMPT_SNAPSHOT ?? 'off'
const SELF_UPDATE = process.env.TELEGRAM_ROUTER_SELF_UPDATE === '1'
const PLUGIN_ID = /plugin:(\S+)/.exec(CLAUDE_CMD.join(' '))?.[1]

function tmuxSessionName(): string {
  if (process.env.TELEGRAM_ROUTER_TMUX) return process.env.TELEGRAM_ROUTER_TMUX
  if (process.env.TMUX) {
    try {
      return tmux('display-message', '-p', '#{session_name}').trim()
    } catch (err) {
      ignored('read the tmux session name', err)
    }
  }
  return 'claude'
}

function readToken(): string {
  if (process.env.TELEGRAM_BOT_TOKEN) return process.env.TELEGRAM_BOT_TOKEN
  for (const line of readFileSync(join(STATE_DIR, '.env'), 'utf8').split('\n')) {
    const m = /^TELEGRAM_BOT_TOKEN=(.*)$/.exec(line)
    if (m) return m[1]!.trim()
  }
  throw new Error(`no TELEGRAM_BOT_TOKEN in ${STATE_DIR}/.env`)
}

const TOKEN = readToken()

// ---- small utilities ------------------------------------------------------

mkdirSync(ROUTER_DIR, { recursive: true, mode: 0o700 })

// Leveled log to stderr and router/router.log (rotated at 1 MiB).
// TELEGRAM_LOG_LEVEL=debug also shows errors that are expected and ignored.
const logger = createLogger('telegram router', { level: parseLevel(process.env.TELEGRAM_LOG_LEVEL), file: LOG_FILE })

function log(msg: string): void {
  logger.info(msg)
}

/** Log an error the router deliberately carries on after: a missing file or a
 *  missing tmux target is normal (debug); anything else is a warning. */
function ignored(what: string, err: unknown): void {
  const code = (err as { code?: unknown })?.code
  const text = String((err as { message?: unknown })?.message ?? err)
  if (code === 'ENOENT' || code === 'ESRCH' || /can't find|no server running|not found/i.test(text)) logger.debug(what, err)
  else logger.warn(what, err)
}

function tmux(...args: string[]): string {
  // -u: without a UTF-8 locale (LANG unset, as under some service managers)
  // tmux prints the tabs of our -F formats as "_" and we could not read them.
  return execFileSync('tmux', ['-u', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
// Bot API base URL: a self-hosted Bot API server, or a fake one in tests.
const API_ROOT = (process.env.TELEGRAM_API_ROOT || 'https://api.telegram.org').replace(/\/+$/, '')

async function api(method: string, body: Record<string, unknown> = {}): Promise<any> {
  // A half-dead connection would otherwise hang the poll loop for good:
  // allow a long poll its own timeout plus some slack, anything else 30s.
  const limit = method === 'getUpdates' ? (Number(body.timeout ?? 0) + 20) * 1000 : 30_000
  for (let attempt = 0; ; attempt++) {
    let json: any
    try {
      const res = await fetch(`${API_ROOT}/bot${TOKEN}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(limit),
      })
      json = await res.json().catch(() => ({ ok: false, error_code: res.status, description: `HTTP ${res.status}` }))
    } catch (err) {
      // Rate limits, server errors and dropped connections are retried
      // (see lib/retry.ts); the poll loop handles getUpdates itself.
      const delay = retryDelayMs(method, attempt, { network: true })
      if (delay == null) throw err
      logger.debug(`${method}: ${err}, retrying in ${delay} ms`)
      await sleep(delay)
      continue
    }
    if (json.ok) return json.result
    const delay = retryDelayMs(method, attempt, { status: json.error_code, retryAfter: json.parameters?.retry_after })
    if (delay == null) throw Object.assign(new Error(`${method}: ${json.description}`), { code: json.error_code })
    logger.warn(`${method}: ${json.error_code} ${json.description}, retrying in ${delay} ms`)
    await sleep(delay)
  }
}

/** Fire-and-forget message to a slot's chat (its topic, or every allowlisted DM for main). */
async function notify(slot: Slot, text: string, loud = false, extra: Record<string, unknown> = {}): Promise<number | undefined> {
  const chats = slot.chat ? [slot.chat] : loadAccess().allowFrom
  let id: number | undefined
  for (const chat_id of chats) {
    try {
      const sent = await api('sendMessage', {
        chat_id,
        text,
        ...(slot.thread ? { message_thread_id: slot.thread } : {}),
        disable_notification: !loud,
        ...extra,
      })
      id ??= sent.message_id
    } catch (err) {
      log(`notify ${slot.name} failed: ${err}`)
    }
  }
  return id
}

type Access = { dmPolicy: string; allowFrom: string[]; groups: Record<string, { allowFrom?: string[] }> }
function loadAccess(): Access {
  try {
    const a = JSON.parse(readFileSync(join(STATE_DIR, 'access.json'), 'utf8'))
    return { dmPolicy: String(a.dmPolicy ?? 'pairing'), allowFrom: (a.allowFrom ?? []).map(String), groups: a.groups ?? {} }
  } catch {
    return { dmPolicy: 'pairing', allowFrom: [], groups: {} }
  }
}

/** May this user use this group? The same rule as the channel server's gate. */
function allowedInGroup(chatId: string, userId: string): boolean {
  return groupSenderAllowed(loadAccess(), chatId, userId)
}

// ---- slots ----------------------------------------------------------------

type Slot = {
  name: string // "main" or "t<thread id>"
  chat?: string // forum group id (topic slots)
  thread?: number // message_thread_id (topic slots)
  title?: string
  cwd: string
  sessionId?: string // last Claude session, resumed on the next start
  lastActive: number
  pinned?: boolean // never stopped for being idle (main)
  closed?: boolean // topic closed in Telegram
  busy?: boolean // Claude was working at the last tick
  lastChat?: string // where its last message came from (main: a direct message chat)
  interrupted?: number // when it died mid-turn; it is asked to carry on once it connects
  carriedOnAt?: number // when it was last asked to carry on
}

type Runtime = {
  pid?: number
  startedAt: number
  stopping?: boolean
  dialogDone?: boolean
  status?: string
  version?: string // Claude Code version the session runs
  updateTo?: string // stopped to pick up this update (e.g. "Claude Code 2.1.330")
  updateCode?: { from: string; to: string } // that update is of Claude Code, from this version to that
  changelog?: { from: string; to: string } // once back, send what changed in Claude Code between these
  plugin?: string // plugin version its server.ts runs, from its hello
  can?: string[] // what its server.ts understands beyond updates, from its hello
  resumedConversation?: boolean // this process was started with --resume
  updateNotice?: boolean // the chat was told it restarts for an update
  rssMB?: number
  quickExits: number
  gaveUp?: boolean
  connected?: boolean // has said hello since it started
  startRetried?: boolean // already restarted once for not connecting
  sock?: Socket<SockData>
  queue: unknown[]
  queueFullLogged?: boolean // said once that the queue is full
  queueFullTold: Set<string> // chats told their message was dropped for a full queue
  queuedStrangers: Set<string> // strangers with a message in the queue (pairing mode)
  startNotice?: { chat: string; id: number }
  queuedNotice?: boolean
  restart?: Restart // a /restart in progress
  makingRoom?: boolean // stopped to free room for another session, not gone yet
  startFailures?: number // tmux could not open its window this many times in a row
  retryStartAt?: number // after such a failure, do not try again before this
  waitingSince?: number // when Claude Code last went "waiting" (a dialog, a prompt)
  unanswered?: number // when a message reached it that Claude has not started working on
  unansweredCount?: number // messages that reached it since then
  screenRead?: boolean // its screen was read during this wait
  menu?: Menu // a dialog shown in the chat, its buttons live
}

/** A terminal dialog shown in the chat: what it was, and the messages with its buttons. */
type Menu = { key: string; screen: Screen; text: string; since: number; messages: { chat: string; id: number }[] }

/** A /restart: where to report, and how far it got. */
type Restart = {
  chat: string
  thread?: number
  message?: number // the status message, edited as it goes
  whenIdle?: boolean // waiting for the current reply to finish
  stopped?: boolean // the old process was told to exit
  relaunched?: boolean // the new one was started, not connected yet
  resumed?: boolean // the new one resumes the conversation
}

/** Per connection: the slot it said it is, output not written yet (bytes:
 *  sock.write() counts bytes), and a partial input line. */
type SockData = { slot?: string; pid?: number; out: Uint8Array[]; in: string; decoder: TextDecoder }

const slots = new Map<string, Slot>()
const rt = new Map<string, Runtime>()
let dirty = false

function runtime(name: string): Runtime {
  let r = rt.get(name)
  if (!r) {
    r = { startedAt: 0, quickExits: 0, queue: [], queueFullTold: new Set(), queuedStrangers: new Set() }
    rt.set(name, r)
  }
  return r
}

function loadSlots(): void {
  try {
    for (const s of JSON.parse(readFileSync(SLOTS_FILE, 'utf8')) as Slot[]) slots.set(s.name, s)
  } catch (err) {
    ignored('load slots.json', err)
  }
  if (!slots.has('main')) slots.set('main', { name: 'main', cwd: MAIN_CWD, lastActive: Date.now(), pinned: true })
  const main = slots.get('main')!
  main.pinned = true
  // A planned restart (tg-restart-claude) leaves the session to resume here.
  for (const f of ['resume-once', 'last-session']) {
    const p = join(STATE_DIR, f)
    try {
      const sid = readFileSync(p, 'utf8').trim()
      if (f === 'resume-once') rmSync(p)
      if (sid && !main.sessionId) main.sessionId = sid
      if (sid && f === 'resume-once') main.sessionId = sid
    } catch (err) {
      ignored(`read ${f}`, err)
    }
  }
}

function saveSlots(): void {
  if (!dirty) return
  dirty = false
  const tmp = `${SLOTS_FILE}.tmp`
  writeFileSync(tmp, `${JSON.stringify([...slots.values()], null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, SLOTS_FILE)
}

/** The slot of a forum topic. Topic numbers are per group, so a slot is
 *  found by group and topic, never by its name alone. */
function findTopicSlot(chat: string, thread: number): Slot | undefined {
  for (const s of slots.values()) if (s.chat === chat && s.thread === thread) return s
  return undefined
}

/** A free name for a new topic slot: "t<thread>" as older routers named
 *  them, or with the group's last digits when another group has that topic. */
function topicSlotName(chat: string, thread: number): string {
  const base = `t${thread}`
  const digits = chat.replace(/\D/g, '')
  for (const name of [base, `${base}-${digits.slice(-4)}`, `${base}-${digits}`]) if (!slots.has(name)) return name
  for (let i = 2; ; i++) if (!slots.has(`${base}-${digits}-${i}`)) return `${base}-${digits}-${i}`
}

/**
 * The slot of a topic. `title` comes from a creation or rename event sent by
 * someone allowed in the group, and always wins; `fallback`, the name a
 * plain message's quoted opening message carries, only names a slot that has
 * none yet (it is the original name, so it must not undo a later rename).
 */
function topicSlot(chat: string, thread: number, title?: string, fallback?: string): Slot {
  let s = findTopicSlot(chat, thread)
  if (!s) {
    const name = topicSlotName(chat, thread)
    title ??= fallback
    s = { name, chat, thread, cwd: cwdFor(title), title, lastActive: Date.now() }
    slots.set(name, s)
    dirty = true
    log(`new topic slot ${name}${title ? ` "${title}"` : ''} → ${s.cwd}`)
  } else if ((title && s.title !== title) || (!s.title && fallback)) {
    s.title = title ?? fallback
    renameWindow(s)
    dirty = true
  }
  return s
}

/** A topic named like a folder in PROJECTS works in that folder. */
function cwdFor(title?: string): string {
  if (title && /^[\w.-]+$/.test(title) && !title.startsWith('.')) {
    const dir = join(PROJECTS, title)
    try {
      if (statSync(dir).isDirectory()) return dir
    } catch (err) {
      ignored(`check folder ${dir}`, err)
    }
  }
  return PROJECTS
}

const validSession = (sid?: string): sid is string =>
  !!sid && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sid) &&
  (() => {
    try {
      return execFileSync('sh', ['-c', `ls "$1"/projects/*/"$2".jsonl`, 'sh', CLAUDE_DIR, sid], {
        stdio: ['ignore', 'pipe', 'ignore'],
      }).length > 0
    } catch {
      return false
    }
  })()

// ---- processes and resources ----------------------------------------------

// A zombie (exited, not yet collected by tmux) counts as gone, so the session
// is restarted instead of waited for (lib/proc.ts).
const alive = (pid?: number) => isAlive(pid)

function sessionFile(pid: number): { sessionId?: string; status?: string } | undefined {
  try {
    return JSON.parse(readFileSync(join(CLAUDE_DIR, 'sessions', `${pid}.json`), 'utf8'))
  } catch {
    return undefined
  }
}

/** RSS in MB of each pid's whole process tree (Claude plus its MCP servers). */
function treeRss(pids: number[]): Map<number, number> {
  const out = new Map<number, number>()
  let table: string
  try {
    table = execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
  } catch {
    return out
  }
  const kids = new Map<number, number[]>()
  const rss = new Map<number, number>()
  for (const line of table.split('\n')) {
    const [pid, ppid, kb] = line.trim().split(/\s+/).map(Number)
    if (!pid) continue
    rss.set(pid, kb ?? 0)
    if (!kids.has(ppid!)) kids.set(ppid!, [])
    kids.get(ppid!)!.push(pid)
  }
  for (const root of pids) {
    let total = 0
    const stack = [root]
    while (stack.length) {
      const p = stack.pop()!
      total += rss.get(p) ?? 0
      stack.push(...(kids.get(p) ?? []))
    }
    out.set(root, Math.round(total / 1024))
  }
  return out
}

const running = () => [...slots.values()].filter(s => alive(runtime(s.name).pid))

function sessionCostMB(): number {
  const measured = running().map(s => runtime(s.name).rssMB ?? 0).filter(x => x > 0)
  if (!measured.length) return SESSION_MB_DEFAULT
  return Math.max(...measured, measured.reduce((a, b) => a + b, 0) / measured.length)
}

/** Room for one more session, keeping the reserve free and the CPU unsaturated? */
function capacity(): { ok: boolean; why: string; limit: number } {
  const mem = memInfoMB()
  const reserve = Number(process.env.TELEGRAM_ROUTER_RESERVE_MB ?? Math.max(1024, mem.total * 0.2))
  const cost = sessionCostMB()
  const n = running().length
  // Sessions that fit in memory right now, counting the ones already running.
  const limitMem = n + Math.max(0, Math.floor((mem.available - reserve) / cost))
  const limit = MAX_SESSIONS > 0 ? Math.min(MAX_SESSIONS, limitMem) : limitMem
  if (n >= limit) {
    return { ok: false, why: t('routerWhyMemory', { free: Math.round(mem.available), reserve: Math.round(reserve), cost: Math.round(cost) }), limit }
  }
  const load = loadavg()[0]!
  const cores = cpus().length
  if (load > cores * 2) return { ok: false, why: t('routerWhyCpu', { load: load.toFixed(1), cores }), limit }
  return { ok: true, why: '', limit }
}

// ---- starting and stopping sessions ---------------------------------------

const TMUX_SESSION = tmuxSessionName()

/**
 * The tmux window of a slot. Windows are tagged with the user option @slot,
 * so their visible names can carry the topic title (and change with it).
 * Untagged windows named exactly like the slot are from older routers.
 */
function windowOf(name: string): { id: string; pid: number } | undefined {
  try {
    const out = tmux('list-windows', '-t', TMUX_SESSION, '-F', '#{window_id}\t#{@slot}\t#{window_name}\t#{pane_pid}')
    for (const line of out.split('\n')) {
      const [id, tag, wname, pid] = line.split('\t')
      if (id && (tag === name || (!tag && wname === name))) return { id, pid: Number(pid) }
    }
  } catch (err) {
    ignored('list tmux windows', err)
  }
  return undefined
}
const windowPid = (name: string) => windowOf(name)?.pid
const windowTarget = (name: string) => windowOf(name)?.id ?? `${TMUX_SESSION}:${name}`

/** Visible window name: "t11-test" for topics, "main" for the DM session. */
function displayName(slot: Slot): string {
  if (!slot.title) return slot.name
  // tmux targets use ":" and "." as separators; keep names short.
  const title = slot.title.replace(/[\s:.]+/g, '-').replace(/^-+|-+$/g, '')
  return title ? `${slot.name}-${[...title].slice(0, 20).join('')}` : slot.name
}

function renameWindow(slot: Slot): void {
  const w = windowOf(slot.name)
  if (!w) return
  try {
    tmux('rename-window', '-t', w.id, displayName(slot))
    tmux('set-option', '-w', '-t', w.id, '@slot', slot.name)
  } catch (err) {
    ignored('tag tmux window', err)
  }
}

/** Environment for a session: our TELEGRAM_* settings plus its slot binding. */
function sessionEnv(slot: Slot): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v == null) continue
    // The router's and the service supervisor's own settings stay out of the sessions.
    if (k.startsWith('TELEGRAM_ROUTER_') || k.startsWith('TELEGRAM_SUPERVISOR_') || k === 'TELEGRAM_BOT_TOKEN') continue
    if (k.startsWith('TELEGRAM_') || k === 'PATH' || k === 'LANG') env[k] = v
  }
  env.TELEGRAM_ROUTER_SOCKET = SOCKET
  env.TELEGRAM_SLOT = slot.name
  // Every session runs in a tmux window, so the bundled helper can serve
  // /new, /usage, /model and /effort.
  env.TELEGRAM_COMMAND_HELPER ??= 'builtin'
  if (slot.chat && slot.thread) {
    env.TELEGRAM_TOPIC_CHAT = slot.chat
    env.TELEGRAM_TOPIC_THREAD = String(slot.thread)
    if (slot.title) env.TELEGRAM_TOPIC_TITLE = slot.title
  }
  return env
}

/**
 * After the plugin's MCP server fails to start once, Claude Code remembers it
 * in mcp-needs-auth-cache.json and later sessions skip it for a while, so a
 * new session would never connect. Forget that before every start.
 */
function clearFailedMark(): void {
  const file = join(CLAUDE_DIR, 'mcp-needs-auth-cache.json')
  try {
    const cache = JSON.parse(readFileSync(file, 'utf8'))
    const keys = Object.keys(cache).filter(k => /^plugin:telegram:/.test(k))
    if (!keys.length) return
    for (const k of keys) delete cache[k]
    writeFileSync(file, JSON.stringify(cache))
    log(`cleared failed-start mark for ${keys.join(', ')}`)
  } catch (err) {
    ignored('clear failed-start mark', err)
  }
}

async function start(slot: Slot): Promise<void> {
  const r = runtime(slot.name)
  if (alive(r.pid)) return
  const stale = windowOf(slot.name)
  if (stale) {
    try {
      tmux('kill-window', '-t', stale.id)
    } catch (err) {
      ignored('kill stale tmux window', err)
    }
  }
  clearFailedMark()
  const resume = validSession(slot.sessionId) ? ['--resume', slot.sessionId!] : []
  if (slot.sessionId && !resume.length) log(`${slot.name}: session ${slot.sessionId} is gone, starting fresh`)
  const args = ['new-window', '-d', '-P', '-F', '#{window_id}', '-t', `${TMUX_SESSION}:`, '-n', displayName(slot), '-c', existsSync(slot.cwd) ? slot.cwd : MAIN_CWD]
  for (const [k, v] of Object.entries(sessionEnv(slot))) args.push('-e', `${k}=${v}`)
  args.push(...CLAUDE_CMD, ...(PROMPT_SNAPSHOT ? ['--system-prompt-snapshot', PROMPT_SNAPSHOT] : []), ...resume)
  try {
    const id = tmux(...args).trim()
    tmux('set-option', '-w', '-t', id, '@slot', slot.name)
  } catch (err) {
    // Back off instead of trying (and announcing it) at every tick.
    const failures = (r.startFailures ?? 0) + 1
    const delay = Math.min(TICK_MS * 2 ** (failures - 1), START_RETRY_MAX_MS)
    Object.assign(r, { startFailures: failures, retryStartAt: Date.now() + delay })
    log(`${slot.name}: tmux new-window failed (${failures} in a row, next try in ${Math.round(delay / 1000)}s): ${err}`)
    if (failures >= START_FAILURES_TOLD) {
      // Tell the chat once and stop trying until someone writes to it again.
      r.gaveUp = true
      await notify(slot, t('routerStartFailed'))
    }
    return
  }
  r.startFailures = undefined
  r.retryStartAt = undefined
  const pid = windowPid(slot.name)
  Object.assign(r, { pid, startedAt: Date.now(), stopping: false, dialogDone: false, status: undefined, queuedNotice: false, connected: false, resumedConversation: resume.length > 0 })
  slot.lastActive = Date.now()
  dirty = true
  log(`${slot.name}: started pid ${pid}${resume.length ? ` resuming ${slot.sessionId}` : ' (new session)'} in ${slot.cwd}`)
}

function stop(slot: Slot, why: string): void {
  const r = runtime(slot.name)
  if (!alive(r.pid)) return
  r.stopping = true
  log(`${slot.name}: stopping pid ${r.pid} (${why})`)
  try {
    process.kill(r.pid!, 'SIGTERM')
  } catch (err) {
    ignored(`stop ${slot.name}`, err)
  }
}

/** Press Enter on Claude Code's "Loading development channels" dialog. */
function confirmDialog(slot: Slot, r: Runtime): void {
  if (r.dialogDone || Date.now() - r.startedAt > DIALOG_WINDOW_MS) return
  let screen = ''
  try {
    screen = tmux('capture-pane', '-p', '-t', windowTarget(slot.name))
  } catch {
    return
  }
  if (screen.includes('Loading development channels') && screen.includes('I am using this for local development')) {
    try {
      tmux('send-keys', '-t', windowTarget(slot.name), 'Enter')
      r.dialogDone = true
      log(`${slot.name}: confirmed the development-channels dialog`)
    } catch (err) {
      ignored('confirm the development-channels dialog', err)
    }
  }
}

// ---- delivery -------------------------------------------------------------

const encoder = new TextEncoder()

/** A session that stopped reading has this much waiting for it at most; then it is let go. */
const MAX_SOCKET_BACKLOG = 64 * 1024 * 1024

function send(sock: Socket<SockData>, obj: unknown): void {
  sock.data.out.push(encoder.encode(`${JSON.stringify(obj)}\n`))
  flush(sock)
  if (sock.data.out.length > 1 && sock.data.out.reduce((n, b) => n + b.length, 0) > MAX_SOCKET_BACKLOG) {
    logger.warn(`${sock.data.slot ?? 'a session'}: over ${MAX_SOCKET_BACKLOG >> 20} MiB not read, closing its connection`)
    sock.data.out = []
    sock.end()
  }
}

/** Write what the socket takes; the rest waits for drain. */
function flush(sock: Socket<SockData>): void {
  const out = sock.data.out
  while (out.length) {
    const head = out[0]!
    const n = sock.write(head)
    if (n >= head.length) {
      out.shift()
      continue
    }
    if (n > 0) out[0] = head.subarray(n)
    return
  }
}

/** Updates waiting for a session survive a router restart. */
function saveQueue(): void {
  const all: Record<string, unknown[]> = {}
  for (const [name, r] of rt) if (r.queue.length) all[name] = r.queue
  try {
    if (Object.keys(all).length) {
      writeFileSync(`${QUEUE_FILE}.tmp`, JSON.stringify(all), { mode: 0o600 })
      renameSync(`${QUEUE_FILE}.tmp`, QUEUE_FILE)
    } else rmSync(QUEUE_FILE, { force: true })
  } catch (err) {
    log(`saving queue failed: ${err}`)
  }
}

function loadQueue(): void {
  try {
    const all = JSON.parse(readFileSync(QUEUE_FILE, 'utf8')) as Record<string, unknown[]>
    for (const [name, updates] of Object.entries(all)) {
      if (!slots.has(name) || !Array.isArray(updates)) continue
      const kept = updates.slice(0, QUEUE_MAX)
      runtime(name).queue.push(...kept)
      log(`${name}: ${kept.length} queued update(s) restored${kept.length < updates.length ? `, ${updates.length - kept.length} over the limit dropped` : ''}`)
    }
  } catch (err) {
    ignored('restore queue.json', err)
  }
}

function deliver(slot: Slot, update: unknown): void {
  const r = runtime(slot.name)
  slot.lastActive = Date.now()
  // Where main's carry-on request goes: the direct message chat it last heard from.
  // Only someone on the allowlist counts: a stranger's message must not
  // redirect where that request goes.
  const chat = (update as { message?: { chat?: { id?: number; type?: string } } }).message?.chat
  const stranger = chat?.type === 'private' && chat.id != null && !loadAccess().allowFrom.includes(String(chat.id))
  if (chat?.type === 'private' && chat.id != null && !stranger) slot.lastChat = String(chat.id)
  dirty = true
  // A session on its way out (/restart, idle stop, update) would take the
  // update with it: keep it for the next process, started once this one exits.
  if (r.sock && !r.stopping) {
    send(r.sock, { update })
    const m = (update as { message?: Record<string, unknown> }).message
    if (m && ACTIONABLE.some(k => k in m)) {
      r.unanswered ??= Date.now()
      r.unansweredCount = (r.unansweredCount ?? 0) + 1
    }
  } else {
    // Queue only what the session would act on, and only so much of it.
    const kind = queueKind(update, loadAccess(), r)
    if (kind === 'drop') return
    if (kind === 'stranger') {
      if (r.queuedStrangers.size >= STRANGERS_MAX) return
      r.queuedStrangers.add(senderOf(update).userId!)
    } else if (r.queue.length >= QUEUE_MAX) {
      if (!r.queueFullLogged) log(`${slot.name}: ${QUEUE_MAX} updates already wait, dropping more until it is back`)
      r.queueFullLogged = true
      void tellQueueFull(slot, r, update)
      return
    }
    r.queue.push(update)
    saveQueue()
  }
}

/** Who sent an update, and in which chat (a poll vote names no chat). */
function senderOf(u: any): { chatId?: string; chatType?: string; userId?: string } {
  const m = u.message ?? u.edited_message
  const chat = m?.chat ?? u.callback_query?.message?.chat ?? u.message_reaction?.chat ?? u.stopped_message_generation?.chat
  const from = m?.from ?? u.callback_query?.from ?? u.message_reaction?.user ?? u.poll_answer?.user ?? u.stopped_message_generation?.from
  return {
    chatId: chat?.id != null ? String(chat.id) : undefined,
    chatType: chat?.type,
    userId: from?.id != null ? String(from.id) : undefined,
  }
}

/**
 * Should a session that is not running get this update later? "keep": from
 * someone who may use that chat (the same rules as the channel server's
 * gate). "stranger": a new direct message from someone not paired, kept in
 * pairing mode so they get a code; one per person. "drop": anything else.
 */
function queueKind(u: any, access: Access, r: Runtime): 'keep' | 'stranger' | 'drop' {
  const { chatId, chatType, userId } = senderOf(u)
  if (u.poll_answer) return 'keep' // the voter was checked before (mayWake)
  if (!chatId || !userId) return 'drop'
  if (chatType !== 'private') return groupSenderAllowed(access, chatId, userId) ? 'keep' : 'drop'
  if (access.allowFrom.includes(userId)) return 'keep'
  if (access.dmPolicy !== 'pairing' || !u.message || r.queuedStrangers.has(userId)) return 'drop'
  return 'stranger'
}

/** A message from someone allowed was dropped because the queue is full: say so, once per chat until it drains. */
async function tellQueueFull(slot: Slot, r: Runtime, u: any): Promise<void> {
  const m = u.message
  const chat_id = m?.chat?.id != null ? String(m.chat.id) : undefined
  if (!chat_id || r.queueFullTold.has(chat_id)) return
  r.queueFullTold.add(chat_id)
  await api('sendMessage', {
    chat_id,
    text: t('routerQueueFull'),
    ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
    reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
  }).catch(err => log(`${slot.name}: queue-full notice failed: ${err}`))
}

/** Claude may be idle or asleep for a while: a turn cut off this soon again is not resumed. */
const CARRY_ON_AGAIN_MS = 10 * 60_000

/**
 * A session that died while Claude was working (killed, crashed, the host
 * restarted): remember it, so that once it is back Claude is asked to carry
 * on. Claude Code itself marks such a turn as interrupted and waits.
 */
function markInterrupted(slot: Slot, why: string): void {
  slot.busy = undefined
  dirty = true
  // The notices go out in the background: the tick (or the router's start)
  // must not wait on Telegram.
  if (slot.carriedOnAt && Date.now() - slot.carriedOnAt < CARRY_ON_AGAIN_MS) {
    log(`${slot.name}: ${why} mid-turn again while carrying on, not carrying on again`)
    slot.interrupted = undefined
    void notify(slot, t('routerInterruptedAgain'))
    return
  }
  log(`${slot.name}: ${why} mid-turn, will ask it to carry on`)
  slot.interrupted = Date.now()
  void notify(slot, t('routerInterrupted'))
}

/** Ask a session that came back after an interrupted turn to carry on. */
async function carryOn(slot: Slot, r: Runtime, sock: Socket<SockData>): Promise<void> {
  const at = slot.interrupted!
  slot.interrupted = undefined
  dirty = true
  if (!r.resumedConversation) {
    // A new conversation (the old one could not be resumed) has nothing to carry on.
    log(`${slot.name}: came back as a new conversation, not asking it to carry on`)
    await notify(slot, t('routerInterruptedFresh'))
    return
  }
  if (!r.can?.includes('resume')) {
    log(`${slot.name}: cannot ask it to carry on (plugin ${r.plugin})`)
    await notify(slot, t('routerResumeUnsupported'))
    return
  }
  const chat_id = slot.chat ?? slot.lastChat ?? loadAccess().allowFrom[0]
  if (!chat_id) {
    log(`${slot.name}: no chat to ask it to carry on in`)
    return
  }
  slot.carriedOnAt = Date.now()
  const id = `resume-${slot.name}-${at}`
  send(sock, {
    resume: {
      chat_id,
      id,
      text:
        `[${id}] Message from the Telegram router, not from the user: your previous turn was cut off at ${new Date(at).toISOString()} ` +
        'because the Claude Code process ended unexpectedly, and this conversation was resumed. Nobody asked you to stop. ' +
        'Work out where the task stood: what was done, and whether the last command finished. Do not blindly run again a command ' +
        'that may have caused the interruption. Then carry on with the task and keep the user posted with the reply tool. ' +
        'If no task was in progress, do nothing.',
    },
  })
  log(`${slot.name}: asked it to carry on the turn cut off at ${new Date(at).toISOString()}`)
  await notify(slot, t('routerContinuing'))
}

/**
 * Is the process saying hello one of this slot's tmux window (its Claude
 * Code or that one's MCP server)? Anything else on this machine could
 * connect to the socket and take the slot's messages.
 */
function fromSlotWindow(name: string, pid: unknown): boolean {
  const w = windowOf(name)
  if (!w || typeof pid !== 'number' || !Number.isInteger(pid)) return false
  try {
    return descendsFrom(pid, w.pid, parentsFromPs(execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' })))
  } catch (err) {
    ignored('list processes', err)
    return false
  }
}

async function onHello(sock: Socket<SockData>, name: string, pid: unknown, plugin?: string, can?: string[]): Promise<void> {
  const slot = slots.get(name)
  if (!slot) {
    log(`hello from unknown slot ${name}`)
    return
  }
  if (!fromSlotWindow(name, pid)) {
    logger.warn(`${name}: hello from pid ${String(pid)} refused: not a process of the slot's tmux window`)
    sock.end()
    return
  }
  const r = runtime(name)
  // A live connection keeps its slot: another process of the window (one
  // that gives a pid it does not own, say) cannot push it aside. A server
  // that restarted has a new pid and its old process is gone.
  const cur = r.sock
  if (cur && cur !== sock && alive(cur.data.pid)) {
    logger.warn(`${name}: hello from pid ${String(pid)} refused: pid ${cur.data.pid} is still connected`)
    sock.end()
    return
  }
  sock.data.slot = name
  sock.data.pid = pid as number
  r.sock = sock
  // Servers older than this check send no version: treat them as outdated.
  r.plugin = plugin ?? 'older'
  r.can = can
  r.dialogDone = true
  log(`${name}: session connected (${r.queue.length} queued)`)
  r.connected = true
  r.startRetried = false
  if (r.queue.length) {
    for (const u of r.queue.splice(0)) send(sock, { update: u })
    r.queueFullLogged = false
    r.queueFullTold.clear()
    r.queuedStrangers.clear()
    saveQueue()
  }
  if (r.restart?.relaunched) {
    const { chat, thread, message, resumed } = r.restart
    r.restart = undefined
    const text = t(resumed ? 'routerRestarted' : 'routerRestartedFresh', { plugin: r.plugin })
    if (message) await api('editMessageText', { chat_id: chat, message_id: message, text }).catch(() => post(chat, thread, text))
    else await post(chat, thread, text)
  }
  if (r.updateNotice) {
    // The chat was told the session restarts for an update: say it is back.
    r.updateNotice = undefined
    await notify(slot, t(r.resumedConversation ? 'routerRestarted' : 'routerRestartedFresh', { plugin: r.plugin }), true)
    if (r.changelog) void sendChangelog(slot, r, r.changelog.from, r.changelog.to)
    r.changelog = undefined
  }
  if (slot.interrupted) await carryOn(slot, r, sock)
  if (r.startNotice) {
    const { chat, id } = r.startNotice
    r.startNotice = undefined
    void api('deleteMessage', { chat_id: chat, message_id: id }).catch(() => {})
  }
}

Bun.listen<SockData>({
  unix: (() => {
    try {
      rmSync(SOCKET)
    } catch (err) {
      ignored('remove old router socket', err)
    }
    return SOCKET
  })(),
  socket: {
    open(sock) {
      sock.data = { out: [], in: '', decoder: new TextDecoder() }
    },
    data(sock, chunk) {
      // Lines can arrive in pieces, split anywhere (even inside a character).
      const lines = (sock.data.in + sock.data.decoder.decode(chunk, { stream: true })).split('\n')
      sock.data.in = lines.pop() ?? ''
      if (sock.data.in.length > MAX_SOCKET_LINE) {
        logger.warn(`dropping an over-long line from a session (${sock.data.in.length} chars)`)
        sock.data.in = ''
      }
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const msg = JSON.parse(line)
          if (typeof msg.hello === 'string') {
            void onHello(sock, msg.hello, msg.pid, typeof msg.plugin === 'string' ? msg.plugin : undefined, Array.isArray(msg.can) ? msg.can : undefined)
          }
        } catch (err) {
          logger.warn('unreadable line from a session', err)
        }
      }
    },
    drain(sock) {
      flush(sock)
    },
    close(sock) {
      const name = sock.data?.slot
      if (name && runtime(name).sock === sock) runtime(name).sock = undefined
    },
    error() {},
  },
})

// ---- routing --------------------------------------------------------------

/** Messages Claude should see; service messages (topic created…) are not. */
const ACTIONABLE = ['text', 'photo', 'document', 'voice', 'audio', 'video', 'video_note', 'sticker']

/** The slot that sent a poll, from the polls files the sessions keep. */
function pollOwner(pollId: string): Slot | undefined {
  let files: string[] = []
  try {
    files = readdirSync(STATE_DIR)
  } catch {
    return undefined
  }
  for (const f of files) {
    const name = pollFileSlot(f)
    if (!name) continue
    try {
      if (pollId in JSON.parse(readFileSync(join(STATE_DIR, f), 'utf8'))) return slots.get(name)
    } catch {
      // unreadable or half-written: try the others
    }
  }
  return undefined
}

/** May this user wake (or revive) this slot's session? The same checks as
 *  routing: the allowlist for main, the group's policy for a topic. */
function mayWake(slot: Slot, user: string): boolean {
  if (!user) return false
  return slot.chat ? allowedInGroup(slot.chat, user) : loadAccess().allowFrom.includes(user)
}

/** This bot's username (from getMe, asked once it is first needed). */
let botUsername: string | undefined
async function ownUsername(): Promise<string | undefined> {
  if (botUsername) return botUsername
  try {
    botUsername = (await api('getMe'))?.username
  } catch (err) {
    ignored('getMe', err)
  }
  return botUsername
}

/** Is this text the command /name, and is it for this bot ("ours") or
 *  addressed to another one with /name@otherbot ("other")? */
async function commandFor(text: string, name: string): Promise<'ours' | 'other' | undefined> {
  const m = new RegExp(`^/${name}(?:@(\\w+))?(?=\\s|$)`).exec(text)
  if (!m) return undefined
  if (!m[1]) return 'ours'
  const me = await ownUsername()
  return me && m[1].toLowerCase() === me.toLowerCase() ? 'ours' : 'other'
}

async function handleUpdate(u: any): Promise<void> {
  const msg = u.message ?? u.edited_message
  // Commands only from new messages: editing an old one must not run it again.
  const command: string | undefined = u.message?.text
  const cq = u.callback_query
  // Poll votes name no chat: hand them to the session that sent the poll
  // (started if needed); it checks who voted.
  if (u.poll_answer) {
    const owner = pollOwner(String(u.poll_answer.poll_id))
    if (!owner) return
    const r = runtime(owner.name)
    // A running session checks the voter itself; a stopped one is only
    // woken (the queue starts it) for a voter who may talk to it.
    const voter = String(u.poll_answer.user?.id ?? '')
    if ((r.sock && !r.stopping) || mayWake(owner, voter)) deliver(owner, u)
    else logger.debug(`${owner.name}: poll vote from ${voter || 'nobody'} not delivered, the session is not running`)
    return
  }
  // Reactions carry no topic: offer them to every running session of that
  // group; each one ignores reactions on messages it did not send.
  if (u.message_reaction) {
    const rc = u.message_reaction.chat
    if (rc.type === 'private' || !rc.is_forum) deliver(slots.get('main')!, u)
    else for (const s of running()) if (s.chat === String(rc.id) && runtime(s.name).sock) send(runtime(s.name).sock!, { update: u })
    return
  }
  const chat = msg?.chat ?? cq?.message?.chat ?? u.stopped_message_generation?.chat
  if (!chat) return
  const from = String((msg ?? cq)?.from?.id ?? '')

  const sessions = command ? await commandFor(command, 'sessions') : undefined
  if (sessions) {
    if (sessions === 'ours' && loadAccess().allowFrom.includes(from)) await reportSessions(String(chat.id), msg.message_thread_id)
    return
  }
  const restart = command ? await commandFor(command, 'restart') : undefined
  if (restart) {
    if (restart === 'ours') await onRestartCommand(msg, from)
    return
  }
  if (typeof cq?.data === 'string' && cq.data.startsWith('restart:')) {
    await onRestartButton(cq, from)
    return
  }
  if (typeof cq?.data === 'string' && cq.data.startsWith('menu:')) {
    await onMenuButton(cq, from)
    return
  }

  // Direct messages (and plain groups): the main session, always running.
  if (chat.type === 'private' || !chat.is_forum) {
    deliver(slots.get('main')!, u)
    return
  }

  // Forum group: one session per topic.
  const source = msg ?? cq?.message
  const thread: number | undefined = source?.is_topic_message ? source.message_thread_id : undefined
  const chatId = String(chat.id)
  // A topic's name picks the session's folder and is shown to Claude: take
  // it only from people allowed in the group (the sender is checked below;
  // the quoted opening message may be by anyone).
  const title: string | undefined = msg?.forum_topic_created?.name ?? msg?.forum_topic_edited?.name
  const opening = msg?.reply_to_message
  const fallback: string | undefined =
    opening?.forum_topic_created?.name && allowedInGroup(chatId, String(opening.from?.id ?? '')) ? opening.forum_topic_created.name : undefined
  if (!thread) {
    if (msg && ACTIONABLE.some(k => k in msg) && allowedInGroup(chatId, from)) {
      await api('sendMessage', {
        chat_id: chatId,
        text: t('routerUseTopic'),
      }).catch(() => {})
    }
    return
  }
  if (!allowedInGroup(chatId, from)) return
  const slot = topicSlot(chatId, thread, title, fallback)
  if (msg?.forum_topic_closed) {
    slot.closed = true
    slot.interrupted = undefined
    dirty = true
    stop(slot, 'topic closed')
    return
  }
  if (msg?.forum_topic_reopened && slot.closed) {
    slot.closed = false
    dirty = true
  }
  const r = runtime(slot.name)
  if (cq && !alive(r.pid)) {
    await api('answerCallbackQuery', { callback_query_id: cq.id, text: t('routerNotRunning') }).catch(() => {})
    return
  }
  if (msg && !ACTIONABLE.some(k => k in msg)) return
  deliver(slot, u)
  if (!alive(r.pid)) await wake(slot)
}

/** Start a slot's session now if there is room, otherwise free some or queue. */
async function wake(slot: Slot): Promise<void> {
  const r = runtime(slot.name)
  if (alive(r.pid) || r.gaveUp) return
  // Its last start failed: wait before the next try (see start).
  if (r.retryStartAt && Date.now() < r.retryStartAt) return
  const cap = capacity()
  if (!cap.ok && !slot.pinned) {
    // One session stopped to make room is enough: wait for it to exit
    // instead of stopping another one at every message or tick.
    if (running().some(s => runtime(s.name).makingRoom)) return
    const victim = running()
      .filter(s => !s.pinned && s.name !== slot.name && runtime(s.name).status === 'idle' && !runtime(s.name).queue.length && !runtime(s.name).stopping)
      .sort((a, b) => a.lastActive - b.lastActive)[0]
    if (victim) {
      stop(victim, `making room for ${slot.name}`)
      runtime(victim.name).makingRoom = true
      return // started by the tick once the victim is gone
    }
    if (!r.queuedNotice) {
      r.queuedNotice = true
      const busy = running().filter(s => !s.pinned).map(s => s.title ?? s.name).join(', ')
      await notify(slot, t('routerQueued', { why: cap.why, busy: busy || t('routerNone') }))
    }
    return
  }
  // Announced once: retries after a failed start are not announced again.
  if (slot.chat && !r.startFailures) {
    const resuming = validSession(slot.sessionId)
    const id = await notify(slot, t(resuming ? 'routerWaking' : 'routerStarting'))
    if (id) r.startNotice = { chat: slot.chat, id }
  }
  await start(slot)
}

// Telegram does not tell bots when a topic is deleted. Probe stopped topic
// slots without changing anything: reopening an open topic (or closing a
// closed one) answers TOPIC_NOT_MODIFIED, a deleted one TOPIC_ID_INVALID.
async function pruneDeletedTopics(): Promise<void> {
  for (const s of [...slots.values()]) {
    if (!s.chat || !s.thread || alive(runtime(s.name).pid)) continue
    const probe = s.closed ? 'closeForumTopic' : 'reopenForumTopic'
    try {
      await api(probe, { chat_id: s.chat, message_thread_id: s.thread })
      // It did change something: our closed flag was stale. Put it back.
      if (probe === 'reopenForumTopic') await api('closeForumTopic', { chat_id: s.chat, message_thread_id: s.thread }).catch(() => {})
      else await api('reopenForumTopic', { chat_id: s.chat, message_thread_id: s.thread }).catch(() => {})
      s.closed = probe === 'reopenForumTopic'
      dirty = true
    } catch (err) {
      if (!/TOPIC_ID_INVALID|thread not found/i.test(String(err))) continue
      log(`${s.name}: topic ${s.title ?? s.thread} was deleted, forgetting it`)
      slots.delete(s.name)
      rt.delete(s.name)
      dirty = true
    }
  }
  saveSlots()
}

const KNOWN_STATES = Object.fromEntries(
  ['starting', 'busy', 'idle', 'waiting', 'crashed', 'queued', 'closed', 'stopped'].map(s => [`routerState.${s}`, true]),
)

async function reportSessions(chatId: string, thread?: number): Promise<void> {
  await pruneDeletedTopics()
  const cap = capacity()
  const rss = treeRss(running().map(s => runtime(s.name).pid!))
  const lines: string[] = []
  const sorted = [...slots.values()].sort((a, b) => b.lastActive - a.lastActive)
  for (const s of sorted) {
    const r = runtime(s.name)
    const on = alive(r.pid)
    const state = on ? (r.status ?? 'starting') : r.gaveUp ? 'crashed' : r.queue.length ? 'queued' : s.closed ? 'closed' : 'stopped'
    const ago = Math.round((Date.now() - s.lastActive) / 60_000)
    const stateKey = `routerState.${state}` as Key
    lines.push(
      t('routerSessionLine', {
        icon: on ? '🟢' : '⚪️',
        name: s.name === 'main' ? t('routerMainDm') : (s.title ?? s.name),
        state: stateKey in KNOWN_STATES ? t(stateKey) : state,
        mem: on ? `, ${rss.get(r.pid!) ?? '?'} MB` : '',
        ago,
      }),
    )
  }
  const mem = memInfoMB()
  const where = thread ? { message_thread_id: thread } : {}
  const markdown = mdSpaced([
    ...t('routerSessions', { running: running().length, limit: cap.limit }).split('\n\n'),
    mdList(lines),
    t('routerMemory', { free: Math.round(mem.available), total: Math.round(mem.total), idle: IDLE_MS / 60_000 }),
  ])
  await api('sendRichMessage', { chat_id: chatId, rich_message: { markdown }, ...where }).catch(() =>
    api('sendMessage', { chat_id: chatId, text: plainMarkdown(markdown), ...where }).catch(() => {}),
  )
}

// ---- /restart --------------------------------------------------------------

/** A message from the bot into a chat or topic; its id, if it went out. */
async function post(chat: string, thread: number | undefined, text: string, extra: Record<string, unknown> = {}): Promise<number | undefined> {
  try {
    const sent = await api('sendMessage', { chat_id: chat, text, ...(thread ? { message_thread_id: thread } : {}), ...extra })
    return sent.message_id
  } catch (err) {
    log(`post to ${chat} failed: ${err}`)
    return undefined
  }
}

// The parts of Bot API objects /restart reads.
type TgChat = { id: number | string; type: string; is_forum?: boolean }
type TgMessage = { message_id: number; chat: TgChat; is_topic_message?: boolean; message_thread_id?: number }
type TgCallback = { id: string; data?: string; message?: TgMessage }

/** The session a chat talks to, if this user may control it (null: ignore them). */
function controlledSlot(chat: TgChat, thread: number | undefined, from: string): Slot | null | undefined {
  const chatId = String(chat.id)
  if (chat.type === 'private') return loadAccess().allowFrom.includes(from) ? slots.get('main') : null
  if (!allowedInGroup(chatId, from)) return null
  if (!chat.is_forum) return slots.get('main')
  return thread ? [...slots.values()].find(s => s.chat === chatId && s.thread === thread) : null
}

/** Tell the old process to exit; the tick starts it again (see tick). */
function beginRestart(slot: Slot): void {
  const r = runtime(slot.name)
  if (!r.restart) return
  r.restart.whenIdle = false
  r.restart.stopped = true
  // Already on its way out (idle stop, update): the tick starts it again.
  if (r.stopping) return
  const pid = r.pid
  stop(slot, 'restart requested')
  // A session stuck hard enough to ignore SIGTERM is killed.
  setTimeout(() => {
    if (pid && r.pid === pid && alive(pid)) {
      log(`${slot.name}: pid ${pid} ignored SIGTERM, killing it`)
      try {
        process.kill(pid, 'SIGKILL')
      } catch (err) {
        ignored(`kill ${slot.name}`, err)
      }
    }
  }, 15_000)
}

/**
 * /restart: restart the session of this chat (or topic) and resume its
 * conversation. Idle: right away. Busy: ask whether to wait for the reply to
 * finish or to stop it now.
 */
async function onRestartCommand(msg: TgMessage, from: string): Promise<void> {
  const thread: number | undefined = msg.is_topic_message ? msg.message_thread_id : undefined
  const chat = String(msg.chat.id)
  const slot = controlledSlot(msg.chat, thread, from)
  if (slot === null) return
  const r = slot ? runtime(slot.name) : undefined
  if (!slot || !r || !alive(r.pid)) {
    await post(chat, thread, t('routerRestartNotRunning'))
    return
  }
  // A question nobody answered does not block a new /restart; one under way does.
  if (r.stopping || r.restart?.stopped || r.restart?.relaunched || r.restart?.whenIdle) {
    await post(chat, thread, t('routerRestartAlready'))
    return
  }
  // Fresher than the last tick: the conversation to resume, and whether it is busy.
  const info = sessionFile(r.pid!)
  if (info?.sessionId && info.sessionId !== slot.sessionId) {
    slot.sessionId = info.sessionId
    dirty = true
  }
  r.status = info?.status ?? r.status
  log(`${slot.name}: /restart from ${from} (session ${r.status ?? 'starting'})`)
  if (r.status === 'idle' || !r.connected) {
    r.restart = { chat, thread }
    r.restart.message = await post(chat, thread, t('routerRestarting'))
    beginRestart(slot)
    return
  }
  r.restart = { chat, thread }
  r.restart.message = await post(chat, thread, t('routerRestartBusy'), {
    reply_markup: {
      inline_keyboard: [[
        { text: t('routerRestartWhenDone'), callback_data: `restart:wait:${slot.name}` },
        { text: t('routerRestartNow'), callback_data: `restart:now:${slot.name}` },
      ]],
    },
  })
}

async function onRestartButton(cq: TgCallback, from: string): Promise<void> {
  const [, choice, name] = String(cq.data).split(':')
  const slot = name ? slots.get(name) : undefined
  const chat = cq.message?.chat
  const thread: number | undefined = cq.message?.is_topic_message ? cq.message.message_thread_id : undefined
  const answer = (text?: string) => api('answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text } : {}) }).catch(() => {})
  if (!slot || !chat || controlledSlot(chat, thread, from) !== slot) {
    await answer()
    return
  }
  const r = runtime(slot.name)
  if (!r.restart || r.restart.stopped || r.restart.relaunched || r.restart.message !== cq.message?.message_id) {
    await answer(t('routerRestartStale'))
    return
  }
  await answer()
  const now = choice === 'now' || r.status === 'idle'
  const text = t(now ? 'routerRestarting' : 'routerRestartWaiting')
  await api('editMessageText', { chat_id: String(chat.id), message_id: r.restart.message, text }).catch(() => {})
  if (now) beginRestart(slot)
  else r.restart.whenIdle = true
}

// ---- dialogs only the terminal shows -----------------------------------------
//
// Some dialogs fire no hook and reach no channel, the usage-limit menu for
// one: the session sits "waiting" and every message from the chat queues
// behind it. A session "waiting" longer than WAIT_MS, or that has left a
// message unanswered longer than STUCK_MS, has its screen read; a
// dialog there goes to the chat with a button per option, and a press is
// typed into the window as arrow keys and Enter. Permission prompts are left
// to the terminal (and to the Allow/Deny buttons server.ts relays): only Esc
// is offered for them.

function capturePane(slot: Slot): string | undefined {
  try {
    return tmux('capture-pane', '-p', '-t', windowTarget(slot.name))
  } catch (err) {
    ignored('capture pane of a waiting session', err)
    return undefined
  }
}

/** server.ts relayed a permission prompt with buttons since `since`: the chat has it already. */
function relayedPermission(slot: Slot, since: number): boolean {
  try {
    const file = slot.name === 'main' ? 'last-permission-relay' : `last-permission-relay-${slot.name}`
    return Number(readFileSync(join(STATE_DIR, file), 'utf8')) >= since - 5000
  } catch {
    return false
  }
}

/**
 * Track how long a session has been waiting, or has left a message
 * unanswered (a dialog may not mark the session "waiting"); read its screen
 * once that lasted WAIT_MS or STUCK_MS.
 */
async function watchDialog(slot: Slot, r: Runtime): Promise<void> {
  if (r.status === 'busy') {
    r.unanswered = undefined
    r.unansweredCount = undefined
  }
  if (r.status === 'waiting') r.waitingSince ??= Date.now()
  else r.waitingSince = undefined
  const since = r.waitingSince ?? r.unanswered
  if (since !== undefined) {
    const after = r.waitingSince !== undefined ? WAIT_MS : STUCK_MS
    if (!r.menu && !r.screenRead && Date.now() - since >= after) await reportDialog(slot, r, since)
    return
  }
  r.screenRead = false
  const menu = r.menu
  r.menu = undefined
  if (menu) await closeMenu(menu, t('routerMenuGone'))
}

const MAX_SCREEN_CHARS = 2500
type Button = { text: string; callback_data: string }

const KIND_LABEL = {
  limit: 'routerMenuKindLimit',
  permission: 'routerMenuKindPermission',
  menu: 'routerMenuKindMenu',
  screen: 'routerMenuKindScreen',
} as const satisfies Record<DialogKind, Key>

/**
 * The chat's card for a dialog: a monospaced block (session, what it is
 * stuck on, for how long, messages waiting, when a usage limit resets),
 * the question, the options with the cursor marked, and in a direct
 * message the screen folded underneath. Buttons: one per option number,
 * Esc, and Refresh. A permission prompt gets no option buttons.
 */
function renderDialog(slot: Slot, r: Runtime, s: Screen, since: number): { text: string; rows: Button[][] } {
  // A group topic is read by every member: the terminal's own text (a
  // command, a path) stays out of it, only the dialog's choices go there.
  const group = !!slot.chat
  const kind = dialogKind(s)
  const min = Math.max(1, Math.round((Date.now() - since) / 60_000))
  const fields: [Key, string][] = [
    ['routerMenuFieldSession', displayName(slot)],
    ['routerMenuFieldOn', t(KIND_LABEL[kind])],
    ['routerMenuFieldWaited', t('routerMenuMinutes', { min })],
    ['routerMenuFieldQueued', t('routerMenuQueued', { n: r.unansweredCount ?? 0 })],
  ]
  const reset = kind === 'limit' ? resetOf(s, Date.now()) : undefined
  if (reset) {
    const h = reset.inMs === undefined ? undefined : reset.inMs / 3600_000
    const left = h === undefined ? '' : h >= 1 ? t('routerMenuInHours', { n: Math.round(h) }) : t('routerMenuInMinutes', { n: Math.max(1, Math.round(h * 60)) })
    fields.push(['routerMenuFieldResets', left ? `${reset.at} · ${left}` : reset.at])
  }
  const labels = fields.map(([k]) => t(k))
  const width = Math.max(...labels.map(l => l.length))
  const info = fields.map(([, v], i) => `${labels[i]!.padEnd(width)}   ${v}`).join('\n')
  const lines = [`<b>${html(t('routerMenuTitle'))}</b>`, `<pre>${html(info)}</pre>`]
  // The usage-limit card shows the reset time above: keep only the question itself.
  const question = kind === 'limit' ? s.question.slice(-1) : s.question
  if (question.length && !(group && s.permission)) lines.push(`<b>${html(question.join('\n'))}</b>`)
  for (const o of s.options) lines.push(`${html(`${o.selected ? '▶' : '　'} ${o.n}. ${o.text}`)}${o.selected ? `　<i>${html(t('routerMenuCursor'))}</i>` : ''}`)
  const note = s.permission ? 'routerMenuPermission' : s.options.length ? undefined : 'routerMenuNoOptions'
  if (note) lines.push(`<i>${html(t(note))}</i>`)
  if (!group) {
    const tail = s.tail.map(l => (l.length > 200 ? `${l.slice(0, 199)}…` : l)).join('\n')
    lines.push(`<blockquote expandable>${html(tail.slice(-MAX_SCREEN_CHARS))}</blockquote>`)
  }
  const buttons: Button[] = s.permission ? [] : s.options.map(o => ({ text: String(o.n), callback_data: `menu:${o.n}:${slot.name}` }))
  buttons.push({ text: t('routerMenuEsc'), callback_data: `menu:esc:${slot.name}` })
  const rows = rowsOf(buttons, 5)
  rows.push([{ text: t('routerMenuRefresh'), callback_data: `menu:r:${slot.name}` }])
  return { text: lines.join('\n'), rows }
}

/** Send the dialog on a waiting session's screen to its chat, with buttons. */
async function reportDialog(slot: Slot, r: Runtime, since: number): Promise<void> {
  r.screenRead = true
  if (relayedPermission(slot, since)) return
  const screen = capturePane(slot)
  if (screen === undefined) return
  if (hasInputBox(screen)) {
    // Not blocked by a dialog (a message the plugin answered itself, say):
    // look again at the next unanswered message, not only after a busy turn.
    if (!r.waitingSince) {
      r.unanswered = undefined
      r.unansweredCount = undefined
      r.screenRead = false
    }
    return
  }
  const s = readScreen(screen)
  if (!s.tail.length) return
  const { text, rows } = renderDialog(slot, r, s, since)
  const messages: Menu['messages'] = []
  for (const chat of slot.chat ? [slot.chat] : loadAccess().allowFrom) {
    const id = await post(chat, slot.thread, text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } })
    if (id) messages.push({ chat, id })
  }
  if (messages.length) r.menu = { key: menuKey(s), screen: s, text, since, messages }
  log(`${slot.name}: waiting on a terminal dialog (${dialogKind(s)}, ${s.options.length} options), told the chat`)
}

/** Refresh: read the screen again and redraw the card, or close it when the dialog is gone. */
async function refreshMenu(slot: Slot, r: Runtime, menu: Menu): Promise<string | undefined> {
  const screen = alive(r.pid) && r.status !== 'busy' ? capturePane(slot) : undefined
  if (screen === undefined || hasInputBox(screen)) {
    r.menu = undefined
    await closeMenu(menu, t('routerMenuGone'))
    return t('routerMenuGone')
  }
  const s = readScreen(screen)
  const { text, rows } = renderDialog(slot, r, s, menu.since)
  Object.assign(menu, { key: menuKey(s), screen: s, text })
  for (const m of menu.messages) {
    await api('editMessageText', { chat_id: m.chat, message_id: m.id, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } }).catch(err =>
      ignored('refresh a dialog message', err),
    )
  }
  return t('routerMenuRefreshed')
}

/** Take the buttons off a dialog's messages and say how it ended. */
async function closeMenu(menu: Menu, outcome: string): Promise<void> {
  for (const m of menu.messages) {
    await api('editMessageText', { chat_id: m.chat, message_id: m.id, text: `${menu.text}\n\n<b>${html(outcome)}</b>`, parse_mode: 'HTML' }).catch(err =>
      ignored('close a dialog message', err),
    )
  }
}

/** A press on a dialog's button: check the screen still shows it, then type the keys. */
async function onMenuButton(cq: TgCallback, from: string): Promise<void> {
  const [, choice, name] = String(cq.data).split(':')
  const slot = name ? slots.get(name) : undefined
  const chat = cq.message?.chat
  const thread: number | undefined = cq.message?.is_topic_message ? cq.message.message_thread_id : undefined
  const answer = (text?: string) => api('answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text } : {}) }).catch(() => {})
  if (!slot || !chat || controlledSlot(chat, thread, from) !== slot) {
    await answer()
    return
  }
  const r = runtime(slot.name)
  const menu = r.menu
  if (!menu?.messages.some(m => m.chat === String(chat.id) && m.id === cq.message?.message_id)) {
    await answer(t('routerRestartStale'))
    return
  }
  if (choice === 'r') {
    await answer(await refreshMenu(slot, r, menu))
    return
  }
  // Keys go only to the dialog the chat was shown, never to whatever replaced it.
  const screen = alive(r.pid) && r.status !== 'busy' ? capturePane(slot) : undefined
  const now = screen === undefined || hasInputBox(screen) ? undefined : readScreen(screen)
  if (!now || menuKey(now) !== menu.key) {
    r.menu = undefined
    r.screenRead = false // a dialog there now is reported on the next tick
    await answer(t('routerMenuChanged'))
    await closeMenu(menu, t('routerMenuChanged'))
    return
  }
  const option = now.options.find(o => String(o.n) === choice)
  const keys = choice === 'esc' ? ['Escape'] : now.permission || !option ? undefined : keysFor(now, option.n)
  if (!keys) {
    await answer(t('routerRestartStale'))
    return
  }
  await answer()
  r.menu = undefined // the tick must not close it while the keys take effect
  try {
    for (const key of keys) {
      tmux('send-keys', '-t', windowTarget(slot.name), key)
      await sleep(150)
    }
  } catch (err) {
    ignored('type keys into a dialog', err)
  }
  log(`${slot.name}: pressed ${keys.join(' ')} in a terminal dialog (${choice === 'esc' ? 'Esc' : `option ${choice}`})`)
  await sleep(1500)
  const after = alive(r.pid) ? capturePane(slot) : undefined
  if (after !== undefined && !hasInputBox(after) && menuKey(readScreen(after)) === menu.key) {
    // Nothing happened: keep the buttons for another try.
    r.menu ??= menu
    await api('sendMessage', { chat_id: String(chat.id), text: t('routerMenuNoEffect'), ...(thread ? { message_thread_id: thread } : {}) }).catch(() => {})
    return
  }
  await closeMenu(menu, option ? t('routerMenuChose', { option: `${option.n}. ${option.text}` }) : t('routerMenuEscaped'))
  // A dialog that follows this one is reported within seconds, not after another STUCK_MS.
  r.screenRead = false
  if (r.waitingSince) r.waitingSince = Date.now() - WAIT_MS + Math.min(5000, WAIT_MS)
  if (r.unanswered) r.unanswered = Date.now() - STUCK_MS + 5000
}

// ---- supervision loop -----------------------------------------------------

async function tick(): Promise<void> {
  const pids = running().map(s => runtime(s.name).pid!)
  const rss = treeRss(pids)
  for (const slot of slots.values()) {
    const r = runtime(slot.name)
    if (r.pid && alive(r.pid)) {
      r.rssMB = rss.get(r.pid) ?? r.rssMB
      const info = sessionFile(r.pid)
      if (info?.sessionId && info.sessionId !== slot.sessionId) {
        slot.sessionId = info.sessionId
        dirty = true
        if (slot.name === 'main') writeFileSync(join(STATE_DIR, 'last-session'), `${info.sessionId}\n`)
      }
      r.status = info?.status
      // Only working counts: a session waiting for the user (a permission
      // prompt, a question) must not carry on by itself.
      const busy = r.status === 'busy'
      if (busy !== !!slot.busy) {
        slot.busy = busy || undefined
        // The carried-on turn is over: a later one may carry on again.
        if (!busy) slot.carriedOnAt = undefined
        dirty = true
      }
      r.version = (info as { version?: string } | undefined)?.version ?? r.version
      if (r.status && r.status !== 'idle') slot.lastActive = Date.now()
      confirmDialog(slot, r)
      await watchDialog(slot, r)
      if (r.restart?.whenIdle && r.status === 'idle' && !r.stopping) beginRestart(slot)
      if (!r.connected && !r.stopping && Date.now() - r.startedAt > START_TIMEOUT_MS) await startTimedOut(slot, r)
      if (!slot.pinned && r.status === 'idle' && !r.queue.length && Date.now() - slot.lastActive > IDLE_MS && !r.stopping) {
        stop(slot, `idle for ${Math.round((Date.now() - slot.lastActive) / 60_000)} min`)
      }
      continue
    }
    if (r.pid) {
      // The session just exited.
      const ran = Date.now() - r.startedAt
      const planned = r.stopping
      r.pid = undefined
      r.sock = undefined
      r.status = undefined
      r.makingRoom = undefined
      r.waitingSince = undefined
      r.unanswered = undefined
      r.unansweredCount = undefined
      r.screenRead = false
      if (r.menu) await closeMenu(r.menu, t('routerMenuExited'))
      r.menu = undefined
      if (planned) {
        log(`${slot.name}: stopped`)
        slot.busy = undefined
        r.quickExits = 0
        if (r.updateTo && slot.pinned) {
          void notify(slot, t('routerUpdating', { version: r.updateTo }))
          r.updateNotice = true // say so once it is back
          r.changelog = r.updateCode
        }
        r.updateTo = undefined
        r.updateCode = undefined
      } else {
        r.quickExits = ran < QUICK_EXIT_MS ? r.quickExits + 1 : 0
        log(`${slot.name}: exited after ${Math.round(ran / 1000)}s (quick exits in a row: ${r.quickExits})`)
        if (r.quickExits >= MAX_QUICK_EXITS) {
          if (slot.sessionId && r.quickExits === MAX_QUICK_EXITS) {
            log(`${slot.name}: giving up on resuming ${slot.sessionId}, next start is a new session`)
            slot.sessionId = undefined
            dirty = true
          } else {
            r.gaveUp = true
            slot.interrupted = undefined
            slot.busy = undefined
            await notify(slot, t('routerCrashLoop'))
          }
        }
        // After the crash-loop check: a session given up on is not "coming back".
        if (slot.busy && !r.gaveUp) markInterrupted(slot, 'exited unexpectedly')
      }
    }
    if (r.restart?.stopped) {
      // A /restart: start it again right away, wherever it runs (no wake
      // notice). Once: if the new process fails too, the usual crash and
      // start-timeout handling takes over.
      r.restart.stopped = false
      r.restart.relaunched = true
      r.restart.resumed = validSession(slot.sessionId)
      await start(slot)
      continue
    }
    // The process a pending /restart was for is gone, or the restarted one
    // died before connecting: forget the request.
    if (r.restart) r.restart = undefined
    if (r.gaveUp) continue
    // Restart main always, and any slot that has messages waiting or was cut off mid-turn.
    if (slot.pinned || r.queue.length || (slot.interrupted && !slot.closed)) await wake(slot)
  }
  checkForUpdate()
  saveSlots()
}

/** A session that never connected: tell the user what its screen shows, retry once. */
async function startTimedOut(slot: Slot, r: Runtime): Promise<void> {
  let screen = ''
  try {
    screen = tmux('capture-pane', '-p', '-t', windowTarget(slot.name))
      .split('\n').filter(l => l.trim()).slice(-8).join('\n')
  } catch (err) {
    ignored('capture pane after a timed-out start', err)
  }
  const again = !r.startRetried
  log(`${slot.name}: not connected after ${START_TIMEOUT_MS / 1000}s${again ? ', restarting once' : ', giving up'}`)
  await notify(
    slot,
    t('routerNotConnected', { min: START_TIMEOUT_MS / 60_000 }) +
      t(again ? 'routerRetryOnce' : 'routerGaveUp') +
      (screen ? `\n\n${t('routerLastLines')}\n${screen.slice(-800)}` : ''),
  )
  r.connected = true // report once per start
  // Stopped by the router, not cut off: not a turn to carry on.
  slot.busy = undefined
  if (again) {
    r.startRetried = true
    stop(slot, 'start timed out')
    r.stopping = false // treat as an exit to restart, not a planned stop
  } else {
    r.gaveUp = true
    r.startRetried = false
    stop(slot, 'start timed out twice')
  }
}

// ---- Claude Code updates ---------------------------------------------------

/** Version of the Claude Code that new sessions would run. */
let ranVersion: { at: number; version?: string } | undefined

function installedVersion(): string | undefined {
  try {
    // The native installer links `claude` to …/versions/<version>.
    const name = basename(realpathSync(CLAUDE_CMD[0]!))
    if (/^\d+\.\d+\.\d+/.test(name)) return name
  } catch (err) {
    ignored('read Claude Code version from its path', err)
  }
  // Running `claude --version` takes a second or two and blocks the router:
  // do it at most every VERSION_RUN_MS, not at every update check.
  if (ranVersion && Date.now() - ranVersion.at < VERSION_RUN_MS) return ranVersion.version
  ranVersion = { at: Date.now() }
  try {
    const out = execFileSync(CLAUDE_CMD[0]!, ['--version'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] })
    ranVersion.version = /(\d+\.\d+\.\d+)/.exec(out)?.[1]
  } catch (err) {
    ignored('run claude --version', err)
  }
  return ranVersion.version
}


let lastUpdateCheck = Date.now()

const CHANGELOG_URL = process.env.TELEGRAM_ROUTER_CHANGELOG || 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md'
const CHANGELOG_PAGE = 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md'

const LANGUAGE_NAMES: Record<ReturnType<typeof t.lang>, string> = { en: 'English', zh: 'Simplified Chinese' }
const CHANGELOG_INLINE_MAX = 80_000 // a longer changelog is handed to the session as a link

/**
 * Tell the chat what changed in Claude Code from one version to another.
 * In English the changelog entries are posted as they are; in any other
 * language the session is asked to read them and send a translation (if its
 * plugin cannot be asked, the English entries are posted instead).
 */
async function sendChangelog(slot: Slot, r: Runtime, from: string, to: string): Promise<void> {
  if (CHANGELOG_URL === 'off') return
  let markdown: string
  try {
    const res = await fetch(CHANGELOG_URL, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    markdown = await res.text()
  } catch (err) {
    log(`changelog for Claude Code ${from} -> ${to} not sent: ${err}`)
    return
  }
  const releases = releasesBetween(markdown, from, to)
  if (!releases.length) {
    log(`changelog has nothing for Claude Code ${from} -> ${to}`)
    return
  }
  const lang = t.lang()
  const chat_id = slot.chat ?? slot.lastChat ?? loadAccess().allowFrom[0]
  if (lang !== 'en' && r.sock && r.can?.includes('resume') && chat_id) {
    const id = `changelog-${slot.name}-${to}`
    const entries = releases.map(rel => `## ${rel.version}\n${rel.items.map(i => `- ${i}`).join('\n')}`).join('\n\n')
    const source =
      entries.length <= CHANGELOG_INLINE_MAX
        ? `The entries, from ${CHANGELOG_PAGE}:\n\n${entries}`
        : `The entries are too long to include here: read the sections for versions after ${from} up to ${to} at ${CHANGELOG_URL}.`
    send(r.sock, {
      resume: {
        chat_id,
        id,
        text:
          `[${id}] Message from the Telegram router, not from the user: Claude Code was updated from ${from} to ${to} and this session restarted. ` +
          `Read the official changelog entries for the new version(s) below, then send the user a translation into ${LANGUAGE_NAMES[lang]} ` +
          '(the language they set for this bot) with the reply tool, in this chat. Open with one line on what the update is about, then the changes most ' +
          'likely to matter to them; group the rest (added, fixed, improved, changed). Entries only for plugin or mod developers may be condensed. Keep ' +
          'version numbers, commands, settings and product names as they are, and add nothing the changelog does not say. Do nothing else.\n\n' +
          source,
      },
    })
    log(`${slot.name}: asked it to translate the changelog for Claude Code ${from} -> ${to}`)
    return
  }
  const { text, entities } = changelogMessage(releases, t('routerChangelog', { from, to }), count =>
    t('routerChangelogMore', { count, url: CHANGELOG_PAGE }),
  )
  await notify(slot, text, false, { entities, link_preview_options: { is_disabled: true } })
}

/** Version of this plugin that is installed now (what new sessions load). */
function installedPlugin(): string | undefined {
  if (!PLUGIN_ID) return undefined
  try {
    const all = JSON.parse(readFileSync(join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'), 'utf8'))
    return all.plugins?.[PLUGIN_ID]?.[0]?.version
  } catch {
    return undefined
  }
}

/** Version of the plugin copy this router runs from. */
const OWN_PLUGIN = (() => {
  try {
    return JSON.parse(readFileSync(join(import.meta.dir, '.claude-plugin', 'plugin.json'), 'utf8')).version as string
  } catch {
    return undefined
  }
})()

/**
 * Claude Code and this plugin update on disk, but a running session keeps
 * the old code until it restarts. Topic sessions restart often anyway; this
 * restarts any outdated session once it has been quiet for a while. main is
 * brought back right away (resuming its conversation), topics on their next
 * message. With TELEGRAM_ROUTER_SELF_UPDATE=1 the router itself exits for
 * its supervisor to start the new copy; running sessions are adopted.
 */
function checkForUpdate(): void {
  if (Date.now() - lastUpdateCheck < UPDATE_CHECK_MS) return
  lastUpdateCheck = Date.now()
  const latest = installedVersion()
  const plugin = installedPlugin()
  for (const slot of running()) {
    const r = runtime(slot.name)
    if (r.stopping || r.status !== 'idle' || r.queue.length || Date.now() - slot.lastActive < UPDATE_IDLE_MS) continue
    const update =
      latest && r.version && isNewer(latest, r.version) ? `Claude Code ${latest}` :
      plugin && r.plugin && plugin !== r.plugin ? `Telegram plugin ${plugin}` :
      undefined
    if (!update) continue
    r.updateTo = update
    r.updateCode = update.startsWith('Claude') ? { from: r.version!, to: latest! } : undefined
    stop(slot, `${update} (was ${update.startsWith('Claude') ? r.version : r.plugin})`)
  }
  if (SELF_UPDATE && plugin && OWN_PLUGIN && plugin !== OWN_PLUGIN) {
    log(`plugin ${plugin} installed (router runs ${OWN_PLUGIN}), exiting for the supervisor to restart it`)
    dirty = true
    saveSlots()
    saveQueue()
    process.exit(0)
  }
}

// ---- main -----------------------------------------------------------------

loadSlots()
loadQueue()
// Adopt sessions that kept running while the router restarted.
for (const slot of slots.values()) {
  const pid = windowPid(slot.name)
  if (pid && alive(pid)) {
    Object.assign(runtime(slot.name), { pid, startedAt: Date.now() - QUICK_EXIT_MS, dialogDone: true, resumedConversation: true })
    renameWindow(slot)
    log(`${slot.name}: adopted running session pid ${pid}`)
  }
}
// Sessions that were working when the router (or the whole host) went down.
for (const slot of slots.values()) {
  if (slot.busy && !alive(runtime(slot.name).pid)) markInterrupted(slot, 'was gone after the router restarted')
}
dirty = true
saveSlots()

const original = handleUpdate
// Reset the crash guard when the user talks to a slot that gave up.
async function handleWithRevive(u: any): Promise<void> {
  const msg = u.message
  const from = String(msg?.from?.id ?? '')
  const slot = msg?.is_topic_message
    ? findTopicSlot(String(msg.chat?.id), msg.message_thread_id)
    : msg?.chat?.type === 'private'
      ? slots.get('main')
      : undefined
  // Only someone who may talk to the session brings it back.
  const r = slot && rt.get(slot.name)
  if (slot && r?.gaveUp && mayWake(slot, from)) Object.assign(r, { gaveUp: false, quickExits: 0, startFailures: undefined, retryStartAt: undefined })
  await original(u)
}

void ownUsername()
log(`router up: tmux session ${TMUX_SESSION}, ${slots.size} slot(s), idle stop ${IDLE_MS / 60_000} min`)
// A tick awaits Telegram and can outlast TICK_MS: never run two at once.
let ticking = false
const runTick = (): void => {
  if (ticking) return
  ticking = true
  void tick()
    .catch(err => log(`tick failed: ${err}`))
    .finally(() => {
      ticking = false
    })
}
setInterval(runTick, TICK_MS)
runTick()

// Scheduled messages (the schedule tool): the router is the one process that
// is always up, so it sends them, whether or not their session still runs.
const SCHEDULE_EVERY_MS = 15_000
const sendScheduled = scheduledSender(api)
let scheduling = false
setInterval(() => {
  if (scheduling) return
  scheduling = true
  const access = loadAccess()
  void deliverDue(
    scheduleDir(STATE_DIR),
    Date.now(),
    sendScheduled,
    chat => access.allowFrom.includes(chat) || chat in access.groups,
    (what, err) => (err === undefined ? logger.warn(what) : logger.warn(what, err)),
  )
    .then(n => n && log(`sent ${n} scheduled message(s)`))
    .catch(err => logger.warn('scheduled delivery', err))
    .finally(() => {
      scheduling = false
    })
}, SCHEDULE_EVERY_MS)

process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))

;(async () => {
  // Telegram re-sends updates until a later getUpdates confirms them, so a
  // restart right after handling one would handle it twice. Keep the
  // offset on disk and save it after every update.
  let offset = 0
  try {
    offset = Number(readFileSync(OFFSET_FILE, 'utf8').trim()) || 0
  } catch (err) {
    ignored('read poll offset', err)
  }
  const saveOffset = () => {
    try {
      writeFileSync(OFFSET_FILE, `${offset}\n`)
    } catch (err) {
      log(`saving offset failed: ${err}`)
    }
  }
  for (let attempt = 0; ; ) {
    try {
      const updates: any[] = await api('getUpdates', {
        offset,
        timeout: 30,
        allowed_updates: ['message', 'edited_message', 'callback_query', 'message_reaction', 'stopped_message_generation', 'poll_answer'],
      })
      attempt = 0
      for (const u of updates) {
        offset = u.update_id + 1
        try {
          await handleWithRevive(u)
        } catch (err) {
          log(`update ${u.update_id} failed: ${err}`)
        }
        saveOffset()
      }
    } catch (err: any) {
      attempt++
      const delay = Math.min(1000 * attempt, 15_000)
      log(`getUpdates failed (${err?.message ?? err}), retrying in ${delay / 1000}s`)
      await sleep(delay)
    }
  }
})()
