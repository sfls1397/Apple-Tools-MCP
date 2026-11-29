import { describe, it, expect } from 'vitest'
import { formatMailRead, pageBounds, MAIL_READ_PAGE_CHARS } from '../../lib/mailRead.js'

function emlx(rfc822) {
  const body = Buffer.from(rfc822, 'utf8')
  return Buffer.concat([Buffer.from(`${body.length}\n`), body, Buffer.from('<?xml version="1.0"?><plist><dict/></plist>\n')])
}

const ENDING = 'THE-KNOWN-ENDING-OF-THE-LONG-SYNTHETIC-MESSAGE'

function longMultipart() {
  const paragraphs = Array.from({ length: 330 }, (_, i) => `Paragraph ${i + 1} is plain synthetic text with no real content.`)
  const text = `${paragraphs.join('\n\n')}\n\n${ENDING}`
  const encoded = Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n')
  const raw = [
    'From: Pat Sender <pat@example.org>',
    'To: owner@example.com',
    'Subject: Long synthetic letter',
    'Date: Mon, 9 Nov 2026 10:00:00 -0600',
    'Content-Type: multipart/alternative; boundary="b9"',
    '',
    '--b9',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    encoded,
    '--b9',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('<p>html twin</p>').toString('base64'),
    '--b9--',
    ''
  ].join('\r\n')
  return { text, buf: emlx(raw) }
}

function bodyOf(reply) {
  return reply.slice(reply.indexOf('\n\n') + 2)
}

describe('mail_read pages through the decoded text', () => {
  it('a long base64 multipart message is incomplete on page one and says where to continue', () => {
    const { text, buf } = longMultipart()
    expect(text.length).toBeGreaterThan(MAIL_READ_PAGE_CHARS)
    const first = formatMailRead(buf)
    expect(first).toContain('Subject: Long synthetic letter')
    expect(first).toContain(`INCOMPLETE: characters 0-${MAIL_READ_PAGE_CHARS} of ${text.length}`)
    expect(first).toContain(`offset=${MAIL_READ_PAGE_CHARS}`)
    expect(first).not.toContain(ENDING)
    expect(first).not.toMatch(/^[A-Za-z0-9+/=]{60,}$/m)
  })

  it('following the offsets reassembles the whole message, ending included', () => {
    const { text, buf } = longMultipart()
    let offset = 0
    let rebuilt = ''
    let last = ''
    for (let guard = 0; guard < 20; guard++) {
      last = formatMailRead(buf, { offset })
      const { start, end } = pageBounds(text.length, offset, undefined)
      rebuilt += bodyOf(last)
      if (!last.includes('INCOMPLETE')) break
      offset = end
      expect(start).toBeLessThan(end)
    }
    expect(rebuilt).toBe(text)
    expect(rebuilt.endsWith(ENDING)).toBe(true)
    expect(last).toContain('This is the end of the message')
    expect(last).not.toContain('INCOMPLETE')
  })

  it('one large page returns the whole message and says it is complete', () => {
    const { text, buf } = longMultipart()
    const reply = formatMailRead(buf, { maxChars: 100000 })
    expect(reply).toContain(`Complete message: ${text.length} characters.`)
    expect(bodyOf(reply)).toBe(text)
  })

  it('a short plain message is unchanged and complete', () => {
    const buf = emlx('From: A <a@example.org>\r\nTo: b@example.org\r\nSubject: Hi\r\nDate: Mon, 9 Nov 2026 10:00:00 -0600\r\nContent-Type: text/plain\r\n\r\nSee you at noon.\r\n')
    const reply = formatMailRead(buf)
    expect(reply).toContain('Complete message:')
    expect(bodyOf(reply).trim()).toBe('See you at noon.')
  })

  it('an html-only message is stripped and decoded, not shown as raw markup', () => {
    const buf = emlx('From: A <a@example.org>\r\nSubject: Page\r\nContent-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<div>Fish &amp; chips=\r\n for lunch</div>\r\n')
    const reply = formatMailRead(buf)
    expect(bodyOf(reply)).toContain('Fish & chips for lunch')
    expect(reply).not.toContain('<div>')
  })

  it('an offset past the end returns an empty final page, not an error', () => {
    const { text, buf } = longMultipart()
    const reply = formatMailRead(buf, { offset: text.length + 500 })
    expect(reply).toContain(`Characters ${text.length}-${text.length} of ${text.length}`)
    expect(bodyOf(reply)).toBe('')
  })
})
