import { isNewer } from './version.ts'

/** One release of a changelog: its version and its top-level bullet points. */
export type Release = { version: string; items: string[] }

/**
 * The releases of a Markdown changelog (`## 1.2.3` or `## [1.2.3] - date`
 * headings, `- ` bullets) newer than `from` and up to `to`, in the
 * changelog's order. Nested bullets and other lines are left out; inline code
 * marks are dropped, since the result is sent as plain text.
 */
export function releasesBetween(markdown: string, from: string, to: string): Release[] {
  const out: Release[] = []
  let current: Release | undefined
  for (const line of markdown.split('\n')) {
    const heading = /^##\s+\[?v?(\d+\.\d+\.\d+[^\]\s]*)/.exec(line)
    if (heading) {
      const version = heading[1]!
      current = isNewer(version, from) && !isNewer(version, to) ? { version, items: [] } : undefined
      if (current) out.push(current)
      continue
    }
    const item = /^[-*]\s+(.*\S)/.exec(line)
    if (current && item) current.items.push(item[1]!.replace(/`([^`]*)`/g, '$1'))
  }
  return out.filter(r => r.items.length)
}

export type Entity = { type: 'expandable_blockquote'; offset: number; length: number }

/**
 * A Telegram message listing the releases: the header, then the items in a
 * collapsed quote (a version line before each release when there are
 * several), then `more(n)` when n items did not fit in `max` characters.
 */
export function changelogMessage(
  releases: Release[],
  header: string,
  more: (count: number) => string,
  max = 3800,
): { text: string; entities: Entity[] } {
  const lines: string[] = []
  let size = header.length + 1
  let left = releases.reduce((n, r) => n + r.items.length, 0)
  let full = false
  for (const r of releases) {
    for (const [k, item] of r.items.entries()) {
      // A release's version line only goes in with its first item.
      const add = [...(k === 0 && releases.length > 1 ? [r.version] : []), `• ${item}`]
      const addSize = add.reduce((n, l) => n + l.length + 1, 0)
      // Leave room for the "more" line while items are left after this one.
      if (size + addSize + (left > 1 ? 80 : 0) > max) {
        full = true
        break
      }
      lines.push(...add)
      size += addSize
      left--
    }
    if (full) break
  }
  const body = lines.join('\n')
  let text = `${header}\n${body}`
  const entities: Entity[] = body ? [{ type: 'expandable_blockquote', offset: header.length + 1, length: body.length }] : []
  if (left > 0) text += `\n${more(left)}`
  return { text, entities }
}
