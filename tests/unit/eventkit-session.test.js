import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'
import {
  buildEventKitWorkerScript,
  shouldStartEventKitSession,
  startEventKitSession,
  setEventKitSession,
  getEventKitSession,
  ensureEventKitSession,
  closeEventKitSession,
  sessionPaths
} from '../../lib/eventKitSession.js'
import { EVENTKIT_JXA_HELPERS } from '../../lib/calendarWrite.js'

beforeEach(() => {
  closeEventKitSession()
})

function runWorker(commands) {
  const queue = commands.map((c) => JSON.stringify(c))
  const replies = []
  const saved = []
  const removed = []
  const event = { eventIdentifier: 'EV1', calendarItemIdentifier: 'ITEM1', calendarItemExternalIdentifier: 'EXT1' }
  const store = {
    defaultCalendarForNewEvents: { title: 'Calendar', calendarIdentifier: 'C1' },
    calendarsForEntityType: () => null,
    saveEventSpanCommitError: (e) => { saved.push(e.title); return true },
    removeEventSpanCommitError: (e) => { removed.push(e); return true }
  }
  const $ = {
    EKEventStore: { alloc: { init: store }, authorizationStatusForEntityType: () => 4 },
    EKEvent: { eventWithEventStore: () => event },
    NSString: {
      stringWithString: (s) => ({ writeToFileAtomicallyEncodingError: () => replies.push(JSON.parse(s)) }),
      stringWithContentsOfFileEncodingError: () => queue.shift()
    },
    NSFileManager: { defaultManager: { fileExistsAtPath: () => queue.length > 0, removeItemAtPathError() {} } },
    NSDate: { dateWithTimeIntervalSince1970: (t) => t }
  }
  const script = buildEventKitWorkerScript(EVENTKIT_JXA_HELPERS, { cmdPath: '/cmd', rspPath: '/rsp' })
  vm.runInNewContext(script, {
    $,
    ObjC: { import() {}, unwrap: (v) => v },
    Ref: () => [null],
    delay: () => { throw new Error('worker waited for a command that never comes') }
  }, { timeout: 5000 })
  return { replies, saved, removed, event }
}

describe('EventKit session', () => {
  it('does not start under Vitest or off macOS', () => {
    expect(shouldStartEventKitSession({ platform: 'linux', env: {} })).toBe(false)
    expect(shouldStartEventKitSession({ platform: 'darwin', env: { VITEST: 'true' } })).toBe(false)
    expect(shouldStartEventKitSession({ platform: 'darwin', env: { APPLE_TOOLS_EVENTKIT_SESSION: '0' } })).toBe(false)
    expect(shouldStartEventKitSession({ platform: 'darwin', env: {} })).toBe(true)
    expect(ensureEventKitSession({ helpers: EVENTKIT_JXA_HELPERS })).toBeNull()
  })

  it('edits and removes the event it created, which writeOnly access cannot look up again', () => {
    const { replies, saved, removed, event } = runWorker([
      { op: 'create', calendarName: 'Calendar', title: 'x', startSec: 1, endSec: 2 },
      { op: 'update', ids: ['EXT1'], title: 'y' },
      { op: 'remove', ids: ['ITEM1'] },
      { op: 'update', ids: ['EXT1'], title: 'z' },
      { op: 'quit' }
    ])
    expect(replies[0]).toEqual({ ok: true, output: 'EXT1<<>>EV1<<>>Calendar<<>>ITEM1' })
    expect(replies[1]).toEqual({ ok: true, output: 'EV1' })
    expect(replies[2]).toEqual({ ok: true, output: '1' })
    expect(replies[3].ok).toBe(false)
    expect(replies[3].error).toContain('sessionMiss')
    expect(saved).toEqual(['x', 'y'])
    expect(removed).toEqual([event])
  })

  it('handshakes over cmd/rsp files and then runs create', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-ek-home-'))
    const paths = sessionPaths(home)
    const child = { on() {}, kill() {} }
    const session = startEventKitSession({
      helpers: EVENTKIT_JXA_HELPERS,
      home,
      spawnImpl: () => child,
      sleep() {
        if (!fs.existsSync(paths.cmdPath)) return
        const cmd = JSON.parse(fs.readFileSync(paths.cmdPath, 'utf8'))
        fs.unlinkSync(paths.cmdPath)
        const output = cmd.op === 'ping' ? 'pong' : 'UID<<>>EK<<>>Calendar<<>>ITEM'
        fs.writeFileSync(paths.rspPath, JSON.stringify({ ok: true, output }))
      }
    })

    const created = session.request({ op: 'create', calendarName: 'Calendar', title: 'x', startSec: 1, endSec: 2 })
    expect(created).toEqual({ ok: true, output: 'UID<<>>EK<<>>Calendar<<>>ITEM' })
    setEventKitSession(session)
    expect(getEventKitSession()).toBe(session)
    closeEventKitSession()
    expect(getEventKitSession()).toBeNull()
    fs.rmSync(home, { recursive: true, force: true })
  })
})
