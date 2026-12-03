import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { descendsFrom, isAlive, memInfoMB, parentsFromPs, parseMeminfo, parseVmStat, procState } from './proc'

describe('procState', () => {
  test('reads the state after the command name, even with spaces and parentheses', () => {
    expect(procState('1234 (claude) S 1 2 3')).toBe('S')
    expect(procState('1234 (weird) name)) Z 1 2 3')).toBe('Z')
    expect(procState('garbage')).toBeUndefined()
  })
})

describe('isAlive', () => {
  test('a running process is alive, a missing pid is not', () => {
    expect(isAlive(process.pid)).toBe(true)
    expect(isAlive(undefined)).toBe(false)
    expect(isAlive(2 ** 22 + 12345)).toBe(false)
  })

  test('a zombie counts as gone', () => {
    expect(isAlive(process.pid, () => `${process.pid} (claude) Z 1`)).toBe(false)
  })

  test('without /proc the signal check decides', () => {
    expect(
      isAlive(process.pid, () => {
        throw new Error('no /proc')
      }),
    ).toBe(true)
  })

  test.skipIf(!existsSync('/proc/self/stat'))('a real zombie process counts as gone', async () => {
    // sh starts `true` in the background, prints its pid, then becomes sleep,
    // which never collects it: `true` stays a zombie until sleep ends.
    const proc = Bun.spawn(['sh', '-c', 'true & echo $!; exec sleep 3'], { stdout: 'pipe' })
    const reader = proc.stdout.getReader()
    const { value } = await reader.read()
    const pid = Number(new TextDecoder().decode(value).trim())
    await Bun.sleep(300)
    expect(() => process.kill(pid, 0)).not.toThrow() // the old check said "alive"
    expect(isAlive(pid)).toBe(false)
    proc.kill()
  })
})

describe('memory', () => {
  const meminfo = 'MemTotal:        8000000 kB\nMemFree:          100000 kB\nMemAvailable:    2048000 kB\n'
  const vmstat = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                               10000.',
    'Pages active:                            200000.',
    'Pages inactive:                           50000.',
    'Pages speculative:                         4000.',
    'Pages purgeable:                           2000.',
  ].join('\n')
  test('reads /proc/meminfo', () => {
    expect(parseMeminfo(meminfo)).toEqual({ total: 8000000 / 1024, available: 2000 })
    expect(parseMeminfo('nothing')).toBeUndefined()
  })
  test('reads vm_stat: free, inactive, speculative and purgeable pages', () => {
    expect(parseVmStat(vmstat)).toBe((66000 * 16384) / 1024 / 1024)
    expect(parseVmStat('no page size')).toBeUndefined()
  })
  test('without /proc (macOS) it falls back to vm_stat, then to free memory', () => {
    const noProc = () => {
      throw new Error('ENOENT')
    }
    expect(memInfoMB(noProc, () => vmstat).available).toBe((66000 * 16384) / 1024 / 1024)
    const bare = memInfoMB(noProc, noProc)
    expect(bare.total).toBeGreaterThan(0)
    expect(bare.available).toBeGreaterThan(0)
  })
})

describe('process tree', () => {
  const parents = parentsFromPs('  1     0\n 100     1\n 200   100\n 300   200\n 400     1\n')
  test('a process descends from itself, its parent and their ancestors only', () => {
    expect(descendsFrom(300, 100, parents)).toBe(true)
    expect(descendsFrom(100, 100, parents)).toBe(true)
    expect(descendsFrom(400, 100, parents)).toBe(false)
    expect(descendsFrom(999, 100, parents)).toBe(false)
  })
})
