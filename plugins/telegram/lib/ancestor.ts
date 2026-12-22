// The Claude Code process this one was started by, and whether it loaded the
// plugin as a channel (`--channels` or `--dangerously-load-development-channels`
// naming it). The server and the hooks both act only in such a session.

import { execFileSync } from 'node:child_process'

export type ClaudeAncestor = { pid: number; isChannel: boolean }

/** Walk up the process tree to Claude Code; undefined when it is not there. */
export function claudeAncestor(): ClaudeAncestor | undefined {
  let pid = process.ppid
  for (let depth = 0; depth < 12 && pid > 1; depth++) {
    let line: string
    try {
      line = execFileSync('ps', ['-o', 'ppid=,args=', '-p', String(pid)], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      return undefined
    }
    const m = /^(\d+)\s+(.*)$/s.exec(line)
    if (!m) return undefined
    const args = m[2]!
    const exe = args.split(/\s+/)[0] ?? ''
    if (/(^|\/)claude$/.test(exe) || /\/claude\/versions\/[^/\s]+$/.test(exe)) {
      const hasFlag = /--(channels|dangerously-load-development-channels)\b/.test(args)
      const namesUs = /\bplugin:telegram@|\bserver:telegram\b/.test(args)
      return { pid, isChannel: hasFlag && namesUs }
    }
    pid = parseInt(m[1]!, 10)
  }
  return undefined
}
