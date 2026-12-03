// Is a process still running? process.kill(pid, 0) also succeeds for a
// zombie: a process that has exited but whose parent (for a session, the tmux
// server) has not collected it yet. The router would then wait forever for a
// session that is gone, so on Linux the state in /proc/<pid>/stat is checked
// as well.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { freemem, totalmem } from 'node:os'

/** The state letter of a /proc/<pid>/stat line (R, S, D, Z, ...). */
export function procState(stat: string): string | undefined {
  // "<pid> (<comm>) <state> ...": comm may hold spaces and parentheses.
  const end = stat.lastIndexOf(')')
  if (end < 0) return undefined
  return stat.slice(end + 1).trim().split(/\s+/)[0] || undefined
}

export function isAlive(pid: number | undefined, readStat: (pid: number) => string = p => readFileSync(`/proc/${p}/stat`, 'utf8')): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  let stat: string
  try {
    stat = readStat(pid)
  } catch {
    return true // no /proc (macOS): the signal check is all there is
  }
  const state = procState(stat)
  return state !== 'Z' && state !== 'X'
}

/** Total and available memory in MB from Linux's /proc/meminfo. */
export function parseMeminfo(text: string): { total: number; available: number } | undefined {
  const get = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1])
  const total = get('MemTotal')
  const available = get('MemAvailable')
  return total > 0 && available >= 0 ? { total: total / 1024, available: available / 1024 } : undefined
}

/**
 * Available memory in MB from macOS's vm_stat: free, inactive, speculative
 * and purgeable pages, which the system hands out without swapping.
 */
export function parseVmStat(text: string): number | undefined {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1])
  if (!(page > 0)) return undefined
  const pages = (k: string) => Number(new RegExp(`^Pages ${k}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0)
  return ((pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) * page) / 1024 / 1024
}

/**
 * Total and available memory in MB: /proc/meminfo on Linux, vm_stat on
 * macOS, else what Node reports (free memory only, so on the low side).
 */
export function memInfoMB(
  read: () => string = () => readFileSync('/proc/meminfo', 'utf8'),
  vmStat: () => string = () => execFileSync('vm_stat', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }),
): { total: number; available: number } {
  try {
    const m = parseMeminfo(read())
    if (m) return m
  } catch {
    // No /proc: not Linux.
  }
  const total = totalmem() / 1024 / 1024
  try {
    const available = parseVmStat(vmStat())
    if (available !== undefined) return { total, available }
  } catch {
    // No vm_stat either.
  }
  return { total, available: freemem() / 1024 / 1024 }
}

/** Each pid's parent, from `ps -eo pid=,ppid=` output. */
export function parentsFromPs(table: string): Map<number, number> {
  const out = new Map<number, number>()
  for (const line of table.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (pid && ppid !== undefined && !Number.isNaN(ppid)) out.set(pid, ppid)
  }
  return out
}

/** Is `pid` the process `ancestor` or one of its descendants? */
export function descendsFrom(pid: number, ancestor: number, parents: Map<number, number>): boolean {
  for (let p: number | undefined = pid, hops = 0; p && hops < 64; p = parents.get(p), hops++) {
    if (p === ancestor) return true
  }
  return false
}
