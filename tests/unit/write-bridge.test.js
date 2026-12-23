
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'node:net'
import { once } from 'node:events'
import {
  startWriteBridgeServer,
  requestWriteViaBridge,
  probeSocket,
  WRITE_SOCKET_NAME
} from '../../lib/writeBridge.js'
import { planWriteRoute, planAfterDelegation } from '../../lib/writeRouting.js'
import {
  classifyAppleScriptError,
  isTccDenial,
  needsHostTccAdvice,
  isHardTccDenial,
  parseWriteDateTime,
  asString,
  asInteger,
  CONTACTS_TCC_GUIDANCE,
  MAIL_APP_NOT_RUNNING_GUIDANCE,
  CONTACTS_APP_NOT_RUNNING_GUIDANCE,
  CALENDAR_APP_NOT_RUNNING_GUIDANCE,
  MESSAGES_APP_NOT_RUNNING_GUIDANCE,
  MAIL_GUI_SCRIPTING_GUIDANCE,
  MAIL_TCC_GUIDANCE,
  MAIL_SEND_TIMEOUT_GUIDANCE,
  ATTRIBUTION_GUIDANCE
} from '../../lib/appleScript.js'
import { isAddressBookPermissionError } from '../../contacts.js'

const started = []

afterEach(() => {
  while (started.length > 0) {
    const bridge = started.pop()
    try {
      bridge.close()
    } catch {
    }
  }
})

async function startBridge(handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-bridge-'))
  const socketPath = path.join(dir, WRITE_SOCKET_NAME)
  const bridge = await startWriteBridgeServer({ socketPath, handler })
  started.push(bridge)
  return { socketPath, bridge }
}

describe('write bridge transport', () => {
  it('round-trips a write request to the daemon handler', async () => {
    const seen = []
    const { socketPath } = await startBridge((tool, args) => {
      seen.push({ tool, args })
      return { ok: true, message: `${tool} done for ${args.contact_id}` }
    })

    const result = await requestWriteViaBridge({
      socketPath,
      tool: 'contacts_remove',
      args: { contact_id: 'ABCD:ABPerson', confirm: true }
    })

    expect(result.delivered).toBe(true)
    expect(result.response).toEqual({ ok: true, message: 'contacts_remove done for ABCD:ABPerson' })
    expect(seen[0].tool).toBe('contacts_remove')
    expect(seen[0].args.confirm).toBe(true)
  })

  it('reports a failure from the handler without throwing', async () => {
    const { socketPath } = await startBridge(() => {
      throw new Error('Contacts.app refused')
    })

    const result = await requestWriteViaBridge({ socketPath, tool: 'contacts_add', args: {} })
    expect(result.delivered).toBe(true)
    expect(result.response.ok).toBe(false)
    expect(result.response.message).toContain('Contacts.app refused')
  })

  it('probes and delivers only while something is listening', async () => {
    const { socketPath, bridge } = await startBridge(async () => ({ ok: true, message: 'async done' }))
    expect(await probeSocket(socketPath)).toBe(true)
    expect((await requestWriteViaBridge({ socketPath, tool: 'mail_send', args: {} })).response.message).toBe('async done')

    bridge.close()
    expect(await probeSocket(socketPath)).toBe(false)
    const result = await requestWriteViaBridge({ socketPath, tool: 'mail_send', args: {} })
    expect(result.delivered).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('times out from request start even if the peer drips response bytes', async () => {
    const dir = fs.mkdtempSync('/tmp/atm-deadline-')
    const socketPath = path.join(dir, WRITE_SOCKET_NAME)
    const server = net.createServer(socket => {
      socket.write(' ')
      const drip = setInterval(() => socket.write(' '), 15)
      const end = setTimeout(() => socket.end('{"ok":true}\n'), 850)
      socket.on('close', () => {
        clearInterval(drip)
        clearTimeout(end)
      })
      socket.on('error', () => socket.destroy())
    })
    try {
      server.listen(socketPath)
      await once(server, 'listening')
      await expect(requestWriteViaBridge({ socketPath, tool: 'mail_send', timeoutMs: 300 })).resolves.toMatchObject({
        delivered: false, error: 'write bridge timed out', mayHaveStarted: true
      })
    } finally {
      await new Promise(resolve => server.close(resolve))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('takes over a stale socket file left by a crash', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-stale-'))
    const socketPath = path.join(dir, WRITE_SOCKET_NAME)
    fs.writeFileSync(socketPath, '')

    const bridge = await startWriteBridgeServer({ socketPath, handler: () => ({ ok: true, message: 'fresh' }) })
    started.push(bridge)

    const result = await requestWriteViaBridge({ socketPath, tool: 'mail_send', args: {} })
    expect(result.response.message).toBe('fresh')
  })

  it('refuses a second live listener on the same socket', async () => {
    const { socketPath } = await startBridge(() => ({ ok: true, message: 'first' }))
    await expect(
      startWriteBridgeServer({ socketPath, handler: () => ({ ok: true, message: 'second' }) })
    ).rejects.toThrow(/already listening/)
  })

  it('creates the socket with owner-only permissions', async () => {
    const { socketPath } = await startBridge(() => ({ ok: true, message: 'x' }))
    const mode = fs.statSync(socketPath).mode & 0o777
    expect(mode & 0o077).toBe(0)
    const dirMode = fs.statSync(path.dirname(socketPath)).mode & 0o777
    expect(dirMode & 0o022).toBe(0)
  })
})

describe('write routing and failure classes', () => {
  it('sends a privacy-gated write to the daemon only from a client that can reach one', () => {
    const rows = [
      [{ indexerMode: false, bridgeAvailable: true, toolName: 'contacts_add' }, 'daemon'],
      [{ indexerMode: false, bridgeAvailable: true, toolName: 'calendar_remove' }, 'daemon'],
      [{ indexerMode: false, bridgeAvailable: true, toolName: 'mail_send' }, 'daemon'],
      [{ indexerMode: false, bridgeAvailable: true, toolName: 'messages_send' }, 'daemon'],
      [{ indexerMode: false, bridgeAvailable: true, toolName: 'rebuild_index' }, 'local'],
      [{ indexerMode: false, bridgeAvailable: false, toolName: 'contacts_add' }, 'local'],
      [{ indexerMode: true, bridgeAvailable: true, toolName: 'contacts_add' }, 'local']
    ]
    for (const [input, target] of rows) {
      expect(planWriteRoute(input).target, JSON.stringify(input)).toBe(target)
    }
  })

  it('falls back locally only when the daemon did not take the write', () => {
    expect(planAfterDelegation({ delivered: false, response: null }).fallbackLocal).toBe(true)
    expect(planAfterDelegation({ delivered: true, response: { unsupported: true } }).fallbackLocal).toBe(true)
    expect(planAfterDelegation({ delivered: true, response: { ok: true, message: 'x' } }).fallbackLocal).toBe(false)
  })

  it('classifies an osascript failure', () => {
    const rows = [
      ['script error: EVENT_NOT_FOUND', 'not_found'],
      ['Calendar got an error: Can\'t get event id "EVT-1" of calendar "Work". (-1728)', 'not_found'],
      ['Contacts got an error: Can\'t get application "Contacts". (-1728)', 'attribution'],
      ["Mail got an error: Application isn't running. (-600)", 'app_not_running'],
      ['Not authorized to send Apple events to Contacts. (-1743)', 'tcc'],
      ['spawnSync osascript ETIMEDOUT', 'timeout'],
      ['Mail got an error: AppleEvent timed out. (-1712)', 'timeout'],
      ['weird failure', 'unknown']
    ]
    for (const [message, kind] of rows) {
      expect(classifyAppleScriptError(message, { appInstalled: true }), message).toBe(kind)
    }
    expect(classifyAppleScriptError('spawnSync osascript ENOENT')).toBe('app_unavailable')
    expect(classifyAppleScriptError("Mail got an error: Application isn't running. (-600)")).toBe('app_unavailable')
  })

  it('gives privacy advice for a denial, never for a timeout or an app that is not running', () => {
    for (const denied of ['(-1743)', 'osascript: Operation not permitted', 'Calendar got an error (-10004)']) {
      expect(isTccDenial(denied), denied).toBe(true)
    }
    for (const hard of ['Not authorized to send Apple events to Calendar. (-1743)', 'execution error (-1743)', 'Calendar got an error: Operation not permitted']) {
      expect(isHardTccDenial(hard), hard).toBe(true)
    }
    for (const other of ['spawnSync osascript ETIMEDOUT', 'AppleEvent timed out. (-1712)']) {
      expect([isTccDenial(other), isHardTccDenial(other)], other).toEqual([false, false])
    }
    for (const advised of [MAIL_TCC_GUIDANCE, ATTRIBUTION_GUIDANCE, `contacts_add failed. ${CONTACTS_TCC_GUIDANCE}`]) {
      expect(needsHostTccAdvice(advised), advised).toBe(true)
    }
    for (const not of [MAIL_SEND_TIMEOUT_GUIDANCE, MAIL_GUI_SCRIPTING_GUIDANCE, MAIL_APP_NOT_RUNNING_GUIDANCE, CONTACTS_APP_NOT_RUNNING_GUIDANCE, CALENDAR_APP_NOT_RUNNING_GUIDANCE, MESSAGES_APP_NOT_RUNNING_GUIDANCE, 'some other failure']) {
      expect(needsHostTccAdvice(not), not).toBe(false)
    }
    expect(['EPERM: operation not permitted', 'unable to open database file', 'no such table: ZABCDRECORD'].map(isAddressBookPermissionError))
      .toEqual([true, true, false])
  })

  it('builds escaped script literals and refuses a non-integer', () => {
    expect(asString('say "a\\b"\nend')).toBe('"say \\"a\\\\b\\"\\nend"')
    expect(asString(null)).toBe('""')
    expect(asInteger(5, { min: 0, max: 10 })).toBe('5')
    expect(() => asInteger('5; delete', { min: 0, max: 10 })).toThrow()
    expect(() => asInteger(99, { min: 0, max: 10 })).toThrow()
  })

  it('reads explicit local datetimes and rejects natural language and impossible dates', () => {
    expect(parseWriteDateTime('2026-09-21 14:30').parts).toMatchObject({ year: 2026, month: 9, day: 21, hour: 14, minute: 30 })
    expect(parseWriteDateTime('2026-09-21T14:30:00').parts).toMatchObject({ hour: 14, minute: 30 })
    expect(parseWriteDateTime('2026-09-21').dateOnly).toBe(true)
    for (const bad of ['tomorrow at 3', '2026-02-31', '2026-13-01', '', undefined]) {
      expect(parseWriteDateTime(bad).error, bad).toBeTruthy()
    }
  })
})
