/**
 * A reply too long to read comfortably in a chat goes as a Markdown file with
 * its opening paragraph as the caption, instead of a wall of messages.
 */

/** Text replies longer than this many characters go as a file by default. */
export const FILE_REPLY_CHARS = 12_000

/** Longest caption taken from the start of the reply. */
export const FILE_CAPTION_CHARS = 300

/** Text written for MarkdownV2 with its backslash escapes removed. */
export function unescapeMarkdownV2(text: string): string {
  return text.replace(/\\([_*\[\]()~`>#+\-=|{}.!\\])/g, '$1')
}

/** The file's contents, its name and the caption for a reply sent as a file. */
export function fileReply(text: string, format: string, now: Date = new Date()): { body: string; name: string; caption: string } {
  const body = format === 'markdownv2' ? unescapeMarkdownV2(text) : text
  const first = body.trim().split(/\n\s*\n/)[0]!.trim()
  const caption = first.length > FILE_CAPTION_CHARS ? `${first.slice(0, FILE_CAPTION_CHARS - 1)}…` : first
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  return { body: body.endsWith('\n') ? body : `${body}\n`, name: `reply-${stamp}.md`, caption }
}

/** Should a reply of this length go as a file? */
export function sendsAsFile(o: { length: number; format: string; asked?: boolean; limit: number; richLimit: number }): boolean {
  if (o.asked) return true
  if (o.limit <= 0) return false
  return o.length > (o.format === 'rich' ? Math.max(o.limit, o.richLimit) : o.limit)
}
