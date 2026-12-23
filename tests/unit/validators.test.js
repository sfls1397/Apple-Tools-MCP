import { describe, it, expect } from 'vitest'
import {
  validateEmailPath,
  validateLimit,
  validateDaysBack,
  validateWeekOffset,
  escapeAppleScript,
  validateMailboxName,
  escapeSQL,
  validateLanceDBId,
  validateSearchQuery,
  stripHtmlTags,
  toUnixMillis,
  unfoldRfc822Headers,
  stripSubjectPrefixes,
  safeMatch
} from '../../lib/validators.js'

const MAIL_DIR = '/Users/test/Library/Mail'

describe('validators', () => {
  it('opens only .emlx files inside the Mail folder', () => {
    for (const file of [`${MAIL_DIR}/V10/message.emlx`, `${MAIL_DIR}/V10/MESSAGE.EMLX`]) {
      expect(validateEmailPath(file, MAIL_DIR)).toBe(file)
    }
    for (const file of [
      `${MAIL_DIR}/../../../etc/passwd.emlx`,
      `${MAIL_DIR}-other/message.emlx`,
      '/etc/message.emlx',
      `${MAIL_DIR}/V10/message.txt`,
      '',
      null,
      123
    ]) {
      expect(() => validateEmailPath(file, MAIL_DIR), String(file)).toThrow()
    }
  })

  it('defaults and caps numeric tool arguments', () => {
    const rows = [
      [validateLimit('100'), 100],
      [validateLimit('abc'), 30],
      [validateLimit(0), 30],
      [validateLimit(5000), 1000],
      [validateLimit(200, 30, 100), 100],
      [validateLimit(null, 50), 50],
      [validateDaysBack('30'), 30],
      [validateDaysBack(-5), 0],
      [validateDaysBack(5000), 3650],
      [validateWeekOffset(4), 4],
      [validateWeekOffset(-1), 0],
      [validateWeekOffset(100), 52]
    ]
    expect(rows.map(([got]) => got)).toEqual(rows.map(([, want]) => want))
  })

  it('escapes quotes, backslashes and line breaks so text stays inside an AppleScript string', () => {
    expect(escapeAppleScript('say "a\\b"\r\nend tell')).toBe('say \\"a\\\\b\\"\\r\\nend tell')
    expect(escapeAppleScript(null)).toBe('')
  })

  it('keeps quotes and operators out of SQL, LanceDB ids and mailbox names', () => {
    expect(escapeSQL("1' OR '1'='1 a\\b")).toBe("1'' OR ''1''=''1 a\\\\b")
    expect(escapeSQL(null)).toBe('')
    expect([escapeAppleScript(7), escapeSQL(7), validateMailboxName(7)]).toEqual(['', '', null])
    expect(validateLanceDBId('email-123:456, 7.eml')).toBe('email-123:456, 7.eml')
    for (const id of ['id"x', "id'x", 'id;x', 'A'.repeat(501), '', null]) {
      expect(validateLanceDBId(id), id).toBeNull()
    }
    expect(validateMailboxName('Sent Messages_2024.old-1')).toBe('Sent Messages_2024.old-1')
    for (const name of ['INBOX"', "INBOX'", 'INBOX; rm', 'INBOX\\', 'INBOX\nx', 'A'.repeat(101), '', null]) {
      expect(validateMailboxName(name), name).toBeNull()
    }
  })

  it('trims and truncates a search query and refuses an empty one', () => {
    expect(validateSearchQuery('  会议 meeting  ')).toBe('会议 meeting')
    expect(validateSearchQuery('A'.repeat(1500))).toHaveLength(1000)
    for (const query of [null, '', '   ', 123]) {
      expect(() => validateSearchQuery(query), String(query)).toThrow()
    }
  })

  it('strips HTML to single-spaced text', () => {
    const rows = [
      ['<div><p>Hello</p></div>   <p>World</p>', 'Hello World'],
      ['<a href="test">Link</a><br/>&amp;', 'Link &amp;'],
      ['<p>Hello<br', 'Hello'],
      [null, '']
    ]
    for (const [html, text] of rows) {
      expect(stripHtmlTags(html), String(html)).toBe(text)
    }
  })

  it('reads Unix seconds and milliseconds as milliseconds', () => {
    expect(['1705276800', 1705276800, 1705276800000, 0, -5, null, 'x'].map((value) => toUnixMillis(value)))
      .toEqual([1705276800000, 1705276800000, 1705276800000, 0, 0, 0, 0])
  })

  it('unfolds folded headers and leaves the body as written', () => {
    expect(unfoldRfc822Headers('From: Jane Doe\n <jane@example.com>\nSubject: Hi\n\nLine1\n continued'))
      .toBe('From: Jane Doe <jane@example.com>\nSubject: Hi\n\nLine1\n continued')
    expect(unfoldRfc822Headers(null)).toBe('')
    expect(safeMatch(unfoldRfc822Headers('Message-ID:\n <a@b.com>\n'), /^Message-ID:\s*(.+)$/im)[1]).toBe('<a@b.com>')
  })

  it('strips every Re and Fwd prefix from a subject', () => {
    expect(stripSubjectPrefixes('RE: Fw: fwd : Meeting')).toBe('Meeting')
    expect(stripSubjectPrefixes('Quarterly report')).toBe('Quarterly report')
  })
})
