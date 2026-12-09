import { describe, expect, test } from 'bun:test'
import { cleanLine, hasInputBox, html, keysFor, label, menuKey, readScreen } from './menu'

const RULE = '─'.repeat(60)

// The usage-limit menu as Claude Code draws it (wording may change).
const LIMIT = [
  '⏺ Working on the migration…',
  '',
  RULE,
  " You've hit your limit · resets 5am (UTC)",
  '',
  ' What do you want to do?',
  '',
  ' ❯ 1. Stop and wait for limit to reset',
  '   2. Add funds to continue with extra usage',
  '      Uses your usage credits',
  '   3. Switch to Sonnet',
  '',
  ' Enter to confirm · Esc to cancel',
].join('\n')

const PERMISSION = [
  '╭──────────────────────────────────────╮',
  '│ Bash command                         │',
  '│   rm -rf build                       │',
  '│ Do you want to proceed?              │',
  '│ ❯ 1. Yes                             │',
  "│   2. Yes, and don't ask again        │",
  '│   3. No, and tell Claude what to do  │',
  '╰──────────────────────────────────────╯',
].join('\n')

const IDLE = ['⏺ Done.', '', RULE, '❯ ', RULE, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n')

describe('readScreen', () => {
  test('reads the question and options of the usage-limit menu', () => {
    const s = readScreen(LIMIT)
    expect(s.question).toEqual(["You've hit your limit · resets 5am (UTC)", 'What do you want to do?'])
    expect(s.options).toEqual([
      { n: 1, text: 'Stop and wait for limit to reset', selected: true },
      { n: 2, text: 'Add funds to continue with extra usage', selected: false },
      { n: 3, text: 'Switch to Sonnet', selected: false },
    ])
    expect(s.permission).toBe(false)
    expect(s.tail.at(-1)).toBe('Enter to confirm · Esc to cancel')
    expect(s.tail).not.toContain(RULE)
  })

  test('strips box borders and tells a permission prompt apart', () => {
    const s = readScreen(PERMISSION)
    expect(s.question).toEqual(['Bash command', 'rm -rf build', 'Do you want to proceed?'])
    expect(s.options.map(o => o.text)).toEqual(['Yes', "Yes, and don't ask again", 'No, and tell Claude what to do'])
    expect(s.permission).toBe(true)
    expect(s.tail[0]).toBe('Bash command')
  })

  test('numbered lines without a cursor are not a menu', () => {
    const s = readScreen(['Steps:', '1. build', '2. test', '3. ship', RULE, '❯ ', RULE].join('\n'))
    expect(s.options).toEqual([])
  })

  test('the last menu on the screen wins, and it must start at 1', () => {
    const s = readScreen(['❯ 1. old', '  2. old too', 'later:', '  4. not a start', '❯ 1. new', '  2. newer'].join('\n'))
    expect(s.options.map(o => o.text)).toEqual(['new', 'newer'])
  })
})

describe('hasInputBox', () => {
  test('sees the input box of an idle session', () => {
    expect(hasInputBox(IDLE)).toBe(true)
  })
  test('a dialog in its place is not the box', () => {
    expect(hasInputBox(LIMIT)).toBe(false)
    expect(hasInputBox(PERMISSION)).toBe(false)
  })
  test('a menu option right under a rule is not the box', () => {
    expect(hasInputBox([RULE, '❯ 1. Yes', '  2. No', RULE].join('\n'))).toBe(false)
  })
})

describe('keysFor', () => {
  const s = readScreen(LIMIT)
  test('moves the cursor with arrows, then Enter', () => {
    expect(keysFor(s, 1)).toEqual(['Enter'])
    expect(keysFor(s, 3)).toEqual(['Down', 'Down', 'Enter'])
    const up = readScreen(LIMIT.replace('❯ 1.', '  1.').replace('   3. Switch', ' ❯ 3. Switch'))
    expect(keysFor(up, 1)).toEqual(['Up', 'Up', 'Enter'])
  })
  test('an option that is not there gives no keys', () => {
    expect(keysFor(s, 7)).toBeUndefined()
  })
})

test('menuKey ignores where the cursor is', () => {
  const moved = LIMIT.replace('❯ 1.', '  1.').replace('   2. Add', ' ❯ 2. Add')
  expect(menuKey(readScreen(moved))).toBe(menuKey(readScreen(LIMIT)))
  expect(menuKey(readScreen(PERMISSION))).not.toBe(menuKey(readScreen(LIMIT)))
})

test('helpers', () => {
  expect(cleanLine('│ a │')).toBe('a')
  expect(html('<b>&')).toBe('&lt;b&gt;&amp;')
  expect(label('x'.repeat(60))).toHaveLength(48)
  expect(label('short  text')).toBe('short text')
})
