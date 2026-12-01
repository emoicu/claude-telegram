import { describe, expect, test } from 'bun:test'
import { changelogMessage, releasesBetween } from './changelog.ts'

const MD = `# Changelog

## 2.1.333

- Added \`/code-review\` support
- Fixed a crash
  - nested detail

## 2.1.332

- Improved startup

## [2.1.331] - 2026-11-28

### Fixed

- Old fix
`

describe('releasesBetween', () => {
  test('takes releases after from, up to and including to', () => {
    expect(releasesBetween(MD, '2.1.331', '2.1.333')).toEqual([
      { version: '2.1.333', items: ['Added /code-review support', 'Fixed a crash'] },
      { version: '2.1.332', items: ['Improved startup'] },
    ])
  })
  test('reads bracketed headings and skips newer releases', () => {
    expect(releasesBetween(MD, '2.1.330', '2.1.331')).toEqual([{ version: '2.1.331', items: ['Old fix'] }])
  })
  test('nothing when the new version is not in the changelog yet', () => {
    expect(releasesBetween(MD, '2.1.333', '2.1.334')).toEqual([])
  })
})

describe('changelogMessage', () => {
  const more = (n: number) => `…${n} more`
  test('one release: items in a collapsed quote after the header', () => {
    const { text, entities } = changelogMessage([{ version: '1.0.1', items: ['a', 'b'] }], 'What changed:', more)
    expect(text).toBe('What changed:\n• a\n• b')
    expect(entities).toEqual([{ type: 'expandable_blockquote', offset: 14, length: 7 }])
    expect(text.slice(14, 21)).toBe('• a\n• b')
  })
  test('several releases get a version line each', () => {
    const { text } = changelogMessage(
      [
        { version: '1.0.2', items: ['x'] },
        { version: '1.0.1', items: ['y'] },
      ],
      'H',
      more,
    )
    expect(text).toBe('H\n1.0.2\n• x\n1.0.1\n• y')
  })
  test('cut to fit, saying how many items are left', () => {
    const items = Array.from({ length: 100 }, (_, i) => `item ${i} ${'z'.repeat(80)}`)
    const { text, entities } = changelogMessage([{ version: '1.0.1', items }], 'H', more, 1000)
    expect(text.length).toBeLessThanOrEqual(1000)
    const shown = text.split('\n').filter(l => l.startsWith('• ')).length
    expect(text.endsWith(`…${100 - shown} more`)).toBe(true)
    expect(entities[0]!.offset + entities[0]!.length).toBeLessThan(text.length)
  })
  test('a version line is not left without its items', () => {
    const { text } = changelogMessage(
      [
        { version: '1.0.3', items: ['x'.repeat(30)] },
        { version: '1.0.2', items: ['y'.repeat(30)] },
        { version: '1.0.1', items: ['z'.repeat(30)] },
      ],
      'H',
      more,
      130,
    )
    expect(text).toBe(`H\n1.0.3\n• ${'x'.repeat(30)}\n…2 more`)
  })
})
