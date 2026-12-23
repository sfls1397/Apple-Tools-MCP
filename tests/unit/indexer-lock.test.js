
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  createIndexerLock,
  parseLockData,
  formatLockData,
  getTakeoverMutexPath,
  getTakeoverFencePath,
  DEFAULT_LOCK_TIMEOUT_MS,
  LOCK_HOLDER_FRESH_MS,
  readIndexerLockHolder
} from '../../lib/indexerLock.js'

function makeLockFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apple-tools-lock-'))
  return {
    dir,
    lockFile: path.join(dir, 'indexer.lock')
  }
}

describe('createIndexerLock runtime', () => {
  let dir
  let lockFile
  const logs = []

  beforeEach(() => {
    const made = makeLockFile()
    dir = made.dir
    lockFile = made.lockFile
    logs.length = 0
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('acquires, re-enters, and releases a real lock file', () => {
    const lock = createIndexerLock({
      lockFile,
      pid: 100,
      isAlive: (p) => p === 100,
      now: () => 1_000,
      log: (m) => logs.push(m)
    })
    expect(lock.acquire()).toBe(true)
    expect(lock.ownsLock).toBe(true)
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(100, 1_000))
    expect(lock.acquire()).toBe(true)
    lock.release()
    expect(lock.ownsLock).toBe(false)
    expect(fs.existsSync(lockFile)).toBe(false)
    expect(logs.some((m) => m.includes('Released lock file'))).toBe(true)
    expect(fs.existsSync(getTakeoverMutexPath(lockFile))).toBe(false)
  })

  it('does not steal from a live holder after a long sleep (stale timestamp)', () => {
    const holderPid = process.pid
    const oldTs = Date.now() - (45 * 60 * 1000)
    fs.writeFileSync(lockFile, formatLockData(holderPid, oldTs))

    const waiter = createIndexerLock({
      lockFile,
      pid: holderPid + 1,
      timeoutMs: DEFAULT_LOCK_TIMEOUT_MS,
      log: (m) => logs.push(m)
    })

    expect(waiter.acquire()).toBe(false)
    expect(waiter.ownsLock).toBe(false)
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(holderPid, oldTs))
    expect(logs.some((m) => m.includes('still running') && m.includes('Not taking over'))).toBe(true)
  })

  it('takes over a lock whose holder PID is dead', () => {
    fs.writeFileSync(lockFile, formatLockData(99999999, Date.now() - 1000))
    const lock = createIndexerLock({
      lockFile,
      pid: 200,
      now: () => 50_000,
      log: (m) => logs.push(m)
    })
    expect(lock.acquire()).toBe(true)
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(200, 50_000))
    expect(logs.some((m) => m.includes('Removing stale lock file'))).toBe(true)
    expect(fs.existsSync(getTakeoverMutexPath(lockFile))).toBe(false)
  })

  it('never unlinks indexer.lock when a peer wx-created during takeover', () => {
    fs.writeFileSync(lockFile, formatLockData(99999999, 1))
    const mutexPath = getTakeoverMutexPath(lockFile)
    const unlinkedLockPath = []
    const fsApi = {
      existsSync: (p) => fs.existsSync(p),
      mkdirSync: (p, o) => fs.mkdirSync(p, o),
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      writeFileSync: (p, c, o) => {
        fs.writeFileSync(p, c, o)
        if (p === mutexPath && o?.flag === 'wx') {
          fs.writeFileSync(lockFile, formatLockData(300, 9))
        }
      },
      unlinkSync: (p) => {
        if (p === lockFile) {
          unlinkedLockPath.push(p)
        }
        fs.unlinkSync(p)
      }
    }
    const waiter = createIndexerLock({
      lockFile,
      pid: 400,
      isAlive: (p) => p === 300,
      now: () => 10,
      fsApi,
      log: (m) => logs.push(m)
    })
    expect(waiter.acquire()).toBe(false)
    expect(waiter.ownsLock).toBe(false)
    expect(unlinkedLockPath).toEqual([])
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(300, 9))
  })

  it('does not steal a live recover fence or displace a peer wx mutex', () => {
    const mutexPath = getTakeoverMutexPath(lockFile)
    const deadMutexPid = 88888888
    const fencePath = getTakeoverFencePath(lockFile, deadMutexPid)
    fs.writeFileSync(lockFile, formatLockData(99999999, 1))
    fs.writeFileSync(mutexPath, formatLockData(deadMutexPid, 1))
    fs.writeFileSync(fencePath, formatLockData(300, 9))
    const unlinked = []
    const fsApi = {
      existsSync: (p) => fs.existsSync(p),
      mkdirSync: (p, o) => fs.mkdirSync(p, o),
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      writeFileSync: (p, c, o) => fs.writeFileSync(p, c, o),
      unlinkSync: (p) => {
        unlinked.push(p)
        fs.unlinkSync(p)
      }
    }
    const waiter = createIndexerLock({
      lockFile,
      pid: 400,
      isAlive: (p) => p === 300,
      now: () => 10,
      fsApi,
      log: (m) => logs.push(m)
    })
    expect(waiter.acquire()).toBe(false)
    expect(waiter.ownsLock).toBe(false)
    expect(unlinked).toEqual([])
    expect(fs.readFileSync(mutexPath, 'utf8')).toBe(formatLockData(deadMutexPid, 1))
    expect(fs.readFileSync(fencePath, 'utf8')).toBe(formatLockData(300, 9))
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(99999999, 1))
  })

  it('recovers after a crashed takeover (orphaned mutex and fence) without unlinking either', () => {
    const mutexPath = getTakeoverMutexPath(lockFile)
    const deadMutexPid = 88888888
    const deadFencePid = 77777777
    const fencePath = getTakeoverFencePath(lockFile, deadMutexPid)
    const fence2Path = getTakeoverFencePath(lockFile, deadMutexPid, deadFencePid)
    fs.writeFileSync(lockFile, formatLockData(99999999, 1))
    fs.writeFileSync(mutexPath, formatLockData(deadMutexPid, 1))
    fs.writeFileSync(fencePath, formatLockData(deadFencePid, 1))
    const unlinked = []
    const fsApi = {
      existsSync: (p) => fs.existsSync(p),
      mkdirSync: (p, o) => fs.mkdirSync(p, o),
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      writeFileSync: (p, c, o) => fs.writeFileSync(p, c, o),
      unlinkSync: (p) => {
        unlinked.push(p)
        fs.unlinkSync(p)
      }
    }
    const waiter = createIndexerLock({
      lockFile,
      pid: 200,
      isAlive: (p) => p === 200,
      now: () => 50_000,
      fsApi,
      log: (m) => logs.push(m)
    })
    expect(waiter.acquire()).toBe(true)
    expect(unlinked).not.toContain(mutexPath)
    expect(unlinked).not.toContain(fencePath)
    expect(unlinked).toContain(fence2Path)
    expect(fs.readFileSync(mutexPath, 'utf8')).toBe(formatLockData(deadMutexPid, 1))
    expect(fs.readFileSync(fencePath, 'utf8')).toBe(formatLockData(deadFencePid, 1))
    expect(fs.existsSync(fence2Path)).toBe(false)
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(200, 50_000))
  })

  it('does not fence or steal when takeover mutex is empty or unparsable (N1)', () => {
    const mutexPath = getTakeoverMutexPath(lockFile)
    const fenceOrphan = getTakeoverFencePath(lockFile, 'orphan')
    const unlinked = []
    const fsApi = {
      existsSync: (p) => fs.existsSync(p),
      mkdirSync: (p, o) => fs.mkdirSync(p, o),
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      writeFileSync: (p, c, o) => fs.writeFileSync(p, c, o),
      unlinkSync: (p) => {
        unlinked.push(p)
        fs.unlinkSync(p)
      }
    }

    fs.writeFileSync(lockFile, formatLockData(99999999, 1))
    fs.writeFileSync(mutexPath, '')
    const emptyWaiter = createIndexerLock({
      lockFile,
      pid: 200,
      isAlive: (p) => p === 200,
      now: () => 10,
      fsApi,
      log: (m) => logs.push(m)
    })
    expect(emptyWaiter.acquire()).toBe(false)
    expect(emptyWaiter.ownsLock).toBe(false)
    expect(fs.existsSync(fenceOrphan)).toBe(false)
    expect(fs.readFileSync(mutexPath, 'utf8')).toBe('')
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(99999999, 1))

    fs.writeFileSync(mutexPath, 'nope')
    const badWaiter = createIndexerLock({
      lockFile,
      pid: 201,
      isAlive: (p) => p === 201,
      now: () => 11,
      fsApi,
      log: (m) => logs.push(m)
    })
    expect(badWaiter.acquire()).toBe(false)
    expect(badWaiter.ownsLock).toBe(false)
    expect(fs.existsSync(fenceOrphan)).toBe(false)
    expect(unlinked).not.toContain(lockFile)
    expect(unlinked).not.toContain(mutexPath)
    expect(fs.readFileSync(mutexPath, 'utf8')).toBe('nope')
  })

  it('does not steal an empty or unparsable indexer.lock (N2)', () => {
    const unlinked = []
    const fsApi = {
      existsSync: (p) => fs.existsSync(p),
      mkdirSync: (p, o) => fs.mkdirSync(p, o),
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      writeFileSync: (p, c, o) => fs.writeFileSync(p, c, o),
      unlinkSync: (p) => {
        unlinked.push(p)
        fs.unlinkSync(p)
      }
    }

    fs.writeFileSync(lockFile, '')
    const emptyWaiter = createIndexerLock({
      lockFile,
      pid: 200,
      isAlive: (p) => p === 200,
      now: () => 10,
      fsApi,
      log: (m) => logs.push(m)
    })
    expect(emptyWaiter.acquire()).toBe(false)
    expect(emptyWaiter.ownsLock).toBe(false)
    expect(unlinked).not.toContain(lockFile)
    expect(fs.readFileSync(lockFile, 'utf8')).toBe('')

    fs.writeFileSync(lockFile, 'nope')
    const badWaiter = createIndexerLock({
      lockFile,
      pid: 201,
      isAlive: (p) => p === 201,
      now: () => 11,
      fsApi,
      log: (m) => logs.push(m)
    })
    expect(badWaiter.acquire()).toBe(false)
    expect(unlinked).not.toContain(lockFile)
    expect(fs.readFileSync(lockFile, 'utf8')).toBe('nope')
  })

  it('lets exactly one of many contenders take over a dead lock, even past a crashed takeover', () => {
    const waiterPids = [1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007]
    const deadLockPid = 99999999
    const deadMutexPid = 88888888
    const isAlive = (p) => waiterPids.includes(p)
    const mutexPath = getTakeoverMutexPath(lockFile)
    const fencePath = getTakeoverFencePath(lockFile, deadMutexPid)

    for (const orphanedMutex of [false, true]) {
      fs.writeFileSync(lockFile, formatLockData(deadLockPid, 1))
      if (orphanedMutex) fs.writeFileSync(mutexPath, formatLockData(deadMutexPid, 1))
      const waiters = []
      let pumping = false
      const mutexUnlinks = []

      const pumpPeers = (selfPid) => {
        if (pumping) {
          return
        }
        pumping = true
        try {
          for (const w of waiters) {
            if (w.pid !== selfPid) {
              w.lock.acquire()
            }
          }
        } finally {
          pumping = false
        }
      }

      for (const waiterPid of waiterPids) {
        const fsApi = {
          existsSync: (p) => fs.existsSync(p),
          mkdirSync: (p, o) => fs.mkdirSync(p, o),
          readFileSync: (p, enc) => fs.readFileSync(p, enc),
          renameSync: (from, to) => {
            fs.renameSync(from, to)
            if (from === lockFile) {
              pumpPeers(waiterPid)
            }
          },
          writeFileSync: (p, c, o) => {
            fs.writeFileSync(p, c, o)
            if (o?.flag === 'wx' && (p === lockFile || p === mutexPath || p === fencePath)) {
              pumpPeers(waiterPid)
            }
          },
          unlinkSync: (p) => {
            if (orphanedMutex && p === mutexPath) {
              mutexUnlinks.push(waiterPid)
            }
            fs.unlinkSync(p)
            if (p === lockFile || p === mutexPath || p === fencePath) {
              pumpPeers(waiterPid)
            }
          }
        }
        waiters.push({
          pid: waiterPid,
          lock: createIndexerLock({
            lockFile,
            pid: waiterPid,
            isAlive,
            now: () => 10 + waiterPid,
            fsApi,
            log: () => {}
          })
        })
      }

      waiters[0].lock.acquire()
      for (const w of waiters) {
        w.lock.acquire()
      }

      const winners = waiters.filter((w) => w.lock.ownsLock)
      expect(winners.length).toBe(1)
      expect(parseLockData(fs.readFileSync(lockFile, 'utf8')).pid).toBe(winners[0].pid)
      expect(mutexUnlinks).toEqual([])
      expect(fs.existsSync(mutexPath)).toBe(orphanedMutex)
      expect(fs.existsSync(fencePath)).toBe(false)
    }
  })

  it('heartbeats while it owns the lock and never overwrites another owner', () => {
    let t = 1_000
    let tick = null
    const owner = createIndexerLock({
      lockFile,
      pid: 100,
      isAlive: (p) => p === 100 || p === 200,
      now: () => t,
      setIntervalFn: (fn) => {
        tick = fn
        return 1
      },
      clearIntervalFn: () => {},
      log: (m) => logs.push(m)
    })
    expect(owner.acquire()).toBe(true)
    owner.startHeartbeat(60_000)
    t = 1_000 + 45 * 60 * 1000
    tick()
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(100, t))

    fs.writeFileSync(lockFile, formatLockData(200, 1))
    tick()
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(formatLockData(200, 1))
  })
})

describe('readIndexerLockHolder (read only, for the stale-index note)', () => {
  let dir
  let lockFile
  beforeEach(() => {
    ({ dir, lockFile } = makeLockFile())
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('says running, stuck, dead or nothing, and leaves the file as it was', () => {
    const now = 10_000_000
    const read = (data, isAlive = () => true) => {
      if (data !== null) fs.writeFileSync(lockFile, data)
      return readIndexerLockHolder({ lockFile, now, isAlive })
    }
    expect(read(null)).toBeNull()
    expect(read('')).toBeNull()
    expect(read('garbage')).toBeNull()
    expect(read(formatLockData(4242, now - 60 * 1000))).toEqual({ state: 'running', pid: 4242, checkedInMsAgo: 60 * 1000 })
    expect(read(formatLockData(4242, now - LOCK_HOLDER_FRESH_MS - 1)).state).toBe('stuck')
    expect(read('4242').state).toBe('stuck')
    expect(read(formatLockData(4242, now), () => false).state).toBe('dead')

    const data = formatLockData(process.pid, Date.now())
    fs.writeFileSync(lockFile, data)
    expect(readIndexerLockHolder({ lockFile }).state).toBe('running')
    expect(fs.readFileSync(lockFile, 'utf8')).toBe(data)
    expect(fs.readdirSync(dir)).toEqual(['indexer.lock'])
  })
})
