
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  emlxMessageBytes,
  htmlLinks,
  textLinks,
  messageLinks,
  locateEmlx,
  mailLinks
} from '../../lib/mailLinks.js'

const ACCT = '4C4A53E8-CD12-47E0-AFBE-F058004EB1D5'
const SIGN_IN = 'https://links.example.com/tr/cl/AbCdEf0123456789-_xyz?u=1&v=2'

function emlx(rfc822) {
  const body = Buffer.from(rfc822, 'utf8')
  return Buffer.concat([Buffer.from(`${body.length}\n`), body, Buffer.from('<?xml version="1.0"?><plist><dict/></plist>\n')])
}

const QP_MESSAGE = [
  'From: Example <noreply@example.com>',
  'Subject: Your Sign-in Link',
  'MIME-Version: 1.0',
  'Content-Type: multipart/alternative; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'Open the email in a browser that shows links.',
  '--b1',
  'Content-Type: text/html; charset="utf-8"',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<p>Hi</p><a href=3D"https://links.example.com/tr/cl/AbCdEf0123456789-_xyz?u=3D=',
  '1&amp;v=3D2" style=3D"color:#fff"><span>Sign In to Example</span></a>',
  '<a href=3D"mailto:help@example.com">Help</a> <a href=3D"https://example.com/=',
  'privacy">Privacy &amp; Terms</a>',
  '--b1--',
  ''
].join('\r\n')

describe('emlx and MIME decoding', () => {
  it('decodes a base64 HTML part inside nested multiparts', () => {
    const html = Buffer.from(`<a href="${SIGN_IN.replace('&', '&amp;')}">Sign In</a>`).toString('base64')
    const msg = [
      'Content-Type: multipart/mixed; boundary=outer',
      '',
      '--outer',
      'Content-Type: multipart/alternative; boundary=inner',
      '',
      '--inner',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      html.slice(0, 40),
      html.slice(40),
      '--inner--',
      '--outer',
      'Content-Type: image/png',
      'Content-Transfer-Encoding: base64',
      '',
      'iVBORw0KGgo=',
      '--outer--',
      ''
    ].join('\n')
    expect(messageLinks(Buffer.from(msg))).toEqual([{ text: 'Sign In', url: SIGN_IN }])
  })
})

describe('link extraction', () => {
  it('rebuilds a quoted-printable href and keeps visible text', () => {
    const links = messageLinks(emlxMessageBytes(emlx(QP_MESSAGE)))
    expect(links).toEqual([
      { text: 'Sign In to Example', url: SIGN_IN },
      { text: 'Privacy & Terms', url: 'https://example.com/privacy' }
    ])
  })

  it('reads quoted and unquoted hrefs and skips non-http anchors', () => {
    const html = '<a name="top">x</a><a href="javascript:alert(1)">y</a><abbr>z</abbr><a title="a>b" href=https://a.example/x>one</a><a href=\'https://b.example/\'>two'
    expect(htmlLinks(html)).toEqual([
      { text: 'one', url: 'https://a.example/x' },
      { text: 'two', url: 'https://b.example/' }
    ])
  })

  it('finds bare URLs in plain text and trims trailing punctuation', () => {
    expect(textLinks('Go to https://a.example/path?x=1. Or (https://b.example/).')).toEqual([
      { text: '', url: 'https://a.example/path?x=1' },
      { text: '', url: 'https://b.example/' }
    ])
  })
})

describe('locating the message file', () => {
  it('finds .emlx or .partial.emlx under nested mailboxes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-links-'))
    try {
      const indexPath = path.join(root, 'V10', 'MailData', 'Envelope Index')
      fs.mkdirSync(path.dirname(indexPath), { recursive: true })
      fs.writeFileSync(indexPath, '')
      const inbox = path.join(root, 'V10', ACCT, 'INBOX.mbox', 'STORE-1', 'Data', '3', '7', 'Messages')
      fs.mkdirSync(inbox, { recursive: true })
      fs.writeFileSync(path.join(inbox, '73691.partial.emlx'), 'x')
      const nested = path.join(root, 'V10', ACCT, 'Work.mbox', 'Projects 2026.mbox', 'STORE-2', 'Data', 'Messages')
      fs.mkdirSync(nested, { recursive: true })
      fs.writeFileSync(path.join(nested, '42.emlx'), 'x')

      const local = path.join(root, 'V10', 'Mailboxes', 'Receipts.mbox', 'STORE-3', 'Data', 'Messages')
      fs.mkdirSync(local, { recursive: true })
      fs.writeFileSync(path.join(local, '7.emlx'), 'x')

      expect(locateEmlx(73691, `imap://${ACCT}/INBOX`, { indexPath })).toEqual({ file: path.join(inbox, '73691.partial.emlx'), mailboxFound: true })
      expect(locateEmlx(42, `imap://${ACCT}/Work/Projects%202026`, { indexPath })).toEqual({ file: path.join(nested, '42.emlx'), mailboxFound: true })
      expect(locateEmlx(7, 'local:///Receipts', { indexPath })).toEqual({ file: path.join(local, '7.emlx'), mailboxFound: true })
      expect(locateEmlx(73690, `imap://${ACCT}/INBOX`, { indexPath })).toEqual({ file: null, mailboxFound: true })
      expect(locateEmlx(42, 'imap://not-an-account/Nowhere', { indexPath })).toEqual({ file: null, mailboxFound: false })
      expect(locateEmlx(42, `imap://${ACCT}/..%2F..%2Fetc`, { indexPath })).toEqual({ file: null, mailboxFound: false })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('mail_links tool', () => {
  const query = (rows) => () => rows

  it('returns the decoded links for an id', () => {
    const out = JSON.parse(
      mailLinks({ id: 73691 }, {
        indexPath: '/x/V10/MailData/Envelope Index',
        query: query([{ id: 73691, mailbox_url: `imap://${ACCT}/INBOX` }]),
        locate: () => ({ file: '/x/73691.partial.emlx', mailboxFound: true }),
        readFile: () => emlx(QP_MESSAGE)
      })
    )
    expect(out).toMatchObject({ id: 73691, found: true, downloaded: true, count: 2 })
    expect(out.links[0]).toEqual({ text: 'Sign In to Example', url: SIGN_IN })
    expect(out.complete_html).toBeUndefined()
  })

  it('returns text and links from the same complete HTML body only when requested', () => {
    const message = emlx('Content-Type: text/html; charset=UTF-8\r\n\r\n' +
      '<html><head><title>Ignore this title</title></head><body><p>Release details</p>' +
      '<p><a href="https://example.test/#notice">Notice code</a></p></body></html>')
    const read = (file, bytes) => JSON.parse(mailLinks({ id: 42, include_html_content: true }, {
      indexPath: '/x/V10/MailData/Envelope Index',
      query: query([{ id: 42, mailbox_url: `imap://${ACCT}/INBOX` }]),
      locate: () => ({ file, mailboxFound: true }),
      readFile: () => bytes
    })).complete_html
    expect(read('/x/42.emlx', message)).toEqual({
      text: 'Release details Notice code', last_line: 'Notice code', links: [{ text: 'Notice code', url: 'https://example.test/#notice' }]
    })
    expect(read('/x/42.partial.emlx', message)).toBeNull()
    expect(read('/x/42.emlx', message.subarray(0, 20))).toBeNull()
  })

  it('never uses an attachment or an unclosed multipart body as complete HTML', () => {
    const copy = (mime) => JSON.parse(mailLinks({ id: 42, include_html_content: true }, {
      indexPath: '/x/V10/MailData/Envelope Index',
      query: query([{ id: 42, mailbox_url: `imap://${ACCT}/INBOX` }]),
      locate: () => ({ file: '/x/42.emlx', mailboxFound: true }),
      readFile: () => emlx(mime)
    })).complete_html
    const plain = 'Content-Type: text/plain\r\n\r\nDifferent notice.'
    const rich = '<p>Release details</p><p>Notice code</p>'
    const mime = (kind, headers, end = '\r\n--notice--\r\n') =>
      `Content-Type: multipart/${kind}; boundary="notice"\r\n\r\n--notice\r\n${plain}\r\n--notice\r\n` +
      `Content-Type: text/html\r\n${headers}\r\n${rich}${end}`
    expect(copy(mime('mixed', 'Content-Disposition: attachment; filename="notice.html"\r\n'))).toBeNull()
    expect(copy(mime('alternative', '', ''))).toBeNull()
    expect(copy(mime('alternative', ''))).toMatchObject({ text: 'Release details Notice code', last_line: 'Notice code' })
    const mixed = 'Content-Type: multipart/mixed; boundary="notice"\r\n\r\n--notice\r\n' +
      `Content-Type: text/html\r\n\r\n${rich}\r\n--notice\r\nContent-Type: text/html\r\n`
    expect(copy(mixed + 'Content-Disposition: inline\r\n\r\n<p>Another body block.</p>\r\n--notice--\r\n')).toBeNull()
    expect(copy(mixed + 'Content-Disposition: attachment\r\n\r\n<p>A file.</p>\r\n--notice--\r\n')).toMatchObject({ last_line: 'Notice code' })
  })

  it('distinguishes the last HTML line from inline or hidden footer text', () => {
    const read = (markup) => JSON.parse(mailLinks({ id: 42, include_html_content: true }, {
      indexPath: '/x/V10/MailData/Envelope Index',
      query: query([{ id: 42, mailbox_url: `imap://${ACCT}/INBOX` }]),
      locate: () => ({ file: '/x/42.emlx', mailboxFound: true }),
      readFile: () => emlx(`Content-Type: text/html\r\n\r\n${markup}`)
    })).complete_html
    const footer = '<a href="https://example.test/#notice">Notice code</a>'
    expect(read(`<p>Release details ${footer}</p>`)).toMatchObject({ last_line: 'Release details Notice code' })
    expect(read(`<p>Release details<br>${footer}</p>`)).toMatchObject({ last_line: 'Notice code' })
    expect(read(`<p>Update <span>now</span><strong>here</strong>.</p><p>${footer}</p>`)).toMatchObject({ text: 'Update nowhere. Notice code' })
    expect(read(`<p>Update <span>now</span>&nbsp;<strong>here</strong>.</p><p>${footer}</p>`)).toMatchObject({ text: 'Update now here. Notice code' })
    expect(read(`<p>Release details</p><div hidden>${footer}</div>`)).toBeNull()
    expect(read(`<p>Release details</p><div style="display: none">${footer}</div>`)).toBeNull()
    expect(read(`<p>Release details</p><div style="font-size:calc(0px)"><p>${footer}</p></div>`)).toBeNull()
    expect(read(`<p>Release details</p><p style="-webkit-text-fill-color:transparent">${footer}</p>`)).toBeNull()
    expect(read(`<p style="color: rgb(74, 74, 70); font-size: 14px">${footer}</p>`)).toMatchObject({ last_line: 'Notice code' })
    for (const unseen of ['rgba(0, 0, 0, 0)', 'rgb(0 0 0 / 0)', 'rgb(0, 0, 0, 0)', 'hsla(0, 0%, 0%, 0)']) {
      expect(read(`<p style="color: ${unseen}">${footer}</p>`)).toBeNull()
    }
    const tableStart = '<table><tr><td>Release details</td>'
    expect(read(`${tableStart}<td><p>${footer}</p></td></tr></table>`)).toMatchObject({ last_line: '' })
    expect(read(`${tableStart}</tr></table><p style="font-size:14px">${footer}</p>`)).toMatchObject({ last_line: 'Notice code' })
  })

  it('says whether the message is missing, not downloaded or in a folder it cannot find', () => {
    const inbox = [{ id: 5, mailbox_url: `imap://${ACCT}/INBOX` }]
    const reply = (rows, located) => JSON.parse(mailLinks({ id: 5 }, { indexPath: '/x', query: query(rows), locate: () => located }))
    expect(reply([])).toMatchObject({ found: false })
    expect(reply(inbox, { file: null, mailboxFound: true })).toMatchObject({ found: true, downloaded: false })
    const lost = reply(inbox, { file: null, mailboxFound: false })
    expect(lost).toMatchObject({ found: true, located: false })
    expect(lost.downloaded).toBeUndefined()
  })

  it('rejects a missing or non-integer id', () => {
    expect(() => mailLinks({}, { indexPath: '/x', query: query([]) })).toThrow(/mail_links: id/)
    expect(() => mailLinks({ id: '1; DROP' }, { indexPath: '/x', query: query([]) })).toThrow(/mail_links: id/)
  })
})
