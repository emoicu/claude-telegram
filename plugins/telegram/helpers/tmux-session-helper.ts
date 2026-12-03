#!/usr/bin/env bun
/**
 * tmux session helper for the Telegram channel plugin.
 *
 * Claude Code's /clear, /usage, /model and /effort only exist inside its
 * interactive terminal. When Claude runs inside tmux, this helper performs
 * them on the user's behalf: it waits until the session is idle, types the
 * command into the session's tmux pane, reads the result from the screen and
 * reports it to the Telegram chat.
 *
 * The plugin runs it when TELEGRAM_COMMAND_HELPER=builtin and passes context
 * through the environment:
 *   TELEGRAM_HELPER_CLAUDE_PID  pid of the Claude Code process to drive
 *   TELEGRAM_HELPER_CHAT_ID     chat to report to
 *   TELEGRAM_BOT_TOKEN          bot token
 *   TELEGRAM_STATE_DIR          plugin state dir (log and lock file)
 *
 * Usage: tmux-session-helper.ts new | usage | model [name] | effort [level]
 *
 * The first invocation returns immediately and re-runs itself detached, so
 * the plugin never waits on a busy session. Jobs are serialised with a lock.
 */
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, openSync, closeSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expandTimes, plainMarkdown } from '../lib/format.ts'
import { translator } from '../lib/i18n.ts'
import { formatUsage, parseUsagePanel } from '../lib/usage.ts'

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
const STATE_DIR = process.env.TELEGRAM_STATE_DIR ?? join(CLAUDE_DIR, 'channels', 'telegram')
const LOG = join(STATE_DIR, 'session-helper.log')
const t = translator(STATE_DIR)
const LOCK = join(STATE_DIR, `session-helper-${process.env.TELEGRAM_HELPER_CLAUDE_PID ?? 'x'}.lock`)
const PID = process.env.TELEGRAM_HELPER_CLAUDE_PID ?? ''
const CHAT = process.env.TELEGRAM_HELPER_CHAT_ID ?? ''
const TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? ''
const THREAD = Number(process.env.TELEGRAM_TOPIC_THREAD) || undefined

const MODELS = ['default', 'fable', 'opus', 'sonnet', 'haiku']
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'auto']
const SAFE_ARG = /^[A-Za-z0-9._:-]{1,40}$/

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const API_ROOT = (process.env.TELEGRAM_API_ROOT || 'https://api.telegram.org').replace(/\/+$/, '')

function log(msg: string): void {
  try {
    appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`)
  } catch {}
}

async function tg(method: string, body: Record<string, unknown>): Promise<boolean> {
  if (!TOKEN || !CHAT) return false
  try {
    const res = await fetch(`${API_ROOT}/bot${TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: CHAT,
        // Topic sessions report into their own topic.
        ...(THREAD && CHAT === process.env.TELEGRAM_TOPIC_CHAT ? { message_thread_id: THREAD } : {}),
        ...body,
      }),
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) log(`${method} failed: HTTP ${res.status}`)
    return res.ok
  } catch (err) {
    log(`${method} failed: ${err instanceof Error ? err.name : 'error'}`)
    return false
  }
}

const send = (text: string, reply_markup?: unknown) =>
  tg('sendMessage', reply_markup ? { text, reply_markup } : { text })

/** A rich Markdown message (Bot API 10.1), plain text if Telegram rejects it. */
async function sendRich(markdown: string, reply_markup?: unknown): Promise<void> {
  const extra = reply_markup ? { reply_markup } : {}
  if (await tg('sendRichMessage', { rich_message: { markdown: expandTimes(markdown, 'rich') }, ...extra })) return
  await tg('sendMessage', { text: plainMarkdown(expandTimes(markdown, 'text')), ...extra })
}

// ---- Claude session and tmux --------------------------------------------

function session(): { status?: string; tmux?: string } | undefined {
  try {
    return JSON.parse(readFileSync(join(CLAUDE_DIR, 'sessions', `${PID}.json`), 'utf8'))
  } catch {
    return undefined
  }
}

/** "claude:@0.%0" → "%0" (tmux pane ids are valid targets on their own). */
function paneTarget(): string | undefined {
  const t = session()?.tmux
  if (!t) return undefined
  const pane = /%\d+/.exec(t)
  return pane ? pane[0] : t
}

function tmux(...args: string[]): string {
  return execFileSync('tmux', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

const capture = (pane: string) => tmux('capture-pane', '-t', pane, '-p')

/** A job stopped because the session started working: nothing was run. */
class Aborted extends Error {}

/**
 * The text in Claude Code's input line: the ❯ line between two rules
 * (menus under the box may mark their own lines with ❯), else the last ❯ line.
 */
export function inputLine(screen: string): string | undefined {
  const lines = screen.split('\n')
  const rule = (l: string | undefined) => (l ?? '').trimStart().startsWith('─')
  const boxed = lines.filter((l, i) => l.trimStart().startsWith('❯') && rule(lines[i - 1]) && rule(lines[i + 1]))
  const line = boxed.at(-1) ?? lines.filter(l => l.includes('❯')).at(-1)
  if (line === undefined) return undefined
  return line.slice(line.indexOf('❯') + 1).replace(/│\s*$/, '').trim()
}

/** Lines printed after the last echo of `cmd` (`❯ cmd`): what that command opened. */
export function linesAfterEcho(screen: string, cmd: string): string[] {
  const lines = screen.split('\n')
  let idx = -1
  lines.forEach((ln, i) => {
    if (ln.trim() === `❯ ${cmd}`) idx = i
  })
  return idx < 0 ? [] : lines.slice(idx + 1)
}

/**
 * Press a key only while the session is idle. A permission prompt only
 * shows during a turn, and Enter there would allow a call nobody has seen;
 * Escape would cut the turn short. Returns whether the key was pressed.
 */
function pressWhileIdle(pane: string, key: string, why: string): boolean {
  const status = session()?.status
  if (status !== 'idle') {
    log(`${key} not pressed (${why}): the session is ${status ?? 'unknown'}`)
    return false
  }
  tmux('send-keys', '-t', pane, key)
  return true
}

/** Type a command and run it, only if the session is still idle and the input line holds exactly it. */
async function typeCommand(pane: string, text: string): Promise<void> {
  if (session()?.status !== 'idle') throw new Aborted(`the session got busy before ${text}`)
  tmux('send-keys', '-t', pane, '-l', text)
  await sleep(1000)
  const typed = inputLine(capture(pane))
  if (typed !== text || !pressWhileIdle(pane, 'Enter', `run ${text}`)) {
    // Take back what was typed, so nobody's later Enter runs it.
    if (typed?.endsWith(text)) tmux('send-keys', '-t', pane, 'C-u')
    throw new Aborted(`${text} not run: input line ${JSON.stringify(typed ?? '')}, session ${session()?.status ?? 'unknown'}`)
  }
}

/** Idle for 3 consecutive seconds, waiting up to 10 minutes. */
async function waitIdle(): Promise<boolean> {
  let ok = 0
  for (let i = 0; i < 600; i++) {
    if (session()?.status === 'idle') {
      if (++ok >= 3) return true
    } else {
      ok = 0
    }
    await sleep(1000)
  }
  return false
}

// ---- jobs ------------------------------------------------------------------

async function jobNew(pane: string): Promise<void> {
  await typeCommand(pane, '/clear')
  await sleep(3000)
  log('new: typed /clear')
  await send(t('helperNew'))
}

async function jobUsage(pane: string): Promise<void> {
  let text: string | undefined
  for (let attempt = 0; attempt < 2 && !text; attempt++) {
    if (attempt > 0 && !(await waitIdle())) break
    // The panel is tall; a small window cuts it off. Enlarge, read, restore.
    let resized = false
    const [w, h] = tmux('display-message', '-p', '-t', pane, '#{window_width} #{window_height}').trim().split(' ').map(Number)
    if ((w ?? 0) < 100 || (h ?? 0) < 45) {
      try {
        tmux('resize-window', '-t', pane, '-x', '140', '-y', '50')
        resized = true
        await sleep(1000)
      } catch {}
    }
    await typeCommand(pane, '/usage')
    await sleep(4000)
    const screen = capture(pane)
    pressWhileIdle(pane, 'Escape', 'close /usage')
    await sleep(1000)
    if (resized) {
      try {
        tmux('set-option', '-w', '-u', '-t', pane, 'window-size')
      } catch {}
    }
    const panel = parseUsagePanel(screen)
    text = panel && formatUsage(panel, Date.now(), t)
  }
  log(`usage: ${text ? 'read panel' : 'panel not found'}`)
  if (text) await sendRich(text)
  else await send(t('helperUsageFailed'))
}

/** Text Claude Code printed below the last `❯ <cmd>` echo, if it is new. */
function slashOutput(screen: string, cmd: string, minEchoes: number): string {
  const lines = screen.split('\n')
  let idx = -1
  let seen = 0
  lines.forEach((ln, i) => {
    if (ln.trim() === `❯ ${cmd}`) {
      idx = i
      seen++
    }
  })
  if (idx < 0 || seen < minEchoes) return ''
  const parts: string[] = []
  for (const ln of lines.slice(idx + 1)) {
    const s = ln.trim()
    if (!s || s.startsWith('❯')) break
    parts.push(s.replace(/^⎿/, '').trim())
  }
  return parts.filter(Boolean).join(' ')
}

function describeSlash(cmd: string, out: string): { text: string; switched?: boolean } {
  let m: RegExpExecArray | null
  if (!out) return { text: t('helperNoResult', { cmd }) }
  m = /Set model to (.+?) and saved as your default/.exec(out)
  if (m) return { text: t('helperModelSwitched', { model: m[1] }), switched: true }
  m = /Kept model as (.+)/.exec(out)
  if (m) return { text: t('helperModelUnchanged', { model: m[1] }) }
  m = /Model '(.+)' not found/.exec(out)
  if (m) return { text: t('helperModelUnknown', { model: m[1], options: MODELS.join(', ') }) }
  m = /Set effort level to (\w+)/.exec(out)
  if (m) return { text: t('helperEffortSet', { effort: m[1] }) }
  if (out.startsWith('Effort level set to auto')) return { text: t('helperEffortAuto') }
  if (out.startsWith('Invalid argument')) return { text: t('helperEffortInvalid', { options: EFFORTS.join(', ') }) }
  return { text: `ℹ️ ${out}` }
}

async function jobSlash(pane: string, cmd: string): Promise<void> {
  const escaped = cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const before = (capture(pane).match(new RegExp(`^❯ ${escaped}\\s*$`, 'gm')) ?? []).length
  await typeCommand(pane, cmd)
  let out = ''
  let confirmed = false
  let screen = ''
  for (let i = 0; i < 8; i++) {
    await sleep(1500)
    screen = capture(pane)
    // Switching model mid-conversation asks "Switch model?" with Yes
    // preselected: confirm only that dialog, opened by this command.
    if (!confirmed && linesAfterEcho(screen, cmd).some(l => l.includes('Switch model?'))) {
      if (!pressWhileIdle(pane, 'Enter', 'confirm the model switch')) break
      confirmed = true
      continue
    }
    out = slashOutput(screen, cmd, before + 1)
    if (out) break
  }
  // Older echoes may have scrolled away, which breaks the count; retry once.
  if (!out) out = slashOutput(screen, cmd, 1)
  if (!out) pressWhileIdle(pane, 'Escape', 'close a panel left open')
  const described = describeSlash(cmd, out)
  let msg = described.text
  if (confirmed && described.switched) msg += `\n\n${t('helperSlowerNext')}`
  log(`slash: ${cmd} -> ${msg.split('\n')[0]}`)
  await send(msg, { remove_keyboard: true })
}

// ---- entry -----------------------------------------------------------------

/** Whether process `pid` still runs (EPERM: it does, as another user). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The pid in a lock file, undefined when there is none or it is not written yet. */
function lockPid(file: string): number | undefined {
  try {
    const pid = Number(readFileSync(file, 'utf8').trim())
    return Number.isInteger(pid) && pid > 0 ? pid : undefined
  } catch {
    return undefined
  }
}

/**
 * Take the job lock: a file holding the pid of the job that has it. A lock
 * is stale only when that process is gone, however long its job takes (it
 * may wait for the session for 10 minutes, twice for /usage). A lock with
 * no pid yet is being taken right now, unless it is old.
 */
export function acquireLock(file: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx') // atomic: fails if another job has it
      writeFileSync(fd, String(process.pid))
      closeSync(fd)
      return true
    } catch {}
    const pid = lockPid(file)
    if (pid === process.pid || (pid !== undefined && alive(pid))) return false
    try {
      if (pid === undefined && Date.now() - statSync(file).mtimeMs < 60_000) return false
      // Stale: remove it, unless another job replaced it meanwhile.
      if (lockPid(file) === pid) rmSync(file)
    } catch {
      // Gone already: try again.
    }
  }
  return false
}

/** Release the lock, only if this process holds it. */
export function releaseLock(file: string): void {
  try {
    if (lockPid(file) === process.pid) rmSync(file)
  } catch {}
}

/** How long a job waits for the one before it before giving up. */
const LOCK_WAIT_MS = 30 * 60_000

async function runJob(command: string, arg: string): Promise<void> {
  let held = acquireLock(LOCK)
  for (const end = Date.now() + LOCK_WAIT_MS; !held && Date.now() < end; held = acquireLock(LOCK)) await sleep(1000)
  if (!held) {
    // Never run beside another job, nor touch its lock.
    log(`job ${command}: another job kept the lock, giving up`)
    await send(t('helperBusy', { command }))
    return
  }
  try {
    if (!(await waitIdle())) {
      await send(t('helperBusy', { command }))
      return
    }
    const pane = paneTarget()
    if (!pane) {
      await send(t('helperNeedsTmux', { command }))
      return
    }
    if (command === 'new') await jobNew(pane)
    else if (command === 'usage') await jobUsage(pane)
    else await jobSlash(pane, `/${command} ${arg}`)
  } catch (err) {
    log(`job ${command} failed: ${err}`)
    if (err instanceof Aborted) {
      await send(t('helperBusy', { command }))
      return
    }
    await send(t('helperError', { command, error: err instanceof Error ? err.message.split('\n')[0] : t('helperUnknownError') }))
  } finally {
    releaseLock(LOCK)
  }
}

async function main(): Promise<void> {
  const [command = '', arg = '', detached] = process.argv.slice(2)
  if (!PID || !CHAT) {
    console.error('missing TELEGRAM_HELPER_CLAUDE_PID or TELEGRAM_HELPER_CHAT_ID')
    process.exit(2)
  }
  if (!['new', 'usage', 'model', 'effort'].includes(command)) {
    console.error('usage: tmux-session-helper.ts new | usage | model [name] | effort [level]')
    process.exit(2)
  }
  if (arg && !SAFE_ARG.test(arg)) {
    console.error('argument may only contain letters, digits and . _ : -')
    process.exit(2)
  }

  if ((command === 'model' || command === 'effort') && !arg) {
    // The plugin shows the picker itself; a bare call has nothing to apply.
    console.error(`/${command} needs an argument`)
    process.exit(2)
  }

  if (detached !== '--job') {
    const child = spawn(process.execPath, [process.argv[1]!, command, arg, '--job'], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    })
    child.unref()
    return
  }
  await runJob(command, arg)
}

// Imported by tests for the lock; run as a script otherwise.
if (import.meta.main) void main()
