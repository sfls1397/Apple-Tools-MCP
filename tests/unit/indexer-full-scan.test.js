import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const embedder = { poison: null, down: false }
vi.mock('@huggingface/transformers', () => ({
  pipeline: async () => embedder.down ? Promise.reject(new Error('fixture load failure')) : async (texts) => {
    const list = Array.isArray(texts) ? texts : [texts]
    if (embedder.poison && list.some(t => embedder.poison.test(t))) {
      throw new Error('fixture embedding failure')
    }
    const data = new Float32Array(list.length * 384)
    list.forEach((t, i) => {
      data[i * 384] = Number((t.match(/number-(\d+)/) || [0, 0])[1])
      data[i * 384 + 1] = 1
    })
    return { data }
  }
}))

const DAY_MS = 24 * 60 * 60 * 1000
const saved = {}
let tmp
let box
let indexer
let origError

function writeEmlx (number, ageDays) {
  const body = [
    'From: Sender Example <sender@example.com>',
    'To: Me Example <me@example.com>',
    `Subject: number-${number}`,
    'Date: Sat, 31 Oct 2026 20:00:00 -0500',
    `Message-ID: <${number}@example.com>`,
    '',
    `Fixture body number-${number} long enough to be indexed by the email indexer.`
  ].join('\n')
  const file = path.join(box, `${number}.emlx`)
  fs.mkdirSync(box, { recursive: true })
  fs.writeFileSync(file, `${Buffer.byteLength(body)}\n${body}`)
  const then = new Date(Date.now() - ageDays * DAY_MS)
  fs.utimesSync(file, then, then)
}

function writeCalendar (count) {
  const dir = path.join(tmp, 'Library', 'Group Containers', 'group.com.apple.calendar')
  fs.mkdirSync(dir, { recursive: true })
  const now = Math.floor(Date.now() / 1000) - 978307200
  let sql = 'CREATE TABLE CalendarItem(summary TEXT,start_date REAL,end_date REAL,all_day INT,description TEXT,calendar_id INT,location_id INT);' +
    'CREATE TABLE OccurrenceCache(event_id INT,day REAL,occurrence_end_date REAL);' +
    'CREATE TABLE Calendar(title TEXT);CREATE TABLE Location(title TEXT);' +
    'CREATE TABLE Participant(owner_id INT,status INT,email TEXT,identity_id INT,entity_type INT);CREATE TABLE Identity(display_name TEXT);'
  for (let n = 1; n <= count; n++) {
    sql += `INSERT INTO CalendarItem(rowid,summary,start_date,end_date,all_day,description) VALUES(${n},'number-${n}',${now + n},${now + n + 60},0,'');` +
      `INSERT INTO OccurrenceCache VALUES(${n},${now + n},${now + n + 60});`
  }
  execFileSync('sqlite3', [path.join(dir, 'Calendar.sqlitedb'), sql])
}

async function rows (name) {
  const table = await indexer.getOpenTable(name)
  return table ? table.query().toArray() : []
}

describe('email scans and batches that did not finish', () => {
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-full-scan-'))
    for (const k of ['HOME', 'APPLE_TOOLS_INDEX_DIR', 'APPLE_TOOLS_META_FILE', 'APPLE_TOOLS_INDEX_DAYS_BACK']) saved[k] = process.env[k]
    process.env.HOME = tmp
    process.env.APPLE_TOOLS_INDEX_DAYS_BACK = '0'
    process.env.APPLE_TOOLS_INDEX_DIR = path.join(tmp, 'index')
    process.env.APPLE_TOOLS_META_FILE = path.join(tmp, 'index-meta.json')
    box = path.join(tmp, 'Library', 'Mail', 'V10', 'ACCT', 'INBOX.mbox', 'UUID', 'Data', 'Messages')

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

  it('leaves out only the email that cannot be embedded, and retries it however old it is', async () => {
    writeEmlx(1, 30)
    writeEmlx(3, 30)
    embedder.poison = /number-1\b/
    await indexer.indexEmails()
    expect(await rows('emails')).toHaveLength(1)

    embedder.poison = null
    await indexer.indexEmails()
    expect(await rows('emails')).toHaveLength(2)
  })

  it('scans all mail once when asked, and only then finds old mail', async () => {
    const request = path.join(tmp, 'full-email-scan')
    writeEmlx(2, 30)
    await indexer.indexEmails()
    expect(await rows('emails')).toHaveLength(2)

    fs.writeFileSync(request, '')
    await indexer.indexEmails()
    expect(await rows('emails')).toHaveLength(3)
    expect(fs.existsSync(request)).toBe(false)
  })

  it('gives every calendar event its own vector when one event cannot be embedded', async () => {
    const wrongVectors = (events) => events.filter(e => Array.from(e.vector)[0] !== Number(e.id))
    writeCalendar(100)
    embedder.poison = /number-5\b/
    await indexer.indexCalendar()
    const first = await rows('calendar')
    expect(first).toHaveLength(99)
    expect(wrongVectors(first)).toHaveLength(0)

    embedder.poison = null
    await indexer.indexCalendar()
    const events = await rows('calendar')
    expect(events).toHaveLength(100)
    expect(wrongVectors(events)).toHaveLength(0)
  })

  it('backs off repeated failures without scanning old mail or forgetting the failed path', async () => {
    writeEmlx(4, 30)
    writeEmlx(5, 30)
    embedder.poison = /number-4\b/
    const request = path.join(tmp, 'full-email-scan')
    fs.writeFileSync(request, '')
    try {
      expect((await indexer.indexEmails()).added).toBe(1)
      expect((await indexer.indexEmails()).added).toBe(0)
      const meta = JSON.parse(fs.readFileSync(process.env.APPLE_TOOLS_META_FILE, 'utf8'))
      expect(meta.emailFullScanPending).toBeUndefined()
      expect(meta.emailEmbeddingRetries[path.join(box, '4.emlx')]).toBeGreaterThan(Date.now())

      writeEmlx(6, 0)
      writeEmlx(7, 30)
      embedder.poison = null
      expect((await indexer.indexEmails()).added).toBe(1)

      const now = vi.spyOn(Date, 'now').mockReturnValue(meta.emailEmbeddingRetries[path.join(box, '4.emlx')])
      try {
        expect((await indexer.indexEmails()).added).toBe(1)
        const subjects = (await rows('emails')).map(row => row.subject)
        expect(subjects).toContain('number-4')
        expect(subjects).not.toContain('number-7')
      } finally {
        now.mockRestore()
      }
    } finally {
      embedder.poison = null
    }
  })

  it('queues no paths and keeps its place while the model cannot load, and a requested scan that cannot read mail still retries at once', async () => {
    const readMeta = () => JSON.parse(fs.readFileSync(process.env.APPLE_TOOLS_META_FILE, 'utf8'))
    const subjects = async () => (await rows('emails')).map(row => row.subject)
    vi.resetModules()
    const fresh = await import('../../indexer.js')
    writeEmlx(8, 0)
    const before = readMeta()
    embedder.down = true
    try {
      expect((await fresh.indexEmails()).error).toBeTruthy()
      expect(readMeta().lastEmailIndexTime).toBe(before.lastEmailIndexTime)
      expect(readMeta().emailEmbeddingRetries).toEqual(before.emailEmbeddingRetries)
    } finally {
      embedder.down = false
    }

    writeEmlx(9, 30)
    const waiting = { [path.join(box, '9.emlx')]: Date.now() + 60 * 60 * 1000 }
    fs.writeFileSync(process.env.APPLE_TOOLS_META_FILE, JSON.stringify({ ...readMeta(), emailEmbeddingRetries: waiting }))
    fs.writeFileSync(path.join(tmp, 'full-email-scan'), '')
    const mail = path.join(tmp, 'Library', 'Mail')
    fs.chmodSync(mail, 0)
    try {
      expect((await indexer.indexEmails()).error).toBeTruthy()
    } finally {
      fs.chmodSync(mail, 0o755)
    }
    await indexer.indexEmails()
    expect(await subjects()).toContain('number-9')
  })
})
