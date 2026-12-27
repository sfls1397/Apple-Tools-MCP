import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'

const home = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR || '/tmp'}/atm-sent-copy-${process.pid}`
  process.env.HOME = dir
  return dir
})

vi.mock('../../lib/shell.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    safeSpawnDetached: () => 1,
    safeOsascript: (script) => (String(script).includes('return "SENT"') ? 'SENT' : 'OK')
  }
})

const { executeWriteToolLocally } = await import('../../lib/writeTools.js')
const { sentVerifyClock, resetSentVerifyClock, buildMailBodyPasteHandler, buildComposeScript } = await import('../../lib/mailWrite.js')

const ACCOUNT = '4C4A53E8-CD12-47E0-AFBE-F058004EB1D5'
const versionDir = path.join(home, 'Library', 'Mail', 'V10')
const index = path.join(versionDir, 'MailData', 'Envelope Index')
const messages = path.join(versionDir, ACCOUNT, 'Sent Messages.mbox', 'STORE', 'Data', 'Messages')
const to = ['a@example.com']
let lastId = 0

function sql(statement) {
  const result = spawnSync('sqlite3', [index, statement], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
}

function sentCopy(subject, body, { prefix = '', inReplyTo, file = '.emlx' } = {}) {
  const id = ++lastId
  sql(`INSERT INTO subjects(rowid, subject) VALUES(${id}, '${subject}');
    INSERT INTO messages(rowid, subject_prefix, subject, sender, mailbox, date_received) VALUES(${id}, '${prefix}', ${id}, 1, 1, ${Math.floor(Date.now() / 1000)});
    INSERT INTO recipients(message, address) VALUES(${id}, 1);`)
  if (!file) return
  const header = inReplyTo ? `In-Reply-To: <${inReplyTo}>\n` : ''
  const message = Buffer.from(`${header}Content-Type: text/plain\nContent-Transfer-Encoding: 7bit\n\n${body}\n`)
  fs.writeFileSync(path.join(messages, `${id}${file}`), Buffer.concat([Buffer.from(`${message.length}\n`), message]))
}

const send = (tool, args) => executeWriteToolLocally(tool, args)

beforeAll(() => {
  fs.mkdirSync(path.dirname(index), { recursive: true })
  fs.mkdirSync(messages, { recursive: true })
  sql(`CREATE TABLE messages(subject_prefix TEXT, subject INTEGER, sender INTEGER, mailbox INTEGER, date_received INTEGER, deleted INTEGER DEFAULT 0, global_message_id INTEGER);
    CREATE TABLE subjects(subject TEXT);
    CREATE TABLE mailboxes(url TEXT);
    CREATE TABLE addresses(address TEXT, comment TEXT);
    CREATE TABLE message_global_data(message_id_header TEXT);
    CREATE TABLE recipients(message INTEGER, address INTEGER);
    INSERT INTO mailboxes(rowid, url) VALUES(1, 'imap://${ACCOUNT}/Sent%20Messages');
    INSERT INTO addresses(rowid, address) VALUES(1, 'a@example.com');`)
  sentVerifyClock.sleep = () => {}
})

afterAll(() => {
  resetSentVerifyClock()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('the Sent copy of a mail that was sent', () => {
  it('is never a success when it has no text, and the same send is not repeated', () => {
    sentCopy('Blank', '')
    const args = { to, subject: 'Blank', body: '<p>Hello there</p>', body_format: 'rich' }
    const first = send('mail_send', args)
    expect(first).toMatchObject({ ok: false, delivered: false, unconfirmed: true })
    expect(first.message).toContain('blank email')
    expect(first.message).not.toContain('Hello there')
    expect(send('mail_send', args).mail_send.code).toBe('pending_suppressed')
  })

  it('is waited for when it is slow to appear, and is still not a success when blank', () => {
    sentCopy('Late', '', { file: null })
    const late = path.join(messages, `${lastId}.emlx`)
    const message = Buffer.from('Content-Type: text/plain\nContent-Transfer-Encoding: 7bit\n\n\n')
    let waits = 0
    sentVerifyClock.sleep = () => {
      if (++waits === 4) fs.writeFileSync(late, Buffer.concat([Buffer.from(`${message.length}\n`), message]))
    }
    try {
      expect(send('mail_send', { to, subject: 'Late', body: 'Hello there' })).toMatchObject({ ok: false, delivered: false, sentCopyLost: true })
    } finally {
      sentVerifyClock.sleep = () => {}
    }
  })

  it('stays a success when it holds the text or cannot be read', () => {
    sentCopy('Good', 'Hello there')
    sentCopy('Not downloaded', '', { file: null })
    sentCopy('Headers only', '', { file: '.partial.emlx' })
    sentCopy('Empty file', '', { file: null })
    fs.writeFileSync(path.join(messages, `${lastId}.emlx`), '')
    for (const subject of ['Good', 'Not downloaded', 'Headers only', 'Empty file', 'No copy at all']) {
      expect(send('mail_send', { to, subject, body: 'Hello there' }), subject).toMatchObject({ ok: true, delivered: true })
    }
  })

  it('is never a success for a reply or forward that lost the note above the quote', () => {
    const quote = 'On Friday someone wrote:\n> the original'
    sentCopy('Plan', quote, { prefix: 'Re: ', inReplyTo: 'lost@example.com' })
    expect(send('mail_reply', { message_id: 'lost@example.com', body: 'My note' })).toMatchObject({ ok: false, delivered: false })
    sentCopy('Plan', `My note\n\n${quote}`, { prefix: 'Re: ', inReplyTo: 'kept@example.com' })
    expect(send('mail_reply', { message_id: 'kept@example.com', body: 'My note' })).toMatchObject({ ok: true, delivered: true })
    sentCopy('Trip', 'Begin forwarded message:\n> the original', { prefix: 'Fwd: ' })
    expect(send('mail_forward', { message_id: 'lost@example.com', to, body: 'My note' })).toMatchObject({ ok: false, delivered: false })
  })

  it('keeps the pasted body on the clipboard until Mail has sent', () => {
    const fill = buildMailBodyPasteHandler().split('on atmFillMailBody')[1]
    expect(fill.split('set the clipboard to')).toHaveLength(2)
    const script = buildComposeScript({ to, cc: [], bcc: [], subject: 'S', body: 'B', send: true })
    expect(script.indexOf('my atmRestoreClipboard()', script.indexOf('      send newMessage'))).toBeGreaterThan(-1)
  })
})
