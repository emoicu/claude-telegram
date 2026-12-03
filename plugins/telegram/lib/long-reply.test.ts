import { describe, expect, test } from 'bun:test'
import { FILE_CAPTION_CHARS, fileReply, sendsAsFile, unescapeMarkdownV2 } from './long-reply.ts'

describe('long replies', () => {
  test('MarkdownV2 escapes are removed', () => {
    expect(unescapeMarkdownV2('1\\. a\\_b \\(c\\) \\\\ d\\!')).toBe('1. a_b (c) \\ d!')
  })

  test('the caption is the first paragraph, cut when long', () => {
    const r = fileReply('# Title line\nmore\n\nsecond paragraph', 'rich', new Date('2026-12-03T06:40:05Z'))
    expect(r.caption).toBe('# Title line\nmore')
    expect(r.name).toBe('reply-20261203-064005.md')
    expect(r.body).toBe('# Title line\nmore\n\nsecond paragraph\n')
    const long = fileReply('x'.repeat(1000), 'text')
    expect(long.caption.length).toBe(FILE_CAPTION_CHARS)
    expect(long.caption.endsWith('…')).toBe(true)
  })

  test('a MarkdownV2 reply is saved without its escapes', () => {
    expect(fileReply('Done\\. See *bold*\\!', 'markdownv2').body).toBe('Done. See *bold*!\n')
  })

  test('which replies go as a file', () => {
    const base = { limit: 12_000, richLimit: 32_768 }
    expect(sendsAsFile({ ...base, length: 12_001, format: 'text' })).toBe(true)
    expect(sendsAsFile({ ...base, length: 12_000, format: 'markdownv2' })).toBe(false)
    expect(sendsAsFile({ ...base, length: 20_000, format: 'rich' })).toBe(false)
    expect(sendsAsFile({ ...base, length: 40_000, format: 'rich' })).toBe(true)
    expect(sendsAsFile({ ...base, length: 10, format: 'text', asked: true })).toBe(true)
    expect(sendsAsFile({ ...base, limit: 0, length: 99_999, format: 'text' })).toBe(false)
    expect(sendsAsFile({ ...base, limit: 0, length: 99_999, format: 'rich' })).toBe(false)
  })
})
