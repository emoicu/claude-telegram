import { describe, expect, test } from 'bun:test'
import { burstGap, type BurstItem, createBurster, FRAGMENT_CHARS, isFragment, MAX_MESSAGES, MAX_WAIT_MS, mergeBurst, TEXT_MAX_CHARS } from './burst'

const item = (id: number, content: string, meta: Record<string, string> = {}): BurstItem => ({
  content,
  meta: { chat_id: '1', message_id: String(id), user: 'u', ...meta },
})

/** A burster on a fake clock: run(ms) moves time on and fires what fell due. */
function fake() {
  let t = 0
  let timers: { at: number; fn: () => void; id: number }[] = []
  let ids = 0
  const out: BurstItem[] = []
  const b = createBurster({
    deliver: i => out.push(i),
    now: () => t,
    setTimer: (fn, ms) => {
      const id = ++ids
      timers.push({ at: t + ms, fn, id })
      return id
    },
    clearTimer: id => {
      timers = timers.filter(x => x.id !== id)
    },
  })
  const run = (ms: number) => {
    const end = t + ms
    for (;;) {
      const next = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      timers = timers.filter(x => x !== next)
      t = next.at
      next.fn()
    }
    t = end
  }
  return { b, out, run }
}

describe('burstGap', () => {
  test('text, files and the rest', () => {
    expect(burstGap({ kind: 'text', text: 'hi', textGapMs: 300 })).toBe(300)
    expect(burstGap({ kind: 'file', text: '(photo)', textGapMs: 300 })).toBe(500)
    expect(burstGap({ kind: 'other', text: '(voice message)', textGapMs: 300 })).toBeUndefined()
    expect(burstGap({ kind: 'text', text: '/help', textGapMs: 300 })).toBeUndefined()
  })

  test('a piece of a long paste waits longer, even with batching off', () => {
    const long = 'x'.repeat(FRAGMENT_CHARS)
    expect(burstGap({ kind: 'text', text: long, textGapMs: 300 })).toBe(1500)
    expect(burstGap({ kind: 'text', text: long, textGapMs: 0 })).toBe(1500)
    expect(burstGap({ kind: 'text', text: 'rest', textGapMs: 0, afterFragment: true })).toBe(1500)
    expect(burstGap({ kind: 'text', text: 'hi', textGapMs: 0 })).toBeUndefined()
    expect(burstGap({ kind: 'file', text: '(photo)', textGapMs: 0 })).toBeUndefined()
  })
})

describe('mergeBurst', () => {
  test('joins texts, keeps the last id and lists every id', () => {
    const m = mergeBurst([item(1, 'a'), item(2, 'b', { ts: 'later' })])
    expect(m.content).toBe('a\nb')
    expect(m.meta.message_id).toBe('2')
    expect(m.meta.message_ids).toBe('1,2')
    expect(m.meta.ts).toBe('later')
  })

  test('a split paste joins back whole', () => {
    const long = 'x'.repeat(FRAGMENT_CHARS)
    expect(mergeBurst([item(1, long), item(2, 'y')]).content).toBe(`${long}y`)
  })

  test('text longer than one Telegram message is no piece of a paste', () => {
    expect(isFragment('x'.repeat(FRAGMENT_CHARS - 1))).toBe(false)
    expect(isFragment('x'.repeat(TEXT_MAX_CHARS))).toBe(true)
    const rich = 'x'.repeat(TEXT_MAX_CHARS + 1)
    expect(isFragment(rich)).toBe(false)
    expect(burstGap({ kind: 'text', text: rich, textGapMs: 300 })).toBe(300)
    expect(mergeBurst([item(1, rich), item(2, 'summarize this')]).content).toBe(`${rich}\nsummarize this`)
  })

  test('a photo that could not be downloaded is reported for the batch', () => {
    const m = mergeBurst([item(1, '(photo)', { image_download_failed: 'true' }), item(2, 'what is it')])
    expect(m.meta.image_download_failed).toBe('true')
    expect(mergeBurst([item(1, 'a'), item(2, 'b')]).meta.image_download_failed).toBeUndefined()
  })

  test('photos, files and the first reply context', () => {
    const m = mergeBurst([
      item(1, '(photo)', { image_path: '/a.jpg' }),
      item(2, 'see', { reply_to_message_id: '9', reply_to_text: 'old', reply_to_image_path: '/old.jpg' }),
      item(3, '(photo)', { image_path: '/b.jpg' }),
      item(4, '(document: x,y.txt)', { attachment_kind: 'document', attachment_file_id: 'F1', attachment_name: 'x,y.txt' }),
      item(5, '(document: z)', { attachment_kind: 'document', attachment_file_id: 'F2' }),
    ])
    expect(m.meta.image_path).toBe('/a.jpg')
    expect(m.meta.image_paths).toBe('/a.jpg,/b.jpg')
    expect(m.meta.reply_to_message_id).toBe('9')
    expect(m.meta.reply_to_text).toBe('old')
    expect(m.meta.reply_to_image_path).toBe('/old.jpg')
    expect(m.meta.attachment_file_id).toBe('F1')
    expect(m.meta.attachment_name).toBe('x,y.txt')
    expect(m.meta.attachment_file_ids).toBe('F1,F2')
    expect(m.meta.attachment_names).toBe('x_y.txt,')
  })

  test('one message is left as it is', () => {
    const one = item(1, 'a', { image_path: '/a.jpg' })
    expect(mergeBurst([one])).toBe(one)
  })
})

describe('createBurster', () => {
  test('a quick burst goes out once, after the quiet window', () => {
    const { b, out, run } = fake()
    b.add('k', '1', item(1, 'a'), 300)
    run(200)
    b.add('k', '1', item(2, 'b'), 300)
    run(299)
    expect(out).toHaveLength(0)
    run(1)
    expect(out.map(o => o.content)).toEqual(['a\nb'])
  })

  test('a batch goes out MAX_WAIT_MS after its first message at the latest', () => {
    const { b, out, run } = fake()
    for (let i = 0; i < 40; i++) {
      b.add('k', '1', item(i, `m${i}`), 300)
      run(250)
      if (out.length) break
    }
    expect(out).toHaveLength(1)
    expect(out[0]!.meta.message_ids!.split(',').length).toBeLessThanOrEqual(Math.ceil(MAX_WAIT_MS / 250) + 1)
  })

  test('a full batch goes at once', () => {
    const { b, out } = fake()
    for (let i = 0; i < MAX_MESSAGES; i++) b.add('k', '1', item(i, 'x'), 300)
    expect(out).toHaveLength(1)
  })

  test('a message with no gap sends the batch first, then goes alone', () => {
    const { b, out } = fake()
    b.add('k', '1', item(1, 'a'), 300)
    b.add('k', '1', item(2, '(voice message)'), undefined)
    expect(out.map(o => o.content)).toEqual(['a', '(voice message)'])
  })

  test('another sender in the chat sends the waiting batch first', () => {
    const { b, out, run } = fake()
    b.add('1:a', '1', item(1, 'from a'), 300)
    b.add('1:b', '1', item(2, 'from b'), 300)
    expect(out.map(o => o.content)).toEqual(['from a'])
    run(300)
    expect(out.map(o => o.content)).toEqual(['from a', 'from b'])
  })

  test('other chats are left alone', () => {
    const { b, out } = fake()
    b.add('1:a', '1', item(1, 'here'), 300)
    b.add('2:a', '2', item(2, 'there'), 300)
    expect(out).toHaveLength(0)
    expect(b.size()).toBe(2)
  })

  test('a reply to another message starts a new batch', () => {
    const { b, out, run } = fake()
    b.add('k', '1', item(1, 'a', { reply_to_message_id: '7' }), 300)
    b.add('k', '1', item(2, 'b', { reply_to_message_id: '8' }), 300)
    expect(out.map(o => o.content)).toEqual(['a'])
    run(300)
    expect(out.map(o => o.content)).toEqual(['a', 'b'])
  })

  test('joinWaiting sends a message at once with the batch before it', () => {
    const { b, out } = fake()
    b.add('k', '1', item(1, 'about this'), 300)
    b.add('k', '1', item(2, '(voice message)'), undefined, { joinWaiting: true })
    expect(out.map(o => o.content)).toEqual(['about this\n(voice message)'])
    expect(b.size()).toBe(0)
    b.add('k', '1', item(3, '(voice message)'), undefined, { joinWaiting: true })
    expect(out.map(o => o.content)).toEqual(['about this\n(voice message)', '(voice message)'])
  })

  test('joinWaiting does not join a batch replying to another message', () => {
    const { b, out } = fake()
    b.add('k', '1', item(1, 'a', { reply_to_message_id: '7' }), 300)
    b.add('k', '1', item(2, '(video)', { reply_to_message_id: '8' }), undefined, { joinWaiting: true })
    expect(out.map(o => o.content)).toEqual(['a', '(video)'])
  })

  test('settle waits for running steps, up to a limit', async () => {
    const out: BurstItem[] = []
    const b = createBurster({ deliver: i => out.push(i) })
    expect(await b.settle(50)).toBe(0)
    b.inOrder('k', async () => {
      await Bun.sleep(20)
      b.add('k', '1', item(1, '(photo)'), 500)
    })
    expect(await b.settle(1000)).toBe(0)
    b.flushAll()
    expect(out.map(o => o.content)).toEqual(['(photo)'])
    b.inOrder('k', () => Bun.sleep(1000))
    expect(await b.settle(20)).toBe(1)
  })

  test('hold keeps the batch waiting for a message being prepared', () => {
    const { b, out, run } = fake()
    b.add('k', '1', item(1, 'a'), 300)
    b.hold('k', '1')
    run(1000)
    expect(out).toHaveLength(0)
    b.add('k', '1', item(2, '(photo)'), 500)
    run(500)
    expect(out.map(o => o.content)).toEqual(['a\n(photo)'])
  })

  test('flushChat and flushAll send what waits', () => {
    const { b, out } = fake()
    b.add('1:a', '1', item(1, 'a'), 300)
    b.add('2:a', '2', item(2, 'b'), 300)
    b.flushChat('1')
    expect(out.map(o => o.content)).toEqual(['a'])
    b.flushAll()
    expect(out.map(o => o.content)).toEqual(['a', 'b'])
  })

  test('inOrder keeps a sender\'s steps in order across awaits', async () => {
    const b = createBurster({ deliver: () => {} })
    const seen: string[] = []
    b.inOrder('k', async () => {
      await new Promise(r => setTimeout(r, 30))
      seen.push('photo')
    })
    b.inOrder('k', () => {
      seen.push('text')
    })
    await new Promise(r => setTimeout(r, 60))
    expect(seen).toEqual(['photo', 'text'])
  })

  test('a step that throws does not stop the next', async () => {
    const errors: unknown[] = []
    const b = createBurster({ deliver: () => {}, onError: e => errors.push(e) })
    let ran = false
    b.inOrder('k', () => {
      throw new Error('boom')
    })
    b.inOrder('k', () => {
      ran = true
    })
    await new Promise(r => setTimeout(r, 10))
    expect(ran).toBe(true)
    expect(errors).toHaveLength(1)
  })
})
