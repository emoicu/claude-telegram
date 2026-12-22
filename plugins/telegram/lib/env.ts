// Where the plugin keeps its state and settings, shared by the server, the
// router, the hooks and the command helper. (The service supervisor has its
// own copy: it runs from outside the plugin and imports nothing from it.)

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Claude Code's configuration directory (sessions, transcripts, settings). */
export const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
export const STATE_DIR = process.env.TELEGRAM_STATE_DIR ?? join(CLAUDE_DIR, 'channels', 'telegram')
export const ENV_FILE = join(STATE_DIR, '.env')

/** Load the state directory's .env into process.env; real env wins. Throws when it cannot be read. */
export function loadEnvFile(): void {
  for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const m = /^(\w+)=(.*)$/.exec(line)
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!
  }
}

/** The bot token, from the environment or .env. Throws when .env is needed and cannot be read. */
export function readToken(): string | undefined {
  if (process.env.TELEGRAM_BOT_TOKEN) return process.env.TELEGRAM_BOT_TOKEN
  for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const m = /^TELEGRAM_BOT_TOKEN=(.*)$/.exec(line)
    if (m) return m[1]!.trim()
  }
  return undefined
}

/**
 * Bot API base URL: a self-hosted Bot API server, or a fake one in tests.
 * A function, so that it sees a TELEGRAM_API_ROOT set in .env.
 */
export function apiRoot(): string {
  return (process.env.TELEGRAM_API_ROOT || 'https://api.telegram.org').replace(/\/+$/, '')
}
