// Messages one sender sends in quick succession reach Claude as one, so Claude
// answers the whole burst once instead of its first message alone: a few short
// texts, a long paste Telegram split into 4096-character pieces, an album, or a
// screenshot followed by the question about it.
//
// The timings follow OpenClaw's Telegram inbound debounce (openclaw/openclaw,
// MIT): ordinary text joins after a 300 ms quiet window, a piece near
// Telegram's limit waits 1500 ms for the rest of the paste, and a batch holds
// at most 12 messages and 50,000 characters and goes out 7.5 s after its first
// message at the latest. As in AXEG0/claude-telegram, photos and documents join
// the batch too (500 ms, OpenClaw's album window), so a picture and the words
// about it arrive together.
//
// A voice note, audio, a video or a sticker does not wait: it goes out at once,
// together with the sender's waiting batch, so a comment and the clip it is
// about (a forward with a comment arrives as the comment, then the clip) reach
// Claude as one, as Hermes pairs them. A command sends the batch first and
// then goes alone. A message from someone else in the
// chat, or one replying to another message than the batch already does, sends
// the waiting batch first, so the chat keeps its order and each message its
// reply.

export const TEXT_GAP_MS = 300
export const FILE_GAP_MS = 500
export const FRAGMENT_GAP_MS = 1500
export const FRAGMENT_CHARS = 4000
/** Telegram's longest text message; a longer text did not come from a split paste. */
export const TEXT_MAX_CHARS = 4096

/** Could this text be a piece of a long paste Telegram split at its limit? */
export function isFragment(text: string): boolean {
  return text.length >= FRAGMENT_CHARS && text.length <= TEXT_MAX_CHARS
}
export const MAX_WAIT_MS = 7500
export const MAX_MESSAGES = 12
export const MAX_CHARS = 50_000

/** A message on its way to Claude: the channel notification's params. */
export type BurstItem = { content: string; meta: Record<string, string> }

const REPLY_KEYS = [
  'reply_to_message_id',
  'reply_to_user',
  'reply_to_text',
  'reply_is_partial_quote',
  'reply_to_image_path',
  'reply_to_image_download_failed',
  'reply_to_attachment_kind',
  'reply_to_attachment_file_id',
  'reply_to_attachment_name',
]
const ATTACHMENT_KEYS = ['attachment_kind', 'attachment_file_id', 'attachment_size', 'attachment_mime', 'attachment_name']

/**
 * How long a message waits for the next one, or undefined when it goes alone.
 * textGapMs is the configured quiet window for ordinary text (0 turns ordinary
 * batching off); a piece of a long paste still waits for the rest, as does a
 * message following one.
 */
export function burstGap(m: {
  kind: 'text' | 'file' | 'other'
  text: string
  textGapMs: number
  afterFragment?: boolean
}): number | undefined {
  if (m.kind === 'other') return undefined
  if (m.kind === 'text' && m.text.startsWith('/')) return undefined
  const fragment = m.kind === 'text' && isFragment(m.text)
  if (fragment || m.afterFragment) return Math.max(m.textGapMs, FRAGMENT_GAP_MS)
  if (m.textGapMs <= 0) return undefined
  return m.kind === 'file' ? Math.max(m.textGapMs, FILE_GAP_MS) : m.textGapMs
}

/**
 * One message for a batch. The texts join by a line break, or by nothing after
 * a piece of a split paste. It carries the last message's id and time, every id
 * in message_ids, the first reply context, and every photo in image_paths, the
 * first also in image_path. Its attachment_* keys are the first file's; with
 * two or more files every file's id is in attachment_file_ids and every name,
 * empty where there is none, in attachment_names, both in message order.
 */
export function mergeBurst(items: BurstItem[]): BurstItem {
  if (items.length === 1) return items[0]!
  let content = ''
  items.forEach((item, i) => {
    if (i > 0) content += isFragment(items[i - 1]!.content) ? '' : '\n'
    content += item.content
  })
  const meta: Record<string, string> = { ...items.at(-1)!.meta }
  for (const k of [...REPLY_KEYS, ...ATTACHMENT_KEYS, 'image_path', 'image_download_failed']) delete meta[k]
  if (items.some(item => item.meta.image_download_failed)) meta.image_download_failed = 'true'
  const replied = items.find(item => item.meta.reply_to_message_id)
  if (replied) for (const k of REPLY_KEYS) if (replied.meta[k] !== undefined) meta[k] = replied.meta[k]!
  const ids = items.map(item => item.meta.message_id).filter(Boolean)
  if (ids.length > 1) meta.message_ids = ids.join(',')
  const images = items.map(item => item.meta.image_path).filter((p): p is string => Boolean(p))
  if (images.length > 0) meta.image_path = images[0]!
  if (images.length > 1) meta.image_paths = images.join(',')
  const files = items.filter(item => item.meta.attachment_file_id)
  if (files.length > 0) for (const k of ATTACHMENT_KEYS) if (files[0]!.meta[k] !== undefined) meta[k] = files[0]!.meta[k]!
  if (files.length > 1) {
    meta.attachment_file_ids = files.map(f => f.meta.attachment_file_id).join(',')
    meta.attachment_names = files.map(f => (f.meta.attachment_name ?? '').replace(/,/g, '_')).join(',')
  }
  return { content, meta }
}

type Pending = { chat: string; items: BurstItem[]; chars: number; first: number; timer?: unknown }

export type Burster = ReturnType<typeof createBurster>

export function createBurster(opts: {
  deliver: (item: BurstItem) => void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
  onError?: (err: unknown) => void
}) {
  const now = opts.now ?? Date.now
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const onError = opts.onError ?? (() => {})
  const pending = new Map<string, Pending>()
  // Each lane (server.ts keeps one per chat): the tail of the chain of its
  // messages' steps, so a photo still downloading is not overtaken by a text
  // sent after it, by the same sender or anyone else in the chat.
  const lanes = new Map<string, Promise<void>>()

  const deliver = (item: BurstItem) => {
    // A batch can go out from a timer, where a throw would end the server.
    try {
      opts.deliver(item)
    } catch (err) {
      onError(err)
    }
  }
  const flush = (key: string) => {
    const p = pending.get(key)
    if (!p) return
    pending.delete(key)
    clearTimer(p.timer)
    deliver(mergeBurst(p.items))
  }
  const flushOthers = (key: string, chat: string) => {
    for (const [k, p] of [...pending]) if (k !== key && p.chat === chat) flush(k)
  }
  const arm = (key: string, p: Pending, gapMs: number) => {
    clearTimer(p.timer)
    p.timer = setTimer(() => flush(key), Math.max(0, Math.min(gapMs, p.first + MAX_WAIT_MS - now())))
  }
  const replyOf = (item: BurstItem) => item.meta.reply_to_message_id

  return {
    /** Does the sender's waiting batch end in a piece of a long paste? */
    afterFragment(key: string): boolean {
      const last = pending.get(key)?.items.at(-1)
      return last !== undefined && isFragment(last.content)
    },
    /**
     * Runs a step after every step the sender's earlier messages started, so
     * the sender's messages reach the batch in the order they came. With no
     * step waiting the step starts at once. A step that throws is reported
     * and the next one still runs.
     */
    inOrder(key: string, step: () => unknown): void {
      const prev = lanes.get(key)
      const run = prev ? prev.then(step) : Promise.resolve().then(step)
      const tail = run.then(
        () => {},
        err => onError(err),
      )
      lanes.set(key, tail)
      void tail.finally(() => {
        if (lanes.get(key) === tail) lanes.delete(key)
      })
    },
    /**
     * Adds a message to the sender's batch. With no gap it goes out now: on
     * its own after the batch, or with joinWaiting as the batch's last message
     * (a voice note or video right after its comment, as Hermes pairs them).
     */
    add(key: string, chat: string, item: BurstItem, gapMs: number | undefined, opts: { joinWaiting?: boolean } = {}): void {
      flushOthers(key, chat)
      let p = pending.get(key)
      const reply = replyOf(item)
      const fits = (b: Pending) =>
        b.chars + item.content.length <= MAX_CHARS && !(reply && b.items.some(i => replyOf(i) && replyOf(i) !== reply))
      if (gapMs === undefined) {
        if (opts.joinWaiting && p && fits(p)) {
          p.items.push(item)
          flush(key)
          return
        }
        flush(key)
        deliver(item)
        return
      }
      if (p && !fits(p)) {
        flush(key)
        p = undefined
      }
      if (!p) {
        p = { chat, items: [], chars: 0, first: now() }
        pending.set(key, p)
      }
      p.items.push(item)
      p.chars += item.content.length
      if (p.items.length >= MAX_MESSAGES) flush(key)
      else arm(key, p, gapMs)
    },
    /** A message from the sender is being prepared (a photo downloading): its batch waits, up to MAX_WAIT_MS. */
    hold(key: string, chat: string): void {
      flushOthers(key, chat)
      const p = pending.get(key)
      if (p) arm(key, p, MAX_WAIT_MS)
    },
    /** Every batch of the chat, now: an answer to a permission prompt must not overtake text sent before it. */
    flushChat(chat: string): void {
      for (const [k, p] of [...pending]) if (p.chat === chat) flush(k)
    },
    /**
     * Waits up to ms for the steps still running in any lane (a photo
     * downloading), so they reach their batch before shutdown flushes it.
     * Resolves how many lanes were still busy when the time ran out.
     */
    async settle(ms: number): Promise<number> {
      const busy = [...lanes.values()]
      if (busy.length === 0) return 0
      let timer: unknown
      const timeout = new Promise<void>(resolve => {
        timer = setTimer(resolve, ms)
      })
      await Promise.race([Promise.allSettled(busy), timeout])
      clearTimer(timer)
      return lanes.size
    },
    /** Every waiting batch, now: the server is stopping. */
    flushAll(): void {
      for (const k of [...pending.keys()]) flush(k)
    },
    /** How many batches are waiting (for tests). */
    size(): number {
      return pending.size
    },
  }
}
