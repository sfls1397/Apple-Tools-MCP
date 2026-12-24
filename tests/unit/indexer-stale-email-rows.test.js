
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const embedCalls = { texts: 0 }
vi.mock('@huggingface/transformers', () => ({
  pipeline: async () => async (texts) => {
    const list = Array.isArray(texts) ? texts : [texts]
    embedCalls.texts += list.length
    const data = new Float32Array(list.length * 384)
    list.forEach((t, i) => { data[i * 384] = (t.length % 97) / 97; data[i * 384 + 1] = 0.5 })
    return { data }
  }
}))

const saved = {}
let tmp
let acct
let indexer
let origError

function writeEmlx (file, { messageId, subject }) {
  const body = [
    'From: Sender Example <sender@example.com>',
    'To: Me Example <me@example.com>',
    `Subject: ${subject}`,
    'Date: Sat, 31 Oct 2026 20:00:00 -0500',
    `Message-ID: ${messageId}`,
    '',
    'Fixture body text long enough to be indexed by the email indexer.'
  ].join('\n')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${Buffer.byteLength(body)}\n${body}`)
}

function ageFile (file, days) {
  const t = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  fs.utimesSync(file, t, t)
}

async function laterBy (hours, run) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + hours * 60 * 60 * 1000 })
  try {
    return await run()
  } finally {
    vi.useRealTimers()
  }
}

async function rows () {
  const table = await indexer.getOpenTable('emails')
  return table.query().toArray()
}

describe('stale email rows after Mail moves its folders', () => {
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-stale-email-'))
    for (const k of ['HOME', 'APPLE_TOOLS_INDEX_DIR', 'APPLE_TOOLS_META_FILE', 'APPLE_TOOLS_INDEX_DAYS_BACK']) saved[k] = process.env[k]
    process.env.HOME = tmp
    process.env.APPLE_TOOLS_INDEX_DAYS_BACK = '0'
    process.env.APPLE_TOOLS_INDEX_DIR = path.join(tmp, 'index')
    process.env.APPLE_TOOLS_META_FILE = path.join(tmp, 'index-meta.json')

    acct = path.join(tmp, 'Library', 'Mail', 'V10', 'ACCT')
    const old = path.join(acct, 'INBOX.mbox', 'OLD-UUID', 'Data', 'Messages')
    writeEmlx(path.join(old, '101.emlx'), { messageId: '<one@example.com>', subject: 'First fixture' })
    writeEmlx(path.join(old, '102.partial.emlx'), { messageId: '<two@example.com>', subject: 'Second fixture' })
    writeEmlx(path.join(old, '103.emlx'), { messageId: '<three@example.com>', subject: 'Third fixture' })
    writeEmlx(path.join(acct, 'Sent Messages.mbox', 'OLD-UUID', 'Data', 'Messages', '104.emlx'), { messageId: '<four@example.com>', subject: 'Fourth fixture' })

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

  it('first pass indexes four emails', async () => {
    const result = await indexer.indexEmails()
    expect(result).toMatchObject({ indexed: 4, added: 4 })
  })

  it('re-paths moved mail without re-embedding, keeps missing mail for now, and indexes old relocated files', async () => {
    const before = new Map((await rows()).map(r => [r.messageId, Array.from(r.vector)]))

    fs.rmSync(path.join(acct, 'INBOX.mbox', 'OLD-UUID'), { recursive: true })
    fs.rmSync(path.join(acct, 'Sent Messages.mbox', 'OLD-UUID'), { recursive: true })
    const inbox = path.join(acct, 'INBOX.mbox', 'NEW-UUID', 'Data', '9', 'Messages')
    const sent = path.join(acct, 'Sent Messages.mbox', 'NEW-UUID', 'Data', 'Messages')
    const moved = [
      [path.join(inbox, '901.emlx'), { messageId: '<one@example.com>', subject: 'First fixture' }],
      [path.join(inbox, '902.emlx'), { messageId: '<two@example.com>', subject: 'Second fixture' }],
      [path.join(sent, '904.emlx'), { messageId: '<four@example.com>', subject: 'Fourth fixture' }],
      [path.join(acct, 'Junk.mbox', 'NEW-UUID', 'Data', 'Messages', '905.emlx'), { messageId: '<one@example.com>', subject: 'First fixture' }],
      [path.join(inbox, '906.emlx'), { messageId: '<six@example.com>', subject: 'Sixth fixture never indexed' }]
    ]
    for (const [file, msg] of moved) {
      writeEmlx(file, msg)
      ageFile(file, 30)
    }

    embedCalls.texts = 0
    const result = await indexer.indexEmails()
    expect(result.repathed).toBe(3)
    expect(result.removed).toBe(0)
    expect(result.added).toBe(1)
    expect(embedCalls.texts).toBe(1)

    const after = await rows()
    expect(after).toHaveLength(5)
    const byId = new Map(after.map(r => [r.messageId, r]))
    expect([...byId.keys()].sort()).toEqual(['<four@example.com>', '<one@example.com>', '<six@example.com>', '<three@example.com>', '<two@example.com>'])
    expect(byId.get('<one@example.com>').filePath).toBe(path.join(inbox, '901.emlx'))
    expect(byId.get('<one@example.com>').mailbox).toBe('INBOX')
    expect(byId.get('<two@example.com>').filePath).toBe(path.join(inbox, '902.emlx'))
    expect(byId.get('<four@example.com>').filePath).toBe(path.join(sent, '904.emlx'))
    expect(byId.get('<four@example.com>').isSent).toBe(true)
    for (const id of ['<one@example.com>', '<two@example.com>', '<four@example.com>']) {
      expect(Array.from(byId.get(id).vector)).toEqual(before.get(id))
    }
    expect(after.filter(r => !fs.existsSync(r.filePath)).map(r => r.messageId)).toEqual(['<three@example.com>'])
  })

  it('the next quiet pass takes the early exit with no ID reads', async () => {
    const table = await indexer.getOpenTable('emails')
    let idReads = 0
    const origQuery = table.query.bind(table)
    table.query = (...a) => { idReads++; return origQuery(...a) }
    try {
      embedCalls.texts = 0
      const result = await indexer.indexEmails()
      expect(result).toEqual({ indexed: 5, added: 0 })
      expect(idReads).toBe(0)
      expect(embedCalls.texts).toBe(0)
    } finally {
      table.query = origQuery
    }
  })

  it('removes mail that has stayed missing for the whole wait, even across a restart', async () => {
    vi.resetModules()
    indexer = await import('../../indexer.js')
    const result = await laterBy(7, () => indexer.indexEmails())
    expect(result.removed).toBe(1)
    const after = await rows()
    expect(after.map(r => r.messageId).sort()).toEqual(['<four@example.com>', '<one@example.com>', '<six@example.com>', '<two@example.com>'])
    for (const r of after) expect(fs.existsSync(r.filePath)).toBe(true)
  })

  it('a path with a backslash or quote is re-pathed, and an unreadable mailbox keeps its rows', async () => {
    const odd = path.join(acct, "Odd\\Box's.mbox", 'OLD-UUID', 'Data', 'Messages')
    writeEmlx(path.join(odd, '701.emlx'), { messageId: '<seven@example.com>', subject: 'Seventh fixture' })
    let result = await indexer.indexEmails()
    expect(result.added).toBe(1)
    fs.rmSync(path.join(acct, "Odd\\Box's.mbox", 'OLD-UUID'), { recursive: true })
    const moved = path.join(acct, "Odd\\Box's.mbox", 'NEW-UUID', 'Data', 'Messages', '702.emlx')
    writeEmlx(moved, { messageId: '<seven@example.com>', subject: 'Seventh fixture' })
    result = await indexer.indexEmails()
    expect(result.repathed).toBe(1)
    expect(result.removed).toBe(0)
    expect((await rows()).find(r => r.messageId === '<seven@example.com>').filePath).toBe(moved)

    const sentDir = path.join(acct, 'Sent Messages.mbox')
    fs.chmodSync(sentDir, 0o000)
    try {
      result = await indexer.indexEmails()
      expect(result.removed).toBeUndefined()
      expect(await rows()).toHaveLength(5)
    } finally {
      fs.chmodSync(sentDir, 0o755)
    }
  })

  it('an empty Mail scan never empties the index', async () => {
    fs.rmSync(path.join(tmp, 'Library', 'Mail', 'V10'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'Library', 'Mail', 'V10'))
    const result = await indexer.indexEmails()
    expect(result.removed).toBeUndefined()
    expect(await rows()).toHaveLength(5)
  })
})

describe('stale email rows that share one Message-ID', () => {
  let dupTmp
  let dupAcct
  const dupSaved = {}

  beforeAll(async () => {
    dupTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-stale-dup-'))
    for (const k of ['HOME', 'APPLE_TOOLS_INDEX_DIR', 'APPLE_TOOLS_META_FILE', 'APPLE_TOOLS_INDEX_DAYS_BACK']) dupSaved[k] = process.env[k]
    process.env.HOME = dupTmp
    process.env.APPLE_TOOLS_INDEX_DAYS_BACK = '0'
    process.env.APPLE_TOOLS_INDEX_DIR = path.join(dupTmp, 'index')
    process.env.APPLE_TOOLS_META_FILE = path.join(dupTmp, 'index-meta.json')
    dupAcct = path.join(dupTmp, 'Library', 'Mail', 'V10', 'ACCT')
    writeEmlx(path.join(dupAcct, 'INBOX.mbox', 'OLD-UUID', 'Data', 'Messages', '201.emlx'), { messageId: '<dup@example.com>', subject: 'Duplicate fixture' })
    writeEmlx(path.join(dupAcct, 'INBOX.mbox', 'OLD-UUID', 'Data', 'Messages', '202.emlx'), { messageId: '<other@example.com>', subject: 'Other fixture' })
    origError = console.error
    console.error = () => {}
    vi.resetModules()
    indexer = await import('../../indexer.js')
  })

  afterAll(() => {
    console.error = origError
    for (const [k, v] of Object.entries(dupSaved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(dupTmp, { recursive: true, force: true })
  })

  it('re-paths one stale duplicate to the live file and removes the other', async () => {
    expect(await indexer.indexEmails()).toMatchObject({ added: 2 })
    const table = await indexer.getOpenTable('emails')
    const [row] = await table.query().where("`messageId` = '<dup@example.com>'").toArray()
    const copyPath = path.join(dupAcct, 'Archive.mbox', 'OLD-UUID', 'Data', 'Messages', '301.emlx')
    await table.add([{ ...row, filePath: copyPath, mailbox: 'Archive', vector: Array.from(row.vector) }])
    expect((await rows()).filter(r => r.messageId === '<dup@example.com>')).toHaveLength(2)

    fs.rmSync(path.join(dupAcct, 'INBOX.mbox', 'OLD-UUID'), { recursive: true })
    const live = path.join(dupAcct, 'INBOX.mbox', 'NEW-UUID', 'Data', 'Messages', '901.emlx')
    writeEmlx(live, { messageId: '<dup@example.com>', subject: 'Duplicate fixture' })
    writeEmlx(path.join(dupAcct, 'INBOX.mbox', 'NEW-UUID', 'Data', 'Messages', '902.emlx'), { messageId: '<other@example.com>', subject: 'Other fixture' })

    const result = await indexer.indexEmails()
    expect(result.repathed).toBe(2)
    expect(result.removed).toBe(1)
    const after = await rows()
    const dups = after.filter(r => r.messageId === '<dup@example.com>')
    expect(dups).toHaveLength(1)
    expect(dups[0].filePath).toBe(live)
    expect(after.filter(r => r.filePath === live)).toHaveLength(1)
    expect(new Set(after.map(r => r.filePath)).size).toBe(after.length)
    for (const r of after) expect(fs.existsSync(r.filePath)).toBe(true)
  })

  it('lets timers such as the lock heartbeat run between files while it checks them slowly', async () => {
    const folder = (name) => path.join(dupAcct, 'INBOX.mbox', name, 'Data', 'Messages')
    for (const n of [903, 904]) writeEmlx(path.join(folder('NEW-UUID'), `${n}.emlx`), { messageId: `<slow${n}@example.com>`, subject: `Slow fixture ${n}` })
    await indexer.indexEmails()
    fs.renameSync(path.join(dupAcct, 'INBOX.mbox', 'NEW-UUID'), path.join(dupAcct, 'INBOX.mbox', 'THIRD-UUID'))

    let sinceTimer = 0
    let longestWithoutTimer = 0
    let slowCalls = 0
    const slowly = (real) => (file, ...rest) => {
      if (String(file).endsWith('.emlx')) {
        slowCalls++
        longestWithoutTimer = Math.max(longestWithoutTimer, ++sinceTimer)
        const until = Date.now() + 120
        while (Date.now() < until);
      }
      return real(file, ...rest)
    }
    const realStat = fs.statSync.bind(fs)
    const realOpen = fs.openSync.bind(fs)
    const stat = vi.spyOn(fs, 'statSync').mockImplementation(slowly(realStat))
    const open = vi.spyOn(fs, 'openSync').mockImplementation(slowly(realOpen))
    const timer = setInterval(() => { sinceTimer = 0 }, 5)
    try {
      expect((await indexer.indexEmails()).repathed).toBe(4)
    } finally {
      clearInterval(timer)
      stat.mockRestore()
      open.mockRestore()
    }
    expect(slowCalls).toBeGreaterThanOrEqual(12)
    expect(longestWithoutTimer).toBeLessThanOrEqual(2)
  })
})

describe('mail index while Mail is moving files or a full scan is cut off', () => {
  let moveTmp
  let moveAcct
  const moveSaved = {}
  const COUNT = 70
  const ids = Array.from({ length: COUNT }, (_, n) => `<move${n}@example.com>`)
  const fileIn = (folder, n) => path.join(moveAcct, 'INBOX.mbox', folder, 'Data', 'Messages', `${n + 1}.emlx`)

  function writeOld (file, n) {
    writeEmlx(file, { messageId: ids[n], subject: `Moving fixture ${n}` })
    ageFile(file, 30)
  }

  function move (from, to, n) {
    fs.mkdirSync(path.dirname(fileIn(to, n)), { recursive: true })
    fs.renameSync(fileIn(from, n), fileIn(to, n))
  }

  beforeAll(async () => {
    moveTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-moving-mail-'))
    for (const k of ['HOME', 'APPLE_TOOLS_INDEX_DIR', 'APPLE_TOOLS_META_FILE', 'APPLE_TOOLS_INDEX_DAYS_BACK']) moveSaved[k] = process.env[k]
    process.env.HOME = moveTmp
    process.env.APPLE_TOOLS_INDEX_DAYS_BACK = '0'
    process.env.APPLE_TOOLS_INDEX_DIR = path.join(moveTmp, 'index')
    process.env.APPLE_TOOLS_META_FILE = path.join(moveTmp, 'index-meta.json')
    moveAcct = path.join(moveTmp, 'Library', 'Mail', 'V10', 'ACCT')
    for (let n = 0; n < COUNT; n++) writeOld(fileIn('FIRST', n), n)
    origError = console.error
    console.error = () => {}
    vi.resetModules()
    indexer = await import('../../indexer.js')
    await indexer.indexEmails()
  })

  afterAll(() => {
    console.error = origError
    for (const [k, v] of Object.entries(moveSaved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(moveTmp, { recursive: true, force: true })
  })

  it('keeps every row while most files are in flight, then re-paths them without re-embedding', async () => {
    const aside = path.join(moveTmp, 'in-flight')
    fs.mkdirSync(aside)
    for (let n = 1; n < COUNT; n++) fs.renameSync(fileIn('FIRST', n), path.join(aside, `${n}`))

    let result = await indexer.indexEmails()
    expect(result.removed).toBe(0)
    expect(await rows()).toHaveLength(COUNT)

    fs.mkdirSync(path.dirname(fileIn('SECOND', 0)), { recursive: true })
    for (let n = 1; n < COUNT; n++) fs.renameSync(path.join(aside, `${n}`), fileIn('SECOND', n))
    embedCalls.texts = 0
    result = await laterBy(1, () => indexer.indexEmails())
    expect(result.repathed).toBe(COUNT - 1)
    expect(result.removed).toBe(0)
    expect(embedCalls.texts).toBe(0)
    const after = await rows()
    expect(after).toHaveLength(COUNT)
    for (const r of after) expect(fs.existsSync(r.filePath)).toBe(true)
  })

  it('a rebuild cut off part way is finished by the next pass, even for old mail', async () => {
    await indexer.clearEmailsTable()
    const cutOff = () => { throw new Error('cut off') }
    await expect(indexer.indexEmails(cutOff, true)).rejects.toThrow('cut off')
    expect((await rows()).length).toBeLessThan(COUNT)

    await indexer.indexEmails()
    expect((await rows()).map(r => r.messageId).sort()).toEqual([...ids].sort())
  })

  it('mail that moves during a full scan is picked up by the next pass', async () => {
    await indexer.clearEmailsTable()
    let moved = false
    await indexer.indexEmails(() => {
      if (moved) return
      moved = true
      for (const folder of ['FIRST', 'SECOND']) {
        for (let n = 0; n < COUNT; n++) {
          if (fs.existsSync(fileIn(folder, n))) move(folder, 'THIRD', n)
        }
      }
    }, true)
    expect((await rows()).length).toBeLessThan(COUNT)

    await indexer.indexEmails()
    const after = await rows()
    expect(after.map(r => r.messageId).sort()).toEqual([...ids].sort())
    for (const r of after) expect(fs.existsSync(r.filePath)).toBe(true)
  })
})
