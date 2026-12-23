import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const examples = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../examples')
const programArguments = (file) => {
  const xml = fs.readFileSync(path.join(examples, file), 'utf8')
  const block = xml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)
  return [...(block?.[1] ?? '').matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1])
}

describe('LaunchAgent examples', () => {
  it('start through node, never a package file', () => {
    for (const file of fs.readdirSync(examples).filter((f) => f.endsWith('.plist'))) {
      expect(programArguments(file)[0], file).toMatch(/(^\/usr\/bin\/env$|(^|\/)node$)/)
    }
    const [program, script] = programArguments('com.apple-tools-indexer.plist')
    expect(program).toMatch(/(^|\/)node$/)
    expect(script).toMatch(/bin\/apple-tools-indexer\.js$/)
  })
})
