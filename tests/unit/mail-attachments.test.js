import { expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const nativeCall = vi.hoisted(() => vi.fn(() => { throw new Error('Native Mail must not run') }))
vi.mock('../../lib/shell.js', async (importOriginal) => ({
  ...await importOriginal(),
  safeOsascript: nativeCall,
  safeSpawnDetached: nativeCall
}))

import { buildComposeScript, mailCompose } from '../../lib/mailWrite.js'
import { mailAttachmentMessageMatches } from '../../lib/mailLinks.js'
import { mailFingerprint } from '../../lib/mailReconciliation.js'
import { dispatchWriteTool, executeWriteToolLocally, WRITE_TOOL_DEFINITIONS } from '../../lib/writeTools.js'

const message = { to: ['proof@example.invalid'], cc: [], bcc: [], subject: 'Attachment proof', body: 'First line\n\nLast line.', dry_run: true }
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const files = ['alpha.txt', 'bravo.txt', 'charlie.txt'].map((name, index) => {
  const bytes = Buffer.from(`Synthetic file ${index + 1}\r\n`)
  return { name, bytes, sha256: sha256(bytes) }
})

it('exposes the manifest and puts checked files before the existing compose terminal action', () => {
  for (const name of ['mail_send', 'mail_draft']) {
    const tool = WRITE_TOOL_DEFINITIONS.find((item) => item.name === name)
    expect(tool.inputSchema.properties.attachments).toMatchObject({ minItems: 3, maxItems: 3 })
  }
  const attachments = files.map((file) => ({ ...file, path: '/synthetic/' + file.name }))
  for (const send of [false, true]) {
    const script = buildComposeScript({ ...message, send, attachments })
    expect(script.match(/make new attachment/g)).toHaveLength(3)
    expect(script).toContain('count of atmActualFiles')
    expect(script).not.toContain('content of newMessage as text')
    expect(script).toContain('my atmAssertAttachmentBody')
    expect(script.lastIndexOf('MAIL_ATTACHMENT_MISMATCH')).toBeLessThan(script.lastIndexOf(send ? 'send newMessage' : 'save newMessage'))
    expect(script).toBe(buildComposeScript({ ...message, send, attachments }))
  }
  expect(buildComposeScript({ ...message, send: false })).not.toContain('make new attachment')
})

it('checks all three files in a preview and refuses bad inputs without reaching Mail', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-attachment-fixture-'))
  try {
    const attachments = files.map(({ name, bytes, sha256: hash }) => {
      const file = path.join(directory, name)
      fs.writeFileSync(file, bytes, { mode: 0o600 })
      return { path: file, name, sha256: hash }
    })
    expect(mailCompose({ ...message, attachments }, { draft: true })).toMatchObject({ planned: true })
    expect(mailCompose({ ...message, dry_run: false, attachments, cc: ['other@example.invalid'] })).toMatchObject({ planned: true })
    expect(executeWriteToolLocally('mail_send', { ...message, body: 'Different — text', attachments })).toMatchObject({ ok: false, sendStarted: false })
    for (const bad of [attachments.slice(0, 2), [...attachments, attachments[0]], [...attachments.slice(0, 2), { ...attachments[2], name: 'wrong.txt' }]]) {
      expect(mailCompose({ ...message, attachments: bad }, { draft: true })).toMatchObject({ ok: false, sendStarted: false })
    }
    fs.writeFileSync(attachments[2].path, 'changed')
    expect(mailCompose({ ...message, attachments }, { draft: true })).toMatchObject({ ok: false, sendStarted: false })
    expect(nativeCall).not.toHaveBeenCalled()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

it('binds the approved names and bytes to the send identity and refuses a legacy bridge', async () => {
  const attachments = files.map(({ name, sha256: hash }) => ({ name, sha256: hash, path: '/synthetic/' + name }))
  const fingerprint = mailFingerprint({ ...message, attachments })
  expect(fingerprint).not.toBe(mailFingerprint(message))
  expect(fingerprint).not.toBe(mailFingerprint({ ...message, attachments: [...attachments].reverse() }))
  expect(fingerprint).not.toBe(mailFingerprint({
    ...message, attachments: [{ ...attachments[0], sha256: sha256('changed') }, ...attachments.slice(1)]
  }))
  const local = vi.fn()
  const result = await dispatchWriteTool('mail_send', { ...message, attachments }, {
    probe: async () => true, runLocally: local,
    request: async ({ tool }) => {
      expect(tool).not.toBe('mail_send')
      return { delivered: true, response: { unsupported: true, message: 'Unknown write tool: ' + tool } }
    }
  })
  expect(result).toMatchObject({ ok: false, sendStarted: false })
  expect(local).not.toHaveBeenCalled()
})

it('requires the exact body and three decoded files on the matching Sent copy', () => {
  const messageId = 'synthetic@example.invalid'
  const part = ({ name, bytes }, disposition = 'attachment', type = 'application/octet-stream', contentId) => [
    '--boundary', `Content-Type: ${type}`,
    `Content-Disposition: ${disposition}; filename="${name}"`, 'Content-Transfer-Encoding: base64',
    ...(contentId ? [`Content-ID: <${contentId}>`] : []), '', bytes.toString('base64')
  ]
  const mime = (entries, body = message.body, close = true) => Buffer.from([
    `Message-ID: <${messageId}>`, 'Content-Type: multipart/mixed; boundary="boundary"',
    '', '--boundary', 'Content-Type: text/plain; charset=utf-8', '', body,
    ...entries.flat(), ...(close ? ['--boundary--', ''] : [])
  ].join('\r\n'))
  const expected = { messageId, body: message.body, attachments: files }
  const good = files.map((file) => part(file))
  const decoration = part({ name: 'decoration.png', bytes: Buffer.from('inline') }, 'inline', 'image/png', 'decoration')
  const html = ['--boundary', 'Content-Type: text/html', '', '<img src="cid:decoration">']
  expect(mailAttachmentMessageMatches(mime([...good, html, decoration]), expected)).toBe(true)
  expect(mailAttachmentMessageMatches(mime([...good, decoration]), expected)).toBe(false)
  expect(mailAttachmentMessageMatches(mime([good[0], part(files[1], 'inline'), good[2]]), expected)).toBe(true)
  expect(mailAttachmentMessageMatches(mime([...good, part({ name: 'extra.txt', bytes: Buffer.from('extra') }, 'inline')]), expected)).toBe(false)
  expect(mailAttachmentMessageMatches(mime([...good, ['--boundary', 'Content-Type: text/plain', '', '']], message.body + '\r\n\r\n'), expected)).toBe(true)
  expect(mailAttachmentMessageMatches(mime([...good.slice(0, 2), part({ ...files[2], bytes: Buffer.alloc(0) }, 'inline')]), { ...expected, partial: true })).toBe(false)
  expect(mailAttachmentMessageMatches(mime(good.slice(1)), expected)).toBe(false)
  expect(mailAttachmentMessageMatches(mime([...good].reverse()), expected)).toBe(false)
  expect(mailAttachmentMessageMatches(mime([...good, part({ name: 'extra.txt', bytes: Buffer.from('extra') })]), expected)).toBe(false)
  expect(mailAttachmentMessageMatches(mime([part({ ...files[0], bytes: Buffer.from('changed') }), ...good.slice(1)]), expected)).toBe(false)
  expect(mailAttachmentMessageMatches(mime(good, 'Different body'), expected)).toBe(false)
  expect(mailAttachmentMessageMatches(mime(good, message.body, false), expected)).toBe(false)
  expect(mailAttachmentMessageMatches(mime(good), { ...expected, messageId: 'different@example.invalid' })).toBe(false)
})

it('requires cached attachment bytes from the matching partial Sent message and MIME section', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-partial-fixture-'))
  try {
    const partialFile = path.join(directory, 'Messages', '42.partial.emlx')
    const cache = (id, section, name) => path.join(directory, 'Attachments', id, section, name)
    const write = (file, bytes) => {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, bytes)
    }
    const messageId = 'partial@example.invalid'
    const messageBytes = Buffer.from([
      `Message-ID: <${messageId}>`, 'Content-Type: multipart/mixed; boundary="boundary"',
      '', '--boundary', 'Content-Type: text/plain', '', message.body,
      ...files.flatMap(({ name }) => [
        '--boundary', `Content-Disposition: inline; filename="${name}"`,
        'X-Apple-Content-Length: 80', 'Content-Transfer-Encoding: base64', '', ''
      ]),
      '--boundary--', ''
    ].join('\r\n'))
    write(partialFile, messageBytes)
    const expected = { messageId, body: message.body, attachments: files, partial: true, partialFile }
    const [first, second, last] = files
    write(cache('42', '2', first.name), first.bytes)
    write(cache('42', '3', second.name), second.bytes)
    write(cache('43', '4', last.name), last.bytes)
    write(cache('42', '5', last.name), last.bytes)
    expect(mailAttachmentMessageMatches(messageBytes, expected)).toBe(false)
    write(cache('42', '4', last.name), Buffer.from('changed'))
    expect(mailAttachmentMessageMatches(messageBytes, expected)).toBe(false)
    write(cache('42', '4', last.name), last.bytes)
    expect(mailAttachmentMessageMatches(messageBytes, expected)).toBe(true)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
