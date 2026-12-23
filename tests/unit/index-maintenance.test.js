
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as lancedb from '@lancedb/lancedb'
import { LANCE_CONNECT_OPTIONS, createLanceSession } from '../../lib/lancedbTables.js'
import {
  INDEX_OPTIMIZE_INTERVAL_MS,
  INDEX_OPTIMIZE_KEEP_VERSIONS_MS,
  createIndexedIdCache,
  isIndexOptimizeDue,
  optimizeIndexTables
} from '../../lib/indexMaintenance.js'

const MB = 1024n * 1024n

function fakeTable (rows) {
  const table = {
    rows,
    v: 1,
    reads: 0,
    async version () { return table.v },
    query () {
      return {
        select: (fields) => ({
          toArray: async () => {
            table.reads++
            return table.rows.map(r => Object.fromEntries(fields.map(f => [f, r[f]])))
          }
        })
      }
    }
  }
  return table
}

describe('index upkeep', () => {
  it('caps the LanceDB caches at 64 MB and 256 MB unless env gives whole megabytes', () => {
    const caps = (env) => createLanceSession(class { constructor (...args) { this.args = args } }, env).args
    expect(caps({})).toEqual([64n * MB, 256n * MB])
    expect(caps({ APPLE_TOOLS_LANCE_INDEX_CACHE_MB: '32', APPLE_TOOLS_LANCE_METADATA_CACHE_MB: ' 128 ' })).toEqual([32n * MB, 128n * MB])
    for (const bad of ['0', '-5', '1.5', '64MB', 'abc', '999999', '']) {
      expect(caps({ APPLE_TOOLS_LANCE_INDEX_CACHE_MB: bad })[0], bad).toBe(64n * MB)
    }
  })

  it('keeps indexed IDs in memory and re-reads only when the table changed under it', async () => {
    let table = fakeTable([{ id: '1' }])
    const cache = createIndexedIdCache({ getTable: async () => table })
    const ids = async () => [...(await cache.getIdSets('messages', ['id'])).id]

    expect(await ids()).toEqual(['1'])
    expect(await ids()).toEqual(['1'])
    expect(table.reads).toBe(1)

    table.rows.push({ id: '2' })
    table.v += 1
    await cache.noteAdded('messages', [{ id: '2' }])
    expect(await ids()).toEqual(['1', '2'])
    expect(table.reads).toBe(1)

    table.rows.push({ id: '3' })
    table.v += 1
    expect(await ids()).toEqual(['1', '2', '3'])
    expect(table.reads).toBe(2)

    table.rows.push({ id: '4' }, { id: '5' })
    table.v += 2
    await cache.noteAdded('messages', [{ id: '4' }])
    expect(await ids()).toEqual(['1', '2', '3', '4', '5'])
    expect(table.reads).toBe(3)

    cache.invalidate()
    await ids()
    expect(table.reads).toBe(4)

    table = fakeTable([{ id: '9' }])
    expect(await ids()).toEqual(['9'])

    table = null
    expect(await ids()).toEqual([])
    expect(cache.has('messages')).toBe(false)

    table = fakeTable([])
    table.query = () => ({ select: () => ({ toArray: async () => { throw new Error('io') } }) })
    await expect(ids()).rejects.toThrow('io')
    expect(cache.has('messages')).toBe(false)
  })

  it('optimizes once a day, only after a pass that wrote something', () => {
    const now = 1_800_000_000_000
    const rows = [
      [null, false, false],
      [undefined, true, true],
      [now - 60_000, true, false],
      [now - INDEX_OPTIMIZE_INTERVAL_MS, true, true],
      [now + 1e9, true, true]
    ]
    expect(INDEX_OPTIMIZE_INTERVAL_MS).toBe(24 * 60 * 60 * 1000)
    for (const [lastOptimizeTime, wroteSomething, due] of rows) {
      expect(isIndexOptimizeDue({ lastOptimizeTime, now, wroteSomething }), String(lastOptimizeTime)).toBe(due)
    }
  })

  it('compacts each open table, keeps the last hour of versions, and survives a failure', async () => {
    const seen = []
    const logs = []
    const now = 1_800_000_000_000
    const result = await optimizeIndexTables({
      tables: {
        emails: { optimize: async () => { throw new Error('busy') } },
        messages: null,
        calendar: { optimize: async (opts) => { seen.push(opts); return {} } }
      },
      tableNames: ['emails', 'messages', 'calendar'],
      now,
      log: (m) => logs.push(m)
    })
    expect(result).toEqual({ optimized: ['calendar'], failed: ['emails'] })
    expect(seen[0].cleanupOlderThan.getTime()).toBe(now - INDEX_OPTIMIZE_KEEP_VERSIONS_MS)
    expect(logs.join('\n')).toContain('Optimize emails failed (index still usable): busy')
  })

  it('compacts many small appends in a real capped LanceDB while the ID cache tracks versions', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-maint-'))
    try {
      const session = createLanceSession(lancedb.Session, {})
      const db = await lancedb.connect(dir, LANCE_CONNECT_OPTIONS, session)
      const row = (i) => ({ id: String(i), vector: Array.from({ length: 8 }, () => i / 100) })
      let table = await db.createTable('messages', [row(0)])
      const cache = createIndexedIdCache({ getTable: async () => table })

      let fullReads = 0
      const origQuery = table.query.bind(table)
      table.query = () => { fullReads++; return origQuery() }
      for (let i = 1; i <= 20; i++) {
        const sets = await cache.getIdSets('messages', ['id'])
        expect(sets.id.has(String(i))).toBe(false)
        await table.add([row(i)])
        await cache.noteAdded('messages', [row(i)])
      }
      expect(fullReads).toBe(1)
      const sets = await cache.getIdSets('messages', ['id'])
      expect(sets.id.size).toBe(21)

      const dataDir = path.join(dir, 'messages.lance', 'data')
      const filesBefore = fs.readdirSync(dataDir).length
      expect(filesBefore).toBeGreaterThanOrEqual(21)

      const logs = []
      const result = await optimizeIndexTables({
        tables: { messages: table },
        tableNames: ['messages'],
        now: Date.now() + 2 * INDEX_OPTIMIZE_KEEP_VERSIONS_MS,
        log: (m) => logs.push(m)
      })
      expect(result.optimized).toEqual(['messages'])
      expect(logs[0]).toMatch(/Optimized messages: fragments -21 \+1/)
      expect(await table.countRows()).toBe(21)
      expect(fs.readdirSync(dataDir).length).toBeLessThan(filesBefore)

      cache.invalidate()
      expect((await cache.getIdSets('messages', ['id'])).id.size).toBe(21)
      table.close?.()
      db.close?.()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
