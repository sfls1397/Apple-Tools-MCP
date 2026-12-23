import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')
const args = (xml) => {
  const block = xml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)
  return [...(block?.[1] ?? '').matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1])
}

describe('LaunchAgent examples start through node, never a package file', () => {
  const plists = fs.readdirSync(path.join(root, 'examples')).filter((f) => f.endsWith('.plist'))

  it('has an indexer LaunchAgent example', () => {
    expect(plists).toContain('com.apple-tools-indexer.plist')
  })

  it('starts the indexer with node and the package bin as an argument', () => {
    const a = args(read('examples/com.apple-tools-indexer.plist'))
    expect(a[0]).toMatch(/(^|\/)node$/)
    expect(a[1]).toMatch(/bin\/apple-tools-indexer\.js$/)
  })

  it('never uses a package file as the first program', () => {
    for (const f of plists) {
      const first = args(read(`examples/${f}`))[0]
      expect(first, f).toMatch(/(^\/usr\/bin\/env$|(^|\/)node$)/)
    }
  })

  it('runs the HTTP server at standard priority and leaves the indexer in the background', () => {
    const priority = (file) => read(`examples/${file}`).match(/<key>ProcessType<\/key>\s*<string>([^<]*)<\/string>/)?.[1]
    expect(priority('com.apple-tools-http.plist')).toBe('Standard')
    expect(priority('com.apple-tools-indexer.plist')).toBe('Background')
  })

  it('README plist example starts through node as well', () => {
    const xml = read('README.md').match(/<plist version="1.0">[\s\S]*?<\/plist>/)[0]
    expect(args(xml)[0]).toMatch(/node$/)
  })
})
