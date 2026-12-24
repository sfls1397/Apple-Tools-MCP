
import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { spawn } from 'child_process'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { cycleEndFlags } from '../../lib/indexGate.js'
import {
  shouldConnectMcpStdio,
  bindStdinCloseExit,
  beginIndexCycle,
  applyIndexerCycleEnd,
  mcpIndexingStartup,
  waitForIndexerLock,
  beginOwnedIndexing
} from '../../lib/indexerRuntime.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

describe('MCP stdio vs indexer daemon runtime', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('only the stdio server speaks MCP and exits when stdin closes', () => {
    for (const indexerMode of [false, true]) {
      const stdin = new EventEmitter()
      const onClose = vi.fn()
      bindStdinCloseExit(stdin, indexerMode, onClose)
      stdin.emit('close')
      expect(onClose).toHaveBeenCalledTimes(indexerMode ? 0 : 1)
      expect(shouldConnectMcpStdio(indexerMode)).toBe(!indexerMode)
    }
  })

  it('ends a cycle searchable: the daemon keeps indexer.lock, an MCP server releases it', () => {
    for (const success of [true, false]) {
      for (const indexerMode of [true, false]) {
        const releaseLock = vi.fn()
        const end = applyIndexerCycleEnd({ success, indexerMode, cycleEndFlags, releaseLock })
        expect(end).toMatchObject({ indexingInProgress: false, sessionIndexComplete: true, ownsIndexLock: indexerMode })
        expect(releaseLock).toHaveBeenCalledTimes(indexerMode ? 0 : 1)
      }
    }
  })

  it('skips overlapping index cycles', () => {
    expect(beginIndexCycle(false, () => {})).toEqual({ started: true, indexingInProgress: true })
    expect(beginIndexCycle(true, () => {})).toEqual({ started: false, indexingInProgress: true })
  })

  it('indexes from an MCP server only when it gets the lock, with a heartbeat first', () => {
    expect(mcpIndexingStartup(() => true)).toEqual({ startBackground: true, ownsIndexLock: true, startHeartbeat: true, reason: 'local-fallback' })
    expect(mcpIndexingStartup(() => false)).toEqual({ startBackground: false, ownsIndexLock: false, startHeartbeat: false, reason: 'lock-held' })
    const acquire = vi.fn(() => true)
    expect(mcpIndexingStartup(acquire, { httpMode: true }).reason).toBe('http-server')
    expect(acquire).not.toHaveBeenCalled()

    const calls = []
    beginOwnedIndexing({ startHeartbeat: () => calls.push('heartbeat'), startBackground: () => calls.push('background') })
    expect(calls).toEqual(['heartbeat', 'background'])
  })

  it('retries until the daemon acquires indexer.lock', () => {
    vi.useFakeTimers()
    let attempts = 0
    const onAcquired = vi.fn()
    waitForIndexerLock(() => ++attempts >= 3, { retryMs: 1000, onAcquired, log: () => {} })
    vi.advanceTimersByTime(1000)
    expect(onAcquired).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(onAcquired).toHaveBeenCalledTimes(1)
  })
})

describe('stdio server', () => {
  let child

  afterEach(() => {
    child?.kill('SIGKILL')
  })

  it('answers a tools/call that is still running when the pipe closes', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-drain-'))
    try {
      fs.mkdirSync(path.join(home, '.apple-tools-mcp'))
      fs.writeFileSync(path.join(home, '.apple-tools-mcp', 'indexer.lock'), `${process.pid}:${Date.now()}`)
      const batch = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'audit_index', arguments: {} } }
      ].map((m) => JSON.stringify(m)).join('\n') + '\n'
      const ids = await new Promise((resolve, reject) => {
        child = spawn(process.execPath, [path.join(root, 'index.js')], { env: { PATH: process.env.PATH, HOME: home }, stdio: ['pipe', 'pipe', 'ignore'] })
        let stdout = ''
        child.stdout.on('data', (b) => { stdout += b })
        child.on('error', reject)
        child.on('close', () => resolve(stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l).id)))
        child.stdin.end(batch)
      })
      expect(ids).toEqual([1, 2])
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 60000)
})

describe('HTTP server', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-http-'))
  let server, client

  afterEach(async () => {
    await client?.close()
    server?.kill('SIGKILL')
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('refuses rebuild_index and never takes indexer.lock', async () => {
    const port = await new Promise((resolve) => {
      const probe = net.createServer()
      probe.listen(0, '127.0.0.1', () => {
        const free = probe.address().port
        probe.close(() => resolve(free))
      })
    })
    const token = 'f'.repeat(64)
    const lockPath = path.join(home, '.apple-tools-mcp', 'indexer.lock')
    fs.mkdirSync(path.dirname(lockPath), { recursive: true })
    fs.writeFileSync(lockPath, '999999999:0')
    let log = ''
    server = spawn(process.execPath, [path.join(root, 'index.js'), '--transport=http'], {
      env: { PATH: process.env.PATH, HOME: home, APPLE_TOOLS_HTTP_TOKEN: token, APPLE_TOOLS_HTTP_PORT: String(port) },
      stdio: ['ignore', 'ignore', 'pipe']
    })
    await new Promise((resolve, reject) => {
      server.stderr.on('data', (chunk) => {
        log += chunk
        if (log.includes('listening on') && /never takes indexer\.lock|Background indexing started/.test(log)) resolve()
      })
      server.on('exit', () => reject(new Error(`HTTP server exited: ${log}`)))
    })

    client = new Client({ name: 'http-test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    }))
    const reply = await client.callTool({ name: 'rebuild_index', arguments: {} })
    expect(reply.content[0].text).toContain('does not run over the HTTP server')
    expect(fs.readFileSync(lockPath, 'utf8')).toBe('999999999:0')
  }, 60000)
})
