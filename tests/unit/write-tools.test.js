import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  needsHostTccAdvice,
  MAIL_TCC_GUIDANCE,
  MAIL_APP_NOT_RUNNING_GUIDANCE,
  MAIL_SEND_TIMEOUT_GUIDANCE,
  MAIL_ACCESSIBILITY_GUIDANCE,
  MAIL_GUI_SCRIPTING_GUIDANCE,
  SYSTEM_EVENTS_STICKY_DENY_GUIDANCE,
  CONTACTS_TCC_GUIDANCE,
  CONTACTS_APP_NOT_RUNNING_GUIDANCE,
  CALENDAR_TCC_GUIDANCE,
  MESSAGES_TCC_GUIDANCE,
  ATTRIBUTION_GUIDANCE
} from '../../lib/appleScript.js'

const osascript = vi.hoisted(() => vi.fn(() => ''))

vi.mock('../../lib/shell.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, safeOsascript: osascript }
})

import {
  mailCompose,
  mailReply,
  mailForward,
  mailMark,
  mailArchive,
  mailTrash,
  mailTrashMany,
  buildBulkTrashScript,
  mailUnjunk,
  buildUnjunkScript,
  resolveMailMessageId,
  probeMailAutomation,
  buildMailAutomationProbeScript,
  MAIL_BULK_TRASH_BUDGET_SEC,
  probeSystemEventsAutomation,
  buildSystemEventsProbeScript,
  buildSystemEventsAutomationProbeScript,
  buildComposeScript,
  buildReplyScript,
  buildForwardScript,
  buildMailBodyPasteHandler,
  isSystemEventsProbeScript,
  wakeDisplay,
  MAIL_BODY_FOCUS_TRIES,
  MAIL_BODY_START_KEY_CODE,
  MAIL_COMPOSE_TITLE_MARKER_MAX,
  MAIL_COMPOSE_TOP_UI_MAX,
  DISPLAY_WAKE_SECONDS,
  MAIL_COMPOSE_TIMEOUT_MS,
  MAIL_FIND_TIMEOUT_MS,
  MAIL_FIND_AND_SEND_TIMEOUT_MS,
  MCP_CALL_DEADLINE_MS,
  SENT_VERIFY_MIN_POLL_MS,
  SENT_VERIFY_TIMEOUT_MS,
  SENT_VERIFY_ATTEMPTS,
  MAIL_VERIFY_MISS_GUIDANCE,
  buildFindSentByInReplyToScript,
  buildFindSentByRecipientAndSubjectScript,
  buildFindSentForwardScript,
  recoverIfInSent,
  verifyQueuedMessage,
  sentVerifyClock,
  resetSentVerifyClock
} from '../../lib/mailWrite.js'
import { messagesSend, probeMessagesAutomation, buildMessagesAutomationProbeScript } from '../../lib/messagesWrite.js'
import {
  calendarAdd,
  calendarEdit,
  calendarRemove,
  calendarRsvp,
  calendarListCalendars,
  probeCalendarAutomation,
  buildCalendarAutomationProbeScript,
  buildRecurrenceRule,
  validateAlerts,
  defaultEndParts
} from '../../lib/calendarWrite.js'
import { setEventKitSession } from '../../lib/eventKitSession.js'
import {
  contactsAdd,
  contactsEdit,
  contactsRemove,
  probeContactsAutomation,
  buildContactsAutomationProbeScript,
  buildContactsProbeCleanupScript,
  ensureContactsAppReady,
  CONTACTS_READY_BUDGET_MS
} from '../../lib/contactsWrite.js'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '../../lib/writeBridge.js'
import { safeOpenApp } from '../../lib/shell.js'
import {
  WRITE_TOOL_DEFINITIONS,
  WRITE_TOOL_NAMES,
  executeWriteToolLocally,
  dispatchWriteTool,
  mcpWriteResult
} from '../../lib/writeTools.js'
import { resolveSmokePath, mailDraftSmokeArgs, planMailSmokeTouch, parseSmokeArgs, extractContactId, extractEventId, extractEventKitId, pickSmokeCalendar, smokeEventWindow, mailProbeSeverity, messagesProbeSeverity, calendarListSeverity } from '../../scripts/smoke-writes.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ONE = { to: ['a@example.com'], subject: 'Hi', body: 'Hello' }
const HANG = 'spawnSync osascript ETIMEDOUT'

beforeEach(() => {
  osascript.mockReset()
  sentVerifyClock.sleep = () => {}
  osascript.mockImplementation((script) => {
    if (isMailSentVerifyScript(script)) return 'SENT'
    return ''
  })
  setEventKitSession(null)
})

afterEach(() => {
  resetSentVerifyClock()
})

function isMailSentVerifyScript(script) {
  const s = String(script)
  return s.includes('return "SENT"') || s.includes('return "OUTBOX"') || s.includes('return "NOT_FOUND"')
}

function lastScript() {
  return osascript.mock.calls.at(-1)[0]
}

function firstScript() {
  return osascript.mock.calls.find(([script]) => !isSystemEventsProbeScript(script))[0]
}

function firstVerifyScript() {
  return osascript.mock.calls.find(([script]) => isMailSentVerifyScript(script))[0]
}

function throwAfterSeProbe(message) {
  osascript.mockReset()
  osascript.mockImplementation((script) => {
    if (isSystemEventsProbeScript(script)) return 'OK'
    throw new Error(message)
  })
}

function hangUnlessVerify(verifyOutput, message = HANG) {
  osascript.mockReset()
  osascript.mockImplementation((script) => {
    if (isSystemEventsProbeScript(script)) return 'OK'
    if (isMailSentVerifyScript(script)) return verifyOutput
    throw new Error(message)
  })
}

function alwaysThrow(message) {
  osascript.mockReset()
  osascript.mockImplementation(() => {
    throw new Error(message)
  })
}

function mockContactsAppleScript(writeOutput = '') {
  osascript.mockImplementation((script) => {
    const s = String(script)
    if ((s.includes('to launch') || s.includes('to activate')) && !s.includes('make new person')) return ''
    if (s.includes('to get name') && !s.includes('make new person')) return 'Contacts'
    return writeOutput
  })
}

const noOpen = { openApp: () => {} }

function inOrder(script, from, ...needles) {
  let at = script.indexOf(from)
  expect(at, from).toBeGreaterThan(-1)
  for (const needle of needles) {
    at = script.indexOf(needle, at + 1)
    expect(at, needle).toBeGreaterThan(-1)
  }
}

describe('mail_send', () => {
  it('sends one recipient through a new message and calls it delivered only after the Sent check', () => {
    const result = mailCompose({ to: ['peter@example.com'], subject: 'Status', body: 'All good' })
    expect(result).toMatchObject({ ok: true, delivered: true, mailbox: 'sent' })
    const script = firstScript()
    expect(script).toContain('make new outgoing message with properties {subject:"Status", visible:true}')
    expect(script).toContain('address:"peter@example.com"')
    expect(script).toContain('atmFillMailBody("All good", "All good", "Status", newMessage, true)')
    expect(script).toContain('send newMessage')
    expect(script).toContain('set the clipboard to bodyText\n')
    expect(osascript.mock.calls.find(([s]) => s === script)[1]).toMatchObject({ timeout: MAIL_COMPOSE_TIMEOUT_MS })
    const verify = firstVerifyScript()
    expect(verify).toContain('subj is "Status"')
    expect(verify).toContain('peter@example.com')

    osascript.mockClear()
    mailCompose({ to: ['peter@example.com'], body: 'Hello' }, { draft: true })
    expect(firstScript()).toContain('atmFillMailBody("Hello", "Hello", "New Message", newMessage, true)')

    osascript.mockClear()
    const long = 'Network alerts now arrive by email, one copy of each, from the home router'
    mailCompose({ to: ['peter@example.com'], subject: long, body: 'Hello' })
    expect(firstScript()).toContain(`atmFillMailBody("Hello", "Hello", "${long.slice(0, MAIL_COMPOSE_TITLE_MARKER_MAX)}", newMessage, true)`)
  })

  it('proves focus is in the body before pasting, and deletes the draft rather than send a misfilled one', () => {
    const handler = buildMailBodyPasteHandler()
    inOrder(handler, 'on atmFocusedElement()',
      'value of attribute "AXFocusedUIElement"',
      'return first UI element whose focused is true',
      'on atmAxFocusedValue()',
      'set fe to my atmFocusedElement()',
      'on atmTopElemBits',
      'value of attribute "AXTitle" of atmEl',
      'on atmTopElemExactTitle',
      'set atmAxTitle to (value of attribute "AXTitle" of atmEl as string)',
      'on atmAxValueIsRecipientToken',
      'set atmTok to character id')
    inOrder(handler, 'on atmFillMailBody',
      'my atmStopScreenSaver()',
      'set frontmost to true',
      'if (count of (every window)) > 0 then exit repeat',
      'my atmStopScreenSaver()',
      `if atmCount > ${MAIL_COMPOSE_TOP_UI_MAX} then set atmCount to ${MAIL_COMPOSE_TOP_UI_MAX}`,
      'entire contents of atmWin',
      'if (role of atmEl as string) is "AXWebArea" then',
      `repeat ${MAIL_BODY_FOCUS_TRIES} times`,
      'set atmBodyPos to position of atmBody',
      'set focused of atmBody to true',
      'atmFh is atmBh then exit repeat',
      'if atmFocRole is not "AXWebArea" then error "BODY_FOCUS_UNPROVEN"',
      'keystroke "a" using command down',
      'keystroke "v" using command down')
    expect(handler).toContain('if running of screen saver preferences then stop current screen saver')
    expect(handler).toContain('atmWin is missing value and atmSeWindowCount is 0 then error "DISPLAY_ASLEEP_GUI_UNAVAILABLE"')
    expect(handler).toContain('if atmTitle is atmMarker then return true')
    expect(handler).toContain(`if (length of atmMarker) >= ${MAIL_COMPOSE_TITLE_MARKER_MAX} and atmTitle starts with atmMarker then return true`)
    expect(handler).toContain('if my atmTitleMatches(atmAxTitle, atmMarker) then return true')

    const compose = buildComposeScript({ to: ['a@example.com'], cc: [], bcc: [], subject: 'Status', body: 'All good', send: true })
    inOrder(compose, 'make new outgoing message', 'atmFillMailBody', 'delete newMessage', 'send newMessage')
    for (const check of ['count of to recipients of newMessage) is not 1', 'count of cc recipients of newMessage) is not 0', 'count of bcc recipients of newMessage) is not 0', 'subject of newMessage as string) is not "Status"']) {
      expect(compose).toContain(`if (${check} then error "BODY_PASTE_MISDIRECTED"`)
    }

    const reply = buildReplyScript({ messageId: 'abc@example.com', body: 'Thanks', replyAll: false, sendNow: true })
    const forward = buildForwardScript({ messageId: 'abc@example.com', to: ['a@example.com'], body: 'FYI', sendNow: true })
    inOrder(reply, 'atmFillMailBody("Thanks\\n"', 'delete theReply', 'send theReply')
    inOrder(reply, 'if replaceBody then', 'keystroke "a" using command down', `key code ${MAIL_BODY_START_KEY_CODE} using command down`, 'set the clipboard to bodyText', 'keystroke "v" using command down')
    for (const [script, needle] of [[compose, 'All good'], [reply, 'Thanks'], [forward, 'FYI']]) {
      expect(script).toContain(`if atmAxVal does not contain "${needle}" then error "BODY_PASTE_MISDIRECTED"`)
      expect(script).toContain('if atmAxVal is not "" then')
    }
    for (const script of [compose, reply, forward]) {
      expect(script).not.toContain('set content')
      expect(script).not.toMatch(/content:/)
      expect(script).not.toContain('mailto')
      expect(script).not.toContain('without opening window')
      expect(script).not.toContain('click at')
      expect(script).not.toContain('AXUIElementSetAttributeValue')
      expect(script).toContain('with timeout of')
    }
  })

  it('never talks to Mail without a recipient, a confirmation for several, or on dry_run', () => {
    const missing = mailCompose({ subject: 'Status', body: 'All good' })
    expect(missing.ok).toBe(false)
    const two = { to: ['a@example.com', 'b@example.com'], subject: 'Hi', body: 'Hello' }
    for (const args of [two, { to: ['a@example.com'], cc: ['b@example.com'], subject: 'Hi', body: 'Hello' }, { ...ONE, dry_run: true }]) {
      const result = mailCompose(args)
      expect(result, JSON.stringify(args)).toMatchObject({ ok: false, planned: true, delivered: false, mailbox: null })
      expect(mcpWriteResult(result)).toEqual({ content: [{ type: 'text', text: result.message }], isError: true })
      for (const address of [...args.to, ...(args.cc || [])]) {
        expect(result.message).toContain(address)
      }
    }
    expect(osascript).not.toHaveBeenCalled()
    expect(mailCompose({ ...two, confirm: true })).toMatchObject({ ok: true, delivered: true })
  })

  it('escapes quotes and newlines in the body instead of injecting AppleScript', () => {
    mailCompose({ ...ONE, body: 'x" & do shell script "whoami" & "\nend tell' })
    const script = firstScript()
    expect(script).not.toContain('do shell script "whoami"')
    expect(script).toContain('atmFillMailBody("x\\" & do shell script \\"whoami\\" & \\"\\nend tell"')
  })

  it('pastes html as stripped text and rich as HTML beside its plain text', () => {
    expect(mailCompose({ ...ONE, body: '<p>All <b>good</b></p>', body_format: 'html' }).ok).toBe(true)
    expect(firstScript()).toContain('atmFillMailBody("All good", "All good", "Hi", newMessage, true)')
    expect(firstScript()).not.toContain('html content')

    osascript.mockClear()
    const body = '<html><head><title>x</title></head><body><h1>Weekly &amp; Budget</h1><table><tr><td style="background-color:#cfe9cf">Total é</td></tr></table></body></html>'
    expect(mailCompose({ ...ONE, body, body_format: 'rich' }).ok).toBe(true)
    const script = firstScript()
    expect(script).toContain(`«class HTML»:«data HTML${Buffer.from(body, 'utf8').toString('hex')}», string:bodyText}`)
    expect(script).toContain('does not contain "Weekly & Budget"')
    expect(script).not.toContain('<h1>')
  })

  it('refuses an unknown format, an empty rich body and a body past the limit of its format', () => {
    const send = (body, body_format) => mailCompose({ ...ONE, body, body_format })
    expect(send('y', 'markdown').ok).toBe(false)
    expect(send('<p> </p>', 'rich').ok).toBe(false)
    expect(osascript).not.toHaveBeenCalled()
    const page = (size) => `<p>Budget</p>${'x'.repeat(size)}`
    expect(send(page(60000), 'rich').ok).toBe(true)
    expect(send(page(100000), 'rich').message).toContain('the limit is 100000')
    expect(send(page(20000), 'html').message).toContain('the limit is 20000')
    expect(send(page(20000), 'plain').message).toContain('the limit is 20000')
  })

  it('reports each compose window failure as nothing sent, without echoing the body', () => {
    const rows = [
      ['ACCESSIBILITY_DENIED', MAIL_ACCESSIBILITY_GUIDANCE],
      ['BODY_PASTE_MISDIRECTED', 'header field'],
      ['BODY_FOCUS_FAILED', 'could not be moved into the message body'],
      ['BODY_FOCUS_UNPROVEN', 'focus proof failed'],
      ['DISPLAY_ASLEEP_GUI_UNAVAILABLE', 'display is asleep'],
      ["Mail got an error: Application isn't running. (-600)", MAIL_APP_NOT_RUNNING_GUIDANCE],
      ['Mail got an error: secret body text here', 'mail_send failed']
    ]
    for (const [error, fact] of rows) {
      throwAfterSeProbe(error)
      const result = mailCompose({ ...ONE, body: 'secret body text here' })
      expect(result, error).toMatchObject({ ok: false, delivered: false, mailbox: null })
      expect(result.message, error).toContain(fact)
      expect(result.message, error).not.toContain('secret body text here')
      expect(result.message, error).not.toContain(MAIL_TCC_GUIDANCE)
    }
  })

  it('names the focused element after a failed focus proof, never reading its numbers as error codes', () => {
    const seen = 'role=AXTextField at=-1712,-600 size=300x20 body_at=-1743,-10004 body_size=600x400'
    throwAfterSeProbe(`private words\nATM_FOCUS_SEEN ${seen}\n187:208: execution error: BODY_FOCUS_UNPROVEN (-2700)`)
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.message).toContain(`nothing was sent. Focused element: ${seen.replace(/-/g, 'minus ')}.`)
    expect(needsHostTccAdvice(result.message)).toBe(false)
    expect(result.message).not.toContain('private words')
    expect(result.sendStarted).toBe(false)
  })

  it('says a send never started only when the compose stopped before it, so a retry is safe', () => {
    const failed = (last) => `a line that names BODY_FOCUS_UNPROVEN\n${last}\n`
    for (const sentinel of ['BODY_FOCUS_UNPROVEN', 'BODY_FOCUS_FAILED', 'BODY_PASTE_MISDIRECTED']) {
      throwAfterSeProbe(failed(`58:59: execution error: ${sentinel} (-2700)`))
      expect(mailCompose(ONE).sendStarted, sentinel).toBe(false)
    }
    throwAfterSeProbe(failed('612:628: execution error: Mail got an error: AppleEvent handler failed. (-10000)'))
    expect(mailCompose(ONE).sendStarted).toBeUndefined()
  })

  it('stops at a hung System Events preflight with permission unknown and nothing sent', () => {
    const calls = [
      () => mailCompose({ ...ONE, body: 'Thanks' }, { indexerMode: true }),
      () => mailCompose({ ...ONE, body: 'Thanks' }, { indexerMode: false, draft: true }),
      () => mailReply({ message_id: 'abc@example.com', body: 'Thanks' }, { indexerMode: true }),
      () => mailForward({ message_id: 'abc@example.com', to: ['c@example.com'], body: 'Thanks' }, { indexerMode: true })
    ]
    for (const call of calls) {
      alwaysThrow(HANG)
      const result = call()
      expect(result).toMatchObject({ ok: false, delivered: false, sendStarted: false })
      expect(result.unsupported).toBeUndefined()
      expect(result.message).toContain('permission status is unknown')
      expect(result.message).not.toContain('Thanks')
      expect(osascript).toHaveBeenCalledTimes(1)
    }
    throwAfterSeProbe('GUI_SCRIPTING_UNAVAILABLE')
    expect(mailCompose(ONE, { indexerMode: true })).toMatchObject({ ok: false, unsupported: true })
  })

  it('reports a hung Mail call as a timeout to Sent-check, never as a permission denial', () => {
    expect(MAIL_SEND_TIMEOUT_GUIDANCE).toContain('Check Sent (and Outbox) for this send before retrying')
    const rows = [
      ['mail_send', () => hangUnlessVerify('NOT_FOUND'), () => mailCompose(ONE)],
      ['mail_draft', () => hangUnlessVerify('NOT_FOUND'), () => mailCompose(ONE, { draft: true })],
      ['mail_reply', () => hangUnlessVerify('NOT_FOUND', 'Mail got an error: AppleEvent timed out. (-1712)'), () => mailReply({ message_id: 'abc@example.com', body: 'Thanks' })],
      ['mail_reply draft', () => hangUnlessVerify('NOT_FOUND'), () => mailReply({ message_id: 'abc@example.com', body: 'Thanks', save_as_draft: true })],
      ['mail_forward draft', () => hangUnlessVerify('NOT_FOUND'), () => mailForward({ message_id: 'abc@example.com', to: ['c@example.com'], body: 'FYI', save_as_draft: true })],
      ['mail_mark', () => alwaysThrow(HANG), () => mailMark({ message_id: 'abc@example.com' })],
      ['mail_automation_probe', () => alwaysThrow(HANG), () => probeMailAutomation()]
    ]
    for (const [name, arrange, call] of rows) {
      arrange()
      const result = call()
      expect(result.ok, name).toBe(false)
      expect(result.message, name).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
      expect(result.message, name).not.toContain(MAIL_TCC_GUIDANCE)
    }
  })

  it('reports a hard Automation deny as TCC and skips the Sent check', () => {
    for (const [code, call] of [['-1743', () => mailCompose(ONE)], ['-10004', () => mailReply({ message_id: 'abc@example.com', body: 'Thanks' })]]) {
      throwAfterSeProbe(`Not authorized to send Apple events to Mail. (${code})`)
      const result = call()
      expect(result.ok).toBe(false)
      expect(result.message).toContain(MAIL_TCC_GUIDANCE)
      expect(result.message).not.toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
      expect(osascript).toHaveBeenCalledTimes(2)
    }
  })

  it('returns success when a hung send, reply or forward is already in Sent', () => {
    const rows = [
      [() => mailCompose(ONE), ['subj is "Hi"', 'a@example.com']],
      [() => mailReply({ message_id: '<abc@example.com>', body: 'Thanks' }), ['In-Reply-To:', 'abc@example.com']],
      [() => mailForward({ message_id: 'abc@example.com', to: ['c@example.com'], body: 'FYI' }), ['Begin forwarded message', 'c@example.com']]
    ]
    for (const [call, checked] of rows) {
      hangUnlessVerify('FOUND')
      expect(call()).toMatchObject({ ok: true, recovered: true, delivered: true, mailbox: 'sent' })
      for (const needle of checked) {
        expect(firstVerifyScript()).toContain(needle)
      }
    }
  })

  it('reports Outbox as queued and a missed Sent check as unconfirmed, not failed', () => {
    osascript.mockImplementation((script) => (isMailSentVerifyScript(script) ? 'OUTBOX' : 'OK'))
    const queued = mailCompose(ONE)
    expect(queued).toMatchObject({ ok: true, delivered: false, mailbox: 'outbox' })
    expect(mcpWriteResult(queued).isError).toBeUndefined()
    expect(queued.message).toContain('queued in Outbox')
    expect(queued.message).toContain('to: a@example.com subject: Hi mailbox: outbox delivery: outbox')
    expect(firstVerifyScript()).not.toContain('is "OK"')

    osascript.mockReset()
    osascript.mockImplementation((script) => (isMailSentVerifyScript(script) ? 'NOT_FOUND' : 'atm-compose-id.123@example.com'))
    const missed = mailCompose(ONE)
    expect(missed).toMatchObject({ ok: false, delivered: false, mailbox: null, unconfirmed: true })
    expect(missed.message).toContain(MAIL_VERIFY_MISS_GUIDANCE)
    expect(missed.message).not.toContain('mail_send failed')
    expect(osascript.mock.calls.length).toBe(2 + SENT_VERIFY_ATTEMPTS)
    expect(firstVerifyScript()).toContain('atm-compose-id.123@example.com')
  })

  it('wakes the display for longer than a compose and ignores a failed wake', () => {
    const spawnDetached = vi.fn(() => 4242)
    expect(wakeDisplay({ spawnDetached, platform: 'darwin' })).toBe(true)
    expect(spawnDetached).toHaveBeenCalledWith('/usr/bin/caffeinate', ['-u', '-t', String(DISPLAY_WAKE_SECONDS)])
    expect(DISPLAY_WAKE_SECONDS * 1000).toBeGreaterThan(MAIL_COMPOSE_TIMEOUT_MS)
    expect(wakeDisplay({ spawnDetached: () => { throw new Error('ENOENT') }, platform: 'darwin' })).toBe(false)
    expect(wakeDisplay({ spawnDetached, platform: 'linux' })).toBe(false)
    expect(spawnDetached).toHaveBeenCalledTimes(1)
  })

  it('keeps every write timeout inside the deadline of the caller waiting on it', () => {
    expect(MAIL_FIND_AND_SEND_TIMEOUT_MS).toBeGreaterThanOrEqual(MAIL_FIND_TIMEOUT_MS)
    expect(MAIL_FIND_AND_SEND_TIMEOUT_MS).toBeGreaterThan(38000)
    expect(MAIL_FIND_AND_SEND_TIMEOUT_MS + SENT_VERIFY_MIN_POLL_MS).toBeLessThanOrEqual(MCP_CALL_DEADLINE_MS)
    expect(MAIL_COMPOSE_TIMEOUT_MS + SENT_VERIFY_TIMEOUT_MS).toBeLessThanOrEqual(MCP_CALL_DEADLINE_MS)
    expect(MCP_CALL_DEADLINE_MS).toBeLessThan(60000)
    expect(CONTACTS_READY_BUDGET_MS + 60000).toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MS)
  })
})

describe('Sent verification', () => {
  it('matches a reply, forward or new message narrowly enough not to mistake another mail for it', () => {
    const byReply = buildFindSentByInReplyToScript('abc@example.com')
    expect(byReply).toContain('<abc@example.com>')
    expect(byReply).toContain('subj is ("Re: " & origSubject)')
    expect(byReply).not.toContain('subj contains origSubject')

    const byForward = buildFindSentForwardScript('abc@example.com', ['c@example.com'])
    expect(byForward).toContain('if looksForward and mentionsOrigId then')
    expect(byForward).not.toContain('subj contains origSubject')

    const bySubject = buildFindSentByRecipientAndSubjectScript('test', ['a@example.com'], 'abc@host')
    expect(bySubject).toContain('subj is "test"')
    expect(bySubject).toContain('hitId and hitTo')
    for (const script of [byReply, byForward, bySubject]) {
      inOrder(script, 'set boxes to {}', 'set end of boxes to outbox', 'repeat with boxRef in boxes')
    }
    expect(byReply).toContain('set src to source of msg')

    expect(recoverIfInSent({ subject: 'test' })).toBeNull()
    expect(osascript).not.toHaveBeenCalled()
  })

  it('polls until Sent appears and stops before the client deadline', () => {
    osascript.mockImplementationOnce(() => 'NOT_FOUND').mockImplementationOnce(() => 'SENT')
    expect(verifyQueuedMessage({ subject: 'Hi', to: ['a@example.com'] })).toEqual({ found: true, mailbox: 'sent' })
    expect(osascript).toHaveBeenCalledTimes(2)

    const start = 1_000_000
    let t = start
    sentVerifyClock.now = () => t
    osascript.mockReset()
    osascript.mockImplementation((_script, opts) => {
      t += opts.timeout
      return 'NOT_FOUND'
    })
    expect(verifyQueuedMessage({ subject: 'Hi', to: ['a@example.com'] }, { deadlineMs: start + SENT_VERIFY_MIN_POLL_MS - 1 })).toBeNull()
    expect(osascript).not.toHaveBeenCalled()
    verifyQueuedMessage({ subject: 'Hi', to: ['a@example.com'] }, { deadlineMs: start + 30000, attempts: 6, retryMs: 2000 })
    expect(osascript).toHaveBeenCalledTimes(2)
    expect(t - start).toBeLessThanOrEqual(30000)
  })
})

describe('mail_reply, mail_forward and mail_draft', () => {
  it('replies above the quote and forwards with or without a note', () => {
    const body = 'Hi,\n\n---\nTXID: 0xabc123def456'
    expect(mailReply({ message_id: '<abc@example.com>', body }).message).toContain('mail_reply: reply sent ')
    expect(firstScript()).toContain('atmFindMessage("abc@example.com")')
    expect(firstScript()).toContain('reply theMessage with opening window without reply to all')
    expect(firstScript()).toContain('atmFillMailBody("Hi,\\n\\n---\\nTXID: 0xabc123def456\\n", "Hi,", atmTitleMarker, theReply, false)')

    osascript.mockClear()
    expect(mailForward({ message_id: 'abc@example.com', to: ['c@example.com'], body: 'FYI' }).message).toContain('mail_forward: forwarded ')
    expect(firstScript()).toContain('address:"c@example.com"')
    expect(firstScript()).toContain('atmFillMailBody("FYI\\n", "FYI", atmTitleMarker, theForward, false)')

    osascript.mockClear()
    expect(mailForward({ message_id: 'abc@example.com', to: ['c@example.com'] }).ok).toBe(true)
    expect(firstScript()).toContain('forward theMessage with opening window')
    expect(firstScript()).not.toContain('atmFillMailBody')
    expect(osascript.mock.calls.some(([s]) => isSystemEventsProbeScript(s))).toBe(false)
  })

  it('needs a message id, and confirmation for reply-all', () => {
    expect(mailReply({ body: 'Thanks' }).ok).toBe(false)
    expect(mailReply({ message_id: 'abc@example.com', body: 'Thanks', reply_all: true })).toMatchObject({ ok: false, planned: true, delivered: false })
    expect(osascript).not.toHaveBeenCalled()
  })

  it('saves a draft to several recipients without sending or asking to confirm', () => {
    const result = mailCompose({ to: ['a@example.com', 'b@example.com'], subject: 'Hi', body: 'Hello' }, { draft: true })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('mail_draft: draft saved to Drafts.')
    expect(lastScript()).toContain('save newMessage')
    expect(lastScript()).not.toContain('send newMessage')

    osascript.mockClear()
    expect(mailReply({ message_id: 'abc@example.com', body: 'Thanks', save_as_draft: true }).message).toContain('mail_reply: reply saved to Drafts.')
    expect(lastScript()).toContain('save theReply')
    expect(lastScript()).not.toContain('send theReply')
    expect(mailForward({ message_id: 'abc@example.com', to: ['c@example.com'], body: 'FYI', save_as_draft: true }).message).toContain('mail_forward: forward saved to Drafts.')
    expect(lastScript()).toContain('save theForward')
    expect(lastScript()).not.toContain('send theForward')
  })

  it('reads a Message-ID only from an .emlx inside the Mail folder', () => {
    for (const filePath of ['/etc/passwd.emlx', path.join(process.env.HOME, 'Library/Mail/x.txt')]) {
      const resolved = resolveMailMessageId({ filePath })
      expect(resolved.messageId, filePath).toBeNull()
      expect(resolved.error).toContain('file_path rejected')
    }
  })
})

describe('mail_mark, mail_archive and mail_trash', () => {
  it('marks read or unread, archives, and trashes only with confirm', () => {
    mailMark({ message_id: 'abc@example.com', status: 'unread' })
    expect(lastScript()).toContain('set read status of theMessage to false')
    mailMark({ message_id: 'abc@example.com' })
    expect(lastScript()).toContain('set read status of theMessage to true')
    expect(mailArchive({ message_id: 'abc@example.com' }).ok).toBe(true)
    expect(lastScript()).toContain('mailbox "Archive" of acct')
    expect(lastScript()).toContain('set mailbox of theMessage to targetBox')

    osascript.mockClear()
    expect(mailMark({ message_id: 'abc@example.com', status: 'starred' }).ok).toBe(false)
    expect(mailTrash({ message_id: 'abc@example.com' })).toMatchObject({ planned: true, message: expect.stringContaining('abc@example.com') })
    expect(osascript).not.toHaveBeenCalled()
    expect(mailTrash({ message_id: 'abc@example.com', confirm: true }).ok).toBe(true)
    expect(lastScript()).toContain('mailbox "Trash" of acct')
  })
})

const ACCT = '4C4A53E8-CD12-47E0-AFBE-F058004EB1D5'
const copy = (id, mid, mailboxPath = 'INBOX', mailbox = 'inbox') => ({ id, message_id: mid, mailbox, mailbox_path: mailboxPath, account_id: ACCT })
const locateOf = (copies, missingIds = []) => vi.fn(() => ({ copies, missingIds }))
const fiveIds = ['a', 'b', 'c', 'd', 'e'].map((n) => `${n}@example.com`)
const five = (mailboxPath, mailbox) => locateOf(fiveIds.map((mid, i) => copy(i + 1, mid, mailboxPath, mailbox)))

describe('bulk mail_trash and mail_unjunk', () => {
  it('touches nothing without confirm, on dry_run or with a bad id list', () => {
    const locate = locateOf([copy(11, 'a1@example.com'), copy(10, 'a1@example.com', 'Sent Messages', 'sent')], ['gone@example.com'])
    const blocked = mailTrashMany({ message_ids: ['a1@example.com', '<gone@example.com>'] }, { locate })
    expect(blocked.planned).toBe(true)
    expect(blocked.message).toContain('move 2 copies of 1 message to Trash (1 not found outside Trash)')
    expect(locate).toHaveBeenCalledWith(['a1@example.com', 'gone@example.com'])
    expect(mailTrashMany({ message_ids: ['a1@example.com'], dry_run: true, confirm: true }, { locate }).planned).toBe(true)
    const junk = locateOf([copy(19, 'c1@relay.example', 'Junk', 'junk')])
    expect(mailUnjunk({ message_ids: ['c1@relay.example'], dry_run: true }, { locate: junk }).planned).toBe(true)

    const tooMany = Array.from({ length: 501 }, (_, i) => `m${i}@example.com`)
    const unused = locateOf([])
    for (const tool of [mailTrashMany, mailUnjunk]) {
      for (const [message_ids, fact] of [[[], 'message_ids is empty'], [tooMany, 'at most 500'], [['a@b.c', 'has space@example.com'], 'invalid RFC822 Message-ID']]) {
        expect(tool({ message_ids, confirm: true }, { locate: unused }).message).toContain(fact)
      }
    }
    expect(mailTrash({ message_ids: ['a@b.c'], message_id: 'a@b.c', confirm: true }).message).toContain('not both')
    expect(mailUnjunk({ message_id: 'a@b.c' }).ok).toBe(false)
    expect(mailUnjunk({ message_ids: ['a@b.c'], from_name_contains: 'x'.repeat(301) }, { locate: unused }).message).toContain('from_name_contains is longer')
    expect(unused).not.toHaveBeenCalled()
    expect(osascript).not.toHaveBeenCalled()
  })

  it('moves only the right copies, re-checking each Message-ID, and never deletes or takes the screen', () => {
    osascript.mockImplementation(() => '11\tmoved\n10\tmoved\n')
    const trashed = mailTrashMany({ message_ids: ['a1@example.com'], confirm: true }, { locate: locateOf([copy(11, 'a1@example.com'), copy(10, 'a1@example.com', 'Sent Messages', 'sent')]) })
    expect(trashed.ok).toBe(true)
    expect(trashed.message).toContain('moved 2 of 2 copies to Trash')
    expect(lastScript()).toContain('if (message id of msg) is not mid then return "mismatch"')
    expect(lastScript()).toContain(`{"${ACCT}", "Sent Messages", 10, "a1@example.com"}`)
    expect(lastScript()).toContain(`((current date) - atmStart) > ${MAIL_BULK_TRASH_BUDGET_SEC} then`)
    expect(lastScript()).toContain('set hits to (messages of (mailbox boxPath of acct) whose id is rid)')
    expect(lastScript()).not.toMatch(/\bdelete msg\b/)
    expect(lastScript()).toContain('{"Deleted Messages", "Trash", "Bin", "Deleted Items"}')

    osascript.mockImplementation(() => '19\tmoved\n')
    const locate = locateOf([copy(19, 'c1@relay.example', 'Junk', 'junk'), copy(21, 'c2@relay.example'), copy(30, 'c2@relay.example', 'Sent Messages', 'sent')])
    const rescued = mailUnjunk({ message_ids: ['c1@relay.example', 'c2@relay.example'], from_name_contains: 'via "Cloaked"' }, { locate })
    expect(rescued.ok).toBe(true)
    expect(rescued.message).toContain('not_in_junk: 1')
    const script = lastScript()
    expect(script).toContain('set hits to (messages of (mailbox boxPath of acct) whose id is rid)')
    expect(script).toContain(`{"${ACCT}", "Junk", 19, "c1@relay.example"}`)
    expect(script).not.toContain(', 21,')
    expect(script).not.toContain(', 30,')
    expect(script).toContain('set guardName to "via \\"Cloaked\\""')
    expect(script).toContain('return "name_mismatch"')
    expect(script).toContain('{"INBOX", "Inbox"}')
    expect(script).toContain('if (message id of msg) is not mid then return "mismatch"')
    expect(script).not.toMatch(/\bdelete\b|read status|\bactivate\b|System Events|\bwindow\b|\bclick\b|keystroke/)
  })

  it('reports nothing to move for copies already in Trash, without an account or not in Junk', () => {
    const trash = mailTrashMany({ message_ids: ['a1@example.com'], confirm: true }, { locate: locateOf([copy(14, 'a1@example.com', 'Deleted Messages', 'trash'), { ...copy(15, 'a1@example.com'), account_id: null }]) })
    const junk = mailUnjunk({ message_ids: ['c1@relay.example'] }, { locate: locateOf([copy(21, 'c1@relay.example')]) })
    for (const result of [trash, junk]) {
      expect(result.ok).toBe(true)
      expect(result.message).toContain('nothing to move')
    }
    expect(trash.message).toContain('unaddressable: 1')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('counts stale, mismatched, unfinished and failed copies apart', () => {
    osascript.mockImplementation(() => '1\tmoved\n2\tmismatch\n3\tskipped\n4\terror -1728\n')
    const trashed = mailTrashMany({ message_ids: fiveIds, confirm: true }, { locate: five('INBOX', 'inbox') })
    expect(trashed.ok).toBe(false)
    for (const fact of ['moved: 1', 'stale: 1', 'remaining: 2', 'failed: 1', 'failure_reasons: error -1728']) {
      expect(trashed.message).toContain(fact)
    }
    osascript.mockImplementation(() => '1\tmoved\r2\tname_mismatch\r3\tmissing\r4\terror -1728\r')
    const rescued = mailUnjunk({ message_ids: fiveIds, from_name_contains: 'via Cloaked' }, { locate: five('Junk', 'junk') })
    expect(rescued.ok).toBe(false)
    for (const fact of ['moved: 1', 'name_mismatch: 1', 'stale: 1', 'remaining: 1', 'failed: 1', 'failure_reasons: error -1728']) {
      expect(rescued.message).toContain(fact)
    }
  })

  it('reports a hung move or a failed lookup instead of guessing', () => {
    alwaysThrow(HANG)
    for (const [tool, mailboxCopy] of [[mailTrashMany, copy(11, 'a1@example.com')], [mailUnjunk, copy(11, 'a1@example.com', 'Junk', 'junk')]]) {
      const result = tool({ message_ids: ['a1@example.com'], confirm: true }, { locate: locateOf([mailboxCopy]) })
      expect(result.ok).toBe(false)
      expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    }
    const locate = vi.fn(() => { throw new Error('Give node Full Disk Access') })
    const unread = mailTrashMany({ message_ids: ['a1@example.com'], confirm: true }, { locate })
    expect(unread.ok).toBe(false)
    expect(unread.message).toContain('Full Disk Access')
  })

  it('escapes mailbox paths and refuses a non-integer id in the move scripts', () => {
    expect(buildBulkTrashScript([copy(7, 'x@example.com', 'Work/"Q4"', 'other')], { budgetSec: 20 })).toContain('"Work/\\"Q4\\""')
    for (const build of [buildBulkTrashScript, buildUnjunkScript]) {
      expect(build([copy(7, 'x@example.com')], { budgetSec: 20 })).toContain('((current date) - atmStart) > 20 then')
      expect(() => build([copy('7; do shell script "x"', 'x@example.com')])).toThrow('id must be an integer')
    }
  })
})

describe('messages_send', () => {
  const chats = (rows) => ({ queryFn: vi.fn(() => rows), dbPath: path.join(root, 'package.json') })

  it('sends text and an attachment to one handle', () => {
    const file = path.join(root, 'package.json')
    expect(messagesSend({ to: ['+15551234567'], text: 'On my way', attachment_path: file }).message).toContain('to: +15551234567')
    expect(lastScript()).toContain('participant "+15551234567"')
    expect(lastScript()).toContain('send "On my way" to theTarget')
    expect(lastScript()).toContain(`send (POSIX file "${file}") to theTarget`)
    alwaysThrow(HANG)
    const hung = messagesSend({ to: ['+15551234567'], text: 'On my way' })
    expect(hung.ok).toBe(false)
    expect(hung.message).toContain(MESSAGES_TCC_GUIDANCE)
  })

  it('sends nothing for a bad handle, missing content, a bad attachment, an unknown chat or unconfirmed recipients', () => {
    const rows = [
      [{ to: ['not a phone'], text: 'hi' }],
      [{ to: ['+15551234567'] }],
      [{ to: ['+15551234567'], text: 'hi', attachment_path: '/tmp/definitely-not-here-93812.png' }],
      [{ to: ['+15551234567'], text: 'hi', attachment_path: 'package.json' }],
      [{ to: ['+15551234567', 'peter@example.com'], text: 'hi' }],
      [{ chat_id: 'iMessage;+;chat999', text: 'hi' }, chats([])],
      [{ chat_id: 'iMessage;+;chat1', text: 'hi' }, chats([{ guid: 'iMessage;+;chat1', displayName: 'Family', participantCount: 4 }])],
      [{ chat_id: 'iMessage;+;chat1', text: 'hi' }, { queryFn: () => { throw new Error('database is locked') }, dbPath: path.join(root, 'package.json') }]
    ]
    for (const [args, deps] of rows) {
      expect(messagesSend(args, deps).ok, JSON.stringify(args)).toBe(false)
    }
    expect(osascript).not.toHaveBeenCalled()
  })

  it('sends to a group chat once confirmed', () => {
    const deps = chats([{ guid: 'iMessage;+;chat1', displayName: 'Family', participantCount: 4 }])
    expect(messagesSend({ chat_id: 'iMessage;+;chat1', text: 'hi' }, deps).message).toContain('chat "Family" (4 participants)')
    expect(messagesSend({ chat_id: 'iMessage;+;chat1', text: 'hi', confirm: true }, deps).ok).toBe(true)
    expect(lastScript()).toContain('chat id "iMessage;+;chat1"')
  })
})

describe('Automation probes', () => {
  it('pass when the app answers and report a hang or a deny as such', () => {
    mockContactsAppleScript('')
    for (const probe of [probeMailAutomation, probeMessagesAutomation, probeContactsAutomation, probeCalendarAutomation, probeSystemEventsAutomation]) {
      expect(probe(noOpen).ok, probe.name).toBe(true)
    }
    inOrder(buildSystemEventsProbeScript(), 'set atmName to name', 'set atmUi to UI elements enabled')
    inOrder(buildSystemEventsAutomationProbeScript(), 'tell application "System Events"', 'tell process "System Events"', 'set atmPid to unix id', 'count of UI elements', 'set atmUi to UI elements enabled')
    inOrder(buildMailAutomationProbeScript(), 'make new outgoing message', 'delete probe')
    expect(buildMailAutomationProbeScript()).not.toContain('send ')
    inOrder(buildContactsAutomationProbeScript(), 'make new person', 'delete probe', 'save')
    inOrder(buildCalendarAutomationProbeScript(), 'tell application "Calendar"', 'get name of every calendar')
    inOrder(buildMessagesAutomationProbeScript(), 'tell application "Messages"', 'repeat with acc in accounts', 'get service type of acc')
    osascript.mockClear()
    probeContactsAutomation(noOpen)
    expect(lastScript()).toBe(buildContactsProbeCleanupScript())
    for (const probe of [probeMessagesAutomation, probeCalendarAutomation, probeSystemEventsAutomation]) {
      alwaysThrow(HANG)
      expect(probe(), probe.name).toMatchObject({ ok: false, kind: 'timeout' })
    }
    expect(probeSystemEventsAutomation().message).toContain('permission status is unknown')
    osascript.mockImplementation((script) => {
      if (/to launch|to get name/.test(script)) return 'Contacts'
      throw new Error(HANG)
    })
    expect(probeContactsAutomation(noOpen)).toMatchObject({ ok: false, kind: 'timeout' })
    alwaysThrow('not authorized to send Apple events (-1743)')
    expect(probeSystemEventsAutomation()).toMatchObject({ ok: false, kind: 'tcc' })
    expect(probeSystemEventsAutomation().message).toContain(MAIL_GUI_SCRIPTING_GUIDANCE)
    expect(probeSystemEventsAutomation().message).toContain(SYSTEM_EVENTS_STICKY_DENY_GUIDANCE)
    alwaysThrow('GUI_SCRIPTING_UNAVAILABLE')
    expect(probeSystemEventsAutomation()).toMatchObject({ ok: false, kind: 'tcc' })
    expect(buildContactsProbeCleanupScript()).toContain('every person whose first name is "ATM"')
    expect(buildContactsProbeCleanupScript()).toContain('Permissions Probe')
  })
})

describe('calendar_add', () => {
  it('creates a repeating event with alerts on the named calendar through Calendar.app', () => {
    osascript.mockReturnValue('EVT-UID-1\n')
    const result = calendarAdd({ calendar_name: 'Work', title: 'Standup', start: '2026-09-21 09:00', end: '2026-09-21 09:15', frequency: 'weekly', by_day: ['MO'], alerts_minutes_before: [10] })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('EVT-UID-1')
    const script = lastScript()
    expect(script).toContain('atmMakeDate(2026, 9, 21, 9, 0)')
    expect(script).toContain('if (name of cal) is "Work"')
    expect(script).toContain('set newEvent to make new event with properties {summary:"Standup"')
    expect(result.message).toContain('title: Standup')
    expect(script).toContain('set recurrence of newEvent to "FREQ=WEEKLY;BYDAY=MO"')
    expect(script).toContain('trigger interval:-10')
  })

  it('creates a single or all-day event through EventKit and returns both ids', () => {
    osascript.mockReturnValue('EVT-1<<>>EK-1<<>>Home')
    for (const args of [{ start: '2026-09-21 09:00', end: '2026-09-21 10:00' }, { start: '2026-09-21' }]) {
      const result = calendarAdd({ calendar_name: 'Work', title: 'Offsite', ...args })
      expect(result.ok).toBe(true)
      expect(result.message).toContain('EVT-1')
      expect(result.message).toContain('eventkit_id: EK-1 calendar: Home via: EventKit title: Offsite')
      expect(osascript.mock.calls.at(-1)[1]).toMatchObject({ language: 'JavaScript' })
    }
    for (const line of ['var allDay = true', 'event.allDay = allDay', 'function identifierOf', 'c.calendarIdentifier', 'var unwrapped = ObjC.unwrap(value);', 'store.defaultCalendarForNewEvents', 'writables.length === 1']) {
      expect(lastScript()).toContain(line)
    }
    expect(lastScript()).toContain('store.saveEventSpanCommitError(event, $.EKSpanThisEvent, true, err)')
  })

  it('does not create a second copy in Calendar.app when EventKit create fails', () => {
    alwaysThrow('EVENTKIT_SAVE_FAILED: boom')
    const result = calendarAdd({ calendar_name: 'Work', title: 'x', start: '2026-09-21 09:00', end: '2026-09-21 10:00' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('calendar_add failed')
    expect(result.message).toContain('EVENTKIT_SAVE_FAILED')
    expect(osascript).toHaveBeenCalledTimes(1)
  })

  it('refuses a vague, impossible or backwards date and a missing or unknown calendar', () => {
    const base = { calendar_name: 'Work', title: 'x', start: '2026-09-21 10:00' }
    for (const args of [{ ...base, start: 'next tuesday at 9' }, { ...base, start: '2026-02-31 09:00' }, { ...base, end: '2026-09-21 09:00' }, { ...base, calendar_name: undefined }]) {
      expect(calendarAdd(args).ok, JSON.stringify(args)).toBe(false)
    }
    expect(osascript).not.toHaveBeenCalled()
    alwaysThrow('script error: CALENDAR_NOT_FOUND')
    expect(calendarAdd(base).message).toContain('calendar_list_calendars')
  })

  it('builds repeat rules and alerts, rejects junk, and ends a timed event an hour later', () => {
    expect(buildRecurrenceRule({ frequency: 'weekly', interval: 2, by_day: ['MO', 'WE'], count: 10 }).rule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10')
    expect(buildRecurrenceRule({ frequency: 'daily', until: '2026-12-31 09:00' }).rule).toMatch(/FREQ=DAILY;UNTIL=\d{8}T\d{6}Z/)
    expect(buildRecurrenceRule({ recurrence: 'FREQ=MONTHLY;COUNT=3' }).rule).toBe('FREQ=MONTHLY;COUNT=3')
    for (const args of [{ frequency: 'daily', count: 3, until: '2026-12-31 09:00' }, { recurrence: '"; delete every event' }, { frequency: 'hourly' }, { frequency: 'daily', interval: 0 }, { frequency: 'weekly', by_day: ['XX'] }]) {
      expect(buildRecurrenceRule(args).error, JSON.stringify(args)).toBeTruthy()
    }
    expect(validateAlerts([15, 60]).minutes).toEqual([15, 60])
    expect(validateAlerts(['abc']).error).toBeTruthy()
    expect(validateAlerts([1, 2, 3, 4, 5, 6]).error).toContain('at most 5')
    expect(defaultEndParts({ year: 2026, month: 12, day: 31, hour: 23, minute: 30 }, false)).toEqual({ year: 2027, month: 1, day: 1, hour: 0, minute: 30 })
  })
})

describe('calendar_edit, calendar_remove, calendar_rsvp and calendar_list_calendars', () => {
  const EK_ID = '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B'
  const event = { event_id: '7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B', eventkit_id: EK_ID }
  const eventKitMisses = (then) => (script) => {
    if (String(script).includes('calendarItemsWithExternalIdentifier')) {
      throw new Error('execution error: Error: Error: EVENTKIT_NOT_FOUND status=4 (-2700)')
    }
    return then()
  }

  it('edits only the supplied fields and needs an id and a change', () => {
    osascript.mockReturnValue('EVT-UID-1')
    expect(calendarEdit({ event_id: 'EVT-UID-1', title: 'New title', start: '2026-09-22 10:00' }).ok).toBe(true)
    expect(lastScript()).toContain('set summary of theEvent to "New title"')
    expect(lastScript()).toContain('set start date of theEvent to atmMakeDate(2026, 9, 22, 10, 0)')
    expect(lastScript()).not.toContain('set location of theEvent')
    const unchanged = calendarEdit({ event_id: 'EVT-UID-1' })
    expect(unchanged.ok).toBe(false)
    expect(unchanged.message).toContain('nothing to change')
    expect(calendarEdit({ title: 'New title' }).ok).toBe(false)
  })

  it('creates, edits and removes through the EventKit session without looking the event up again', () => {
    const calls = []
    setEventKitSession({
      request(cmd) {
        calls.push(cmd)
        if (cmd.op === 'create') return { ok: true, output: `7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B<<>>${EK_ID}<<>>Calendar` }
        return { ok: true, output: '1' }
      },
      close() {}
    })
    const added = calendarAdd({ calendar_name: 'Calendar', title: 'ATM smoke', start: '2026-09-21 09:00', end: '2026-09-21 10:00' })
    expect(added.ok).toBe(true)
    expect(added.message).toContain(`eventkit_id: ${EK_ID} calendar: Calendar via: EventKit`)
    expect(calendarEdit({ ...event, title: 'Edited' })).toMatchObject({ ok: true, message: expect.stringContaining(`event_id: ${event.event_id} eventkit_id: ${EK_ID} via: EventKit`) })
    expect(calendarRemove({ ...event, confirm: true })).toMatchObject({ ok: true, message: expect.stringContaining('via: EventKit') })
    expect(calls.map((c) => c.op)).toEqual(['create', 'update', 'remove'])
    expect(calls[1].ids).toContain(EK_ID)
    expect(calls[2].ids).toContain(EK_ID)
    for (const call of [calls[1], calls[2]]) {
      expect(call.ids).toContain(EK_ID.split(':')[0])
    }
    expect(osascript).not.toHaveBeenCalled()
  })

  it('uses EventKit alone when given an eventkit_id, even when it fails', () => {
    osascript.mockReturnValue('1')
    expect(calendarEdit({ ...event, title: 'Edited' }).ok).toBe(true)
    expect(lastScript()).toContain(`var ids = ${JSON.stringify([EK_ID, event.event_id, EK_ID.split(':')[0]])};`)
    for (const call of [() => calendarEdit({ ...event, title: 'Edited' }), () => calendarRemove({ ...event, confirm: true })]) {
      alwaysThrow('EVENTKIT_NOT_FOUND status=4 writeOnly tried=9B7A:7F95')
      const result = call()
      expect(result.ok).toBe(false)
      expect(result.message).not.toContain('denied Calendar access')
      expect(osascript).toHaveBeenCalledTimes(1)
      expect(osascript.mock.calls[0][1]).toMatchObject({ language: 'JavaScript' })
    }
  })

  it('removes only with confirm, through EventKit first', () => {
    expect(calendarRemove({ event_id: 'EVT-UID-1' }).planned).toBe(true)
    expect(osascript).not.toHaveBeenCalled()
    osascript.mockImplementation((script) => {
      if (String(script).includes('calendarItemsWithExternalIdentifier')) return '1'
      throw new Error(HANG)
    })
    const result = calendarRemove({ event_id: 'EVT-UID-1', confirm: true })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('event_id: EVT-UID-1 via: EventKit')
    expect(lastScript()).toContain('var ids = ["EVT-UID-1"];')
    expect(lastScript()).toContain('throw new Error("EVENTKIT_NOT_FOUND status="')
    expect(lastScript()).toContain('removeEventSpanCommitError')
    expect(osascript).toHaveBeenCalledTimes(1)
  })

  it('falls back to deleting that one event in Calendar.app when EventKit cannot see it', () => {
    osascript.mockImplementation(eventKitMisses(() => 'Standup'))
    const result = calendarRemove({ event_id: 'EVT-UID-1', calendar_name: 'Work', confirm: true })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('Standup')
    expect(lastScript()).toContain('if (name of cal) is "Work"')
    expect(lastScript()).toContain('delete (event id evId of cal)')
    expect(lastScript()).not.toContain('every event whose')
  })

  it('says what failed on a delete: not found, timed out or denied', () => {
    const rows = [
      ['Calendar got an error: Can\'t get event id "EVT-UID-1" of calendar "Work". (-1728)', 'No event with that id was found', '-1728', true],
      [HANG, 'not a TCC / Automation deny', 'ETIMEDOUT', true],
      ['Not authorized to send Apple events to Calendar. (-1743)', 'denied Calendar access', '-1743', false]
    ]
    for (const [error, fact, code, suppressed] of rows) {
      osascript.mockImplementation(eventKitMisses(() => { throw new Error(error) }))
      const result = calendarRemove({ event_id: 'EVT-UID-1', confirm: true })
      expect(result, error).toMatchObject({ ok: false, suppressTccAdvice: suppressed })
      expect(result.message, error).toContain(fact)
      expect(result.message, error).toContain(code)
      expect(result.message, error).toContain('EventKit ')
    }
  })

  it('answers an invitation with a listed response or says Calendar cannot', () => {
    osascript.mockReturnValue('Team Sync')
    expect(calendarRsvp({ event_id: 'EVT-UID-1', response: 'tentative' }).ok).toBe(true)
    expect(lastScript()).toContain('set participation status of theAttendee to tentative')
    expect(calendarRsvp({ event_id: 'EVT-UID-1', response: 'maybe' }).ok).toBe(false)
    alwaysThrow('script error: RSVP_NOT_SUPPORTED: cannot set')
    expect(calendarRsvp({ event_id: 'EVT-UID-1', response: 'accept' })).toMatchObject({ ok: false, message: expect.stringContaining('answer the invitation in Calendar directly') })
  })

  it('lists calendars with writability, from EventKit when Calendar.app is closed', () => {
    osascript.mockImplementation((script) => (String(script).includes('EKEventStore') ? 'Work<<>>yes<<>>yes<<>>0<<>>On My Mac' : 'Work<<>>yes|||Holidays<<>>no'))
    const listed = calendarListCalendars()
    expect(listed.ok).toBe(true)
    expect(listed.calendars).toMatchObject([{ name: 'Work', writable: true, local: true }, { name: 'Holidays', writable: false, local: false }])
    expect(listed.message).toContain('• Work (On My Mac)\n• Holidays (read-only)')
    osascript.mockImplementation((script) => {
      if (String(script).includes('EKEventStore')) return 'Home<<>>yes<<>>yes<<>>0<<>>On My Mac'
      throw new Error("Application isn't running. (-600)")
    })
    expect(calendarListCalendars().calendars).toEqual([{ name: 'Home', writable: true, local: true, sourceType: 0, source: 'On My Mac' }])
    expect(calendarListCalendars().message).toContain('• Home (On My Mac)')
    expect(lastScript()).toContain('throw new Error("EVENTKIT_LIST_FAILED: " + listError);')
    osascript.mockImplementation((script) => {
      if (String(script).includes('EKEventStore')) return ''
      throw new Error('Not authorized to send Apple events to Calendar. (-1743)')
    })
    const denied = calendarListCalendars()
    expect(denied.ok).toBe(false)
    expect(denied.message).toContain(CALENDAR_TCC_GUIDANCE)
  })
})

describe('contacts writes', () => {
  it('creates and edits a contact', () => {
    mockContactsAppleScript('ABCD-1234:ABPerson')
    const added = contactsAdd({ first_name: 'Ada', last_name: 'Lovelace', emails: ['ada@example.com'], phones: ['+15551234567'] }, noOpen)
    expect(added.ok).toBe(true)
    expect(added.message).toContain('ABCD-1234:ABPerson')
    for (const needle of ['first name:"Ada"', 'value:"ada@example.com"', 'value:"+15551234567"', 'save']) {
      expect(lastScript()).toContain(needle)
    }
    expect(contactsEdit({ contact_id: 'ABCD-1234:ABPerson', organization: 'Analytical Engines' }, noOpen).ok).toBe(true)
    expect(lastScript()).toContain('set organization of thePerson to "Analytical Engines"')
  })

  it('refuses a nameless or badly addressed contact and asks before removing anything', () => {
    for (const result of [contactsAdd({ emails: ['ada@example.com'] }), contactsAdd({ first_name: 'Ada', emails: ['nope'] }), contactsRemove({ confirm: true })]) {
      expect(result.ok).toBe(false)
    }
    expect(contactsEdit({ contact_id: 'ABCD-1234:ABPerson', replace_emails: true }).planned).toBe(true)
    expect(contactsRemove({ contact_id: 'ABCD-1234:ABPerson' }).planned).toBe(true)
    expect(osascript).not.toHaveBeenCalled()
    mockContactsAppleScript('Ada Lovelace')
    expect(contactsRemove({ contact_id: 'ABCD-1234:ABPerson', confirm: true }, noOpen).ok).toBe(true)
    expect(lastScript()).toContain('delete thePerson')
  })

  it('opens Contacts and polls until it answers, through launch timeouts and cold starts', () => {
    const opened = []
    let nameTries = 0
    const result = ensureContactsAppReady({
      attempts: 8,
      intervalMs: 1,
      openRetryEvery: 4,
      sleep: () => {},
      openApp: (name) => { opened.push(name) },
      run: (script) => {
        if (!script.includes('get name')) return { ok: false, kind: 'timeout', error: HANG, output: '' }
        nameTries += 1
        if (nameTries < 6) return { ok: false, kind: 'app_not_running', error: "Application isn't running. (-600)", output: '' }
        return { ok: true, output: 'Contacts', kind: null }
      }
    })
    expect(result.ok).toBe(true)
    expect(nameTries).toBe(6)
    expect(opened[0]).toBe('Contacts')
    expect(opened.length).toBeGreaterThanOrEqual(2)
  })

  it('gives up within its time budget as app not running, and keeps an attribution deny as that', () => {
    let t = 0
    let calls = 0
    const stopped = ensureContactsAppReady({
      attempts: 16, intervalMs: 1, budgetMs: 50, launchTimeoutMs: 20, readyTimeoutMs: 20, openRetryEvery: 0,
      sleep: () => {}, openApp: () => {}, now: () => t,
      run: () => {
        t += 30
        calls += 1
        return { ok: false, kind: 'timeout', error: HANG, output: '' }
      }
    })
    expect(stopped).toMatchObject({ ok: false, kind: 'app_not_running' })
    expect(calls).toBeLessThan(16)
    const denied = ensureContactsAppReady({
      attempts: 3, sleep: () => {}, openApp: () => {},
      run: () => ({ ok: false, kind: 'attribution', error: 'Can\'t get application "Contacts". (-1728)', output: '' })
    })
    expect(denied).toMatchObject({ ok: false, kind: 'attribution' })
  })

  it('reports a cold launch as app not running and a deny as TCC', () => {
    const cold = contactsAdd({ first_name: 'Ada' }, {
      ...noOpen,
      attempts: 1,
      sleep: () => {},
      run: () => ({ ok: false, kind: 'app_not_running', error: "Contacts got an error: Application isn't running. (-600)", output: '' })
    })
    expect(cold.message).toContain(CONTACTS_APP_NOT_RUNNING_GUIDANCE)
    expect(cold.message).not.toContain(CONTACTS_TCC_GUIDANCE)
    alwaysThrow('Not authorized to send Apple events to Contacts. (-1743)')
    const denied = contactsAdd({ first_name: 'Ada' }, { ...noOpen, attempts: 1, sleep: () => {} })
    expect(denied.message).toContain(CONTACTS_TCC_GUIDANCE)
    expect(denied.message).not.toContain(CONTACTS_APP_NOT_RUNNING_GUIDANCE)
    expect([cold.ok, denied.ok]).toEqual([false, false])
  })

  it('opens only an allowed app, by argv without a shell', () => {
    const spawn = vi.fn(() => ({ status: 0, stdout: '', stderr: '', error: null }))
    for (const name of ['Contacts; rm -rf /', '../Mail']) {
      expect(() => safeOpenApp(name, { spawn }), name).toThrow('not allowed')
    }
    expect(spawn).not.toHaveBeenCalled()
    safeOpenApp('Contacts', { spawn })
    expect(spawn.mock.calls[0].slice(0, 2)).toEqual(['open', ['-a', 'Contacts']])
    expect(spawn.mock.calls[0][2].shell).toBe(false)
  })
})

describe('write tools', () => {
  it('lists every write with dry_run and confirm, and nothing for Reminders or the probes', () => {
    const names = WRITE_TOOL_DEFINITIONS.map((t) => t.name)
    expect([...names].sort()).toEqual([...WRITE_TOOL_NAMES].sort())
    for (const tool of WRITE_TOOL_DEFINITIONS) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/)
      expect(tool.inputSchema.type).toBe('object')
      expect(tool.inputSchema.properties, tool.name).toBeTypeOf('object')
      expect(tool.description, tool.name).toBeTypeOf('string')
      if (tool.name !== 'calendar_list_calendars') {
        expect(Object.keys(tool.inputSchema.properties), tool.name).toEqual(expect.arrayContaining(['dry_run', 'confirm']))
      }
    }
    expect(names.some((n) => /reminder|probe/.test(n))).toBe(false)
    expect(executeWriteToolLocally('contacts_remove', { contact_id: 'ABCD-1234:ABPerson' })).toMatchObject({ planned: true })
    for (const name of ['reminders_add', 'mail_automation_probe', 'messages_automation_probe']) {
      expect(executeWriteToolLocally(name, {}), name).toMatchObject({ ok: false, unsupported: true })
    }
    expect(osascript).not.toHaveBeenCalled()
  })

  it('sends a write to the daemon, or runs it here when there is none or it declines', async () => {
    expect(await dispatchWriteTool('mail_automation_probe', {})).toMatchObject({ ok: false })
    const answered = vi.fn(async () => ({ delivered: true, response: { ok: true, message: 'daemon' } }))
    const rows = [
      [{ indexerMode: true, probe: vi.fn() }, 'local'],
      [{ indexerMode: false, probe: async () => true, request: answered }, 'daemon'],
      [{ indexerMode: false, probe: async () => true, request: async () => ({ delivered: false, mayHaveStarted: false, error: 'ECONNREFUSED' }) }, 'local'],
      [{ indexerMode: false, probe: async () => true, request: async () => ({ delivered: true, response: { ok: false, unsupported: true, sendStarted: false, message: MAIL_GUI_SCRIPTING_GUIDANCE } }) }, 'local']
    ]
    for (const [deps, ran] of rows) {
      const result = await dispatchWriteTool('mail_send', ONE, { ...deps, runLocally: () => ({ ok: true, message: 'local' }) })
      expect(result.message).toBe(ran)
    }
    expect(rows[0][0].probe).not.toHaveBeenCalled()
  })

  it('adds host advice to a permission failure and to nothing else', async () => {
    const run = (tool, message, extra = {}, probe = async () => false) => dispatchWriteTool(tool, {}, {
      indexerMode: false,
      probe,
      request: async () => ({ delivered: false, response: null, error: 'ECONNREFUSED' }),
      runLocally: () => ({ ok: false, message, ...extra })
    })
    for (const guidance of [CONTACTS_TCC_GUIDANCE, CALENDAR_TCC_GUIDANCE, MESSAGES_TCC_GUIDANCE, ATTRIBUTION_GUIDANCE, 'Not authorized to send Apple events to Contacts. (-1743)']) {
      const result = await run('contacts_add', `contacts_add failed — ${guidance}`)
      expect(result.ok).toBe(false)
      expect(result.message).toContain('Do not start apple-tools-indexer')
    }
    const live = await run('contacts_add', `contacts_add failed — ${CONTACTS_TCC_GUIDANCE}`, {}, async () => true)
    expect(live.message).toContain('indexer daemon was reachable')
    for (const [tool, message, extra] of [
      ['mail_reply', `mail_reply failed — ${MAIL_SEND_TIMEOUT_GUIDANCE}`],
      ['calendar_remove', 'calendar_remove failed — Calendar.app delete timed out. codes=ETIMEDOUT', { suppressTccAdvice: true }]
    ]) {
      expect((await run(tool, message, extra)).message).toBe(message)
    }
  })
})

describe('write smoke script', () => {
  it('writes nothing unless asked with --apply, and only through the daemon unless told otherwise', () => {
    expect(parseSmokeArgs([])).toEqual({ apply: false, keep: false, allowLocal: false, calendar: null })
    expect(parseSmokeArgs(['--apply', '--keep', '--allow-local', '--calendar=Work'])).toEqual({ apply: true, keep: true, allowLocal: true, calendar: 'Work' })
    const rows = [
      [{ apply: true, bridgeUp: true }, true, 'daemon'],
      [{ apply: true, bridgeUp: false }, false],
      [{ apply: true, bridgeUp: false, allowLocal: true }, true, 'local'],
      [{ apply: true, bridgeUp: false, indexerMode: true }, true, 'local'],
      [{ apply: false, bridgeUp: false }, true]
    ]
    for (const [input, proceed, where] of rows) {
      const route = resolveSmokePath({ allowLocal: false, indexerMode: false, ...input })
      expect(route.proceed, JSON.stringify(input)).toBe(proceed)
      if (where) expect(route.path).toBe(where)
    }
    expect(planMailSmokeTouch({ apply: false, daemonPath: false })).toMatchObject({ useMailDraft: false })
    for (const severity of [mailProbeSeverity, messagesProbeSeverity, calendarListSeverity]) {
      expect([severity(false), severity(true)], severity.name).toEqual(['warning', 'error'])
    }
    expect(mailDraftSmokeArgs('20260920143000').to[0]).toContain('atm-mail-probe-')
  })

  it('cleans up with the ids it created and schedules its event far from real appointments', () => {
    expect(extractContactId('contact_id: ABCD-1234:ABPerson name: Ada')).toBe('ABCD-1234:ABPerson')
    expect(extractContactId('contacts_add failed')).toBeNull()
    expect(extractEventId('event_id: EVT-UID-1 calendar: Work')).toBe('EVT-UID-1')
    expect(extractEventKitId('eventkit_id: 9B7A:7F95 calendar: Calendar')).toBe('9B7A:7F95')
    expect(pickSmokeCalendar([{ name: 'iCloud', writable: true, local: false }, { name: 'Home', writable: true, local: true }], null).name).toBe('Home')
    const now = new Date(2026, 8, 20, 12, 0, 0)
    expect(new Date(smokeEventWindow(now).start).getTime() - now.getTime()).toBeGreaterThan(300 * 24 * 60 * 60 * 1000)
  })
})
