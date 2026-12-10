// The job lock of helpers/tmux-session-helper.ts (no tmux needed).
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'session-helper-test-'))
// Keep the helper's own state (log, language) away from the real one.
process.env.TELEGRAM_STATE_DIR = dir
const { acquireLock, inputBox, inputLine, linesAfterEcho, releaseLock, usagePanelOpen } = await import('../helpers/tmux-session-helper.ts')

let n = 0
const lockFile = () => join(dir, `lock-${n++}.lock`)

/** A pid that no longer runs. */
async function deadPid(): Promise<number> {
  const proc = Bun.spawn(['true'])
  await proc.exited
  return proc.pid
}

/** A process other than this one that keeps running until killed. */
function otherProcess() {
  return Bun.spawn(['sleep', '30'])
}

describe('session helper lock', () => {
  test('is taken once and holds the pid of its job', () => {
    const file = lockFile()
    expect(acquireLock(file)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(String(process.pid))
    expect(acquireLock(file)).toBe(false)
    releaseLock(file)
    expect(existsSync(file)).toBe(false)
  })

  test('a lock held by a running job is never stale, however old', async () => {
    const other = otherProcess()
    try {
      const file = lockFile()
      writeFileSync(file, String(other.pid))
      const old = (Date.now() - 60 * 60_000) / 1000
      utimesSync(file, old, old)
      expect(acquireLock(file)).toBe(false)
      // Not ours, so it is not released either.
      releaseLock(file)
      expect(readFileSync(file, 'utf8')).toBe(String(other.pid))
    } finally {
      other.kill()
      await other.exited
    }
  })

  test('a lock left by a job that died is taken over at once', async () => {
    const file = lockFile()
    writeFileSync(file, String(await deadPid()))
    expect(acquireLock(file)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(String(process.pid))
  })

  test('a lock without a pid is being taken, unless it is old', () => {
    const file = lockFile()
    writeFileSync(file, '')
    expect(acquireLock(file)).toBe(false)
    const old = (Date.now() - 2 * 60_000) / 1000
    utimesSync(file, old, old)
    expect(acquireLock(file)).toBe(true)
  })
})

describe('reading the screen', () => {
  const screen = [
    '❯ /model opus',
    '  ⎿  Set model to Opus',
    '',
    '● Working on it',
    '────────────────',
    '❯ /model sonnet',
    '────────────────',
  ].join('\n')
  test('the input line is the prompt line inside the box, not a menu line below it', () => {
    expect(inputLine(screen)).toBe('/model sonnet')
    expect(inputLine(`${screen}\n  ❯ /model   Set the AI model`)).toBe('/model sonnet')
    expect(inputLine('│ ❯ /usage   │')).toBe('/usage')
    expect(inputLine('no prompt here')).toBeUndefined()
  })
  test('the input box holds every line of a multi-line input, and only the box', () => {
    const rule = '────────────────'
    const multi = ['● ❯ quoted in a reply', rule, '❯ 刚刚发生什么了 first line', '  second line', rule, '  ⏵⏵ auto mode on'].join('\n')
    expect(inputBox(multi)).toEqual(['刚刚发生什么了 first line', 'second line'])
    expect(inputBox(screen)).toEqual(['/model sonnet'])
    expect(inputBox([rule, '❯ Try "edit <filepath> to…"', rule, '  ❯ /model   Set the AI model'].join('\n'))).toEqual([
      'Try "edit <filepath> to…"',
    ])
    // A dialog in place of the box, or a box cut off at the bottom.
    expect(inputBox(' Switch model?\n ❯ 1. Yes')).toBeUndefined()
    expect(inputBox([rule, '❯ half a box'].join('\n'))).toBeUndefined()
  })
  test('the /usage panel is told apart from other dialogs', () => {
    const panel = [
      '▔▔▔▔▔▔▔▔',
      '  Settings  Status   Config   Usage   Stats',
      '',
      '  Current session',
      '  ██████        12% used',
      '',
      '  ←/→ to switch · f to fix 2 of 4 · d to show day · w to show week · Esc to close',
      '',
    ].join('\n')
    expect(usagePanelOpen(panel)).toBe(true)
    // Claude Code 2.1.341 writes its key hints in lower case.
    expect(usagePanelOpen(panel.replace('Esc to close', 'esc to close'))).toBe(true)
    // A permission prompt: no tab row, and Esc cancels rather than closes.
    expect(usagePanelOpen(['Bash command', '  rm -rf build', ' ❯ 1. Yes', '   2. No', 'Esc to cancel'].join('\n'))).toBe(false)
    // The tab row alone, with something else under it, is not the open panel.
    expect(usagePanelOpen(['  Settings  Status   Config   Usage', '────', '❯ '].join('\n'))).toBe(false)
  })
  test('a dialog counts only when it comes after the echo of the command', () => {
    const before = ['● the docs say "Switch model?" asks first', '❯ /model opus', '  ⎿  Set model to Opus'].join('\n')
    expect(linesAfterEcho(before, '/model opus').some(l => l.includes('Switch model?'))).toBe(false)
    const after = ['❯ /model opus', ' Switch model?', ' ❯ 1. Yes'].join('\n')
    expect(linesAfterEcho(after, '/model opus').some(l => l.includes('Switch model?'))).toBe(true)
    expect(linesAfterEcho(after, '/model haiku')).toEqual([])
  })
})
