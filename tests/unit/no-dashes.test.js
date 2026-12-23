import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'

const osascript = vi.hoisted(() => vi.fn(() => ''))
const appData = vi.hoisted(() => ({ dir: '' }))

vi.mock('../../lib/config.js', async (importOriginal) => {
  const actual = await importOriginal()
  appData.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-nodash-'))
  return { ...actual, getAppleToolsDir: () => appData.dir }
})

vi.mock('../../lib/shell.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, safeOsascript: osascript }
})

import { rewriteDashes, findDashes } from '../../lib/noDashes.js'
import { executeWriteToolLocally } from '../../lib/writeTools.js'

function lastScript() {
  const calls = osascript.mock.calls
  return String(calls[calls.length - 1][0])
}

afterAll(() => {
  fs.rmSync(appData.dir, { recursive: true, force: true })
})

beforeEach(() => {
  osascript.mockReset()
  osascript.mockImplementation(() => '')
})

describe('rewriteDashes', () => {
  it('rewrites dashes to commas or "to", keeping lines and indentation, and is stable on a second pass', () => {
    const rows = [
      ['Thanks — talk soon', 'Thanks, talk soon'],
      ['Thanks—talk soon', 'Thanks, talk soon'],
      ['Thanks – talk soon', 'Thanks, talk soon'],
      ['Thanks - talk soon', 'Thanks, talk soon'],
      ['Thanks -- talk soon', 'Thanks, talk soon'],
      ['Pages 3–5', 'Pages 3 to 5'],
      ['One more thing —', 'One more thing'],
      ['Lunch — noon, Friday — works?', 'Lunch, noon, Friday, works?'],
      ['Quick note —.', 'Quick note.'],
      ['Hi Dad,\n\nRunning late — sorry.\n\nPeter', 'Hi Dad,\n\nRunning late, sorry.\n\nPeter'],
      ['  — indented point', '  indented point']
    ]
    for (const [text, want] of rows) {
      expect(rewriteDashes(text).text, text).toBe(want)
      expect(rewriteDashes(want), want).toEqual({ text: want, count: 0 })
    }
    expect(rewriteDashes('a — b').count).toBe(1)
    expect(rewriteDashes('<p>Hi &mdash; there &#8211; you</p>', { html: true }).text).toBe('<p>Hi, there, you</p>')
  })

  it('leaves hyphenated names, identifiers, bullets and signatures alone', () => {
    const clean = [
      'Alexa-Echo-MCP shipped v1.1.0 from sfls1397/SimpleFIN-Data-MCP.',
      'See https://example.com/a-b-c and the re-check on 2026-11-10.',
      '- first item\n- second item',
      'Thanks,\n\n-- \nPeter',
      'It was -5 outside.',
      ''
    ]
    for (const text of clean) {
      expect(rewriteDashes(text)).toEqual({ text, count: 0 })
      expect(findDashes(text)).toEqual([])
    }
  })
})

describe('send paths', () => {
  it('rewrites a mail subject before the handler sees it and says so', () => {
    const result = executeWriteToolLocally('mail_draft', {
      to: ['a@example.com'], subject: 'Plan — Friday', body: 'Works – see you then', dry_run: true
    })
    expect(result.message).toContain('subject "Plan, Friday"')
    expect(result.message).not.toMatch(/[–—]/)
    expect(result.message).toContain('Rewrote 2 dashes')
  })

  it('rewrites a text message body before it reaches Messages', () => {
    const result = executeWriteToolLocally('messages_send', { to: ['+15551234567'], text: 'Running late — there in 10 - sorry' })
    expect(result.ok).toBe(true)
    expect(lastScript()).toContain('send "Running late, there in 10, sorry" to theTarget')
    expect(result.message).toContain('Rewrote 2 dashes')
  })

  it('runs no mail write while the reconciliation fence is held', () => {
    expect(executeWriteToolLocally('mail_mark', { message_id: 'abc@example.com' }).ok).toBe(true)
    const fence = path.join(appData.dir, 'mail-send-claims', '.reconciliation-fence.json')
    fs.writeFileSync(fence, '{}')
    osascript.mockClear()
    try {
      expect(executeWriteToolLocally('mail_mark', { message_id: 'abc@example.com' }).ok).toBe(false)
      expect(osascript).not.toHaveBeenCalled()
    } finally {
      fs.rmSync(fence)
    }
  })

  it('leaves non-text tools alone', () => {
    const result = executeWriteToolLocally('calendar_add', { title: 'Lunch — Dad', start: 'x', dry_run: true })
    expect(result.message).not.toContain('Rewrote')
  })
})
