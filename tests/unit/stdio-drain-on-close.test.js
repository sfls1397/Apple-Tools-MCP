
import { describe, it, expect } from 'vitest'
import { spawn } from 'child_process'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  trackInFlightRequests,
  drainInFlightThenExit
} from '../../lib/indexerRuntime.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const fixture = path.join(root, 'tests/fixtures/stdio-drain-server.js')

const BATCH = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'slow_echo', arguments: {} } }
].map((m) => JSON.stringify(m)).join('\n') + '\n'

function runClosedPipe(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fixture], { cwd: root, env: { ...process.env, ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (b) => { stdout += b })
    child.stderr.on('data', (b) => { stderr += b })
    child.on('error', reject)
    child.on('close', (code) => {
      const replies = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l))
      resolve({ code, replies, stderr })
    })
    child.stdin.end(BATCH)
  })
}

function fakeTransport() {
  const sent = []
  const received = []
  return {
    sent,
    received,
    onmessage: (message) => { received.push(message) },
    send: async (message) => { sent.push(message) }
  }
}

describe('trackInFlightRequests', () => {
  it('stops waiting on a request that was cancelled or whose reply could not be sent', async () => {
    const transport = fakeTransport()
    transport.send = async () => { throw new Error('EPIPE') }
    const inFlight = trackInFlightRequests(transport)
    transport.onmessage({ jsonrpc: '2.0', id: 'a', method: 'tools/call', params: {} })
    transport.onmessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} })
    transport.onmessage({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'a' } })
    await expect(transport.send({ jsonrpc: '2.0', id: 3, result: {} })).rejects.toThrow('EPIPE')
    expect(inFlight.size).toBe(0)
  })
})

describe('drainInFlightThenExit', () => {
  it('gives up after timeoutMs so a hung tool cannot keep the process alive', async () => {
    let exited = false
    const logs = []
    const result = await drainInFlightThenExit({
      inFlight: { size: 1, whenIdle: () => new Promise(() => {}) },
      timeoutMs: 10,
      exit: () => { exited = true },
      log: (msg) => logs.push(msg)
    })
    expect(result).toEqual({ drained: false, pending: 1 })
    expect(exited).toBe(true)
    expect(logs[1]).toBe('Gave up on 1 in-flight request(s) after 10ms.')
    expect(await drainInFlightThenExit({ timeoutMs: 10, exit: () => {} })).toEqual({ drained: true, pending: 0 })
  })
})

describe('closed-pipe stdio host (batched NDJSON then EOF)', () => {
  it('answers tools/call before exiting, including a large reply', async () => {
    const { code, replies, stderr } = await runClosedPipe({ DELAY_MS: '300', REPLY_BYTES: String(512 * 1024) })
    expect(code).toBe(0)
    expect(replies.map((r) => r.id)).toEqual([1, 2])
    expect(replies[1].result.content[0].text).toHaveLength(512 * 1024)
    expect(stderr).toContain('Waiting for 1 in-flight request(s) before exit...')
  })
})
