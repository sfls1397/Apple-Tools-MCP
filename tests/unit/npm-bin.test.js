
import { describe, it, expect } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

const CLI_BINS = {
  'apple-tools-mcp': 'bin/apple-tools-mcp.js',
  'apple-tools-indexer': 'bin/apple-tools-indexer.js',
  'apple-tools-http': 'bin/apple-tools-http.js',
  'apple-tools-http-proxy': 'bin/apple-tools-http-proxy.js'
}

describe('npm 12 bin publish contract', () => {
  it('packed package.json keeps every bin and wrapper file', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apple-tools-npm-bin-'))
    try {
      const packed = spawnSync('npm', ['pack', '--pack-destination', tmp], {
        cwd: root,
        encoding: 'utf8'
      })
      expect(packed.status, packed.stderr || packed.stdout).toBe(0)
      expect(`${packed.stdout}${packed.stderr}`).not.toMatch(/script name .* was invalid and removed/)

      const tgzName = fs.readdirSync(tmp).find((name) => name.endsWith('.tgz'))
      expect(tgzName).toBeTruthy()
      execFileSync('tar', ['-xzf', path.join(tmp, tgzName), '-C', tmp], { encoding: 'utf8' })

      const packedPkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package', 'package.json'), 'utf8'))
      expect(packedPkg.bin).toEqual(CLI_BINS)
      expect(fs.existsSync(path.join(tmp, 'package', 'bin', 'apple-tools-mcp.js'))).toBe(true)
      expect(fs.existsSync(path.join(tmp, 'package', 'bin', 'apple-tools-indexer.js'))).toBe(true)
      expect(fs.existsSync(path.join(tmp, 'package', 'bin', 'apple-tools-http.js'))).toBe(true)
      expect(fs.existsSync(path.join(tmp, 'package', 'bin', 'apple-tools-http-proxy.js'))).toBe(true)
      expect(fs.existsSync(path.join(tmp, 'package', 'examples', 'config.json.example'))).toBe(true)
      expect(fs.existsSync(path.join(tmp, 'package', 'examples', 'mcp-client.md'))).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
