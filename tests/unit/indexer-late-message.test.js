import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const model = vi.hoisted(() => ({ poison: false }))

vi.mock('@huggingface/transformers', () => ({
  pipeline: async () => async (texts) => {
    const list = Array.isArray(texts) ? texts : [texts]
    if (model.poison && list.some(text => text.includes('Unembeddable fixture'))) {
      throw new Error('fixture embedding failure')
    }
    const data = new Float32Array(list.length * 384)
    list.forEach((t, i) => { data[i * 384] = (t.length % 97) / 97 })
    return { data }
  }
}))

const MAC_EPOCH_SECONDS = 978307200
const HOUR_MS = 60 * 60 * 1000

const saved = {}
let tmp
let chatDb
let indexer
let origError

function sql (statement) {
  execFileSync('sqlite3', [chatDb, statement])
}

function addMessage (id, sentAtMs, text) {
  const macNanoseconds = BigInt(Math.floor(sentAtMs / 1000) - MAC_EPOCH_SECONDS) * 1000000000n
  sql(`INSERT INTO message (ROWID, date, text, is_from_me, handle_id) VALUES (${id}, ${macNanoseconds}, '${text}', 0, 1);
       INSERT INTO chat_message_join (chat_id, message_id) VALUES (1, ${id});`)
}

async function indexedIds () {
  const table = await indexer.getOpenTable('messages')
  const rows = await table.query().select(['id']).toArray()
  return rows.map(row => row.id).sort()
}

describe('indexMessages and a text that syncs late with an older date', () => {
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-late-message-'))
    for (const k of ['HOME', 'APPLE_TOOLS_INDEX_DIR', 'APPLE_TOOLS_META_FILE']) saved[k] = process.env[k]
    process.env.HOME = tmp
    process.env.APPLE_TOOLS_INDEX_DIR = path.join(tmp, 'index')
    process.env.APPLE_TOOLS_META_FILE = path.join(tmp, 'index-meta.json')

    fs.mkdirSync(path.join(tmp, 'Library', 'Messages'), { recursive: true })
    chatDb = path.join(tmp, 'Library', 'Messages', 'chat.db')
    sql(`CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, date INTEGER, text TEXT, attributedBody BLOB, is_from_me INTEGER, handle_id INTEGER);
         CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
         CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT);
         CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
         CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
         CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
         INSERT INTO handle VALUES (1, 'friend@example.com');
         INSERT INTO chat VALUES (1, 'friend@example.com', '');
         INSERT INTO chat_handle_join VALUES (1, 1);`)

    origError = console.error
    console.error = () => {}
    vi.resetModules()
    indexer = await import('../../indexer.js')
  })

  afterAll(() => {
    console.error = origError
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('indexes a row added after a pass even though its date is a day before that pass', async () => {
    addMessage(1, Date.now() - HOUR_MS, 'First fixture text')
    expect((await indexer.indexMessages()).added).toBe(1)

    addMessage(2, Date.now() - 24 * HOUR_MS, 'Late synced fixture text')
    expect((await indexer.indexMessages()).added).toBe(1)
    expect(await indexedIds()).toEqual(['1', '2'])
  })

  it('adds nothing when the index already holds every row', async () => {
    expect((await indexer.indexMessages()).added).toBe(0)
  })

  it('indexes the healthy neighbours of an unreadable embedding and retries the missing row', async () => {
    addMessage(3, Date.now() - HOUR_MS, 'Good fixture')
    addMessage(4, Date.now() - HOUR_MS, 'Unembeddable fixture')
    addMessage(5, Date.now() - HOUR_MS, 'Another good fixture')
    model.poison = true
    try {
      expect((await indexer.indexMessages()).added).toBe(2)
      expect(await indexedIds()).toEqual(['1', '2', '3', '5'])
    } finally {
      model.poison = false
    }
    expect((await indexer.indexMessages()).added).toBe(1)
    expect(await indexedIds()).toEqual(['1', '2', '3', '4', '5'])
    expect((await indexer.indexMessages()).added).toBe(0)
  })
})
