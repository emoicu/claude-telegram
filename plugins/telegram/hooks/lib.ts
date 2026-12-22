/**
 * Shared helpers for the plugin's hook scripts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { claudeAncestor } from '../lib/ancestor.ts'
import { apiRoot, readToken as envToken, STATE_DIR } from '../lib/env.ts'
import { translator } from '../lib/i18n.ts'

export { STATE_DIR }
/** Translator for what the hooks post to the chat (/language). */
export const t = translator(STATE_DIR)

/**
 * Hooks run for every session that has the plugin enabled. Act only when our
 * Claude Code ancestor loaded the plugin as a channel (same rule as server.ts).
 */
export function isChannelSession(): boolean {
  const override = process.env.TELEGRAM_CHANNEL_MODE
  if (override === 'always') return true
  if (override === 'never') return false
  return claudeAncestor()?.isChannel ?? false
}

export function readToken(): string | undefined {
  try {
    return envToken()
  } catch {
    return undefined
  }
}

/** Slot of this session when started by router.ts ("main" otherwise). */
export const SLOT = process.env.TELEGRAM_SLOT || 'main'
const API_ROOT = apiRoot()

/**
 * Where hook messages go: the session's forum topic when router.ts bound it
 * to one, otherwise every allowlisted DM (user ids double as chat ids).
 */
export function targets(): { chat_id: string; message_thread_id?: number }[] {
  const chat = process.env.TELEGRAM_TOPIC_CHAT
  const thread = Number(process.env.TELEGRAM_TOPIC_THREAD) || undefined
  if (chat && thread) return [{ chat_id: chat, message_thread_id: thread }]
  return recipients().map(chat_id => ({ chat_id }))
}

/** Allowlisted DM chats (user ids double as private chat ids). */
export function recipients(): string[] {
  try {
    const access = JSON.parse(readFileSync(join(STATE_DIR, 'access.json'), 'utf8'))
    return Array.isArray(access.allowFrom) ? access.allowFrom.map(String) : []
  } catch {
    return []
  }
}

export async function readHookInput<T>(): Promise<T | undefined> {
  try {
    return JSON.parse(await new Response(Bun.stdin.stream()).text()) as T
  } catch {
    return undefined
  }
}

export async function botCall(token: string, method: string, body: Record<string, unknown>): Promise<any> {
  try {
    const res = await fetch(`${API_ROOT}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
    return await res.json()
  } catch {
    return undefined
  }
}
