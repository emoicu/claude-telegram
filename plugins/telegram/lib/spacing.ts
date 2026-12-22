// Room to breathe for Claude's rich replies. Telegram draws a Markdown list
// written without blank lines, and a bold line used as a section title, as
// one dense block on a phone. This adds the blank lines (and, before a
// section, an empty paragraph) to the Markdown on its way out, so the look
// does not depend on Claude remembering to write it that way.
//
// Only gaps are added: every line of the original stays as it was, in order.
// Code, tables, quotes and HTML blocks are passed through, and text that is
// spaced already comes back unchanged.

import { displayWidth, fenceTracker, SPACER } from './format.ts'

/** A longer list than this whose items are all short stays compact... */
export const COMPACT_OVER_ITEMS = 8
/** ...short meaning one line of at most this many columns (about a phone's width). */
export const COMPACT_ITEM_WIDTH = 40

type Kind = 'blank' | 'spacer' | 'bold' | 'text' | 'list' | 'open' | 'rule' | 'other'
/** `spaced`: a list whose items get (or have) blank lines between them. */
type Block = { kind: Kind; lines: string[]; spaced?: boolean }

const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+\S/
const BOLD_LINE = /^ {0,3}\*\*[^*\n]+\*\*[:：]?\s*$/
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/
const HEADING = /^ {0,3}#{1,6}\s/
const QUOTE = /^ {0,3}>/
const HTML = /^ {0,3}<(\/?[a-z][\w-]*(\s|\/?>|$)|!--)/i
const FENCE = /^\s*(`{3,}|~{3,})/

const isBlank = (l: string) => l.trim() === ''
const isSpacer = (l: string) => l.trim() === SPACER
const indentOf = (l: string) => /^\s*/.exec(l)![0].replace(/\t/g, '    ').length

/** A line that starts a block of its own, so it never continues a list item or paragraph above it. */
const startsBlock = (l: string) =>
  FENCE.test(l) || RULE.test(l) || HEADING.test(l) || QUOTE.test(l) || HTML.test(l) || isSpacer(l) || l.trim() === '$$'

/** Can this line start a list right below a paragraph? As in GitHub's Markdown, a number has to be 1. */
const interruptsText = (l: string) => {
  const m = ITEM.exec(l)
  return !!m && indentOf(l) <= 3 && (!/\d/.test(m[2]!) || parseInt(m[2]!, 10) === 1)
}

/** The list starting at lines[from]: its lines, spaced unless it is a long list of short items, and where it ends. */
function readList(lines: string[], from: number): { block: Block; end: number } {
  const first = ITEM.exec(lines[from]!)!
  const type = (marker: string) => (/\d/.test(marker) ? marker.slice(-1) : marker)
  const base = indentOf(lines[from]!)
  // Each item with the blank lines that follow it.
  const items: { lines: string[]; blanks: string[] }[] = []
  const inFence = fenceTracker()
  let i = from
  for (; i < lines.length; i++) {
    const line = lines[i]!
    const cur = items.at(-1)
    const m = ITEM.exec(line)
    if (cur && inFence.open()) {
      inFence(line)
      cur.lines.push(line)
    } else if (cur && isBlank(line)) {
      cur.blanks.push(line)
    } else if (cur && indentOf(line) >= base + 2) {
      // Belongs to the item: a sub-item, a second paragraph, code.
      inFence(line)
      cur.lines.push(...cur.blanks.splice(0), line)
    } else if (m && !RULE.test(line) && (!cur || type(m[2]!) === type(first[2]!))) {
      items.push({ lines: [line], blanks: [] })
    } else if (cur && !m && !cur.blanks.length && !startsBlock(line) && !BOLD_LINE.test(line)) {
      cur.lines.push(line) // the item's text running on, not indented
    } else break
  }
  const last = items.at(-1)!
  const end = i - last.blanks.length
  last.blanks = []
  const short = (it: { lines: string[] }) => it.lines.length === 1 && displayWidth(it.lines[0]!.trim()) <= COMPACT_ITEM_WIDTH
  const spaced = items.length > 1 && !(items.length > COMPACT_OVER_ITEMS && items.every(short))
  const out = items.flatMap((it, k) => [...it.lines, ...(spaced && k < items.length - 1 && !it.blanks.length ? [''] : it.blanks)])
  return { block: { kind: 'list', lines: out, spaced }, end }
}

function readBlocks(lines: string[]): Block[] {
  const blocks: Block[] = []
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!
    const start = i
    /** Take this line and those after it, up to and including the first one `last` accepts. */
    const through = (last: (l: string) => boolean) => {
      i++
      while (i < lines.length && !last(lines[i]!)) i++
      i = Math.min(i + 1, lines.length)
    }
    /** Take this line and those after it that `more` accepts. */
    const during = (more: (l: string) => boolean) => {
      i++
      while (i < lines.length && more(lines[i]!)) i++
    }
    let kind: Kind = 'other'
    if (isBlank(line)) {
      kind = 'blank'
      i++
    } else if (isSpacer(line)) {
      kind = 'spacer'
      i++
    } else if (FENCE.test(line)) {
      const inFence = fenceTracker()
      inFence(line)
      through(l => {
        inFence(l)
        return !inFence.open()
      })
    } else if (line.trim() === '$$') {
      through(l => l.trim() === '$$')
    } else if (/^ {0,3}<pre\b/i.test(line)) {
      if (/<\/pre>/i.test(line)) i++
      else through(l => /<\/pre>/i.test(l))
    } else if (HTML.test(line)) {
      during(l => !isBlank(l))
      // Right inside a <details>: what follows is the first thing in it.
      if (/(<\/summary>|<details[^>]*>)\s*$/i.test(lines[i - 1]!)) kind = 'open'
    } else if (QUOTE.test(line)) {
      during(l => QUOTE.test(l) || (!isBlank(l) && !startsBlock(l)))
    } else if (RULE.test(line) || HEADING.test(line)) {
      kind = 'rule'
      i++
    } else if (ITEM.test(line) && indentOf(line) <= 3) {
      const { block, end } = readList(lines, i)
      blocks.push(block)
      i = end
      continue
    } else if (BOLD_LINE.test(line)) {
      kind = 'bold'
      i++
    } else if (indentOf(line) > 3) {
      i++ // indented code
    } else {
      kind = 'text'
      during(l => !isBlank(l) && !startsBlock(l) && !interruptsText(l))
    }
    blocks.push({ kind, lines: lines.slice(start, i) })
  }
  return blocks
}

/**
 * Rich Markdown with room between the items of a list, around section titles
 * (a line that is all bold) and before the text after a list. A reply with
 * neither a list nor sections comes back as it is.
 */
export function spaceOut(md: string): string {
  const blocks = readBlocks(md.split('\n'))
  const solid = blocks.filter(b => b.kind !== 'blank' && b.kind !== 'spacer')
  const hasList = solid.some(b => b.spaced)
  const manyBolds = solid.filter(b => b.kind === 'bold').length > 1
  const out: string[] = []
  const blankLine = () => {
    if (out.length && !isBlank(out.at(-1)!)) out.push('')
  }
  /** The block before, blank lines aside. */
  let prev: Block | undefined
  let seen = 0
  for (const b of blocks) {
    if (b.kind === 'blank') {
      out.push(...b.lines)
      continue
    }
    if (b.kind !== 'spacer') seen++
    if (prev && b.kind === 'spacer') blankLine()
    else if (prev) {
      const next = solid[seen]
      // A bold line opens a section when something else follows it. As the
      // last line (a closing question) it stands apart only in a reply that
      // has a list or sections. Two bold lines in a row are a title and its
      // summary: they stay together.
      const section = b.kind === 'bold' && (next ? next.kind !== 'bold' : prev.kind !== 'bold' && (hasList || manyBolds))
      const afterList = !!prev.spaced && (b.kind === 'text' || b.kind === 'bold')
      const edge = prev.kind === 'spacer' || prev.kind === 'open' || prev.kind === 'rule'
      if ((section || afterList) && !edge) {
        blankLine()
        out.push(SPACER, '')
      } else if (
        prev.kind === 'spacer' || prev.kind === 'bold' ||
        (b.spaced && (prev.kind === 'text' || prev.kind === 'list')) ||
        (prev.spaced && b.kind === 'list')
      ) {
        blankLine()
      }
    }
    out.push(...b.lines)
    prev = b
  }
  return out.join('\n')
}

/** Most characters Telegram takes in one rich message. */
export const RICH_LIMIT = 32768

/**
 * Markdown Claude wrote, spaced out for the chat: as written when
 * TELEGRAM_REPLY_SPACING=off, or when the gaps would make it too long to send.
 */
export function roomy(md: string): string {
  if (process.env.TELEGRAM_REPLY_SPACING === 'off') return md
  const spaced = spaceOut(md)
  return spaced.length <= RICH_LIMIT ? spaced : md
}
