/**
 * Reading a dialog off a Claude Code screen (the text of `tmux capture-pane`).
 *
 * Some dialogs are drawn only in the terminal and fire no hook, the
 * usage-limit menu for one: the session waits there and every message from
 * Telegram queues behind it. The router finds such a screen and shows it in
 * the chat, with a button per option. These helpers are pure, so they can be
 * tested on captured screens.
 */

/** One numbered option of a menu: "❯ 1. Stop and wait" → { n: 1, text, selected }. */
export type MenuOption = { n: number; text: string; selected: boolean }

export type Screen = {
  /** The lines above the options that ask the question (may be empty). */
  question: string[]
  /** The numbered options, 1..k in order; empty when none were recognised. */
  options: MenuOption[]
  /** Looks like a permission prompt: answered at the terminal, never by button. */
  permission: boolean
  /** The last lines of the screen, cleaned of borders, for the chat. */
  tail: string[]
}

const BORDER = /^[\s│┃|╭╮╰╯┌┐└┘]+|[\s│┃|╭╮╰╯┌┐└┘]+$/g
const isRule = (l: string | undefined) => /^\s*[─━═╌┄-]{3,}/.test(l ?? '')
const OPTION = /^(❯|›|>)?\s*(\d{1,2})[.)]\s+(.+)$/
const PERMISSION = /Do you want to (proceed|make this edit|create|allow|run)|permission/i
const MAX_TAIL = 20
const MAX_QUESTION = 4

/** Strip the box drawing around a line and trailing blanks. */
export function cleanLine(line: string): string {
  return line.replace(BORDER, '')
}

/**
 * Whether Claude Code's input box shows: a ❯ line right below a rule with
 * another rule below it. A dialog takes the box's place, so a waiting
 * session with this box is not stuck in a dialog. A ❯ line that is a
 * numbered option ("❯ 1. Yes") is a menu, not the box.
 */
export function hasInputBox(screen: string): boolean {
  const lines = screen.split('\n')
  for (let i = lines.length - 1; i > 0; i--) {
    const l = lines[i]!.trimStart()
    if (!l.startsWith('❯') || OPTION.test(l) || !isRule(lines[i - 1])) continue
    if (lines.some((x, j) => j > i && isRule(x))) return true
  }
  return false
}

/**
 * The last run of numbered options on the screen: 1, 2, 3… in order, other
 * lines (descriptions) allowed between them, one of them marked as the
 * cursor (❯). Fewer than two options, or no cursor, is not a menu.
 */
export function menuOptions(lines: string[]): { options: MenuOption[]; first: number } {
  const found: { i: number; opt: MenuOption }[] = []
  lines.forEach((raw, i) => {
    const m = OPTION.exec(cleanLine(raw))
    if (m) found.push({ i, opt: { n: Number(m[2]), text: m[3]!.trim(), selected: !!m[1] } })
  })
  for (let s = found.length - 1; s >= 0; s--) {
    if (found[s]!.opt.n !== 1) continue
    const run = [found[s]!]
    for (let k = s + 1; k < found.length && found[k]!.opt.n === run.length + 1 && found[k]!.i - run.at(-1)!.i <= 4; k++) run.push(found[k]!)
    if (run.length >= 2 && run.some(r => r.opt.selected)) return { options: run.map(r => r.opt), first: run[0]!.i }
  }
  return { options: [], first: -1 }
}

/** Read a screen: the question, its options, and a clean tail of it. */
export function readScreen(screen: string): Screen {
  const lines = screen.split('\n')
  const { options, first } = menuOptions(lines)
  // Up to a few lines above the options; a rule or two blank lines in a row end it.
  const question: string[] = []
  let blanks = 0
  for (let i = first - 1; i >= 0 && question.length < MAX_QUESTION; i--) {
    const l = cleanLine(lines[i]!)
    if (isRule(l)) break
    if (!l) {
      if (question.length && ++blanks >= 2) break
      continue
    }
    blanks = 0
    question.unshift(l)
  }
  const tail = lines
    .map(l => cleanLine(l))
    .filter(l => l && !isRule(l))
    .slice(-MAX_TAIL)
  return { question, options, permission: PERMISSION.test([...question, ...options.map(o => o.text)].join('\n')), tail }
}

/** What identifies a dialog: its question and options, not the cursor (the screen when it has no options). */
export function menuKey(s: Screen): string {
  return JSON.stringify(s.options.length ? [s.question, s.options.map(o => [o.n, o.text])] : s.tail)
}

/**
 * Keys that move the cursor from the selected option to option `n` and
 * choose it: arrows then Enter (a digit key alone may choose at once in one
 * menu and type into the next screen in another).
 */
export function keysFor(s: Screen, n: number): string[] | undefined {
  const from = s.options.findIndex(o => o.selected)
  const to = s.options.findIndex(o => o.n === n)
  if (from < 0 || to < 0) return undefined
  const step = to > from ? 'Down' : 'Up'
  return [...Array<string>(Math.abs(to - from)).fill(step), 'Enter']
}

/** What a dialog is, for the chat: the usage-limit menu, a permission prompt, another menu, or no options read. */
export type DialogKind = 'limit' | 'permission' | 'menu' | 'screen'

export function dialogKind(s: Screen): DialogKind {
  if (s.permission) return 'permission'
  if (!s.options.length) return 'screen'
  return /hit your (usage )?limit|usage limit|limit resets|resets? .*\d(am|pm|:)/i.test(s.question.join('\n')) ? 'limit' : 'menu'
}

/**
 * When a usage limit resets, from the question ("resets 5am (UTC)"): the
 * text as shown, and how long until then when the time is given in UTC
 * (the zone of the server, not of whoever reads the chat).
 */
export function resetOf(s: Screen, now: number): { at: string; inMs?: number } | undefined {
  const m = /resets\s+([^·\n]+?)\s*(?:·|$)/im.exec(s.question.join('\n'))
  if (!m) return undefined
  const at = m[1]!.trim()
  const hm = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(UTC\)$/i.exec(at)
  if (!hm) return { at }
  const hour = (Number(hm[1]) % 12) + (hm[3]!.toLowerCase() === 'pm' ? 12 : 0)
  const d = new Date(now)
  let when = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, Number(hm[2] ?? 0))
  if (when <= now) when += 24 * 3600_000
  return { at, inMs: when - now }
}

/** Number buttons in rows of at most `per`. */
export function rowsOf<T>(items: T[], per = 5): T[][] {
  const rows: T[][] = []
  for (let i = 0; i < items.length; i += per) rows.push(items.slice(i, i + per))
  return rows
}

/** Escape &, < and > for a Telegram HTML message. */
export const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
