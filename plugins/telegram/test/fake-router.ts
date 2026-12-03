#!/usr/bin/env bun
// Stands in for router.ts in the supervisor tests: copied into each fake
// plugin version directory. Logs each start to $CLAUDE_CONFIG_DIR/runs.log,
// exits 3 right away when a "crash" file sits next to it, listens on the
// router socket when a "listen" file does (a "linger" file: see below), and otherwise runs
// until killed, or (TELEGRAM_ROUTER_SELF_UPDATE=1) exits 0 once another
// version is installed, like the real router.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const dir = import.meta.dir
const claudeDir = process.env.CLAUDE_CONFIG_DIR!
appendFileSync(
  join(claudeDir, 'runs.log'),
  `${basename(dir)} self=${process.env.TELEGRAM_ROUTER_SELF_UPDATE ?? ''} cwd=${process.cwd()} tmux=${process.env.TELEGRAM_ROUTER_TMUX ?? ''}\n`,
)
if (existsSync(join(dir, 'crash'))) process.exit(3)
// Like the real router: listen on the router socket.
if (existsSync(join(dir, 'listen'))) Bun.listen({ unix: join(process.env.TELEGRAM_STATE_DIR!, 'router.sock'), socket: { data() {} } })
// A router whose socket outlives it a moment, as a Bun process's can while
// its last threads exit: a helper process holds it until a second after the
// router is gone.
if (existsSync(join(dir, 'linger'))) {
  const sock = join(process.env.TELEGRAM_STATE_DIR!, 'router.sock')
  Bun.spawn(
    [
      process.execPath,
      '-e',
      `Bun.listen({ unix: ${JSON.stringify(sock)}, socket: { data() {} } })
setInterval(() => { try { process.kill(${process.pid}, 0) } catch { setTimeout(() => process.exit(0), 1000) } }, 50)`,
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] },
  ).unref()
}

function installed(): string | undefined {
  try {
    return JSON.parse(readFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), 'utf8')).plugins['telegram@emoicu-plugins'][0].installPath
  } catch {
    return undefined
  }
}

setInterval(() => {
  if (process.env.TELEGRAM_ROUTER_SELF_UPDATE === '1' && installed() !== dir) process.exit(0)
}, 100)
