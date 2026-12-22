import { afterEach, describe, expect, test } from 'bun:test'
import { SPACER } from './format.ts'
import { RICH_LIMIT, roomy, spaceOut } from './spacing.ts'

/** Lines joined; '~' stands for the empty paragraph. */
const md = (...lines: string[]) => lines.map(l => (l === '~' ? SPACER : l)).join('\n')
/** Spaced as expected, and spacing it again changes nothing. */
const check = (from: string, to: string) => {
  expect(spaceOut(from)).toBe(to)
  expect(spaceOut(to)).toBe(to)
}
const same = (text: string) => check(text, text)

describe('spaceOut', () => {
  test('a cramped reply gets room between items, sections and the closing question', () => {
    check(
      md('**All fine, except the disk.**', '', '**Status**', '- **CPU**: 12%', '- **Disk**: 78%', '', '**Next**', '1. Clean up', '2. Limit the logs', '', 'Shall I?'),
      md(
        '**All fine, except the disk.**', '', '~', '', '**Status**', '', '- **CPU**: 12%', '', '- **Disk**: 78%', '', '~', '',
        '**Next**', '', '1. Clean up', '', '2. Limit the logs', '', '~', '', 'Shall I?',
      ),
    )
  })
  test('short replies stay as they are', () => {
    for (const text of ['', 'Done.', '**Done.**', '**Done.**\n\nAnything else?', 'One.\n\nTwo.', 'Done.\n\n**Go on?**', '**Done.**\n\n**Go on?**', '- one item\n\nand text']) same(text)
  })
  test('a bold closing question stands apart in a longer reply', () => {
    check(md('- a', '- b', '', '**Go on?**'), md('- a', '', '- b', '', '~', '', '**Go on?**'))
    check(md('**Why**', '', 'text', '', '**Go on?**'), md('**Why**', '', 'text', '', '~', '', '**Go on?**'))
  })
  test('a long list of short items stays compact, a long list of long ones does not', () => {
    const short = Array.from({ length: 9 }, (_, i) => `- item ${i}`)
    same(md(...short))
    same(md('Files:', ...short, '', 'That is all.'))
    check(md(...short.slice(0, 8)), md(...short.slice(0, 8).flatMap((l, i) => (i ? ['', l] : [l]))))
    const long = short.map(l => `${l} ${'words '.repeat(10).trim()}`)
    check(md(...long), md(...long.flatMap((l, i) => (i ? ['', l] : [l]))))
  })
  test('sub-items, wrapped text and code stay with their item', () => {
    check(
      md('- a', '  - a1', '  - a2', '- b', '  more b', 'and more', '- c', '  ```sh', '- not an item', '', '  ```', '- d'),
      md('- a', '  - a1', '  - a2', '', '- b', '  more b', 'and more', '', '- c', '  ```sh', '- not an item', '', '  ```', '', '- d'),
    )
    check(md('1. a', '  - a1', '2. b'), md('1. a', '  - a1', '', '2. b'))
  })
  test('task lists are lists', () => {
    check(md('- [x] a', '- [ ] b'), md('- [x] a', '', '- [ ] b'))
  })
  test('code, tables, quotes, math and HTML are not touched', () => {
    same(md('```', '- a', '- b', '**Title**', 'x', '', '- c', '```'))
    same(md('~~~md', '- a', '- b', '```', '- c', '~~~'))
    same(md('```', '- a', '- never closed'))
    same(md('    - indented code', '    - more'))
    same(md('| a | b |', '| --- | --- |', '| - x | **y** |'))
    same(md('> - a', '> - b', '> **c**'))
    same(md('$$', '- a', '- b', '$$'))
    same(md('<pre>', '- a', '', '- b', '</pre>'))
    same(md('---', '- - -', '* * *'))
  })
  test('lists inside <details> are spaced, without a gap on top', () => {
    check(
      md('<details><summary>More</summary>', '', '**Why**', '- a', '- b', '', '</details>', '', '**Next**', 'text'),
      md('<details><summary>More</summary>', '', '**Why**', '', '- a', '', '- b', '', '</details>', '', '~', '', '**Next**', '', 'text'),
    )
  })
  test('what only looks like a list or a title is left alone', () => {
    same(md('It was built in', '2026. Then it grew.', '- '))
    same(md('some prose', '**bold in the middle**', 'more prose'))
    same(md('**bold** start', '**a** and **b**'))
    same('-1\n-2')
  })
  test('a list right under its introduction, and one list after another', () => {
    check(md('Two:', '- a', '- b'), md('Two:', '', '- a', '', '- b'))
    check(md('- a', '- b', '1. c', '2. d'), md('- a', '', '- b', '', '1. c', '', '2. d'))
  })
  test('no empty paragraph next to a heading or rule', () => {
    check(md('- a', '- b', '', '---', '', '**T**', 'x'), md('- a', '', '- b', '', '---', '', '**T**', '', 'x'))
  })
  test('never drops, changes or reorders a line', () => {
    const parts = ['- a', '  - b', '1. c', '2) d', '**T**', '**T**：', 'text', '', '', '```', '~~~', '> q', '# h', '---', '| a | b |', '| - | - |', '<details>', '</details>', '$$', SPACER, '    x', '\t- y', '- **k**: `v`']
    let seed = 7
    const next = (n: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % n
    }
    const real = (s: string) => s.split('\n').filter(l => l.trim() && l !== SPACER)
    for (let i = 0; i < 5000; i++) {
      const text = Array.from({ length: 1 + next(14) }, () => parts[next(parts.length)]!).join('\n')
      const out = spaceOut(text)
      expect(real(out)).toEqual(real(text))
      expect(spaceOut(out)).toBe(out)
    }
  })
})

describe('roomy', () => {
  afterEach(() => {
    delete process.env.TELEGRAM_REPLY_SPACING
  })
  test('TELEGRAM_REPLY_SPACING=off keeps replies as written', () => {
    expect(roomy('- a\n- b')).toBe('- a\n\n- b')
    process.env.TELEGRAM_REPLY_SPACING = 'off'
    expect(roomy('- a\n- b')).toBe('- a\n- b')
  })
  test('gives up the gaps rather than exceed the size of a rich message', () => {
    const line = `- ${'x'.repeat(98)}`
    const text = Array.from({ length: 324 }, () => line).join('\n')
    expect(text.length).toBeLessThanOrEqual(RICH_LIMIT)
    expect(spaceOut(text).length).toBeGreaterThan(RICH_LIMIT)
    expect(roomy(text)).toBe(text)
  })
})
