import { describe, expect, test } from 'bun:test'
import { describeMessage, MAX_RICH_TEXT, richMessageText } from './inbound-text.ts'

describe('describeMessage', () => {
  test('location, live location and venue', () => {
    expect(describeMessage({ location: { latitude: 22.5, longitude: 114.05 } })).toBe('(location: 22.500000, 114.050000)')
    expect(describeMessage({ location: { latitude: 1, longitude: 2, live_period: 900 } })).toBe(
      '(location: 1.000000, 2.000000, live location shared for 15 min)',
    )
    expect(describeMessage({ location: { latitude: 1, longitude: 2, live_period: 0x7fffffff } })).toBe(
      '(location: 1.000000, 2.000000, live location shared until stopped)',
    )
    expect(
      describeMessage({
        location: { latitude: 1, longitude: 2 },
        venue: { title: 'Cafe', address: '1 Main St', location: { latitude: 1, longitude: 2 } },
      }),
    ).toBe('(venue: Cafe, 1 Main St; 1.000000, 2.000000)')
  })

  test('contact, dice, poll and quiz', () => {
    expect(describeMessage({ contact: { first_name: 'Ann', last_name: 'Lee', phone_number: '+100' } })).toBe('(contact: Ann Lee, +100)')
    expect(describeMessage({ dice: { emoji: '🎯', value: 6 } })).toBe('(dice 🎯: 6)')
    expect(describeMessage({ poll: { question: 'Lunch?', options: [{ text: 'Rice' }, { text: 'Noodles' }] } })).toBe(
      '(poll: Lunch?)\n- Rice\n- Noodles',
    )
    expect(describeMessage({ poll: { type: 'quiz', question: 'Q', options: [] } })).toBe('(quiz: Q)')
  })

  test('checklist', () => {
    const checklist = { title: 'Trip', tasks: [{ id: 1, text: 'Tickets', completion_date: 5 }, { id: 2, text: 'Hotel' }] }
    expect(describeMessage({ checklist })).toBe('(checklist: Trip)\n- [x] Tickets\n- [ ] Hotel')
  })

  test('service messages and empty input give undefined', () => {
    expect(describeMessage({ new_chat_members: [{ id: 1 }] })).toBeUndefined()
    expect(describeMessage({ pinned_message: { message_id: 1 } })).toBeUndefined()
    expect(describeMessage({ forum_topic_created: { name: 'x' } })).toBeUndefined()
    expect(describeMessage(undefined)).toBeUndefined()
  })

  test('a rich message with nothing readable still arrives', () => {
    expect(describeMessage({ rich_message: { blocks: [{ type: 'divider' }] } })).toBe('---')
    expect(describeMessage({ rich_message: { blocks: [] } })).toBe('(rich message)')
  })
})

describe('richMessageText', () => {
  test('paragraphs, headings, formatting and links', () => {
    const rich = {
      blocks: [
        { type: 'heading', size: 2, text: 'Plan' },
        { type: 'paragraph', text: ['Read ', { type: 'bold', text: 'this' }, ' and ', { type: 'url', text: 'docs', url: 'https://x.io' }] },
        { type: 'pre', language: 'ts', text: 'let a = 1' },
      ],
    }
    expect(richMessageText(rich)).toBe('## Plan\nRead this and docs (https://x.io)\n```ts\nlet a = 1\n```')
  })

  test('lists, tables, quotes, details and media', () => {
    const rich = {
      blocks: [
        {
          type: 'list',
          items: [
            { label: '', blocks: [{ type: 'paragraph', text: 'one' }], has_checkbox: true, is_checked: true },
            { label: '', blocks: [{ type: 'paragraph', text: 'two' }] },
          ],
        },
        { type: 'table', cells: [[{ text: 'a' }, { text: 'b|c' }], [{ text: '1' }, {}]] },
        { type: 'blockquote', blocks: [{ type: 'paragraph', text: 'wise' }], credit: 'Someone' },
        { type: 'details', summary: 'More', blocks: [{ type: 'paragraph', text: 'hidden' }] },
        { type: 'photo', photo: [], caption: { text: 'a cat' } },
        { type: 'document', document: { file_name: 'r.pdf' } },
        { type: 'map', location: { latitude: 1, longitude: 2 }, zoom: 3 },
      ],
    }
    expect(richMessageText(rich)).toBe(
      [
        '- [x] one',
        '- two',
        '| a | b/c |',
        '| 1 |  |',
        '> wise',
        '> — Someone',
        'More',
        'hidden',
        '(photo) a cat',
        '(document: r.pdf)',
        '(map: 1.000000, 2.000000)',
      ].join('\n'),
    )
  })

  test('a very long rich message is cut', () => {
    const text = richMessageText({ blocks: [{ type: 'paragraph', text: 'x'.repeat(MAX_RICH_TEXT + 50) }] })
    expect(text.length).toBe(MAX_RICH_TEXT + 1)
    expect(text.endsWith('…')).toBe(true)
  })

  test('unknown blocks fall back to their text or nested blocks', () => {
    expect(richMessageText({ blocks: [{ type: 'future', text: 'hi' }, { type: 'wrap', blocks: [{ type: 'paragraph', text: 'in' }] }] })).toBe(
      'hi\nin',
    )
  })
})
