
import { describe, it, expect, afterAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { indexQueryGate, indexUnavailableMessage, BUILDING_INITIAL_INDEX_MESSAGE, INDEXING_NEW_DATA_MESSAGE, staleIndexNote, STALE_INDEX_FLOOR_MS } from '../../lib/indexGate.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

describe('search gate while indexing', () => {
  it('blocks only the process that holds the lock, until its first cycle ends', () => {
    const rows = [
      [{ sessionIndexComplete: false, ownsIndexLock: true, isFirstEverRun: true }, false, BUILDING_INITIAL_INDEX_MESSAGE],
      [{ sessionIndexComplete: false, ownsIndexLock: true }, true, INDEXING_NEW_DATA_MESSAGE],
      [{ sessionIndexComplete: true, ownsIndexLock: true }, true, null],
      [{ sessionIndexComplete: false, ownsIndexLock: false, isFirstEverRun: true }, true, null],
      [{ sessionIndexComplete: false, ownsIndexLock: false }, false, indexUnavailableMessage('messages')]
    ]
    for (const [state, indexReady, message] of rows) {
      expect(indexQueryGate({ ...state, indexReady, type: 'messages' }), JSON.stringify(state)).toEqual({ ok: message === null, message })
    }
  })
})

describe('MCP server that does not hold the indexer lock, with no index and no calendar', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-gate-'))
  let client

  afterAll(async () => {
    await client?.close()
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('answers with a stale-index note and unavailable messages, and fails calendar reads', async () => {
    const appDir = path.join(home, '.apple-tools-mcp')
    fs.mkdirSync(appDir)
    fs.writeFileSync(path.join(appDir, 'indexer.lock'), `${process.pid}:${Date.now()}`)
    fs.writeFileSync(path.join(appDir, 'index-meta.json'), JSON.stringify({ lastIndexPassTime: Date.now() - 3 * 3600 * 1000 }))
    client = new Client({ name: 'gate-test', version: '1.0.0' })
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, 'index.js')],
      env: { PATH: process.env.PATH, HOME: home }
    }))
    expect(client.getServerVersion().version).toBe(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version)

    const searches = {
      Email: { mail_search: { query: 'x' }, mail_recent: {}, mail_date: { date: 'today' }, mail_senders: {}, mail_thread: { file_path: '/x.emlx' } },
      Messages: { messages_search: { query: 'x' }, messages_recent: {}, messages_conversation: { contact: 'x' } },
      Calendar: { calendar_search: { query: 'x' } }
    }
    for (const [name, args] of Object.entries({ smart_search: { query: 'x' }, person_search: { name: 'x' } })) {
      const { content } = await client.callTool({ name, arguments: args })
      expect(content[0].text, name).toMatch(/^Note: the search index last finished a refresh 3 h ago/)
    }
    for (const [source, tools] of Object.entries(searches)) {
      for (const [name, args] of Object.entries(tools)) {
        const { content } = await client.callTool({ name, arguments: args })
        expect(content[0].text, name).toMatch(/^Note: the search index last finished a refresh 3 h ago/)
        expect(content[0].text, name).toContain(`The indexer (PID ${process.pid}) is running`)
        expect(content[0].text, name).toContain(`\n\n${source} index not available.`)
      }
    }

    fs.writeFileSync(path.join(appDir, 'index-meta.json'), JSON.stringify({ lastSkippedIndexPassTime: Date.now() }))
    const never = await client.callTool({ name: 'mail_recent', arguments: {} })
    expect(never.content[0].text).toMatch(/^Note: the search index has never/)

    for (const name of ['calendar_date', 'calendar_free_time', 'calendar_upcoming']) {
      const reply = await client.callTool({ name, arguments: { date: 'today' } })
      expect(reply.isError, name).toBe(true)
    }
  }, 60000)
})

describe('MCP server whose rebuild_index throws', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-rebuild-'))
  let client

  afterAll(async () => {
    await client?.close()
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('ends the cycle, so a later rebuild is not refused as still in progress', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, 'index.js')],
      env: { PATH: process.env.PATH, HOME: home },
      stderr: 'pipe'
    })
    let log = ''
    transport.stderr.on('data', (chunk) => { log += chunk })
    client = new Client({ name: 'rebuild-test', version: '1.0.0' })
    await client.connect(transport)
    await vi.waitFor(() => expect(log).toContain('Indexing complete.'), { timeout: 30000 })

    const rebuild = () => client.callTool({ name: 'rebuild_index', arguments: { sources: true } })
    await rebuild()
    await vi.waitFor(() => expect(log).toContain('Index rebuild error:'), { timeout: 30000 })
    expect((await rebuild()).content[0].text).not.toContain('already in progress')
  }, 60000)
})

describe('staleIndexNote (index-backed replies say when the shared index stopped refreshing)', () => {
  const now = Date.UTC(2026, 10, 13, 18, 0, 0)
  const FIVE_MIN = 5 * 60 * 1000

  it('with no finished pass, says the index never refreshed only after a pass skipped every source', () => {
    for (const lastPassTime of [null, undefined, 0, NaN]) {
      for (const lastSkippedPassTime of [undefined, null, 0, -1, NaN]) {
        expect(staleIndexNote({ lastPassTime, lastSkippedPassTime, now, intervalMs: FIVE_MIN })).toBe(null)
      }
    }
    let reads = 0
    const note = staleIndexNote({
      lastPassTime: undefined,
      lastSkippedPassTime: now - 60 * 1000,
      now,
      intervalMs: FIVE_MIN,
      readHolder: () => { reads += 1; return null }
    })
    expect(note).toContain('never finished a refresh')
    expect(note).toContain('2026-11-13T17:59:00.000Z')
    expect(note).toContain('could not read Mail, Messages or Calendar')
    expect(note).toContain('Full Disk Access')
    expect(note).not.toMatch(/\u2014|\u2013| - /)
    expect(reads).toBe(0)
    expect(staleIndexNote({ lastPassTime: now - 60 * 1000, lastSkippedPassTime: now, now, intervalMs: FIVE_MIN })).toBe(null)
  })

  it('speaks up only past three intervals and 15 minutes, with the age and time', () => {
    const note = (age, intervalMs = FIVE_MIN) => staleIndexNote({ lastPassTime: now - age, now, intervalMs })
    expect(note(14 * 60 * 1000)).toBe(null)
    expect(note(STALE_INDEX_FLOOR_MS, 15 * 1000)).toBe(null)
    expect(note(50 * 60 * 1000, 20 * 60 * 1000)).toBe(null)

    const stale = note((2 * 60 + 10) * 60 * 1000)
    expect(stale).toContain('2 h 10 min ago')
    expect(stale).toContain('2026-11-13T15:50:00.000Z')
    expect(stale).toMatch(/indexer daemon/)
    expect(note(16 * 60 * 1000)).toContain('16 min ago')
    expect(note(3 * 24 * 3600 * 1000)).toContain('3 days ago')
  })

  it('words the cause by who holds indexer.lock, and reads it only once stale', () => {
    const stale = now - 3 * 3600 * 1000
    let reads = 0
    const readHolder = (holder) => () => { reads++; return holder }
    expect(staleIndexNote({ lastPassTime: now - 60 * 1000, now, intervalMs: FIVE_MIN, readHolder: readHolder(null) })).toBe(null)
    expect(reads).toBe(0)

    const running = staleIndexNote({ lastPassTime: stale, now, intervalMs: FIVE_MIN, readHolder: readHolder({ state: 'running', pid: 4242, checkedInMsAgo: 30 * 1000 }) })
    expect(running).toContain('The indexer (PID 4242) is running')
    expect(running).toContain('a rebuild, a long first pass, or catching up after the Mac slept')
    expect(running).not.toMatch(/may be down/)

    const stuck = staleIndexNote({ lastPassTime: stale, now, intervalMs: FIVE_MIN, readHolder: readHolder({ state: 'stuck', pid: 4242, checkedInMsAgo: 40 * 60 * 1000 }) })
    expect(stuck).toContain('holds the index lock but last checked in 40 min ago, so it may be stuck')

    for (const holder of [null, { state: 'dead', pid: 4242, checkedInMsAgo: 0 }]) {
      expect(staleIndexNote({ lastPassTime: stale, now, intervalMs: FIVE_MIN, readHolder: readHolder(holder) })).toMatch(/indexer daemon \(apple-tools-indexer\) may be down\.$/)
    }
    const throws = staleIndexNote({ lastPassTime: stale, now, intervalMs: FIVE_MIN, readHolder: () => { throw new Error('EACCES') } })
    expect(throws).toMatch(/may be down\.$/)
    expect(reads).toBe(4)
  })
})
