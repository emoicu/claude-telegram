/**
 * Messages the server has no handler of its own for (a shared location, a
 * contact, a dice roll, a poll, a rich formatted message, ...) as text for
 * Claude, so they are not dropped. Service messages (members joining, a pinned
 * message, a topic created, ...) give undefined and are ignored.
 */

// biome-ignore lint/suspicious/noExplicitAny: Bot API objects newer than the grammY types
type Any = any

/** Longest text a rich message turns into; the rest is cut. */
export const MAX_RICH_TEXT = 20_000

const coord = (n: unknown) => (typeof n === 'number' ? n.toFixed(6) : '?')

/** A message as text, or undefined when it is a service message. */
export function describeMessage(msg: Any): string | undefined {
  if (!msg || typeof msg !== 'object') return undefined
  const caption = typeof msg.caption === 'string' && msg.caption ? `\n${msg.caption}` : ''
  if (msg.rich_message) return richMessageText(msg.rich_message) || '(rich message)'
  if (msg.venue) {
    const v = msg.venue
    return `(venue: ${v.title ?? ''}${v.address ? `, ${v.address}` : ''}; ${coord(v.location?.latitude)}, ${coord(v.location?.longitude)})`
  }
  if (msg.location) {
    const l = msg.location
    // 0x7FFFFFFF is Telegram's "until I stop sharing".
    const live =
      typeof l.live_period !== 'number'
        ? ''
        : l.live_period >= 0x7fffffff
          ? ', live location shared until stopped'
          : `, live location shared for ${Math.round(l.live_period / 60)} min`
    return `(location: ${coord(l.latitude)}, ${coord(l.longitude)}${live})`
  }
  if (msg.contact) {
    const c = msg.contact
    const name = [c.first_name, c.last_name].filter(Boolean).join(' ')
    return `(contact: ${name}${c.phone_number ? `, ${c.phone_number}` : ''})`
  }
  if (msg.dice) return `(dice ${msg.dice.emoji ?? '🎲'}: ${msg.dice.value})`
  if (msg.poll) {
    const p = msg.poll
    const kind = p.type === 'quiz' ? 'quiz' : 'poll'
    const options = (p.options ?? []).map((o: Any) => `\n- ${o.text}`).join('')
    return `(${kind}: ${p.question})${options}`
  }
  if (msg.checklist) {
    const c = msg.checklist
    const tasks = (c.tasks ?? []).map((t: Any) => `\n- [${t.completed_by_user || t.completion_date ? 'x' : ' '}] ${richText(t.text)}`).join('')
    return `(checklist: ${richText(c.title)})${tasks}`
  }
  if (msg.story) return '(forwarded story)'
  if (msg.game) return `(game: ${msg.game.title ?? ''})`
  if (msg.invoice) return `(invoice: ${msg.invoice.title ?? ''})`
  if (msg.giveaway) return '(giveaway)'
  if (msg.giveaway_winners) return '(giveaway winners)'
  if (msg.paid_media) return `(paid media)${caption}`
  if (msg.widget) return `(widget)${caption}`
  return undefined
}

/** RichText (a string, an array of RichText, or an object with text) as plain text. */
export function richText(rt: Any): string {
  if (rt == null) return ''
  if (typeof rt === 'string') return rt
  if (Array.isArray(rt)) return rt.map(richText).join('')
  if (typeof rt !== 'object') return String(rt)
  if (rt.type === 'mathematical_expression' && typeof rt.expression === 'string') return rt.expression
  const text = richText(rt.text)
  if (rt.type === 'url' && typeof rt.url === 'string' && rt.url !== text) return `${text} (${rt.url})`
  return text
}

const captionOf = (b: Any) => {
  const c = b.caption
  if (!c) return ''
  const text = typeof c === 'object' && !Array.isArray(c) && 'text' in c ? richText(c.text) : richText(c)
  return text ? ` ${text}` : ''
}

function blockText(b: Any): string {
  if (!b || typeof b !== 'object') return ''
  switch (b.type) {
    case 'paragraph':
    case 'footer':
      return richText(b.text)
    case 'heading':
      return `${'#'.repeat(Math.min(Math.max(Number(b.size) || 1, 1), 6))} ${richText(b.text)}`
    case 'pre':
      return `\`\`\`${b.language ?? ''}\n${richText(b.text)}\n\`\`\``
    case 'divider':
      return '---'
    case 'mathematical_expression':
      return String(b.expression ?? '')
    case 'anchor':
      return ''
    case 'list':
      return (b.items ?? [])
        .map((it: Any) => {
          const mark = it.has_checkbox ? `[${it.is_checked ? 'x' : ' '}] ` : ''
          const label = it.label ? `${it.label} ` : typeof it.value === 'number' ? `${it.value}. ` : '- '
          return `${label}${mark}${blocksText(it.blocks ?? []).replace(/\n/g, '\n  ')}`
        })
        .join('\n')
    case 'blockquote':
    case 'expandable_blockquote':
    case 'pullquote': {
      const body = b.blocks ? blocksText(b.blocks) : richText(b.text)
      const credit = b.credit ? `\n— ${richText(b.credit)}` : ''
      return `${body}${credit}`.split('\n').map(l => `> ${l}`).join('\n')
    }
    case 'collage':
    case 'slideshow':
      return `${blocksText(b.blocks ?? [])}${captionOf(b) ? `\n${captionOf(b).trim()}` : ''}`
    case 'table': {
      const rows = (b.cells ?? []).map((row: Any[]) => `| ${(row ?? []).map(c => richText(c?.text).replace(/\|/g, '/')).join(' | ')} |`)
      return [b.caption ? richText(b.caption) : '', ...rows].filter(Boolean).join('\n')
    }
    case 'details':
      return `${richText(b.summary)}\n${blocksText(b.blocks ?? [])}`
    case 'map':
      return `(map: ${coord(b.location?.latitude)}, ${coord(b.location?.longitude)})${captionOf(b)}`
    case 'buttons':
      return (b.buttons ?? []).map((x: Any) => `[${richText(x?.text)}]`).join(' ')
    case 'animation':
    case 'audio':
    case 'document':
    case 'photo':
    case 'video':
    case 'voice_note': {
      const name = b.document?.file_name ?? b.audio?.title ?? b.audio?.file_name
      return `(${b.type.replace('_', ' ')}${name ? `: ${name}` : ''})${captionOf(b)}`
    }
    default:
      return b.blocks ? blocksText(b.blocks) : richText(b.text)
  }
}

function blocksText(blocks: Any[]): string {
  return blocks.map(blockText).filter(s => s !== '').join('\n')
}

/** A received rich message (Bot API RichMessage) as Markdown-like plain text. */
export function richMessageText(rich: Any): string {
  const text = blocksText(Array.isArray(rich?.blocks) ? rich.blocks : []).trim()
  return text.length > MAX_RICH_TEXT ? `${text.slice(0, MAX_RICH_TEXT)}…` : text
}
