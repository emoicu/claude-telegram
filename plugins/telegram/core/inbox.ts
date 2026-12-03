// Downloaded photos and files pile up in the inbox; prune old ones.

import { chmodSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ignored, INBOX_DIR, STATE_DIR } from './config.ts'

/** Save a downloaded photo or file in the inbox, readable by this user only. */
export function saveToInbox(path: string, data: Uint8Array): void {
  mkdirSync(INBOX_DIR, { recursive: true, mode: 0o700 })
  writeFileSync(path, data, { mode: 0o600 })
}

/**
 * LOCAL PATCH: the state directory and the inbox hold what people sent; make
 * them private even when they were created open (mkdir's 0755 by hand, or
 * before 1.15.0), and the files already in the inbox too.
 */
export function makeStatePrivate(): void {
  for (const dir of [STATE_DIR, INBOX_DIR]) {
    try {
      if ((statSync(dir).mode & 0o077) !== 0) chmodSync(dir, 0o700)
    } catch (err) {
      ignored(`make ${dir} private`, err)
    }
  }
  let names: string[] = []
  try {
    names = readdirSync(INBOX_DIR)
  } catch {
    return
  }
  for (const name of names) {
    try {
      const p = join(INBOX_DIR, name)
      const st = statSync(p)
      if (st.isFile() && (st.mode & 0o077) !== 0) chmodSync(p, 0o600)
    } catch (err) {
      ignored(`make inbox/${name} private`, err)
    }
  }
}

// LOCAL PATCH: downloaded photos and files pile up in the inbox. Delete those
// older than TELEGRAM_INBOX_KEEP_DAYS (default 30, 0 keeps everything), at
// startup and every six hours.
const INBOX_KEEP_DAYS = Number(process.env.TELEGRAM_INBOX_KEEP_DAYS ?? 30)

export function pruneInbox(): void {
  if (!(INBOX_KEEP_DAYS > 0)) return
  const cutoff = Date.now() - INBOX_KEEP_DAYS * 86_400_000
  let names: string[]
  try {
    names = readdirSync(INBOX_DIR)
  } catch {
    return
  }
  for (const name of names) {
    const p = join(INBOX_DIR, name)
    try {
      const st = statSync(p)
      if (st.isFile() && st.mtimeMs < cutoff) rmSync(p)
    } catch (err) {
      ignored(`inbox prune: ${name}`, err)
    }
  }
}
/** Prune now and every six hours. */
export function startInboxPruning(): void {
  pruneInbox()
  setInterval(pruneInbox, 6 * 3600_000).unref()
}
