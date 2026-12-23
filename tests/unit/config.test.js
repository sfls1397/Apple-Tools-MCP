import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  loadConfigFile,
  resolveIndexInterval,
  loadResolvedIndexInterval,
  resolveHttpServerConfig,
  getAppleToolsDir,
  getConfigPath
} from '../../lib/config.js'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

describe('config', () => {
  it('keeps config.json under ~/.apple-tools-mcp', () => {
    const env = { HOME: '/Users/example' }
    expect(getAppleToolsDir({ env })).toBe('/Users/example/.apple-tools-mcp')
    expect(getConfigPath({ env })).toBe('/Users/example/.apple-tools-mcp/config.json')
  })

  it('resolves the index interval: env over file over 5 minutes, clamped to 15s-6h', () => {
    const rows = [
      [{}, {}, 5 * MINUTE, 'default'],
      [{}, { indexInterval: '1m' }, MINUTE, 'config'],
      [{}, { indexIntervalMs: 120000 }, 2 * MINUTE, 'config'],
      [{ INDEX_INTERVAL_MS: '30s' }, { indexInterval: '1m' }, 30 * SECOND, 'env'],
      [{ INDEX_INTERVAL_MS: '' }, { indexInterval: '1m' }, MINUTE, 'config'],
      [{}, { indexInterval: 60000 }, MINUTE, 'config'],
      [{}, { indexInterval: '60000' }, MINUTE, 'config'],
      [{}, { indexInterval: '  1M  ' }, MINUTE, 'config'],
      [{}, { indexInterval: '20000ms' }, 20 * SECOND, 'config'],
      [{}, { indexInterval: '1h' }, HOUR, 'config'],
      [{ INDEX_INTERVAL_MS: '5s' }, {}, 15 * SECOND, 'env', /clamped to 15s/],
      [{}, { indexInterval: '10h' }, 6 * HOUR, 'config', /clamped to 6h/],
      [{ INDEX_INTERVAL_MS: 'nope' }, { indexInterval: '1m' }, 5 * MINUTE, 'default', /Invalid index interval/],
      ...['', '1.5m', '1 m', NaN, Infinity, null, {}].map((bad) =>
        [{}, { indexInterval: bad }, 5 * MINUTE, 'default', /Invalid index interval/])
    ]
    for (const [env, fileData, ms, source, warning] of rows) {
      const warns = []
      const result = resolveIndexInterval({ env, fileData, warn: (m) => warns.push(m) })
      const row = JSON.stringify({ env, fileData })
      expect({ ms: result.ms, source: result.source }, row).toEqual({ ms, source })
      if (warning) expect(warns[0], row).toMatch(warning)
      else expect(warns, row).toEqual([])
    }
  })

  it('reads a real config.json and falls back to defaults when it is missing or bad', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-config-'))
    const configPath = path.join(dir, 'config.json')
    const load = () => {
      const warns = []
      const result = loadResolvedIndexInterval({ env: {}, configPath, warn: (m) => warns.push(m) })
      return { ms: result.ms, warns: warns.join('\n') }
    }
    try {
      expect(load()).toEqual({ ms: 5 * MINUTE, warns: '' })

      fs.writeFileSync(configPath, '{ not json')
      expect(load().ms).toBe(5 * MINUTE)
      expect(load().warns).toMatch(/Invalid config\.json/)

      fs.writeFileSync(configPath, '[]')
      expect(load().warns).toMatch(/expected a JSON object/)

      fs.writeFileSync(configPath, JSON.stringify({ indexInterval: '1m', extra: true, configPath: '/etc/passwd' }))
      const good = load()
      expect(good.ms).toBe(MINUTE)
      expect(good.warns).toContain('extra')
      expect(good.warns).toContain('configPath')
      expect(loadConfigFile({ configPath, warn: () => {} }).path).toBe(configPath)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('serves HTTP on loopback unless env or config says otherwise', () => {
    const file = { httpHost: '192.168.1.2', httpPort: 9000 }
    const rows = [
      [{}, {}, '127.0.0.1', 8421],
      [{}, file, '192.168.1.2', 9000],
      [{ APPLE_TOOLS_HTTP_HOST: '10.0.0.5', APPLE_TOOLS_HTTP_PORT: '9999' }, file, '10.0.0.5', 9999],
      [{}, { httpPort: 'not-a-port' }, '127.0.0.1', 8421],
      [{}, { httpPort: 70000 }, '127.0.0.1', 8421]
    ]
    for (const [env, fileData, host, port] of rows) {
      expect(resolveHttpServerConfig({ env, fileData, warn: () => {} }), JSON.stringify({ env, fileData })).toEqual({ host, port })
    }
  })
})
