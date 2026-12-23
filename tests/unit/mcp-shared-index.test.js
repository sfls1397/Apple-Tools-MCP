import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as lancedb from '@lancedb/lancedb'
import { INDEX_TABLE_NAMES, LANCE_CONNECT_OPTIONS, createLanceTableCache } from '../../lib/lancedbTables.js'

function mockConnection(getNames) {
  return {
    tableNames: async () => getNames(),
    openTable: async (name) => ({ name }),
    close() {}
  }
}

describe('createLanceTableCache / isIndexReady (on-disk readiness, not local cycle)', () => {
  it('does not cache an empty first connect forever', async () => {
    let names = []
    const cache = createLanceTableCache({
      indexDir: '/idx',
      mkdirSync: () => {},
      existsSync: () => false,
      connect: async () => mockConnection(() => names)
    })

    expect(await cache.isIndexReady('emails')).toBe(false)
    names = ['emails', 'messages', 'calendar']
    expect(await cache.isIndexReady('emails')).toBe(true)
    expect(await cache.isIndexReady('messages')).toBe(true)
    expect(await cache.isIndexReady('calendar')).toBe(true)
  })

  it('reconnects when on-disk tables exist but the first catalog is empty', async () => {
    let connects = 0
    const cache = createLanceTableCache({
      indexDir: '/idx',
      mkdirSync: () => {},
      existsSync: (p) =>
        INDEX_TABLE_NAMES.some((n) => p.endsWith(`${n}.lance`)),
      log: () => {},
      connect: async () => {
        connects += 1
        const names = connects === 1 ? [] : [...INDEX_TABLE_NAMES]
        return mockConnection(() => names)
      }
    })

    expect(await cache.isIndexReady('emails')).toBe(true)
    expect(await cache.isIndexReady('messages')).toBe(true)
    expect(await cache.isIndexReady('calendar')).toBe(true)
    expect(connects).toBe(2)
  })

  it('retries openTable on a later check after a transient open failure', async () => {
    let shouldFail = true
    const cache = createLanceTableCache({
      indexDir: '/idx',
      mkdirSync: () => {},
      existsSync: () => false,
      log: () => {},
      connect: async () => ({
        tableNames: async () => ['emails'],
        openTable: async (name) => {
          if (shouldFail) {
            throw new Error('table locked')
          }
          return { name }
        },
        close() {}
      })
    })

    expect(await cache.isIndexReady('emails')).toBe(false)
    shouldFail = false
    expect(await cache.isIndexReady('emails')).toBe(true)
  })

  it('serializes reconnect so parallel isIndexReady cannot close each other\'s connection', async () => {
    let connects = 0
    const cache = createLanceTableCache({
      indexDir: '/idx',
      mkdirSync: () => {},
      existsSync: (p) =>
        INDEX_TABLE_NAMES.some((n) => p.endsWith(`${n}.lance`)),
      log: () => {},
      connect: async () => {
        connects += 1
        const id = connects
        const names = id === 1 ? [] : [...INDEX_TABLE_NAMES]
        const conn = {
          id,
          closed: false,
          tableNames: async () => {
            if (conn.closed) {
              throw new Error(`use after close #${id}`)
            }
            await new Promise((resolve) => setTimeout(resolve, 15))
            if (conn.closed) {
              throw new Error(`use after close #${id}`)
            }
            return names
          },
          openTable: async (name) => {
            if (conn.closed) {
              throw new Error(`use after close #${id}`)
            }
            return { name }
          },
          close() {
            conn.closed = true
          }
        }
        return conn
      }
    })

    const results = await Promise.all([
      cache.isIndexReady('emails'),
      cache.isIndexReady('messages'),
      cache.isIndexReady('calendar')
    ])
    expect(results).toEqual([true, true, true])
    expect(cache.db.closed).toBe(false)
    expect(connects).toBe(2)
  })

  it('does not assign a connection that completed after reset', async () => {
    let finishFirst
    let firstConn
    let connects = 0
    const cache = createLanceTableCache({
      indexDir: '/idx',
      mkdirSync: () => {},
      existsSync: () => false,
      connect: () => {
        connects += 1
        if (connects === 1) {
          return new Promise((resolve) => {
            firstConn = mockConnection(() => ['emails'])
            firstConn.closed = false
            firstConn.close = () => {
              firstConn.closed = true
            }
            finishFirst = () => resolve(firstConn)
          })
        }
        return Promise.resolve(mockConnection(() => ['emails']))
      }
    })

    const pending = cache.initDB()
    cache.reset()
    finishFirst()
    await pending

    expect(firstConn.closed).toBe(true)
    expect(cache.db).not.toBe(firstConn)
    expect(await cache.isIndexReady('emails')).toBe(true)
    expect(cache.db).not.toBe(firstConn)
  })

  it('failed connect rejects to the caller without an unhandledRejection', async () => {
    const unhandled = []
    const onUnhandled = (reason) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      let connects = 0
      const cache = createLanceTableCache({
        indexDir: '/idx',
        mkdirSync: () => {},
        existsSync: () => false,
        connect: async () => {
          connects += 1
          if (connects === 1) {
            throw new Error('connect failed')
          }
          return mockConnection(() => ['emails'])
        }
      })

      await expect(cache.isIndexReady('emails')).rejects.toThrow('connect failed')
      await new Promise((resolve) => setImmediate(resolve))
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])

      expect(await cache.isIndexReady('emails')).toBe(true)
      expect(connects).toBe(2)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('shows an open reader the rows another connection writes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-shared-'))
    try {
      const writer = await (await lancedb.connect(dir, LANCE_CONNECT_OPTIONS)).createTable('emails', [{ id: '1' }])
      const reader = await (await lancedb.connect(dir, LANCE_CONNECT_OPTIONS)).openTable('emails')
      expect(await reader.countRows()).toBe(1)
      await writer.add([{ id: '2' }])
      expect(await reader.countRows()).toBe(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
