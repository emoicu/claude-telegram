#!/usr/bin/env bun
// Stand-in for Claude Code in the router end-to-end tests: it writes the
// session file the router reads (status from $CLAUDE_CONFIG_DIR/fake-status),
// keeps a transcript file so --resume counts as valid, says hello on the
// router socket like server.ts and logs every start to starts.log. With a
// fake-crash file it exits right after starting. Lines from the router go to
// received.log (all sessions) and received-<pid>.log, byte for byte; every
// SIGTERM is logged to terms.log. With fake-split-hello the hello goes out in
// two writes split inside a character. fake-screen, when present, is drawn
// in the window (redrawn when it changes); keys typed into the window go to
// keys.log, and Enter or Escape there ends the dialog: status idle and an
// empty input box on screen.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const dir = process.env.CLAUDE_CONFIG_DIR!
// fake-cc holds the Claude Code version that is installed (default 1.0.0).
const installed = existsSync(join(dir, 'fake-cc')) ? readFileSync(join(dir, 'fake-cc'), 'utf8').trim() : '1.0.0'
if (args.includes('--version')) {
  console.log(`${installed} (Claude Code)`)
  process.exit(0)
}
const r = args.indexOf('--resume')
const sessionId = r >= 0 ? args[r + 1]! : crypto.randomUUID()
mkdirSync(join(dir, 'sessions'), { recursive: true })
mkdirSync(join(dir, 'projects', 'test'), { recursive: true })
writeFileSync(join(dir, 'projects', 'test', `${sessionId}.jsonl`), '')
appendFileSync(join(dir, 'starts.log'), `${process.pid} ${args.join(' ')}\n`)
// A Claude that dies right away, before it connects.
if (existsSync(join(dir, 'fake-crash'))) process.exit(1)

const status = () => {
  try {
    return readFileSync(join(dir, 'fake-status'), 'utf8').trim() || 'idle'
  } catch {
    return 'idle'
  }
}
const write = () => writeFileSync(join(dir, 'sessions', `${process.pid}.json`), JSON.stringify({ sessionId, status: status(), version: installed }))
write()
setInterval(write, 200)

// A dialog on screen, for the router's terminal-dialog relay.
const IDLE_SCREEN = `⏺ Done.\n\n${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}\n`
let drawn: string | undefined
setInterval(() => {
  let screen: string | undefined
  try {
    screen = readFileSync(join(dir, 'fake-screen'), 'utf8')
  } catch {
    return
  }
  if (screen === drawn) return
  drawn = screen
  process.stdout.write(`\x1b[2J\x1b[H${screen.replace(/\n/g, '\r\n')}`)
}, 200)
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true)
  process.stdin.on('data', (chunk: Buffer) => {
    appendFileSync(join(dir, 'keys.log'), chunk)
    const s = chunk.toString('latin1')
    if (s.includes('\r') || s === '\x1b') {
      writeFileSync(join(dir, 'fake-status'), 'idle')
      writeFileSync(join(dir, 'fake-screen'), IDLE_SCREEN)
    }
  })
}

await Bun.connect({
  unix: process.env.TELEGRAM_ROUTER_SOCKET!,
  socket: {
    open(sock) {
      // fake-plugin holds the plugin version to report (default 9.9.9).
      const plugin = existsSync(join(dir, 'fake-plugin')) ? readFileSync(join(dir, 'fake-plugin'), 'utf8').trim() : '9.9.9'
      // An older plugin (fake-no-resume) does not say what it can do.
      const can = existsSync(join(dir, 'fake-no-resume')) ? {} : { can: ['resume'] }
      if (existsSync(join(dir, 'fake-split-hello'))) {
        const bytes = Buffer.from(`${JSON.stringify({ hello: process.env.TELEGRAM_SLOT, pid: process.pid, plugin: '9.9.9-ü', ...can })}\n`)
        const cut = bytes.indexOf(Buffer.from('ü')) + 1 // between the two bytes of ü
        sock.write(bytes.subarray(0, cut))
        setTimeout(() => sock.write(bytes.subarray(cut)), 300)
        return
      }
      sock.write(`${JSON.stringify({ hello: process.env.TELEGRAM_SLOT, pid: process.pid, plugin, ...can })}\n`)
    },
    data(_sock, chunk) {
      appendFileSync(join(dir, 'received.log'), chunk)
      appendFileSync(join(dir, `received-${process.pid}.log`), chunk)
    },
  },
})

process.on('SIGTERM', () => {
  appendFileSync(join(dir, 'terms.log'), `${process.pid}\n`)
  if (!existsSync(join(dir, 'fake-ignore-term'))) process.exit(0)
})
