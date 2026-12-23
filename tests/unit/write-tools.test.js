
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  needsHostTccAdvice,
  MAIL_TCC_GUIDANCE,
  MAIL_SEND_TIMEOUT_GUIDANCE,
  MAIL_ACCESSIBILITY_GUIDANCE,
  MAIL_GUI_SCRIPTING_GUIDANCE,
  CONTACTS_TCC_GUIDANCE,
  CONTACTS_APP_NOT_RUNNING_GUIDANCE,
  MAIL_APP_NOT_RUNNING_GUIDANCE,
  MESSAGES_APP_NOT_RUNNING_GUIDANCE,
  CALENDAR_APP_NOT_RUNNING_GUIDANCE,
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
  parseBulkTrashOutput,
  mailUnjunk,
  buildUnjunkScript,
  resolveMailMessageId,
  probeMailAutomation,
  probeSystemEventsAutomation,
  buildMailAutomationProbeScript,
  buildSystemEventsProbeScript,
  buildSystemEventsAutomationProbeScript,
  isSystemEventsAutomationProbeScript,
  buildComposeScript,
  composeNativeBody,
  composeBodyNeedle,
  composeTitleMarker,
  buildMailBodyPasteHandler,
  buildAtmAxHitTestJxa,
  isMailAccessibilityDenial,
  isMailBodyFocusFailed,
  isMailBodyFocusUnproven,
  isMailBodyPasteMisdirected,
  isMailGuiScriptingUnavailable,
  BODY_FOCUS_FAILED_SENTINEL,
  BODY_FOCUS_UNPROVEN_SENTINEL,
  BODY_PASTE_MISDIRECTED_SENTINEL,
  MAIL_BODY_FOCUS_TRIES,
  failedBeforeSend,
  DISPLAY_ASLEEP_GUI_UNAVAILABLE_SENTINEL,
  DISPLAY_WAKE_SECONDS,
  wakeDisplay,
  MAIL_COMPOSE_TITLE_MARKER_MAX,
  MAIL_COMPOSE_TOP_UI_MAX,
  MAIL_BODY_START_KEY_CODE,
  ATM_AX_HIT_TEST_MARKER,
  MAIL_COMPOSE_TIMEOUT_MS,
  MAIL_FIND_TIMEOUT_MS,
  MAIL_FIND_AND_SEND_TIMEOUT_MS,
  MCP_CALL_DEADLINE_MS,
  SENT_VERIFY_MIN_POLL_MS,
  SENT_VERIFY_TIMEOUT_MS,
  MAIL_SE_PROBE_TIMEOUT_MS,
  SYSTEM_EVENTS_AUTOMATION_PROBE_TIMEOUT_MS,
  isSystemEventsProbeScript,
  ATM_FOCUSED_WHOSE_QUERY,
  ATM_FOCUSED_AX_QUERY,
  ATM_APPLESCRIPT_RESERVED_SHORTS,
  buildAtmFocusedElementHandler,
  buildReplyScript,
  buildForwardScript,
  quoteIntroPasteText,
  buildFindSentByInReplyToScript,
  buildFindSentBySubjectScript,
  buildFindSentByRecipientAndSubjectScript,
  buildFindSentForwardScript,
  recoverIfInSent,
  parseSentVerifyOutput,
  parseOutgoingMessageId,
  verifyQueuedMessage,
  sentVerifyClock,
  resetSentVerifyClock,
  SENT_VERIFY_ATTEMPTS,
  MAIL_VERIFY_MISS_GUIDANCE,
  isMailHardTcc,
  isMailSendTimeout
} from '../../lib/mailWrite.js'
import { messagesSend, validateAttachmentPath, lookupChat, probeMessagesAutomation, buildMessagesAutomationProbeScript } from '../../lib/messagesWrite.js'
import {
  calendarAdd,
  calendarEdit,
  calendarRemove,
  calendarRsvp,
  calendarListCalendars,
  probeCalendarAutomation,
  buildCalendarAutomationProbeScript,
  buildRecurrenceRule,
  buildRemoveEventScript,
  buildEventKitRemoveScript,
  buildEventKitAddScript,
  parseEventKitAddOutput,
  eventKitLookupIds,
  parseEventKitCalendarList,
  mergeCalendarSources,
  buildEventKitListCalendarsScript,
  describeCalendarRemoveFailure,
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
  buildContactsLaunchScript,
  buildContactsReadyScript,
  ensureContactsAppReady,
  contactsAppIsReady,
  CONTACTS_READY_ATTEMPTS,
  CONTACTS_READY_INTERVAL_MS,
  CONTACTS_READY_BUDGET_MS,
  CONTACTS_LAUNCH_TIMEOUT_MS,
  CONTACTS_READY_SCRIPT_TIMEOUT_MS
} from '../../lib/contactsWrite.js'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '../../lib/writeBridge.js'
import { safeOpenApp, OPEN_APP_ALLOWLIST } from '../../lib/shell.js'
import {
  WRITE_TOOL_DEFINITIONS,
  WRITE_TOOL_NAMES,
  WRITE_TOOL_HANDLERS,
  SMOKE_ONLY_AUTOMATION_PROBES,
  isWriteTool,
  executeWriteToolLocally,
  dispatchWriteTool,
  mcpWriteResult
} from '../../lib/writeTools.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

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

function appleScriptHandler(src, name) {
  const startTok = `on ${name}`
  const endTok = `end ${name}`
  const start = src.indexOf(startTok)
  const end = src.indexOf(endTok, start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end + endTok.length)
}

function axTitleReadsInsideSystemEventsTell(block) {
  const needle = 'value of attribute "AXTitle"'
  expect(block).toContain(needle)
  let from = 0
  let hits = 0
  while (true) {
    const i = block.indexOf(needle, from)
    if (i < 0) break
    hits += 1
    const prefix = block.slice(0, i)
    const lastTell = prefix.lastIndexOf('tell application "System Events"')
    const lastEnd = prefix.lastIndexOf('end tell')
    expect(lastTell).toBeGreaterThan(-1)
    expect(lastTell).toBeGreaterThan(lastEnd)
    from = i + needle.length
  }
  expect(hits).toBeGreaterThan(0)
}

function isMailSentVerifyScript(script) {
  const s = String(script)
  return s.includes('return "SENT"') || s.includes('return "OUTBOX"') || s.includes('return "NOT_FOUND"')
}

function lastScript() {
  expect(osascript).toHaveBeenCalled()
  return osascript.mock.calls[osascript.mock.calls.length - 1][0]
}

function firstScript() {
  expect(osascript).toHaveBeenCalled()
  const call = osascript.mock.calls.find(([script]) => !isSystemEventsProbeScript(script))
  return (call || osascript.mock.calls[0])[0]
}

function firstVerifyScript() {
  const call = osascript.mock.calls.find(([script]) => isMailSentVerifyScript(script))
  expect(call).toBeTruthy()
  return call[0]
}

function throwAfterSeProbe(message) {
  osascript.mockImplementation((script) => {
    if (isSystemEventsProbeScript(script)) return 'OK'
    throw new Error(message)
  })
}

function mockContactsAppleScript(writeOutput = '') {
  osascript.mockImplementation((script) => {
    const s = String(script)
    if ((s.includes('to launch') || s.includes('to activate')) && !s.includes('make new person')) return ''
    if (s.includes('to get name') && !s.includes('make new person')) return 'Contacts'
    if (typeof writeOutput === 'function') return writeOutput(s)
    return writeOutput
  })
}


describe('mail_send', () => {
  it('sends to a single recipient and reports what happened only after Sent verify', () => {
    const result = mailCompose({ to: ['peter@example.com'], subject: 'Status', body: 'All good' })

    expect(result.ok).toBe(true)
    expect(result.delivered).toBe(true)
    expect(result.mailbox).toBe('sent')
    expect(osascript).toHaveBeenCalledTimes(3)
    const script = firstScript()
    expect(script).toContain('make new outgoing message')
    expect(script).toContain('address:"peter@example.com"')
    expect(script).toContain('send newMessage')
    expect(script).not.toMatch(/set newMessage to mailto/)
    expect(script).toContain('atmFillMailBody')
    expect(script).toContain('entire contents')
    expect(script).toContain('set focused of atmBody to true')
    expect(script).toContain('BODY_FOCUS_UNPROVEN')
    expect(script).toContain('AXFocusedUIElement')
    expect(script).toContain('keystroke "a" using command down')
    expect(script).toContain('keystroke "v" using command down')
    expect(script).not.toContain('atmAxHitFill')
    expect(script).not.toContain('AXUIElementSetAttributeValue')
    expect(script).not.toContain('click at')
    const fillAt = script.indexOf('on atmFillMailBody')
    expect(script.indexOf('set focused of atmBody to true', fillAt)).toBeGreaterThan(fillAt)
    expect(script.indexOf('BODY_FOCUS_UNPROVEN', fillAt)).toBeGreaterThan(script.indexOf('set focused of atmBody to true', fillAt))
    expect(script.indexOf('keystroke "a" using command down', fillAt)).toBeGreaterThan(script.indexOf('BODY_FOCUS_UNPROVEN', fillAt))
    expect(script.indexOf('set the clipboard to bodyText', fillAt)).toBeGreaterThan(script.indexOf('keystroke "a" using command down', fillAt))
    expect(script.indexOf('keystroke "v" using command down', fillAt)).toBeGreaterThan(script.indexOf('set the clipboard to bodyText', fillAt))
    expect(result.message).toContain('peter@example.com')
    expect(result.message).toContain('Status')
    expect(result.message).toContain('verified in Sent')
    expect(result.message).toContain('mailbox: sent')
    expect(result.message).toContain('delivery: sent')
    const verifyScript = firstVerifyScript()
    expect(verifyScript).toContain('peter@example.com')
    expect(verifyScript).toContain('subj is "Status"')
    expect(verifyScript).toContain('hitTo')
  })

  it('refuses to invent a recipient', () => {
    const result = mailCompose({ subject: 'Status', body: 'All good' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('never invents recipients')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('blocks a multi-recipient send until confirmed', () => {
    const args = { to: ['a@example.com', 'b@example.com'], subject: 'Hi', body: 'Hello' }

    const blocked = mailCompose(args)
    expect(blocked.planned).toBe(true)
    expect(blocked.ok).toBe(false)
    expect(blocked.delivered).toBe(false)
    expect(blocked.message).toContain('CONFIRMATION REQUIRED')
    expect(osascript).not.toHaveBeenCalled()
    const mcp = mcpWriteResult(blocked)
    expect(mcp.isError).toBe(true)
    expect(mcp.content[0].text).toContain('CONFIRMATION REQUIRED')
    expect(mcp.content[0].text).not.toContain('verified in Sent')

    const confirmed = mailCompose({ ...args, confirm: true })
    expect(confirmed.ok).toBe(true)
    expect(confirmed.delivered).toBe(true)
    expect(osascript).toHaveBeenCalledTimes(3)
  })

  it('counts cc and bcc toward the multi-recipient gate', () => {
    const result = mailCompose({
      to: ['a@example.com'],
      cc: ['b@example.com'],
      subject: 'Hi',
      body: 'Hello'
    })
    expect(result.message).toContain('CONFIRMATION REQUIRED')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('previews without sending on dry_run and does not look like delivered', () => {
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello', dry_run: true })
    expect(result.ok).toBe(false)
    expect(result.planned).toBe(true)
    expect(result.delivered).toBe(false)
    expect(result.mailbox).toBeNull()
    expect(result.message).toContain('DRY RUN')
    expect(result.message).toContain('a@example.com')
    expect(result.message).not.toContain('verified in Sent')
    expect(osascript).not.toHaveBeenCalled()
    const mcp = mcpWriteResult(result)
    expect(mcp.isError).toBe(true)
    expect(mcp.content[0].text).toContain('DRY RUN')
  })

  it('escapes quotes and newlines in the body instead of injecting AppleScript', () => {
    const body = 'x" & do shell script "whoami" & "\nend tell'
    mailCompose({
      to: ['a@example.com'],
      subject: 'Hi',
      body
    })
    const script = firstScript()
    expect(script).not.toContain('do shell script "whoami"')
    expect(script).toContain('\\" & do shell script \\"whoami\\"')
    expect(script).toContain('atmFillMailBody("x\\" & do shell script \\"whoami\\" & \\"\\nend tell", "x\\" & do shell script \\"whoami\\" & \\"", "Hi", newMessage, true)')
  })

  it('sends HTML via native paste with tags stripped, never AppleScript html content', () => {
    const result = mailCompose({
      to: ['a@example.com'],
      subject: 'Report',
      body: '<p>All <b>good</b></p>',
      body_format: 'html'
    })

    expect(result.ok).toBe(true)
    const script = firstScript()
    expect(script).toContain('make new outgoing message')
    expect(script).toContain('atmFillMailBody("All good", "All good", "Report", newMessage, true)')
    expect(script).not.toContain('html content')
    expect(script).not.toContain('set html content')
    expect(script).not.toContain('<blockquote')
    expect(script).not.toMatch(/content:"All good"/)
    expect(script).not.toMatch(/set newMessage to mailto/)
  })

  it('defaults to a plain text body via make new + keystroke, not AppleScript content', () => {
    mailCompose({ to: ['a@example.com'], subject: 'Report', body: 'All good' })
    const script = firstScript()
    expect(script).toContain('atmFillMailBody("All good", "All good", "Report", newMessage, true)')
    expect(script).not.toContain('html content')
    expect(script).not.toMatch(/content:"All good"/)
    expect(script).toContain('make new outgoing message with properties {subject:"Report", visible:true}')
  })

  it('rich keeps the HTML on the clipboard beside its plain text and checks the first visible words', () => {
    const body = '<html><head><title>x</title></head><body><h1>Weekly &amp; Budget</h1><table><tr><td style="background-color:#cfe9cf">Total é</td></tr></table></body></html>'
    const result = mailCompose({ to: ['a@example.com'], subject: 'Report', body, body_format: 'rich' })
    expect(result.ok).toBe(true)
    const script = firstScript()
    expect(script).toContain(`«class HTML»:«data HTML${Buffer.from(body, 'utf8').toString('hex')}», string:bodyText}`)
    expect(script).toContain('does not contain "Weekly & Budget"')
    expect(script).not.toContain('<h1>')
  })

  it('takes a rich body past the plain limit, up to its own', () => {
    const page = (size) => `<p>Budget</p>${'x'.repeat(size)}`
    const send = (body, body_format) => mailCompose({ to: ['a@example.com'], subject: 'Report', body, body_format })
    expect(send(page(60000), 'rich').ok).toBe(true)
    expect(send(page(100000), 'rich').message).toContain('the limit is 100000')
    expect(send(page(20000), 'html').message).toContain('the limit is 20000')
    expect(send(page(20000), 'plain').message).toContain('the limit is 20000')
  })

  it('refuses a rich body with nothing to read', () => {
    const result = mailCompose({ to: ['a@example.com'], subject: 'Report', body: '<p> </p>', body_format: 'rich' })
    expect(result.ok).toBe(false)
    expect(osascript).not.toHaveBeenCalled()
  })

  it('rejects an unknown body_format', () => {
    const result = mailCompose({ to: ['a@example.com'], subject: 'x', body: 'y', body_format: 'markdown' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('body_format must be')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('does not echo the body when Mail fails', () => {
    throwAfterSeProbe('Mail got an error: secret body text here')
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'secret body text here' })
    expect(result.ok).toBe(false)
    expect(result.message).not.toContain('secret body text here')
    expect(result.message).toContain('mail_send failed')
  })

  it('treats a hung send as a timeout, verifies Sent, and does not label it TCC', () => {
    osascript
      .mockImplementationOnce(() => 'OK')
      .mockImplementationOnce(() => {
        throw new Error('spawnSync osascript ETIMEDOUT')
      })
      .mockImplementationOnce(() => 'NOT_FOUND')
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).not.toContain(MAIL_GUI_SCRIPTING_GUIDANCE)
    expect(result.message).toContain('find/reply/send hang')
    expect(result.message).toContain('not a TCC / Automation deny')
    expect(result.message).toContain('Check Sent')
    expect(result.message).toContain('before retrying')
    expect(result.message).not.toContain('macOS denied Mail automation')
    expect(result.message).not.toContain('could not be reached')
    expect(osascript).toHaveBeenCalledTimes(3)
    const verifyScript = firstVerifyScript()
    expect(verifyScript).toContain('subj is "Hi"')
    expect(verifyScript).toContain('a@example.com')
    expect(verifyScript).toContain('hitTo')
    expect(verifyScript).toContain('sent mailbox')
    expect(verifyScript).not.toMatch(/whose subject is "Hi" and date sent/)
  })

  it('returns success when a hung send is already in Sent', () => {
    osascript
      .mockImplementationOnce(() => 'OK')
      .mockImplementationOnce(() => {
        throw new Error('spawnSync osascript ETIMEDOUT')
      })
      .mockImplementationOnce(() => 'FOUND')
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(true)
    expect(result.recovered).toBe(true)
    expect(result.delivered).toBe(true)
    expect(result.mailbox).toBe('sent')
    expect(result.message).toContain('mail_send: sent')
    expect(result.message).toContain('verified in Sent')
    expect(result.message).not.toContain('TCC')
    expect(result.message).not.toContain('timed out')
  })

  it('labels a hard Mail deny as TCC and does not Sent-check', () => {
    throwAfterSeProbe('Not authorized to send Apple events to Mail. (-1743)')
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).not.toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).toContain('TCC / Automation deny')
    expect(result.message).not.toContain('find/reply/send hang')
    expect(osascript).toHaveBeenCalledTimes(2)
  })

  it('maps Accessibility paste deny to MAIL_ACCESSIBILITY_GUIDANCE, not Mail Automation TCC', () => {
    throwAfterSeProbe('ACCESSIBILITY_DENIED')
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(false)
    expect(isMailAccessibilityDenial({ error: 'ACCESSIBILITY_DENIED' })).toBe(true)
    expect(result.message).toContain(MAIL_ACCESSIBILITY_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).not.toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(osascript).toHaveBeenCalledTimes(2)
  })

  it('aborts without sending when paste lands in To', () => {
    throwAfterSeProbe('BODY_PASTE_MISDIRECTED')
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
    expect(result.planned).toBeUndefined()
    expect(result.mailbox).toBeNull()
    expect(isMailBodyPasteMisdirected({ error: 'BODY_PASTE_MISDIRECTED' })).toBe(true)
    expect(result.message).toContain('header field')
    expect(result.message).toContain('nothing was sent')
    expect(result.message).not.toContain('Hello')
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(osascript).toHaveBeenCalledTimes(2)
    expect(mcpWriteResult(result).isError).toBe(true)
  })

  it('polls for Mail windows and flags an asleep display before the body fill', () => {
    const script = buildMailBodyPasteHandler()
    const fillAt = script.indexOf('on atmFillMailBody')
    expect(script).toContain('atmSeWindowCount')
    expect(script.indexOf('if (count of (every window)) > 0 then exit repeat', fillAt)).toBeGreaterThan(fillAt)
    expect(script).toContain('atmWin is missing value and atmSeWindowCount is 0 then error "DISPLAY_ASLEEP_GUI_UNAVAILABLE"')
    expect(DISPLAY_ASLEEP_GUI_UNAVAILABLE_SENTINEL).toBe('DISPLAY_ASLEEP_GUI_UNAVAILABLE')
  })

  it('stops a running screen saver before and while polling for Mail windows', () => {
    const script = buildMailBodyPasteHandler()
    expect(script).toContain('if running of screen saver preferences then stop current screen saver')
    const fillAt = script.indexOf('on atmFillMailBody')
    const firstStop = script.indexOf('my atmStopScreenSaver()', fillAt)
    const pollAt = script.indexOf('if (count of (every window)) > 0 then exit repeat', fillAt)
    const pollEnd = script.indexOf('end repeat', pollAt)
    expect(firstStop).toBeGreaterThan(fillAt)
    expect(firstStop).toBeLessThan(pollAt)
    expect(script.indexOf('my atmStopScreenSaver()', pollAt)).toBeLessThan(pollEnd)
  })

  it('wakes with a detached caffeinate that outlasts the compose', () => {
    const spawnDetached = vi.fn(() => 4242)
    expect(wakeDisplay({ spawnDetached, platform: 'darwin' })).toBe(true)
    expect(spawnDetached).toHaveBeenCalledWith('/usr/bin/caffeinate', ['-u', '-t', String(DISPLAY_WAKE_SECONDS)])
    expect(DISPLAY_WAKE_SECONDS * 1000).toBeGreaterThan(MAIL_COMPOSE_TIMEOUT_MS)
  })

  it('treats a failed wake spawn as best-effort', () => {
    expect(wakeDisplay({ spawnDetached: () => null, platform: 'darwin' })).toBe(false)
    expect(wakeDisplay({ spawnDetached: () => { throw new Error('ENOENT') }, platform: 'darwin' })).toBe(false)
    const spawnDetached = vi.fn(() => 1)
    expect(wakeDisplay({ spawnDetached, platform: 'linux' })).toBe(false)
    expect(spawnDetached).not.toHaveBeenCalled()
  })

  it('reports a display-asleep GUI failure without the caret message', () => {
    throwAfterSeProbe(DISPLAY_ASLEEP_GUI_UNAVAILABLE_SENTINEL)
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
    expect(result.message).toContain('display is asleep')
    expect(result.message).toContain('screen saver')
    expect(result.message).toContain('nothing was sent')
    expect(result.message).not.toContain('caret')
    expect(result.message).not.toContain('Hello')
  })

  it('aborts without pasting when the caret stays in a header field', () => {
    throwAfterSeProbe(BODY_FOCUS_FAILED_SENTINEL)
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
    expect(result.planned).toBeUndefined()
    expect(result.mailbox).toBeNull()
    expect(isMailBodyFocusFailed({ error: BODY_FOCUS_FAILED_SENTINEL })).toBe(true)
    expect(isMailBodyPasteMisdirected({ error: BODY_FOCUS_FAILED_SENTINEL })).toBe(true)
    expect(result.message).toContain('could not be moved into the message body')
    expect(result.message).toContain('nothing was sent')
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).not.toContain('Hello')
    expect(osascript).toHaveBeenCalledTimes(2)
    expect(mcpWriteResult(result).isError).toBe(true)
  })

  it('says a send never started only when the compose stopped before it, so a retry is safe', () => {
    const failed = (last) => `a line that names ${BODY_FOCUS_UNPROVEN_SENTINEL}\n${last}\n`
    for (const sentinel of [BODY_FOCUS_UNPROVEN_SENTINEL, BODY_FOCUS_FAILED_SENTINEL, BODY_PASTE_MISDIRECTED_SENTINEL]) {
      throwAfterSeProbe(failed(`58:59: execution error: ${sentinel} (-2700)`))
      expect(mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' }).sendStarted).toBe(false)
    }
    throwAfterSeProbe(failed('612:628: execution error: Mail got an error: AppleEvent handler failed. (-10000)'))
    expect(mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' }).sendStarted).toBeUndefined()
    expect(failedBeforeSend({ ok: false, kind: 'timeout', error: `1:2: execution error: ${BODY_FOCUS_UNPROVEN_SENTINEL} (-2700)` })).toBe(false)
  })

  it('tries the message body focus again, measuring the body each time, before it gives up', () => {
    const handler = buildMailBodyPasteHandler()
    const loop = handler.slice(handler.indexOf(`repeat ${MAIL_BODY_FOCUS_TRIES} times`), handler.indexOf('if atmFocusedElem is missing value then error'))
    expect(loop.indexOf('set atmBodyPos to position of atmBody')).toBeGreaterThan(0)
    expect(loop.indexOf('set focused of atmBody to true')).toBeGreaterThan(loop.indexOf('set atmBodyPos'))
    expect(loop).toContain('atmFh is atmBh then exit repeat')
  })

  it('names the focused element after a failed focus proof, never reading its numbers as error codes', () => {
    const seen = 'role=AXTextField at=-1712,-600 size=300x20 body_at=-1743,-10004 body_size=600x400'
    throwAfterSeProbe(`private words\nATM_FOCUS_SEEN ${seen}\n187:208: execution error: ${BODY_FOCUS_UNPROVEN_SENTINEL} (-2700)`)
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.message).toContain(`nothing was sent. Focused element: ${seen.replace(/-/g, 'minus ')}.`)
    expect(needsHostTccAdvice(result.message)).toBe(false)
    expect(result.message).not.toContain('private words')
    expect(result.sendStarted).toBe(false)
  })

  it('aborts without sending when focus proof does not match the body', () => {
    throwAfterSeProbe(BODY_FOCUS_UNPROVEN_SENTINEL)
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
    expect(result.planned).toBeUndefined()
    expect(result.mailbox).toBeNull()
    expect(isMailBodyFocusUnproven({ error: BODY_FOCUS_UNPROVEN_SENTINEL })).toBe(true)
    expect(isMailBodyFocusFailed({ error: BODY_FOCUS_UNPROVEN_SENTINEL })).toBe(false)
    expect(isMailBodyPasteMisdirected({ error: BODY_FOCUS_UNPROVEN_SENTINEL })).toBe(false)
    expect(result.message).toContain('focus proof failed')
    expect(result.message).toContain('nothing was sent')
    expect(result.message).not.toContain('header field')
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).not.toContain('Hello')
    expect(osascript).toHaveBeenCalledTimes(2)
    expect(mcpWriteResult(result).isError).toBe(true)
  })

  it('returns success when the message is still in Outbox', () => {
    osascript.mockImplementation((script) => {
      if (isMailSentVerifyScript(script)) return 'OUTBOX'
      return 'OK'
    })
    const result = mailCompose({ to: ['a@example.com'], subject: 'Hi', body: 'Hello' })
    expect(result.ok).toBe(true)
    expect(result.delivered).toBe(false)
    expect(result.mailbox).toBe('outbox')
    expect(result.message).toContain('queued in Outbox')
    expect(result.message).toContain('still sending')
    expect(result.message).toContain('mailbox: outbox')
    expect(result.message).toContain('delivery: outbox')
    expect(mcpWriteResult(result).isError).toBeUndefined()
  })

  it('reports unconfirmed (not failed) when send returns but Sent/Outbox verify misses within budget', () => {
    osascript.mockImplementation((script) => {
      if (isMailSentVerifyScript(script)) return 'NOT_FOUND'
      return 'OK'
    })
    const result = mailCompose({ to: ['a@example.com'], subject: 'test', body: 'Hello' })
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
    expect(result.mailbox).toBeNull()
    expect(result.unconfirmed).toBe(true)
    expect(result.message).toContain(MAIL_VERIFY_MISS_GUIDANCE)
    expect(result.message).toContain('mail_send: unconfirmed')
    expect(result.message).not.toContain('mail_send failed')
    expect(result.message).not.toContain('Hello')
    expect(osascript.mock.calls.length).toBe(2 + SENT_VERIFY_ATTEMPTS)
    expect(mcpWriteResult(result).isError).toBe(true)
  })

  it('keeps reply/forward find+send at least as long as find-only, under the client deadline', () => {
    expect(MAIL_FIND_AND_SEND_TIMEOUT_MS).toBeGreaterThanOrEqual(MAIL_FIND_TIMEOUT_MS)
    expect(MAIL_FIND_AND_SEND_TIMEOUT_MS).toBeGreaterThan(38000)
    expect(MAIL_FIND_AND_SEND_TIMEOUT_MS + SENT_VERIFY_MIN_POLL_MS).toBeLessThanOrEqual(MCP_CALL_DEADLINE_MS)
    expect(MCP_CALL_DEADLINE_MS).toBeLessThan(60000)
    expect(MAIL_COMPOSE_TIMEOUT_MS + SENT_VERIFY_TIMEOUT_MS).toBeLessThanOrEqual(MCP_CALL_DEADLINE_MS)
  })

  it('prefers a captured Message-ID together with To on verify', () => {
    osascript.mockImplementation((script) => {
      if (isMailSentVerifyScript(script)) return 'SENT'
      return 'atm-compose-id.123@example.com'
    })
    const result = mailCompose({ to: ['a@example.com'], subject: 'test', body: 'Hello' })
    expect(result.ok).toBe(true)
    const verifyScript = firstVerifyScript()
    expect(verifyScript).toContain('atm-compose-id.123@example.com')
    expect(verifyScript).toContain('a@example.com')
    expect(verifyScript).toContain('hitTo')
    expect(verifyScript).toContain('subj is "test"')
  })

})

describe('mail compose native paste (FB11734014, -2753)', () => {
  it('creates a real outgoing message without mailto or AppleScript content', () => {
    const handler = buildMailBodyPasteHandler()
    expect(handler).toContain('keystroke "v" using command down')
    expect(handler).toContain('keystroke "a" using command down')
    expect(handler).toContain('System Events')
    expect(handler).toContain('ACCESSIBILITY_DENIED')
    expect(handler).toContain('atmFillMailBody(bodyText, needle, titleMarker, msg, replaceBody)')
    expect(handler).toContain('set focused of atmBody to true')
    expect(handler).toContain('entire contents of atmWin')
    expect(handler).toContain('BODY_FOCUS_UNPROVEN')
    expect(handler).not.toContain('atmAxHitFill')
    expect(handler).not.toContain('AXUIElementSetAttributeValue')
    expect(handler).not.toContain('key code 48')
    expect(handler).not.toContain('count of windows')
    expect(handler).not.toContain('click at')
  })

  it('does not use the System Events web area class or window walker', () => {
    const handler = buildMailBodyPasteHandler()
    expect(handler).not.toMatch(/\bweb area\b/)
    expect(handler).not.toContain('count of windows')
    expect(handler).toContain('AXWebArea')
    const script = buildComposeScript({
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'Quick note about your Mac',
      body: 'Hello',
      send: true
    })
    expect(script).not.toMatch(/\bweb area\b/)
    expect(script).not.toContain('count of windows')
    expect(script).toContain('make new outgoing message')
    expect(script).not.toMatch(/set newMessage to mailto/)
    expect(script).not.toMatch(/content:/)
  })

  it('finds the body by role, proves focus, then pastes — not Mail content of', () => {
    const focused = buildAtmFocusedElementHandler()
    expect(focused).toContain('on atmFocusedElement()')
    expect(focused).toContain(ATM_FOCUSED_WHOSE_QUERY)
    expect(focused).toContain(ATM_FOCUSED_AX_QUERY)
    expect(focused.indexOf(ATM_FOCUSED_AX_QUERY)).toBeLessThan(focused.indexOf(ATM_FOCUSED_WHOSE_QUERY))
    expect(focused).not.toMatch(/\bfocused UI element\b/)
    expect(focused).not.toMatch(/\bselected UI element\b/)
    expect(focused).not.toMatch(/\bweb area\b/)

    const jxa = buildAtmAxHitTestJxa()
    expect(jxa).toContain(ATM_AX_HIT_TEST_MARKER)
    expect(jxa).toContain('AXUIElementCopyElementAtPosition')
    expect(jxa).toContain('AXWebArea')
    expect(jxa).toContain('message body')
    expect(jxa).toContain('AXTextField')
    expect(jxa).toContain('BODY_FOCUS_FAILED')
    expect(jxa).toContain('return "FOUND"')
    expect(jxa).not.toContain('AXUIElementSetAttributeValue')
    expect(jxa).not.toContain('return "OK"')
    expect(jxa).not.toContain('click at')
    expect(jxa).not.toContain('do shell script')

    const handler = buildMailBodyPasteHandler()
    expect(handler).toContain(focused)
    expect(handler).toContain('set fe to my atmFocusedElement()')
    expect(handler).toContain('on atmAxFocusedValue()')
    expect(handler).toContain('on atmFocusedIsProvenBody()')
    expect(handler).toContain('on atmAxValueIsRecipientToken(atmVal)')
    expect(handler).toContain('character id 65532')
    expect(handler).toContain('set focused of atmBody to true')
    expect(handler).toContain('entire contents of atmWin')
    expect(handler).not.toContain('atmAxHitFill')
    expect(handler).not.toContain('AXUIElementCopyElementAtPosition')
    expect(handler).not.toContain('AXUIElementSetAttributeValue')
    expect(handler).not.toContain('on atmSafeToPaste()')
    expect(handler).not.toContain('atmTabIntoMailBody')
    const fillAt = handler.indexOf('on atmFillMailBody')
    expect(fillAt).toBeGreaterThan(-1)
    expect(handler.indexOf('entire contents of atmWin', fillAt)).toBeGreaterThan(fillAt)
    expect(handler.indexOf('set focused of atmBody to true', fillAt)).toBeGreaterThan(handler.indexOf('entire contents of atmWin', fillAt))
    expect(handler.indexOf('BODY_FOCUS_UNPROVEN', fillAt)).toBeGreaterThan(handler.indexOf('set focused of atmBody to true', fillAt))
    expect(handler.indexOf('keystroke "a" using command down', fillAt)).toBeGreaterThan(handler.indexOf('BODY_FOCUS_UNPROVEN', fillAt))
    expect(handler.indexOf('keystroke "v" using command down', fillAt)).toBeGreaterThan(handler.indexOf('keystroke "a" using command down', fillAt))
    expect(handler).not.toContain('atmMailBodyContains')
    expect(handler).not.toMatch(/content of msg/)
    expect(handler).not.toMatch(/content of newMessage/)
    expect(handler).not.toMatch(/\bfocused UI element\b/)
    expect(handler).not.toMatch(/\bselected UI element\b/)
    expect(handler).not.toContain('UI elements of atmEl')
    expect(handler).not.toContain('click at')
    expect(handler).not.toContain('VALUE_MISS')

    const script = buildComposeScript({
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'Status',
      body: 'All good',
      send: true
    })
    expect(script).toContain('atmFocusedElement')
    expect(script).toContain(ATM_FOCUSED_WHOSE_QUERY)
    expect(script).toContain(ATM_FOCUSED_AX_QUERY)
    expect(script).toContain('atmAxFocusedValue')
    expect(script).toContain('atmFocusedIsProvenBody')
    expect(script).not.toContain('atmAxHitFill')
    expect(script).not.toContain('AXUIElementSetAttributeValue')
    expect(script).not.toMatch(/\bfocused UI element\b/)
    expect(script).not.toMatch(/\bselected UI element\b/)
    expect(script).not.toMatch(/\bweb area\b/)
    expect(script).not.toMatch(/content of newMessage/)
    expect(script).not.toMatch(/content of msg/)
    expect(script).toContain('BODY_FOCUS_FAILED')
    expect(script).toContain('BODY_FOCUS_UNPROVEN')
    expect(script).toContain('BODY_PASTE_MISDIRECTED')
    expect(script).not.toMatch(/content:/)
    const gateAt = script.indexOf('if my atmFocusedIsProvenBody()')
    expect(gateAt).toBeGreaterThan(-1)
    expect(script.indexOf('atmAxValueIsRecipientToken', gateAt)).toBeGreaterThan(gateAt)
    expect(script.indexOf('does not contain "All good"', gateAt)).toBeGreaterThan(gateAt)
  })

  it('matches a long subject by its 60-character prefix (Mail titles the window with the full subject)', () => {
    const long = '[Network] Test alert: network alerts now arrive by email (one copy, from you). Make yourself a VIP in Mail ...'
    const marker = composeTitleMarker(long)
    expect(marker).toHaveLength(MAIL_COMPOSE_TITLE_MARKER_MAX)
    expect(long.startsWith(marker)).toBe(true)
    const handler = buildMailBodyPasteHandler()
    const matches = appleScriptHandler(handler, 'atmTitleMatches')
    expect(matches).toContain('if atmTitle is atmMarker then return true')
    expect(matches).toContain(`if (length of atmMarker) >= ${MAIL_COMPOSE_TITLE_MARKER_MAX} and atmTitle starts with atmMarker then return true`)
    expect(handler).not.toContain('is titleMarker then')
  })

  it('title-matches the compose window then focuses the AXWebArea before paste', () => {
    expect(composeTitleMarker('Status')).toBe('Status')
    expect(composeTitleMarker('')).toBe('New Message')
    expect(composeTitleMarker(null)).toBe('New Message')
    expect(composeTitleMarker('x'.repeat(MAIL_COMPOSE_TITLE_MARKER_MAX + 10))).toHaveLength(MAIL_COMPOSE_TITLE_MARKER_MAX)
    expect(MAIL_COMPOSE_TOP_UI_MAX).toBeLessThanOrEqual(48)

    const handler = buildMailBodyPasteHandler()
    expect(handler).toContain('if my atmTitleMatches(name of atmCand as string, titleMarker) then')
    expect(handler).toContain('BODY_FOCUS_FAILED')
    expect(handler).toContain('BODY_FOCUS_UNPROVEN')
    expect(handler).toContain('AXWebArea')
    expect(handler).toContain('AXFocusedUIElement')
    expect(handler).toContain(`repeat with atmIdx from 1 to atmCount`)
    expect(handler).toContain(`if atmCount > ${MAIL_COMPOSE_TOP_UI_MAX} then set atmCount to ${MAIL_COMPOSE_TOP_UI_MAX}`)
    expect(handler).toContain('atmTopElemExactTitle')
    expect(handler).toContain('atmAxFocusedValue')
    expect(handler).not.toContain('atmTabIntoMailBody')
    expect(handler).not.toContain('atmSafeToPaste')
    expect(handler).not.toContain('atmMailBodyContains')
    expect(handler).not.toMatch(/content of msg/)
    expect(handler).not.toContain('set content')
    expect(handler).toContain('entire contents')
    expect(handler).not.toContain('click at')
    expect(handler).not.toContain('atmAxHitFill')
    expect(handler).not.toContain('VALUE_MISS')
    const fillAt = handler.indexOf('on atmFillMailBody')
    expect(fillAt).toBeGreaterThan(-1)
    expect(handler.indexOf('set focused of atmBody to true', fillAt)).toBeGreaterThan(fillAt)
    expect(handler.indexOf('if atmFocRole is not "AXWebArea" then error "BODY_FOCUS_UNPROVEN"', fillAt)).toBeGreaterThan(handler.indexOf('set focused of atmBody to true', fillAt))
    expect(handler.indexOf('keystroke "v" using command down', fillAt)).toBeGreaterThan(handler.indexOf('if atmFocRole is not "AXWebArea" then error "BODY_FOCUS_UNPROVEN"', fillAt))
  })

  it('wraps AXTitle reads inside System Events tell (2.1.4 Mini osacompile -2741)', () => {
    const handler = buildMailBodyPasteHandler()
    const bits = appleScriptHandler(handler, 'atmTopElemBits')
    const exact = appleScriptHandler(handler, 'atmTopElemExactTitle')
    expect(bits).toContain('tell application "System Events"')
    expect(exact).toContain('tell application "System Events"')
    expect(bits).toContain('set atmBits to atmBits & (value of attribute "AXTitle" of atmEl as string) & " "')
    expect(exact).toContain('set atmAxTitle to (value of attribute "AXTitle" of atmEl as string)')
    expect(exact).toContain('if my atmTitleMatches(atmAxTitle, atmMarker) then return true')
    axTitleReadsInsideSystemEventsTell(bits)
    axTitleReadsInsideSystemEventsTell(exact)

    const script = buildComposeScript({
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'Status',
      body: 'All good',
      send: true
    })
    axTitleReadsInsideSystemEventsTell(appleScriptHandler(script, 'atmTopElemBits'))
    axTitleReadsInsideSystemEventsTell(appleScriptHandler(script, 'atmTopElemExactTitle'))
    expect(script).toContain('atmTopElemExactTitle')
    expect(script).toContain('entire contents')
    expect(script).toContain('set focused of atmBody to true')
    expect(script).toContain('BODY_FOCUS_FAILED')
    expect(script).toContain('BODY_FOCUS_UNPROVEN')
    expect(script).not.toContain('atmTabIntoMailBody')
    expect(script).not.toContain('click at')
    expect(script).not.toContain('AXUIElementSetAttributeValue')
  })

  it('types/pastes only after body focus, then refuses send if headers changed', () => {
    const script = buildComposeScript({
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'Status',
      body: 'All good',
      send: true
    })
    const fillCall = script.indexOf('atmFillMailBody')
    const deleteAt = script.indexOf('delete newMessage')
    const sendAt = script.lastIndexOf('send newMessage')
    expect(fillCall).toBeGreaterThan(-1)
    expect(deleteAt).toBeGreaterThan(fillCall)
    expect(sendAt).toBeGreaterThan(deleteAt)
    expect(script).toContain('BODY_FOCUS_FAILED')
    expect(script).toContain('BODY_PASTE_MISDIRECTED')
    expect(script).toContain('subject of newMessage as string')
    expect(script).toContain('count of to recipients of newMessage')
    expect(script).toContain('count of cc recipients of newMessage')
    expect(script).toContain('count of bcc recipients of newMessage')
    expect(script).toContain('with timeout of')
  })

  it('does not inject quote prefixes or a cite-blockquote into a plain compose', () => {
    const body = 'Quick note about your Mac\nSecond line'
    const script = buildComposeScript({
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'Quick note about your Mac',
      body,
      send: true
    })

    expect(script).toContain('set newMessage to make new outgoing message with properties {subject:"Quick note about your Mac", visible:true}')
    expect(script).toContain('atmFillMailBody("Quick note about your Mac\\nSecond line", "Quick note about your Mac", "Quick note about your Mac", newMessage, true)')
    expect(script).toContain('address:"a@example.com"')
    expect(script).toContain('send newMessage')
    expect(script).toContain('count of to recipients of newMessage')
    expect(script).toContain('count of cc recipients of newMessage')
    expect(script).toContain('count of bcc recipients of newMessage')
    expect(script).toContain('is not 1')
    expect(script).toContain('is not 0')
    expect(script).toContain('BODY_PASTE_MISDIRECTED')
    expect(script).toContain('BODY_FOCUS_FAILED')
    expect(script).toContain('subject of newMessage as string')
    expect(script).toContain('atmAxFocusedValue')
    expect(script).toContain('does not contain "Quick note about your Mac"')
    expect(script).toContain('if atmAxVal is not ""')
    expect(script).toContain('if my atmFocusedIsProvenBody()')
    expect(script).toContain('character id 65532')
    expect(script).toContain('keystroke "v" using command down')
    expect(script).not.toMatch(/content of newMessage/)
    expect(script).not.toMatch(/content of msg/)
    expect(script).not.toMatch(/\bfocused UI element\b/)
    expect(script).not.toMatch(/set content of newMessage/)
    expect(script).toContain('delete newMessage')
    expect(script).not.toMatch(/set newMessage to mailto/)
    expect(script).not.toMatch(/content:/)
    expect(script).not.toContain('set content')
    expect(script).not.toContain('html content')
    expect(script).not.toContain('<blockquote')
    expect(script).not.toMatch(/(^|\n)>[ \t]/)
    expect(script).not.toContain('> Quick note about your Mac')
    expect(script).not.toContain('>Second line')
    expect(composeNativeBody(body)).toBe(body)
    expect(composeNativeBody(body)).not.toMatch(/^>/)
    expect(composeBodyNeedle(body)).toBe('Quick note about your Mac')
    expect(composeBodyNeedle('\n  Hello there\n')).toBe('Hello there')
    expect(composeBodyNeedle('x'.repeat(200))).toHaveLength(120)
  })

  it('does not wrap a plain-looking HTML compose in blockquote or > prefixes', () => {
    const htmlBody = '<p>Quick note about your Mac</p>\n<p>Second line</p>'
    expect(composeNativeBody(htmlBody, { html: true })).toBe('Quick note about your Mac Second line')
    expect(composeNativeBody(htmlBody, { html: true })).not.toMatch(/^>/)
    expect(composeNativeBody(htmlBody, { html: true })).not.toContain('<blockquote')

    const script = buildComposeScript({
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'Quick note about your Mac',
      body: htmlBody,
      send: true,
      html: true
    })

    expect(script).toContain('make new outgoing message')
    expect(script).toContain('atmFillMailBody("Quick note about your Mac Second line", "Quick note about your Mac Second line", "Quick note about your Mac", newMessage, true)')
    expect(script).toContain('count of to recipients of newMessage')
    expect(script).toContain('subject of newMessage as string')
    expect(script).toContain('does not contain "Quick note about your Mac Second line"')
    expect(script).toContain('delete newMessage')
    expect(script).not.toContain('set html content')
    expect(script).not.toContain('html content')
    expect(script).not.toMatch(/content:/)
    expect(script).not.toContain('<blockquote')
    expect(script).not.toContain('> Quick note about your Mac')
    expect(script).not.toMatch(/(^|\n)>[ \t]/)
    expect(script).not.toContain('<p>Quick note about your Mac</p>')
    expect(script).not.toMatch(/set newMessage to mailto/)
  })

  it('prepends reply/forward intro via paste without replacing the quote (no AppleScript content)', () => {
    const reply = buildReplyScript({
      messageId: 'abc@example.com',
      body: 'Thanks',
      replyAll: false,
      sendNow: true
    })
    expect(reply).toContain('atmFillMailBody("Thanks\\n", "Thanks", atmTitleMarker, theReply, false)')
    expect(reply).toContain('reply theMessage with opening window without reply to all')
    expect(reply).toContain('if replaceBody then')
    expect(reply).toContain('keystroke "a" using command down')
    expect(reply).toContain(`key code ${MAIL_BODY_START_KEY_CODE} using command down`)
    expect(reply).toContain('atmComposeTitleMarker')
    expect(reply).toContain('delete theReply')
    expect(reply).not.toContain('set content to')
    expect(reply).not.toMatch(/content:/)
    expect(reply).not.toContain('without opening window')
    expect(reply).not.toContain('visible:false')
    const fillCall = reply.indexOf('atmFillMailBody("Thanks\\n"')
    const deleteAt = reply.indexOf('delete theReply')
    const sendAt = reply.lastIndexOf('send theReply')
    expect(fillCall).toBeGreaterThan(-1)
    expect(deleteAt).toBeGreaterThan(fillCall)
    expect(sendAt).toBeGreaterThan(deleteAt)
    const replaceIf = reply.indexOf('if replaceBody then')
    const cmdA = reply.indexOf('keystroke "a" using command down', replaceIf)
    const cmdUp = reply.indexOf(`key code ${MAIL_BODY_START_KEY_CODE} using command down`, replaceIf)
    const paste = reply.indexOf('keystroke "v" using command down', replaceIf)
    expect(replaceIf).toBeGreaterThan(-1)
    expect(cmdA).toBeGreaterThan(replaceIf)
    expect(cmdUp).toBeGreaterThan(cmdA)
    expect(paste).toBeGreaterThan(cmdUp)

    const forward = buildForwardScript({
      messageId: 'abc@example.com',
      to: ['a@example.com'],
      body: 'FYI',
      sendNow: true
    })
    expect(forward).toContain('atmFillMailBody("FYI\\n", "FYI", atmTitleMarker, theForward, false)')
    expect(forward).toContain('forward theMessage with opening window')
    expect(forward).toContain('delete theForward')
    expect(forward).not.toContain('set content to')
    expect(forward).not.toMatch(/content:/)
    expect(forward).not.toContain('without opening window')
  })

  it('tells users how mail sends work, without a version history', () => {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8')
    expect(readme).toContain('Accessibility')
    expect(readme).toContain('System Events')
    expect(readme).toContain('body_format: "html"')
    expect(readme).toContain('Sent')
    expect(readme).toContain('Outbox')
    expect(readme).toContain('planned: true')
    expect(readme).toContain('dry_run')
    expect(readme).not.toMatch(/2\.\d+\.\d+/)
    expect(readme).not.toContain('FB11734014')
    expect(readme).not.toContain('Mac Mini')
    expect(readme).not.toContain('MacBook')
  })

  it('does not destructure into AppleScript reserved shorts (2.0.10 compile -2741 on th)', () => {
    const handler = buildMailBodyPasteHandler()
    const script = buildComposeScript({
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'Status',
      body: 'All good',
      send: true
    })
    for (const src of [handler, script]) {
      const bindings = [...src.matchAll(/set\s*\{([^}]+)\}/g)].flatMap((m) =>
        m[1].split(',').map((part) => part.trim())
      )
      for (const name of bindings) {
        expect(ATM_APPLESCRIPT_RESERVED_SHORTS).not.toContain(name)
      }
      expect(src).not.toMatch(/set \{tw, th\}/)
      expect(src).not.toMatch(/set \{ew, eh\}/)
      expect(src).not.toMatch(/\bif th >=/)
      expect(src).not.toMatch(/\bset eh to 0\b/)
      expect(src).not.toMatch(/\bfocused UI element\b/)
      expect(src).not.toMatch(/\bweb area\b/)
      expect(src).not.toMatch(/content:/)
    }
    expect(handler).toContain('atmSaveBx')
    expect(handler).not.toMatch(/\bth\b/)
  })

  it('bounds compose Apple events and SIGKILLs hung osascript', () => {
    expect(MAIL_COMPOSE_TIMEOUT_MS).toBeLessThanOrEqual(25000)
    expect(MAIL_SE_PROBE_TIMEOUT_MS).toBe(12000)
    const shellSrc = fs.readFileSync(path.join(root, 'lib/shell.js'), 'utf8')
    expect(shellSrc).toContain("killSignal: 'SIGKILL'")
    const mailSrc = fs.readFileSync(path.join(root, 'lib/mailWrite.js'), 'utf8')
    expect(mailSrc).toContain('timeout: MAIL_COMPOSE_TIMEOUT_MS')
    expect(mailSrc).toContain('MAIL_SE_PROBE_TIMEOUT_MS')
    const script = buildComposeScript({
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'Hi',
      body: 'Hello',
      send: true
    })
    expect(script).toContain('with timeout of')
  })

  it('reports a probe timeout separately without permitting a local fallback', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = mailCompose(
      { to: ['a@example.com'], subject: 'Hi', body: 'Hello' },
      { indexerMode: true }
    )
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
    expect(result.unsupported).toBeUndefined()
    expect(result.kind).toBe('probe_timeout')
    expect(result.sendStarted).toBe(false)
    expect(isMailGuiScriptingUnavailable({ error: 'GUI_SCRIPTING_UNAVAILABLE' })).toBe(true)
    expect(result.message).toContain('permission status is unknown')
    expect(result.message).not.toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain('Hello')
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(isSystemEventsProbeScript(osascript.mock.calls[0][0])).toBe(true)
  })

  it('fails closed locally on a System Events probe hang without MAIL_SEND_TIMEOUT_GUIDANCE', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = mailCompose(
      { to: ['a@example.com'], subject: 'Hi', body: 'Hello' },
      { indexerMode: false, draft: true }
    )
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
    expect(result.unsupported).toBeUndefined()
    expect(result.message).toContain('permission status is unknown')
    expect(result.message).not.toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(mcpWriteResult(result).isError).toBe(true)
  })
})

describe('mail_automation_probe', () => {
  it('composes then deletes and never sends', () => {
    const script = buildMailAutomationProbeScript()
    expect(script).toContain('make new outgoing message')
    expect(script).toContain('delete probe')
    expect(script).not.toContain('send ')

    const result = probeMailAutomation()
    expect(result.ok).toBe(true)
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(result.message).toContain('nothing was sent')
  })

  it('maps a compose hang to timeout guidance, not MAIL_TCC_GUIDANCE', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = probeMailAutomation()
    expect(result.ok).toBe(false)
    expect(result.kind).toBe('timeout')
    expect(result.message).toContain('mail_automation_probe failed')
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).not.toContain('could not be reached')
  })
})

describe('system_events_automation_probe', () => {
  it('uses process / GUI scripting, not a soft application name get', () => {
    const cheap = buildSystemEventsProbeScript()
    expect(cheap).toContain('set atmName to name')
    expect(isSystemEventsProbeScript(cheap)).toBe(true)
    expect(isSystemEventsAutomationProbeScript(cheap)).toBe(false)

    const script = buildSystemEventsAutomationProbeScript()
    expect(script).toContain('tell application "System Events"')
    expect(script).toContain('tell process "System Events"')
    expect(script).toContain('unix id')
    expect(script).toContain('count of UI elements')
    expect(script).toContain('UI elements enabled')
    expect(script).not.toContain('set atmName to name')
    expect(script).not.toContain('keystroke')
    expect(script).not.toContain('key code')
    expect(script).not.toContain('send ')
    expect(script).not.toContain('dry_run')
    expect(isSystemEventsAutomationProbeScript(script)).toBe(true)
    expect(isSystemEventsProbeScript(script)).toBe(false)
    expect(SYSTEM_EVENTS_AUTOMATION_PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(30000)
    expect(SYSTEM_EVENTS_AUTOMATION_PROBE_TIMEOUT_MS).toBeGreaterThan(MAIL_SE_PROBE_TIMEOUT_MS)

    const result = probeSystemEventsAutomation()
    expect(result.ok).toBe(true)
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(isSystemEventsAutomationProbeScript(osascript.mock.calls[0][0])).toBe(true)
    expect(isSystemEventsProbeScript(osascript.mock.calls[0][0])).toBe(false)
    expect(result.message).toContain('nothing was typed')
    expect(result.message).toContain('process GUI scripting verified')
  })

  it('reports an Automation probe timeout without claiming a missing grant', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = probeSystemEventsAutomation()
    expect(result.ok).toBe(false)
    expect(result.kind).toBe('timeout')
    expect(result.message).toContain('system_events_automation_probe failed')
    expect(result.message).toContain('permission status is unknown')
    expect(result.message).not.toContain('sticky Deny')
    expect(result.message).not.toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
  })

  it('maps a hard AppleEvents deny to missing, not granted', () => {
    osascript.mockImplementation(() => {
      throw new Error('not authorized to send Apple events (-1743)')
    })
    const result = probeSystemEventsAutomation()
    expect(result.ok).toBe(false)
    expect(result.kind).toBe('tcc')
    expect(result.message).toContain(MAIL_GUI_SCRIPTING_GUIDANCE)
    expect(result.message).toContain('re-run apple-tools-mcp permissions after Allow')
  })
})

describe('contacts_automation_probe', () => {
  it('creates then deletes a throwaway person and never leaves the probe name without cleanup', () => {
    const script = buildContactsAutomationProbeScript()
    expect(script).toContain('tell application "Contacts"')
    expect(script).toContain('make new person')
    expect(script).toContain('delete probe')
    expect(script).toContain('save')
    expect(script).not.toContain('dry_run')

    const cleanup = buildContactsProbeCleanupScript()
    expect(cleanup).toContain('every person whose first name is "ATM"')
    expect(cleanup).toContain('Permissions Probe')

    mockContactsAppleScript('')
    const result = probeContactsAutomation()
    expect(result.ok).toBe(true)
    expect(osascript).toHaveBeenCalledTimes(4)
    expect(osascript.mock.calls[0][0]).toContain('to launch')
    expect(osascript.mock.calls[1][0]).toContain('get name')
    expect(result.message).toContain('throwaway contact')
  })

  it('maps a hang to Contacts Automation denied', () => {
    osascript.mockImplementation((script) => {
      const s = String(script)
      if (s.includes('to launch') || s.includes('to get name')) return 'Contacts'
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = probeContactsAutomation()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('contacts_automation_probe failed')
    expect(result.kind).toBe('timeout')
    expect(result.message).toContain(CONTACTS_TCC_GUIDANCE)
  })
})

describe('calendar_automation_probe', () => {
  it('lists calendars and never creates an event', () => {
    const script = buildCalendarAutomationProbeScript()
    expect(script).toContain('tell application "Calendar"')
    expect(script).toContain('get name of every calendar')
    expect(script).not.toContain('make new event')
    expect(script).not.toContain('dry_run')

    const result = probeCalendarAutomation()
    expect(result.ok).toBe(true)
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(result.message).toContain('no events created')
  })

  it('maps a hang to Calendar Automation denied', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = probeCalendarAutomation()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('calendar_automation_probe failed')
    expect(result.kind).toBe('timeout')
  })
})

describe('messages_automation_probe', () => {
  it('enumerates accounts and never sends', () => {
    const script = buildMessagesAutomationProbeScript()
    expect(script).toContain('tell application "Messages"')
    expect(script).toContain('service type of acc')
    expect(script).not.toContain('send ')

    const result = probeMessagesAutomation()
    expect(result.ok).toBe(true)
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(result.message).toContain('nothing was sent')
  })

  it('maps a hang to Messages Automation denied', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = probeMessagesAutomation()
    expect(result.ok).toBe(false)
    expect(result.kind).toBe('timeout')
    expect(result.message).toContain('messages_automation_probe failed')
    expect(result.message).toContain('TCC / Automation deny')
    expect(result.message).not.toContain('could not be reached')
  })
})

describe('mail_draft', () => {
  it('saves instead of sending and skips the recipient gate', () => {
    const result = mailCompose(
      { to: ['a@example.com', 'b@example.com'], subject: 'Hi', body: 'Hello' },
      { draft: true }
    )
    expect(result.ok).toBe(true)
    const script = lastScript()
    expect(script).toContain('save newMessage')
    expect(script).not.toContain('send newMessage')
  })

  it('maps a hung draft compose to timeout guidance, not MAIL_TCC_GUIDANCE', () => {
    throwAfterSeProbe('spawnSync osascript ETIMEDOUT')
    const result = mailCompose(
      { to: ['a@example.com'], subject: 'Hi', body: 'Hello' },
      { draft: true }
    )
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(osascript).toHaveBeenCalledTimes(2)
  })
})

describe('mail_reply and mail_forward', () => {
  it('replies to a resolved message id', () => {
    const result = mailReply({ message_id: '<abc@example.com>', body: 'Thanks' })
    expect(result.ok).toBe(true)
    const script = firstScript()
    expect(script).toContain('atmFindMessage("abc@example.com")')
    expect(script).toContain('reply theMessage with opening window without reply to all')
    expect(script).toContain('atmFillMailBody("Thanks\\n", "Thanks", atmTitleMarker, theReply, false)')
    expect(script).toContain('send theReply')
    expect(script).not.toContain('set content to')
    expect(isSystemEventsProbeScript(osascript.mock.calls[0][0])).toBe(true)
  })

  it('treats reply-all as a multi-recipient send', () => {
    const result = mailReply({ message_id: 'abc@example.com', body: 'Thanks', reply_all: true })
    expect(result.planned).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
    expect(result.message).toContain('CONFIRMATION REQUIRED')
    expect(osascript).not.toHaveBeenCalled()
    expect(mcpWriteResult(result).isError).toBe(true)
  })

  it('requires a message id', () => {
    const result = mailReply({ body: 'Thanks' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('message_id is required')
  })

  it('returns success when a hung reply is already in Sent', () => {
    osascript.mockImplementation((script) => {
      if (isSystemEventsProbeScript(script)) return 'OK'
      if (isMailSentVerifyScript(script)) return 'FOUND'
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = mailReply({ message_id: '<abc@example.com>', body: 'Thanks' })
    expect(result.ok).toBe(true)
    expect(result.recovered).toBe(true)
    expect(result.message).toContain('mail_reply: reply sent')
    expect(result.message).toContain('verified in Sent')
    expect(result.message).not.toContain('TCC')
    expect(result.message).not.toContain('timed out')
    const verifyScript = firstVerifyScript()
    expect(verifyScript).toContain('In-Reply-To:')
    expect(verifyScript).toContain('abc@example.com')
    expect(verifyScript).toContain('"Re: "')
    expect(verifyScript).toContain('atmFindMessage')
    expect(verifyScript).toContain('sent mailbox')
    expect(verifyScript).toContain('to outbox')
    expect(verifyScript).not.toContain('outgoing mailbox')
  })

  it('does not label a missed Sent-verify hang as TCC and tells clients to Sent-check', () => {
    osascript.mockImplementation((script) => {
      if (isSystemEventsProbeScript(script)) return 'OK'
      if (isMailSentVerifyScript(script)) return 'NOT_FOUND'
      throw new Error('Mail got an error: AppleEvent timed out. (-1712)')
    })
    const result = mailReply({ message_id: 'abc@example.com', body: 'Thanks' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('mail_reply failed')
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).toContain('find/reply/send hang')
    expect(result.message).toContain('-1743')
    expect(result.message).toContain('-10004')
    expect(result.message).toContain('Check Sent')
    expect(result.message).toContain('before retrying')
    expect(result.message).toContain('not a TCC / Automation deny')
    expect(result.message).not.toContain('macOS denied Mail automation')
  })

  it('labels a hard Mail deny on reply as TCC and skips Sent-verify', () => {
    throwAfterSeProbe('Not authorized to send Apple events to Mail. (-10004)')
    const result = mailReply({ message_id: 'abc@example.com', body: 'Thanks' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).not.toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).toContain('TCC / Automation deny')
    expect(result.message).not.toContain('verified in Sent')
    expect(result.message).not.toContain('find/reply/send hang')
    expect(osascript).toHaveBeenCalledTimes(2)
    expect(isSystemEventsProbeScript(osascript.mock.calls[0][0])).toBe(true)
  })

  it('maps a pre-send find/reply hang to timeout guidance, not MAIL_TCC_GUIDANCE', () => {
    throwAfterSeProbe('spawnSync osascript ETIMEDOUT')
    const result = mailReply({ message_id: 'abc@example.com', body: 'Thanks', save_as_draft: true })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(result.message).toContain('find/reply/open before send')
    expect(osascript).toHaveBeenCalledTimes(2)
  })

  it('forwards to a validated recipient', () => {
    const result = mailForward({ message_id: 'abc@example.com', to: ['c@example.com'], body: 'FYI' })
    expect(result.ok).toBe(true)
    const script = firstScript()
    expect(script).toContain('forward theMessage with opening window')
    expect(script).toContain('atmFillMailBody("FYI\\n", "FYI", atmTitleMarker, theForward, false)')
    expect(script).toContain('address:"c@example.com"')
    expect(script).not.toContain('set content to')
  })

  it('returns success when a hung forward is already in Sent', () => {
    osascript.mockImplementation((script) => {
      if (isSystemEventsProbeScript(script)) return 'OK'
      if (isMailSentVerifyScript(script)) return 'FOUND'
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = mailForward({ message_id: 'abc@example.com', to: ['c@example.com'], body: 'FYI' })
    expect(result.ok).toBe(true)
    expect(result.recovered).toBe(true)
    expect(result.message).toContain('mail_forward: forwarded')
    expect(result.message).toContain('verified in Sent')
    const verifyScript = firstVerifyScript()
    expect(verifyScript).toContain('Fwd:')
    expect(verifyScript).toContain('Begin forwarded message')
    expect(verifyScript).toContain('c@example.com')
    expect(verifyScript).toContain('A reply to the original is not this forward')
  })

  it('maps a pre-send forward/open hang to timeout guidance, not MAIL_TCC_GUIDANCE', () => {
    throwAfterSeProbe('Mail got an error: AppleEvent timed out. (-1712)')
    const result = mailForward({
      message_id: 'abc@example.com',
      to: ['c@example.com'],
      body: 'FYI',
      save_as_draft: true
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
    expect(osascript).toHaveBeenCalledTimes(2)
  })

  it('pastes a multi-paragraph reply with dashes/TXID instead of AppleScript set content', () => {
    const body = [
      'Hi,',
      '',
      'Please send the TXID so we can trace the payment.',
      '',
      '---',
      'TXID: 0xabc123def456',
      'Thanks'
    ].join('\n')
    const messageId = 'CADqYV_EgCKSW6jWgkZV4AhyFO=LZaFAwtsBxjTeJavYNkNnu=w@mail.gmail.com'
    const result = mailReply({ message_id: messageId, body })
    expect(result.ok).toBe(true)
    const script = firstScript()
    expect(quoteIntroPasteText(body)).toBe(`${body}\n`)
    expect(script).toContain('atmFillMailBody(')
    expect(script).toContain('TXID: 0xabc123def456')
    expect(script).toContain('---')
    expect(script).toContain('\\nPlease send the TXID')
    expect(script).toContain(', theReply, false)')
    expect(script).toContain('if replaceBody then')
    expect(script).toContain(`key code ${MAIL_BODY_START_KEY_CODE} using command down`)
    expect(script).toContain('BODY_FOCUS_FAILED')
    expect(script).toContain('BODY_FOCUS_UNPROVEN')
    expect(script).toContain('does not contain "Hi,"')
    expect(script).not.toContain('set content to')
    expect(script).not.toMatch(/content:/)
    expect(script).not.toContain('without opening window')
    const fillAt = script.indexOf('atmFillMailBody(')
    const sendAt = script.lastIndexOf('send theReply')
    const deleteAt = script.indexOf('delete theReply')
    expect(fillAt).toBeGreaterThan(-1)
    expect(deleteAt).toBeGreaterThan(fillAt)
    expect(sendAt).toBeGreaterThan(deleteAt)
  })

  it('reports a preflight reply timeout without claiming missing permissions', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const daemon = mailReply(
      { message_id: 'abc@example.com', body: 'Thanks' },
      { indexerMode: true }
    )
    expect(daemon.ok).toBe(false)
    expect(daemon.delivered).toBe(false)
    expect(daemon.unsupported).toBeUndefined()
    expect(daemon.sendStarted).toBe(false)
    expect(daemon.message).toContain('permission status is unknown')
    expect(daemon.message).not.toContain('Thanks')

    osascript.mockReset()
    throwAfterSeProbe(BODY_FOCUS_FAILED_SENTINEL)
    const local = mailReply({ message_id: 'abc@example.com', body: 'Thanks' }, { indexerMode: false })
    expect(local.ok).toBe(false)
    expect(local.delivered).toBe(false)
    expect(local.unsupported).toBeUndefined()
    expect(local.message).toContain('could not be moved into the message body')
    expect(local.message).toContain('nothing was sent')
  })

  it('forwards without a note without AppleScript content or a body paste', () => {
    const result = mailForward({ message_id: 'abc@example.com', to: ['c@example.com'] })
    expect(result.ok).toBe(true)
    const script = firstScript()
    expect(script).toContain('forward theMessage with opening window')
    expect(script).not.toContain('atmFillMailBody')
    expect(script).not.toContain('set content to')
    expect(script).not.toMatch(/content:/)
    expect(osascript.mock.calls.every(([s]) => !isSystemEventsProbeScript(s))).toBe(true)
  })
})

describe('mail Sent verify helpers', () => {
  it('builds an In-Reply-To Sent scan, a Re: fallback scan, and a To+subject compose scan', () => {
    const byReply = buildFindSentByInReplyToScript('abc@example.com')
    expect(byReply).toContain('In-Reply-To:')
    expect(byReply).toContain('<abc@example.com>')
    expect(byReply).toContain('"Re: "')
    expect(byReply).toContain('subj is ("Re: " & origSubject)')
    expect(byReply).toContain('The original, not the reply we just sent')
    expect(byReply).toContain('atmFindMessage')
    expect(byReply).toContain('sent mailbox')
    expect(byReply).toContain('to outbox')
    expect(byReply).not.toContain('outgoing mailbox')
    expect(byReply).toContain('source of msg')
    expect(byReply).toContain('return "SENT"')
    expect(byReply).toContain('return "OUTBOX"')
    expect(byReply).not.toContain('subj contains origSubject')
    expect(byReply).not.toContain('Begin forwarded message')

    const bySubject = buildFindSentByRecipientAndSubjectScript('Status update', ['a@example.com'])
    expect(bySubject).toContain('subj is "Status update"')
    expect(bySubject).toContain('a@example.com')
    expect(bySubject).toContain('hitTo')
    expect(bySubject).toContain('sent mailbox')
    expect(bySubject).not.toMatch(/whose subject is "Status update"/)
    expect(buildFindSentBySubjectScript('Status update', ['a@example.com'])).toContain('hitTo')
  })

  it('builds a forward Sent scan that skips reply headers', () => {
    const byForward = buildFindSentForwardScript('abc@example.com', ['c@example.com'])
    expect(byForward).toContain('Fwd:')
    expect(byForward).toContain('Begin forwarded message')
    expect(byForward).toContain('c@example.com')
    expect(byForward).toContain('A reply to the original is not this forward')
    expect(byForward).toContain('The original, not the forward we just sent')
    expect(byForward).toContain('if exactFwd then')
    expect(byForward).toContain('if looksForward and mentionsOrigId then')
    expect(byForward).toContain('atmFindMessage')
    expect(byForward).toContain('return "SENT"')
    expect(byForward).not.toContain('subj contains origSubject')
    expect(byForward).not.toContain('looksForward and (mentionsOrig or hitTo)')
  })

  it('requires To + subject for compose recover and never matches subject alone', () => {
    expect(recoverIfInSent({ subject: 'test' })).toBeNull()
    expect(osascript).not.toHaveBeenCalled()

    const script = buildFindSentByRecipientAndSubjectScript('test', ['a@example.com'])
    expect(script).toContain('hitTo')
    expect(script).toContain('a@example.com')
    expect(script).toContain('subj is "test"')
    expect(script).not.toMatch(/whose subject is "test"/)

    const withId = buildFindSentByRecipientAndSubjectScript('test', ['a@example.com'], 'abc@host')
    expect(withId).toContain('abc@host')
    expect(withId).toContain('hitId and hitTo')

    osascript.mockImplementationOnce(() => 'SENT')
    expect(recoverIfInSent({ subject: 'test', to: ['a@example.com'] })).toEqual({
      found: true,
      mailbox: 'sent'
    })
    expect(osascript.mock.calls[osascript.mock.calls.length - 1][0]).toContain('a@example.com')
  })

  it('treats FOUND/SENT as Sent and OUTBOX as still sending', () => {
    expect(parseSentVerifyOutput('SENT')).toEqual({ found: true, mailbox: 'sent' })
    expect(parseSentVerifyOutput('FOUND')).toEqual({ found: true, mailbox: 'sent' })
    expect(parseSentVerifyOutput('OUTBOX')).toEqual({ found: true, mailbox: 'outbox' })
    expect(parseSentVerifyOutput('NOT_FOUND')).toBeNull()
    expect(parseOutgoingMessageId('OK')).toBeNull()
    expect(parseOutgoingMessageId('id.1@example.com')).toBe('id.1@example.com')

    osascript.mockImplementationOnce(() => 'FOUND')
    expect(recoverIfInSent({ inReplyTo: 'abc@example.com' })).toEqual({ found: true, mailbox: 'sent' })

    osascript.mockImplementationOnce(() => 'OUTBOX')
    expect(recoverIfInSent({ inReplyTo: 'abc@example.com', forwardTo: ['c@example.com'] })).toEqual({
      found: true,
      mailbox: 'outbox'
    })
    expect(osascript.mock.calls[osascript.mock.calls.length - 1][0]).toContain('Begin forwarded message')

    osascript.mockImplementationOnce(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    expect(recoverIfInSent({ subject: 'Hi', to: ['a@example.com'] })).toBeNull()
  })

  it('stops Sent verification when the client deadline has no poll left', () => {
    const start = 1_000_000
    sentVerifyClock.now = () => start
    osascript.mockImplementation(() => 'NOT_FOUND')
    expect(verifyQueuedMessage(
      { subject: 'Hi', to: ['a@example.com'] },
      { deadlineMs: start + SENT_VERIFY_MIN_POLL_MS - 1 }
    )).toBeNull()
    expect(osascript).not.toHaveBeenCalled()

    let t = start
    sentVerifyClock.now = () => t
    osascript.mockImplementation((_script, opts) => {
      t += opts.timeout
      return 'NOT_FOUND'
    })
    verifyQueuedMessage(
      { subject: 'Hi', to: ['a@example.com'] },
      { deadlineMs: start + 30000, attempts: 6, retryMs: 2000 }
    )
    expect(osascript).toHaveBeenCalledTimes(2)
    expect(osascript.mock.calls[0][1].timeout).toBe(SENT_VERIFY_TIMEOUT_MS)
    expect(osascript.mock.calls[1][1].timeout).toBe(SENT_VERIFY_TIMEOUT_MS)
    const spent = osascript.mock.calls.reduce((sum, call) => sum + call[1].timeout, 0)
    expect(spent).toBeLessThanOrEqual(30000)
  })

  it('retries verifyQueuedMessage until Sent appears', () => {
    osascript
      .mockImplementationOnce(() => 'NOT_FOUND')
      .mockImplementationOnce(() => 'SENT')
    expect(verifyQueuedMessage({ subject: 'Hi', to: ['a@example.com'] })).toEqual({
      found: true,
      mailbox: 'sent'
    })
    expect(osascript).toHaveBeenCalledTimes(2)
  })

  it('distinguishes hard TCC deny codes from send timeouts', () => {
    expect(isMailHardTcc({ kind: 'tcc', error: 'Not authorized (-1743)' })).toBe(true)
    expect(isMailHardTcc({ kind: 'timeout', error: 'spawnSync osascript ETIMEDOUT' })).toBe(false)
    expect(isMailSendTimeout({ kind: 'timeout', error: 'spawnSync osascript ETIMEDOUT' })).toBe(true)
    expect(isMailSendTimeout({ kind: 'tcc', error: 'Not authorized (-1743)' })).toBe(false)
    expect(isMailSendTimeout({ kind: 'timeout', error: 'Not authorized (-1743) and ETIMEDOUT' })).toBe(false)
  })
})

describe('mail_mark, mail_archive, mail_trash', () => {
  it('marks read and unread', () => {
    mailMark({ message_id: 'abc@example.com', status: 'unread' })
    expect(lastScript()).toContain('set read status of theMessage to false')

    mailMark({ message_id: 'abc@example.com' })
    expect(lastScript()).toContain('set read status of theMessage to true')
  })

  it('rejects an unknown status', () => {
    const result = mailMark({ message_id: 'abc@example.com', status: 'starred' })
    expect(result.ok).toBe(false)
    expect(osascript).not.toHaveBeenCalled()
  })

  it('maps a find/open hang to timeout guidance, not MAIL_TCC_GUIDANCE', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = mailMark({ message_id: 'abc@example.com' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain(MAIL_TCC_GUIDANCE)
  })

  it('moves to Archive', () => {
    const result = mailArchive({ message_id: 'abc@example.com' })
    expect(result.ok).toBe(true)
    const script = lastScript()
    expect(script).toContain('mailbox "Archive" of acct')
    expect(script).toContain('set mailbox of theMessage to targetBox')
  })

  it('never trashes without confirm', () => {
    const blocked = mailTrash({ message_id: 'abc@example.com' })
    expect(blocked.planned).toBe(true)
    expect(blocked.message).toContain('CONFIRMATION REQUIRED')
    expect(blocked.message).toContain('abc@example.com')
    expect(osascript).not.toHaveBeenCalled()

    const confirmed = mailTrash({ message_id: 'abc@example.com', confirm: true })
    expect(confirmed.ok).toBe(true)
    expect(lastScript()).toContain('mailbox "Trash" of acct')
  })
})

describe('mail_trash with message_ids (bulk)', () => {
  const ACCT = '4C4A53E8-CD12-47E0-AFBE-F058004EB1D5'
  const copy = (id, mid, mailboxPath = 'INBOX', mailbox = 'inbox') => ({ id, message_id: mid, mailbox, mailbox_path: mailboxPath, account_id: ACCT })
  const locateOf = (copies, missingIds = []) => vi.fn(() => ({ copies, missingIds }))

  it('never moves anything without confirm, and previews the copy count', () => {
    const locate = locateOf([copy(11, 'a1@me.com'), copy(10, 'a1@me.com', 'Sent Messages', 'sent')], ['gone@me.com'])
    const blocked = mailTrashMany({ message_ids: ['a1@me.com', '<gone@me.com>'] }, { locate })
    expect(blocked.planned).toBe(true)
    expect(blocked.message).toContain('CONFIRMATION REQUIRED')
    expect(blocked.message).toContain('move 2 copies of 1 message to Trash (1 not found outside Trash)')
    expect(locate).toHaveBeenCalledWith(['a1@me.com', 'gone@me.com'])

    const dry = mailTrashMany({ message_ids: ['a1@me.com'], dry_run: true, confirm: true }, { locate })
    expect(dry.planned).toBe(true)
    expect(osascript).not.toHaveBeenCalled()
  })

  it('refuses mixed, empty, oversized, or invalid id lists without touching Mail', () => {
    expect(mailTrash({ message_ids: ['a@b.c'], message_id: 'a@b.c', confirm: true }).message).toContain('not both')
    expect(mailTrashMany({ message_ids: [] }).message).toContain('empty')
    expect(mailTrashMany({ message_ids: Array.from({ length: 501 }, (_, i) => `m${i}@x.com`) }).message).toContain('at most 500')
    expect(mailTrashMany({ message_ids: ['has space@x.com'] }).message).toContain('invalid')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('skips copies already in Trash or without an addressable account, and reports nothing to move', () => {
    const locate = locateOf([copy(14, 'a1@me.com', 'Deleted Messages', 'trash'), { ...copy(15, 'a1@me.com'), account_id: null }])
    const result = mailTrashMany({ message_ids: ['a1@me.com'], confirm: true }, { locate })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('nothing to move')
    expect(result.message).toContain('unaddressable: 1')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('moves each copy by internal id after re-checking its Message-ID', () => {
    const locate = locateOf([copy(11, 'a1@me.com'), copy(10, 'a1@me.com', 'Sent Messages', 'sent')])
    osascript.mockImplementation(() => '11\tmoved\n10\tmoved\n')
    const result = mailTrashMany({ message_ids: ['a1@me.com'], confirm: true }, { locate })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('moved 2 of 2 copies to Trash')
    const script = lastScript()
    expect(script).toContain('whose id is rid')
    expect(script).toContain('if (message id of msg) is not mid then return "mismatch"')
    expect(script).toContain('{"Deleted Messages", "Trash", "Bin", "Deleted Items"}')
    expect(script).toContain(`{"${ACCT}", "Sent Messages", 10, "a1@me.com"}`)
    expect(script).not.toContain('delete msg')
  })

  it('counts stale rows, budget leftovers, and failures separately', () => {
    const locate = locateOf([copy(1, 'a@me.com'), copy(2, 'b@me.com'), copy(3, 'c@me.com'), copy(4, 'd@me.com'), copy(5, 'e@me.com')])
    osascript.mockImplementation(() => '1\tmoved\n2\tmismatch\n3\tskipped\n4\terror -1728\n')
    const result = mailTrashMany({ message_ids: ['a@me.com', 'b@me.com', 'c@me.com', 'd@me.com', 'e@me.com'], confirm: true }, { locate })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('moved: 1')
    expect(result.message).toContain('stale: 1')
    expect(result.message).toContain('remaining: 2')
    expect(result.message).toContain('failed: 1')
    expect(result.message).toContain('failure_reasons: error -1728')
    expect(result.message).toContain('run again for the rest')
  })

  it('maps an osascript hang to timeout guidance', () => {
    const locate = locateOf([copy(11, 'a1@me.com')])
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = mailTrashMany({ message_ids: ['a1@me.com'], confirm: true }, { locate })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
  })

  it('reports a lookup failure instead of guessing', () => {
    const locate = vi.fn(() => {
      throw new Error('Give node Full Disk Access')
    })
    const result = mailTrashMany({ message_ids: ['a1@me.com'], confirm: true }, { locate })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Full Disk Access')
  })

  it('escapes mailbox paths and validates ids in the script', () => {
    const script = buildBulkTrashScript([copy(7, 'x@me.com', 'Work/"Q4"', 'other')], { budgetSec: 20 })
    expect(script).toContain('"Work/\\"Q4\\""')
    expect(script).toContain('> 20 then')
    expect(() => buildBulkTrashScript([copy('7; do shell script "x"', 'x@me.com')])).toThrow('id must be an integer')
  })

  it('parses status lines', () => {
    const map = parseBulkTrashOutput('5\tmoved\r6\terror -1743\njunk line\n')
    expect(map.get(5)).toBe('moved')
    expect(map.get(6)).toBe('error -1743')
    expect(map.size).toBe(2)
  })
})

describe('mail_unjunk', () => {
  const ACCT = '4C4A53E8-CD12-47E0-AFBE-F058004EB1D5'
  const copy = (id, mid, mailboxPath = 'Junk', mailbox = 'junk') => ({ id, message_id: mid, mailbox, mailbox_path: mailboxPath, account_id: ACCT })
  const locateOf = (copies, missingIds = []) => vi.fn(() => ({ copies, missingIds }))

  it('previews with dry_run and changes nothing', () => {
    const locate = locateOf([copy(19, 'c1@relay.example'), copy(21, 'c1@relay.example', 'INBOX', 'inbox')])
    const dry = mailUnjunk({ message_ids: ['c1@relay.example'], dry_run: true }, { locate })
    expect(dry.planned).toBe(true)
    expect(dry.message).toContain('move 1 Junk copy of 1 message to the Inbox')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('refuses empty, oversized, invalid or single-target input without touching Mail', () => {
    expect(mailUnjunk({ message_ids: [] }).message).toContain('empty')
    expect(mailUnjunk({ message_ids: Array.from({ length: 501 }, (_, i) => `m${i}@x.com`) }).message).toContain('at most 500')
    expect(mailUnjunk({ message_ids: ['has space@x.com'] }).message).toContain('invalid')
    expect(mailUnjunk({ message_id: 'a@b.c' }).message).toContain('message_ids')
    expect(mailUnjunk({ message_ids: ['a@b.c'], from_name_contains: 'x'.repeat(301) }).message).toContain('from_name_contains')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('moves only the Junk copies, to that account\'s Inbox, after re-checking Message-ID and sender name', () => {
    const locate = locateOf([copy(19, 'c1@relay.example'), copy(21, 'c2@relay.example', 'INBOX', 'inbox'), copy(30, 'c2@relay.example', 'Sent Messages', 'sent')])
    osascript.mockImplementation(() => '19\tmoved\n')
    const result = mailUnjunk({ message_ids: ['c1@relay.example', 'c2@relay.example'], from_name_contains: 'via Cloaked' }, { locate })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('moved 1 of 1 Junk copy to the Inbox')
    expect(result.message).toContain('not_in_junk: 1')
    const script = lastScript()
    expect(script).toContain(`{"${ACCT}", "Junk", 19, "c1@relay.example"}`)
    expect(script).not.toContain(', 21,')
    expect(script).not.toContain(', 30,')
    expect(script).toContain('whose id is rid')
    expect(script).toContain('if (message id of msg) is not mid then return "mismatch"')
    expect(script).toContain('set guardName to "via Cloaked"')
    expect(script).toContain('return "name_mismatch"')
    expect(script).toContain('{"INBOX", "Inbox"}')
    expect(script).not.toMatch(/\bdelete\b/)
    expect(script).not.toContain('read status')
    expect(script).not.toMatch(/\bactivate\b|System Events|\bwindow\b|\breopen\b|\blaunch\b|\bclick\b|keystroke/)
    expect(osascript).toHaveBeenCalledTimes(1)
  })

  it('counts stale, name mismatches, budget leftovers and failures separately', () => {
    const locate = locateOf([copy(1, 'a@x.com'), copy(2, 'b@x.com'), copy(3, 'c@x.com'), copy(4, 'd@x.com'), copy(5, 'e@x.com')])
    osascript.mockImplementation(() => '1\tmoved\n2\tname_mismatch\n3\tmissing\n4\terror -1728\n')
    const result = mailUnjunk({ message_ids: ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com', 'e@x.com'], from_name_contains: 'via Cloaked' }, { locate })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('moved: 1')
    expect(result.message).toContain('name_mismatch: 1')
    expect(result.message).toContain('stale: 1')
    expect(result.message).toContain('remaining: 1')
    expect(result.message).toContain('failed: 1')
    expect(result.message).toContain('failure_reasons: error -1728')
  })

  it('reports nothing to move when no copy is in Junk', () => {
    const result = mailUnjunk({ message_ids: ['c1@relay.example'] }, { locate: locateOf([copy(21, 'c1@relay.example', 'INBOX', 'inbox')]) })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('nothing to move')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('escapes the name guard and validates ids in the script', () => {
    const script = buildUnjunkScript([copy(7, 'x@me.com')], { fromNameContains: 'a "b"', budgetSec: 20 })
    expect(script).toContain('set guardName to "a \\"b\\""')
    expect(script).toContain('> 20 then')
    expect(buildUnjunkScript([copy(7, 'x@me.com')])).toContain('set guardName to ""')
    expect(() => buildUnjunkScript([copy('7; do shell script "x"', 'x@me.com')])).toThrow('id must be an integer')
  })

  it('maps an osascript hang to timeout guidance', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = mailUnjunk({ message_ids: ['c1@relay.example'] }, { locate: locateOf([copy(19, 'c1@relay.example')]) })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
  })
})

describe('resolveMailMessageId', () => {
  it('rejects a path outside the Mail directory', () => {
    const resolved = resolveMailMessageId({ filePath: '/etc/passwd.emlx' })
    expect(resolved.messageId).toBeNull()
    expect(resolved.error).toContain('file_path rejected')
  })

  it('rejects a non-emlx file', () => {
    const resolved = resolveMailMessageId({ filePath: path.join(process.env.HOME, 'Library/Mail/x.txt') })
    expect(resolved.messageId).toBeNull()
    expect(resolved.error).toContain('file_path rejected')
  })
})


describe('messages_send', () => {
  it('sends an iMessage to one handle', () => {
    const result = messagesSend({ to: ['+15551234567'], text: 'On my way' })
    expect(result.ok).toBe(true)
    const script = lastScript()
    expect(script).toContain('participant "+15551234567"')
    expect(script).toContain('send "On my way" to theTarget')
    expect(result.message).toContain('+15551234567')
  })

  it('reports a hung send timeout as TCC / Automation denied, not app unavailable', () => {
    osascript.mockImplementation(() => {
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = messagesSend({ to: ['+15551234567'], text: 'On my way' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('TCC / Automation deny')
    expect(result.message).toContain('node → Messages')
    expect(result.message).not.toContain('could not be reached')
  })


  it('refuses an invalid handle rather than guessing', () => {
    const result = messagesSend({ to: ['not a phone'], text: 'hi' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('invalid recipient')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('requires confirmation for multiple handles', () => {
    const result = messagesSend({ to: ['+15551234567', 'peter@example.com'], text: 'hi' })
    expect(result.planned).toBe(true)
    expect(result.message).toContain('CONFIRMATION REQUIRED')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('verifies chat_id against the Messages database', () => {
    const queryFn = vi.fn(() => [])
    const result = messagesSend(
      { chat_id: 'iMessage;+;chat999', text: 'hi' },
      { queryFn, dbPath: path.join(root, 'package.json') }
    )
    expect(result.ok).toBe(false)
    expect(result.message).toContain('was not found in the Messages database')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('requires confirmation for a group chat', () => {
    const queryFn = vi.fn(() => [{ guid: 'iMessage;+;chat1', displayName: 'Family', participantCount: 4 }])
    const deps = { queryFn, dbPath: path.join(root, 'package.json') }

    const blocked = messagesSend({ chat_id: 'iMessage;+;chat1', text: 'hi' }, deps)
    expect(blocked.planned).toBe(true)
    expect(blocked.message).toContain('4 participants')
    expect(osascript).not.toHaveBeenCalled()

    const confirmed = messagesSend({ chat_id: 'iMessage;+;chat1', text: 'hi', confirm: true }, deps)
    expect(confirmed.ok).toBe(true)
    expect(lastScript()).toContain('chat id "iMessage;+;chat1"')
  })

  it('requires text or an attachment', () => {
    const result = messagesSend({ to: ['+15551234567'] })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('provide text, attachment_path, or both')
  })

  it('rejects an attachment path that does not exist', () => {
    const result = messagesSend({ to: ['+15551234567'], attachment_path: '/tmp/definitely-not-here-93812.png' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('does not exist')
  })

  it('attaches an existing absolute file path', () => {
    const existing = path.join(root, 'package.json')
    const result = messagesSend({ to: ['+15551234567'], text: 'file', attachment_path: existing })
    expect(result.ok).toBe(true)
    expect(lastScript()).toContain(`send (POSIX file "${existing}") to theTarget`)
  })

  it('rejects a relative attachment path', () => {
    expect(validateAttachmentPath('relative/file.png').error).toContain('absolute path')
  })

  it('reports a database read failure instead of sending', () => {
    const queryFn = vi.fn(() => {
      throw new Error('database is locked')
    })
    const result = lookupChat('iMessage;+;chat1', { queryFn, dbPath: path.join(root, 'package.json') })
    expect(result.found).toBe(false)
    expect(result.error).toContain('database is locked')
  })
})


describe('recurrence and alerts', () => {
  it('builds an RRULE from structured arguments', () => {
    expect(buildRecurrenceRule({ frequency: 'weekly', interval: 2, by_day: ['MO', 'WE'], count: 10 }).rule)
      .toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10')
  })

  it('supports until and rejects count+until together', () => {
    expect(buildRecurrenceRule({ frequency: 'daily', until: '2026-12-31 09:00' }).rule).toMatch(/FREQ=DAILY;UNTIL=\d{8}T\d{6}Z/)
    expect(buildRecurrenceRule({ frequency: 'daily', count: 3, until: '2026-12-31 09:00' }).error).toContain('not both')
  })

  it('accepts a raw RRULE but rejects junk', () => {
    expect(buildRecurrenceRule({ recurrence: 'FREQ=MONTHLY;COUNT=3' }).rule).toBe('FREQ=MONTHLY;COUNT=3')
    expect(buildRecurrenceRule({ recurrence: '"; delete every event' }).error).toContain('RRULE')
  })

  it('rejects unsupported frequencies and intervals', () => {
    expect(buildRecurrenceRule({ frequency: 'hourly' }).error).toContain('frequency must be one of')
    expect(buildRecurrenceRule({ frequency: 'daily', interval: 0 }).error).toContain('interval')
    expect(buildRecurrenceRule({ frequency: 'weekly', by_day: ['XX'] }).error).toContain('by_day')
  })

  it('validates alert minutes', () => {
    expect(validateAlerts([15, 60]).minutes).toEqual([15, 60])
    expect(validateAlerts(['abc']).error).toContain('alerts_minutes_before')
    expect(validateAlerts([1, 2, 3, 4, 5, 6]).error).toContain('at most 5')
  })
})

describe('calendar_add', () => {
  it('creates an event on the named calendar and returns its id', () => {
    osascript.mockReturnValue('EVT-UID-1\n')
    const result = calendarAdd({
      calendar_name: 'Work',
      title: 'Standup',
      start: '2026-09-21 09:00',
      end: '2026-09-21 09:15',
      location: 'Zoom',
      frequency: 'weekly',
      by_day: ['MO'],
      alerts_minutes_before: [10]
    })

    expect(result.ok).toBe(true)
    expect(result.message).toContain('EVT-UID-1')
    const script = lastScript()
    expect(script).toContain('atmMakeDate(2026, 9, 21, 9, 0)')
    expect(script).toContain('summary:"Standup"')
    expect(script).toContain('if (name of cal) is "Work"')
    expect(script).toContain('set recurrence of newEvent to "FREQ=WEEKLY;BYDAY=MO"')
    expect(script).toContain('trigger interval:-10')
  })

  it('refuses natural language dates', () => {
    const result = calendarAdd({ calendar_name: 'Work', title: 'Standup', start: 'next tuesday at 9' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Natural language is not accepted for writes')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('refuses an impossible calendar date', () => {
    const result = calendarAdd({ calendar_name: 'Work', title: 'x', start: '2026-02-31 09:00' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('not a valid calendar date')
  })

  it('refuses an end before the start', () => {
    const result = calendarAdd({
      calendar_name: 'Work',
      title: 'x',
      start: '2026-09-21 10:00',
      end: '2026-09-21 09:00'
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('end is before start')
  })

  it('defaults a timed event to one hour, rolling past midnight', () => {
    expect(defaultEndParts({ year: 2026, month: 9, day: 21, hour: 9, minute: 30 }, false))
      .toEqual({ year: 2026, month: 9, day: 21, hour: 10, minute: 30 })
    expect(defaultEndParts({ year: 2026, month: 12, day: 31, hour: 23, minute: 30 }, false))
      .toEqual({ year: 2027, month: 1, day: 1, hour: 0, minute: 30 })
  })

  it('defaults an all-day event to the end of that day', () => {
    osascript.mockReturnValue('EVT-ALLDAY<<>>EK-LOCAL-1')
    const result = calendarAdd({ calendar_name: 'Work', title: 'Offsite', start: '2026-09-21' })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('EVT-ALLDAY')
    expect(result.message).toContain('eventkit_id: EK-LOCAL-1')
    expect(result.message).toContain('EventKit')
    const script = lastScript()
    expect(script).toContain('saveEventSpanCommitError')
    expect(script).toContain('var allDay = true')
    expect(script).toContain('event.allDay = allDay')
  })

  it('creates a non-recurring event through EventKit so remove can use the same ids', () => {
    osascript.mockReturnValue('75984151-1160-40A9-895E-D63B6C8808A8<<>>EK-SMOKE-1')
    const result = calendarAdd({
      calendar_name: 'Work',
      title: 'ATM smoke',
      start: '2026-09-21 09:00',
      end: '2026-09-21 10:00'
    })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('75984151-1160-40A9-895E-D63B6C8808A8')
    expect(result.message).toContain('eventkit_id: EK-SMOKE-1')
    expect(lastScript()).toContain('saveEventSpanCommitError')
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(osascript.mock.calls[0][1]).toMatchObject({ language: 'JavaScript' })
    const addScript = buildEventKitAddScript({
      calendarName: 'Work',
      title: 'ATM smoke',
      start: { year: 2026, month: 9, day: 21, hour: 9, minute: 0 },
      end: { year: 2026, month: 9, day: 21, hour: 10, minute: 0 },
      allDay: false,
      location: '',
      notes: '',
      alerts: [10]
    })
    expect(addScript).toContain('calendarItemExternalIdentifier')
    expect(addScript).toContain('eventIdentifier')
    expect(addScript).toContain('calendarItemIdentifier')
    expect(addScript).not.toContain('EVENTKIT_LOOKUP_FAILED')
    expect(addScript).toContain('defaultCalendarForNewEvents')
    expect(addScript).toContain('ObjC.unwrap')
    expect(addScript).toContain('calendarIdentifier')
    expect(addScript).toContain('writables.length === 1')
    expect(addScript).toContain('function jsString')
    expect(parseEventKitAddOutput('UID<<>>LOCAL<<>>Calendar')).toEqual({
      eventId: 'UID',
      eventKitId: 'LOCAL',
      calendar: 'Calendar'
    })
    expect(parseEventKitAddOutput('UID<<>>CAL:EVT<<>>Calendar<<>>ITEM')).toEqual({
      eventId: 'UID',
      eventKitId: 'CAL:EVT',
      calendar: 'Calendar'
    })
  })

  it('does not fall back to Calendar.app when EventKit create fails', () => {
    osascript.mockImplementation(() => {
      throw new Error('EVENTKIT_SAVE_FAILED: boom')
    })
    const result = calendarAdd({
      calendar_name: 'Work',
      title: 'x',
      start: '2026-09-21 09:00',
      end: '2026-09-21 10:00'
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('does not fall back to Calendar.app')
    expect(result.message).toContain('osascript kind=')
    expect(result.message).toContain('EVENTKIT_SAVE_FAILED')
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(osascript.mock.calls[0][1]).toMatchObject({ language: 'JavaScript' })
    expect(osascript.mock.calls[0][0]).not.toContain('make new event')
  })

  it('requires a calendar name so events do not land on the default', () => {
    const result = calendarAdd({ title: 'x', start: '2026-09-21 09:00' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('calendar_name is required')
  })

  it('explains a missing calendar', () => {
    osascript.mockImplementation(() => {
      throw new Error('script error: CALENDAR_NOT_FOUND')
    })
    const result = calendarAdd({ calendar_name: 'Nope', title: 'x', start: '2026-09-21 09:00' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('calendar_list_calendars')
  })
})

describe('calendar_edit, calendar_remove, calendar_rsvp', () => {
  it('edits only the supplied fields', () => {
    osascript.mockReturnValue('EVT-UID-1')
    const result = calendarEdit({ event_id: 'EVT-UID-1', title: 'New title', start: '2026-09-22 10:00' })
    expect(result.ok).toBe(true)
    const script = lastScript()
    expect(script).toContain('set summary of theEvent to "New title"')
    expect(script).toContain('set start date of theEvent to atmMakeDate(2026, 9, 22, 10, 0)')
    expect(script).not.toContain('set location of theEvent')
  })

  it('refuses an edit with nothing to change', () => {
    const result = calendarEdit({ event_id: 'EVT-UID-1' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('nothing to change')
  })

  it('refuses an edit without an event id', () => {
    const result = calendarEdit({ title: 'New title' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('event_id is required')
  })

  it('creates, edits, and removes through the EventKit session without re-query', () => {
    const calls = []
    setEventKitSession({
      request(cmd) {
        calls.push(cmd)
        if (cmd.op === 'create') return { ok: true, output: '0801367E-5F98-477D-873D-C6ED8CD662D8<<>>9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:0801367E-5F98-477D-873D-C6ED8CD662D8<<>>Calendar<<>>368D05E6-2D88-4800-8AE7-C40248D231AC' }
        return { ok: true, output: '1' }
      },
      close() {}
    })
    const added = calendarAdd({
      calendar_name: 'Calendar',
      title: 'ATM smoke',
      start: '2026-09-21 09:00',
      end: '2026-09-21 10:00'
    })
    expect(added.ok).toBe(true)
    expect(added.message).toContain('via: EventKit')
    expect(added.message).toContain('eventkit_id: 9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:0801367E-5F98-477D-873D-C6ED8CD662D8')
    expect(osascript).not.toHaveBeenCalled()

    const edited = calendarEdit({
      event_id: '0801367E-5F98-477D-873D-C6ED8CD662D8',
      eventkit_id: '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:0801367E-5F98-477D-873D-C6ED8CD662D8',
      title: 'Edited'
    })
    expect(edited.ok).toBe(true)
    expect(edited.message).toContain('EventKit')
    expect(osascript).not.toHaveBeenCalled()

    const removed = calendarRemove({
      event_id: '0801367E-5F98-477D-873D-C6ED8CD662D8',
      eventkit_id: '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:0801367E-5F98-477D-873D-C6ED8CD662D8',
      confirm: true
    })
    expect(removed.ok).toBe(true)
    expect(removed.message).toContain('EventKit')
    expect(osascript).not.toHaveBeenCalled()
    expect(calls.map((c) => c.op)).toEqual(['create', 'update', 'remove'])
    expect(calls[1].ids).toContain('9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:0801367E-5F98-477D-873D-C6ED8CD662D8')
    expect(calls[2].ids).toContain('0801367E-5F98-477D-873D-C6ED8CD662D8')
  })

  it('edits via EventKit when eventkit_id is present', () => {
    osascript.mockReturnValue('1')
    const result = calendarEdit({
      event_id: '7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      eventkit_id: '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      title: 'Edited'
    })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('EventKit')
    expect(lastScript()).toContain('findEventByIds')
    expect(lastScript()).toContain('9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B')
    expect(lastScript()).toContain('7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B')
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(osascript.mock.calls[0][1]).toMatchObject({ language: 'JavaScript' })
    expect(eventKitLookupIds(
      '7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B'
    )).toEqual([
      '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      '7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B'
    ])
  })

  it('does not hang in Calendar.app when eventkit_id edit fails', () => {
    osascript.mockImplementation(() => {
      throw new Error('EVENTKIT_NOT_FOUND status=4 writeOnly tried=9B7A:7F95')
    })
    const result = calendarEdit({
      event_id: '7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      eventkit_id: '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      title: 'Edited'
    })
    expect(result.ok).toBe(false)
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(osascript.mock.calls[0][1]).toMatchObject({ language: 'JavaScript' })
    expect(result.message).toContain('skipped')
    expect(result.message).not.toContain('denied Calendar access')
    expect(result.message).not.toContain('atmFindEvent')
  })

  it('does not hang in Calendar.app when eventkit_id remove fails', () => {
    osascript.mockImplementation(() => {
      throw new Error('EVENTKIT_NOT_FOUND status=4 writeOnly tried=9B7A:7F95')
    })
    const result = calendarRemove({
      event_id: '7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      eventkit_id: '9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B',
      confirm: true
    })
    expect(result.ok).toBe(false)
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(result.message).toContain('skipped')
    expect(result.message).not.toContain('denied Calendar access')
  })

  it('never removes an event without confirm', () => {
    const blocked = calendarRemove({ event_id: 'EVT-UID-1' })
    expect(blocked.planned).toBe(true)
    expect(blocked.message).toContain('CONFIRMATION REQUIRED')
    expect(osascript).not.toHaveBeenCalled()

    osascript.mockReturnValue('1')
    const confirmed = calendarRemove({ event_id: 'EVT-UID-1', eventkit_id: 'EK-1', confirm: true })
    expect(confirmed.ok).toBe(true)
    expect(confirmed.message).toContain('EventKit')
    const script = lastScript()
    expect(script).toContain('eventWithIdentifier')
    expect(script).toContain('calendarItemWithIdentifier')
    expect(script).toContain('calendarItemsWithExternalIdentifier')
    expect(script).toContain('removeEventSpanCommitError')
    expect(script).toContain('EK-1')
    expect(osascript).toHaveBeenCalledTimes(1)
    expect(osascript.mock.calls[0][1]).toMatchObject({ language: 'JavaScript' })
  })

  it('falls back to Calendar.app delete when EventKit cannot see the event', () => {
    osascript.mockImplementation((script) => {
      if (String(script).includes('calendarItemsWithExternalIdentifier')) {
        throw new Error('execution error: Error: Error: EVENTKIT_NOT_FOUND status=4 (-2700)')
      }
      return 'Standup'
    })
    const result = calendarRemove({ event_id: 'EVT-UID-1', calendar_name: 'Work', confirm: true })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('Standup')
    expect(osascript).toHaveBeenCalledTimes(2)
    const script = osascript.mock.calls[1][0]
    expect(script).toContain('if (name of cal) is "Work"')
    expect(script).toContain('delete (event id evId of cal)')
    expect(script).toContain('with timeout of 20 seconds')
    expect(script).not.toContain('delete (every event whose uid')
    expect(script).not.toContain('move to trash')
  })

  it('does not report a failed Calendar delete as Calendar.app unreachable', () => {
    osascript.mockImplementation(() => {
      throw new Error('Calendar got an error: Can\'t get event id "EVT-UID-1" of calendar "Work". (-1728)')
    })
    const result = calendarRemove({ event_id: 'EVT-UID-1', confirm: true })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('No event with that id was found')
    expect(result.message).toContain('osascript kind=')
    expect(result.message).toContain('-1728')
    expect(result.message).not.toContain('could not be reached')
    expect(result.message).not.toContain('denied Calendar access')
    expect(result.suppressTccAdvice).toBe(true)
    expect(osascript).toHaveBeenCalledTimes(2)
    expect(osascript.mock.calls[0][1]).toMatchObject({ language: 'JavaScript' })
  })

  it('removes via EventKit first so an iCloud Calendar.app hang is skipped', () => {
    osascript.mockImplementation((script) => {
      if (String(script).includes('calendarItemsWithExternalIdentifier')) return '1'
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = calendarRemove({ event_id: 'EVT-UID-1', confirm: true })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('EventKit')
    expect(result.message).toContain('EVT-UID-1')
    expect(osascript).toHaveBeenCalledTimes(1)
  })

  it('surfaces raw osascript codes on calendar_remove timeout instead of TCC deny', () => {
    osascript.mockImplementation((script) => {
      if (String(script).includes('calendarItemsWithExternalIdentifier')) {
        throw new Error('execution error: Error: Error: EVENTKIT_NOT_FOUND status=4 (-2700)')
      }
      throw new Error('spawnSync osascript ETIMEDOUT')
    })
    const result = calendarRemove({ event_id: 'EVT-UID-1', confirm: true })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('osascript kind=timeout')
    expect(result.message).toContain('ETIMEDOUT')
    expect(result.message).toContain('EVENTKIT_NOT_FOUND')
    expect(result.message).toContain('-2700')
    expect(result.message).toContain('not a TCC / Automation deny')
    expect(result.message).not.toContain('denied Calendar access')
    expect(result.suppressTccAdvice).toBe(true)
    expect(result.diagnostics).toContain('AppleScript')
    expect(result.diagnostics).toContain('EventKit')
  })

  it('keeps a hard Automation deny as TCC and still prints the AppleEvent code', () => {
    osascript.mockImplementation(() => {
      throw new Error('Not authorized to send Apple events to Calendar. (-1743)')
    })
    const result = calendarRemove({ event_id: 'EVT-UID-1', confirm: true })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('denied Calendar access')
    expect(result.message).toContain('osascript kind=')
    expect(result.message).toContain('-1743')
    expect(result.suppressTccAdvice).toBe(false)
  })

  it('looks up EventKit by eventIdentifier and externalIdentifier', () => {
    const script = buildEventKitRemoveScript('DC4AC0EF-5BF1-448C-8492-E48A95FCB492', { eventKitId: 'EK-LOCAL' })
    expect(script).toContain('calendarItemsWithExternalIdentifier')
    expect(script).toContain('eventWithIdentifier')
    expect(script).toContain('calendarItemWithIdentifier')
    expect(script).toContain('findEventByIds')
    expect(script).toContain('removeEventSpanCommitError')
    expect(script).toContain('DC4AC0EF-5BF1-448C-8492-E48A95FCB492')
    expect(script).toContain('EK-LOCAL')
    expect(script).toContain('writeOnly')
    expect(buildRemoveEventScript('EVT-1')).toContain('DELETE_TIMEOUT')
    const described = describeCalendarRemoveFailure(
      'calendar_remove',
      'delete calendar event EVT-1',
      { ok: false, error: 'spawnSync osascript ETIMEDOUT', kind: 'timeout' },
      { ok: false, error: 'EVENTKIT_NOT_FOUND status=4 writeOnly (-2700)', kind: 'not_found' }
    )
    expect(described.message).toContain('osascript kind=timeout error=spawnSync osascript ETIMEDOUT')
    expect(described.message).toContain('EVENTKIT_NOT_FOUND')
    expect(described.message).not.toContain('denied Calendar access')
    expect(described.suppressTccAdvice).toBe(true)
    expect(parseEventKitCalendarList('Home<<>>yes<<>>yes<<>>0<<>>On My Mac')).toEqual([
      { name: 'Home', writable: true, local: true, sourceType: 0, source: 'On My Mac' }
    ])
    expect(mergeCalendarSources(
      [{ name: 'Home', writable: true }],
      [{ name: 'Home', writable: true, local: true, sourceType: 0, source: 'On My Mac' }]
    )[0].local).toBe(true)
  })

  it('RSVPs with a validated response', () => {
    osascript.mockReturnValue('Team Sync')
    const result = calendarRsvp({ event_id: 'EVT-UID-1', response: 'tentative' })
    expect(result.ok).toBe(true)
    expect(lastScript()).toContain('set participation status of theAttendee to tentative')

    const bad = calendarRsvp({ event_id: 'EVT-UID-1', response: 'maybe' })
    expect(bad.ok).toBe(false)
    expect(bad.message).toContain('response must be one of')
  })

  it('reports when Calendar refuses to write the participation status', () => {
    osascript.mockImplementation(() => {
      throw new Error('script error: RSVP_NOT_SUPPORTED: cannot set')
    })
    const result = calendarRsvp({ event_id: 'EVT-UID-1', response: 'accept' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('answer the invitation in Calendar directly')
  })

  it('uses EventKit when Calendar.app is closed and EventKit returns calendars', () => {
    osascript.mockImplementation((script) => {
      if (String(script).includes('EKEventStore')) return 'Home<<>>yes<<>>yes<<>>0<<>>On My Mac'
      throw new Error("Application isn't running. (-600)")
    })
    const result = calendarListCalendars()
    expect(result.ok).toBe(true)
    expect(result.calendars[0].name).toBe('Home')
    expect(result.message).not.toContain('No calendars found')
  })

  it('reports the classic failure when EventKit comes back empty', () => {
    osascript.mockImplementation((script) => {
      if (String(script).includes('EKEventStore')) return ''
      throw new Error('Not authorized to send Apple events to Calendar. (-1743)')
    })
    const result = calendarListCalendars()
    expect(result.ok).toBe(false)
    expect(result.message).toContain(CALENDAR_TCC_GUIDANCE)
    expect(result.message).not.toContain('No calendars found')
    expect(buildEventKitListCalendarsScript()).toContain('EVENTKIT_LIST_FAILED')
  })

  it('lists calendars with writability', () => {
    osascript.mockReturnValue('Work<<>>yes|||Holidays<<>>no')
    const result = calendarListCalendars()
    expect(result.ok).toBe(true)
    expect(result.calendars).toEqual([
      { name: 'Work', writable: true },
      { name: 'Holidays', writable: false }
    ])
    expect(result.message).toContain('Holidays (read-only)')
  })

})


describe('contacts writes', () => {
  it('creates a contact and returns its id', () => {
    mockContactsAppleScript('ABCD-1234:ABPerson')
    const result = contactsAdd({
      first_name: 'Ada',
      last_name: 'Lovelace',
      emails: ['ada@example.com'],
      phones: ['+15551234567']
    })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('ABCD-1234:ABPerson')
    const script = lastScript()
    expect(script).toContain('first name:"Ada"')
    expect(script).toContain('value:"ada@example.com"')
    expect(script).toContain('value:"+15551234567"')
    expect(script).toContain('save')
  })

  it('refuses a contact with no name at all', () => {
    const result = contactsAdd({ emails: ['ada@example.com'] })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('at least first_name, last_name, or organization')
  })

  it('rejects an invalid email before touching Contacts', () => {
    const result = contactsAdd({ first_name: 'Ada', emails: ['nope'] })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('invalid email address')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('edits a contact by id', () => {
    mockContactsAppleScript('Ada Lovelace')
    const result = contactsEdit({ contact_id: 'ABCD-1234:ABPerson', organization: 'Analytical Engines' })
    expect(result.ok).toBe(true)
    expect(lastScript()).toContain('set organization of thePerson to "Analytical Engines"')
  })

  it('treats clearing every email as destructive', () => {
    const blocked = contactsEdit({ contact_id: 'ABCD-1234:ABPerson', replace_emails: true })
    expect(blocked.planned).toBe(true)
    expect(blocked.message).toContain('CONFIRMATION REQUIRED')
    expect(osascript).not.toHaveBeenCalled()
  })

  it('never removes a contact without confirm', () => {
    const blocked = contactsRemove({ contact_id: 'ABCD-1234:ABPerson' })
    expect(blocked.planned).toBe(true)
    expect(blocked.message).toContain('CONFIRMATION REQUIRED')
    expect(osascript).not.toHaveBeenCalled()

    mockContactsAppleScript('Ada Lovelace')
    const confirmed = contactsRemove({ contact_id: 'ABCD-1234:ABPerson', confirm: true })
    expect(confirmed.ok).toBe(true)
    expect(lastScript()).toContain('delete thePerson')
  })

  it('requires a contact id for deletes', () => {
    const result = contactsRemove({})
    expect(result.ok).toBe(false)
    expect(result.message).toContain('contact_id is required')
  })

  it('opens Contacts with open -a, then polls get name before CRUD', () => {
    expect(buildContactsLaunchScript()).toBe('tell application "Contacts" to launch')
    expect(buildContactsLaunchScript()).not.toContain('activate')
    expect(buildContactsReadyScript()).toBe('tell application "Contacts" to get name')
    expect(contactsAppIsReady('Contacts')).toBe(true)
    expect(contactsAppIsReady('READY')).toBe(true)
    expect(contactsAppIsReady('NOT_READY')).toBe(false)

    const opened = []
    const calls = []
    const result = ensureContactsAppReady({
      attempts: 3,
      intervalMs: 1,
      openRetryEvery: 4,
      sleep: () => {},
      openApp: (name) => { opened.push(name) },
      run: (script) => {
        calls.push(script)
        if (script.includes('to launch')) return { ok: true, output: '', kind: null }
        if (calls.filter((s) => s.includes('get name')).length < 2) {
          return { ok: false, kind: 'app_not_running', error: 'Application isn\'t running. (-600)', output: '' }
        }
        return { ok: true, output: 'Contacts', kind: null }
      }
    })
    expect(result.ok).toBe(true)
    expect(opened[0]).toBe('Contacts')
    expect(calls[0]).toContain('to launch')
    expect(calls.some((s) => s.includes('get name'))).toBe(true)
  })

  it('does not treat a launch/activate timeout as TCC; keeps polling get name', () => {
    const kinds = []
    const result = ensureContactsAppReady({
      attempts: 3,
      intervalMs: 1,
      openRetryEvery: 0,
      sleep: () => {},
      openApp: () => {},
      run: (script) => {
        if (script.includes('to launch')) {
          kinds.push('launch-timeout')
          return { ok: false, kind: 'timeout', error: 'spawnSync osascript ETIMEDOUT', output: '' }
        }
        kinds.push('get-name')
        return { ok: true, output: 'Contacts', kind: null }
      }
    })
    expect(result.ok).toBe(true)
    expect(kinds).toContain('launch-timeout')
    expect(kinds).toContain('get-name')
  })

  it('maps an exhausted launch timeout to app_not_running, not TCC', () => {
    const result = ensureContactsAppReady({
      attempts: 2,
      intervalMs: 1,
      openRetryEvery: 0,
      sleep: () => {},
      openApp: () => {},
      run: () => ({ ok: false, kind: 'timeout', error: 'spawnSync osascript ETIMEDOUT', output: '' })
    })
    expect(result.ok).toBe(false)
    expect(result.kind).toBe('app_not_running')
    expect(result.error).toContain('ETIMEDOUT')
  })

  it('retries open -a Contacts during a longer ready poll', () => {
    const opened = []
    let nameTries = 0
    const result = ensureContactsAppReady({
      attempts: 8,
      intervalMs: 1,
      openRetryEvery: 4,
      sleep: () => {},
      openApp: (name) => { opened.push(name) },
      run: (script) => {
        if (script.includes('get name')) {
          nameTries += 1
          if (nameTries < 6) {
            return { ok: false, kind: 'app_not_running', error: 'Application isn\'t running. (-600)', output: '' }
          }
          return { ok: true, output: 'Contacts', kind: null }
        }
        return { ok: true, output: '', kind: null }
      }
    })
    expect(result.ok).toBe(true)
    expect(opened[0]).toBe('Contacts')
    expect(opened.length).toBeGreaterThanOrEqual(2)
    expect(nameTries).toBeGreaterThanOrEqual(6)
  })

  it('does not label a Contacts -600 cold launch as Automation / attribution', () => {
    const result = contactsAdd(
      { first_name: 'Ada' },
      {
        attempts: 1,
        sleep: () => {},
        run: () => ({
          ok: false,
          kind: 'app_not_running',
          error: 'Contacts got an error: Application isn\'t running. (-600)',
          output: ''
        })
      }
    )
    expect(result.ok).toBe(false)
    expect(result.message).toContain(CONTACTS_APP_NOT_RUNNING_GUIDANCE)
    expect(result.message).toContain('kind=app_not_running')
    expect(result.message).toContain('-600')
    expect(result.message).not.toContain(ATTRIBUTION_GUIDANCE)
    expect(result.message).not.toContain(CONTACTS_TCC_GUIDANCE)
  })

  it('mail, messages, and calendar failure paths handle app_not_running', () => {
    const mail = fs.readFileSync(path.join(root, 'lib/mailWrite.js'), 'utf8')
    const messages = fs.readFileSync(path.join(root, 'lib/messagesWrite.js'), 'utf8')
    const calendar = fs.readFileSync(path.join(root, 'lib/calendarWrite.js'), 'utf8')
    expect(mail).toContain('kind === "app_not_running"')
    expect(mail).toContain('MAIL_APP_NOT_RUNNING_GUIDANCE')
    expect(messages).toContain('kind === "app_not_running"')
    expect(messages).toContain('MESSAGES_APP_NOT_RUNNING_GUIDANCE')
    expect(calendar).toContain('kind === "app_not_running"')
    expect(calendar).toContain('CALENDAR_APP_NOT_RUNNING_GUIDANCE')
    expect(MAIL_APP_NOT_RUNNING_GUIDANCE).toContain('Keep Mail, Messages, and Contacts running')
    expect(MESSAGES_APP_NOT_RUNNING_GUIDANCE).toContain('Keep Mail, Messages, and Contacts running')
    expect(CALENDAR_APP_NOT_RUNNING_GUIDANCE).toContain('do not require Calendar.app to stay open')
  })

  it('does not remap a launch attribution deny to app_not_running', () => {
    const result = ensureContactsAppReady({
      attempts: 3,
      sleep: () => {},
      openApp: () => {},
      run: () => ({
        ok: false,
        kind: 'attribution',
        error: 'Can\'t get application "Contacts". (-1728)',
        output: ''
      })
    })
    expect(result.ok).toBe(false)
    expect(result.kind).toBe('attribution')
    expect(result.error).toContain('-1728')
  })

  it('keeps Contacts ensure-running in the write handlers, not the stdio client', () => {
    const contactsSrc = fs.readFileSync(path.join(root, 'lib/contactsWrite.js'), 'utf8')
    const toolsSrc = fs.readFileSync(path.join(root, 'lib/writeTools.js'), 'utf8')
    const bridgeSrc = fs.readFileSync(path.join(root, 'lib/writeBridge.js'), 'utf8')
    expect(contactsSrc).toContain('ensureContactsAppReady')
    expect(contactsSrc).toContain('safeOpenApp')
    expect(toolsSrc).not.toContain('ensureContactsAppReady')
    expect(bridgeSrc).not.toContain('ensureContactsAppReady')
    expect(CONTACTS_READY_ATTEMPTS * CONTACTS_READY_INTERVAL_MS).toBeGreaterThanOrEqual(8000)
    expect(CONTACTS_READY_BUDGET_MS).toBeLessThanOrEqual(20000)
    expect(CONTACTS_LAUNCH_TIMEOUT_MS).toBeLessThanOrEqual(4000)
    expect(CONTACTS_READY_SCRIPT_TIMEOUT_MS).toBeLessThanOrEqual(2000)
    expect(CONTACTS_READY_BUDGET_MS + 60000).toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MS)
  })

  it('stops the ready poll when the wall-clock budget is exhausted', () => {
    let t = 0
    let nameTries = 0
    const result = ensureContactsAppReady({
      attempts: 16,
      intervalMs: 1,
      budgetMs: 50,
      launchTimeoutMs: 20,
      readyTimeoutMs: 20,
      openRetryEvery: 0,
      sleep: () => {},
      openApp: () => {},
      now: () => t,
      run: (script, opts) => {
        expect(opts.timeout).toBeLessThanOrEqual(20)
        t += 30
        if (script.includes('get name')) nameTries += 1
        return { ok: false, kind: 'timeout', error: 'spawnSync osascript ETIMEDOUT', output: '' }
      }
    })
    expect(result.ok).toBe(false)
    expect(result.kind).toBe('app_not_running')
    expect(nameTries).toBeLessThan(16)
  })

  it('safeOpenApp only allows Contacts/Mail/Messages via open -a argv', () => {
    expect(OPEN_APP_ALLOWLIST).toEqual(['Contacts', 'Mail', 'Messages'])
    expect(() => safeOpenApp('Contacts; rm -rf /')).toThrow(/not allowed/)
    expect(() => safeOpenApp('../Mail')).toThrow(/not allowed/)
    const seen = []
    safeOpenApp('Contacts', {
      spawn: (cmd, args, opts) => {
        seen.push({ cmd, args, shell: opts.shell })
        return { status: 0, stdout: '', stderr: '', error: null }
      }
    })
    expect(seen[0]).toEqual({ cmd: 'open', args: ['-a', 'Contacts'], shell: false })
  })

  it('still maps a hard Contacts deny (-1743) to TCC, not cold-launch', () => {
    osascript.mockImplementation(() => {
      throw new Error('Not authorized to send Apple events to Contacts. (-1743)')
    })
    const result = contactsAdd({ first_name: 'Ada' }, { attempts: 1, sleep: () => {} })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(CONTACTS_TCC_GUIDANCE)
    expect(result.message).not.toContain(CONTACTS_APP_NOT_RUNNING_GUIDANCE)
  })
})


describe('write tool definitions', () => {
  it('registers every handler with a schema, and no Reminders tools', () => {
    const definedNames = WRITE_TOOL_DEFINITIONS.map((t) => t.name)
    expect(definedNames.sort()).toEqual([...WRITE_TOOL_NAMES].sort())
    expect(definedNames.some((n) => n.includes('reminder'))).toBe(false)
    expect(definedNames).not.toContain('mail_automation_probe')
    expect(definedNames).not.toContain('messages_automation_probe')
    expect(SMOKE_ONLY_AUTOMATION_PROBES).toContain('mail_automation_probe')
    expect(SMOKE_ONLY_AUTOMATION_PROBES).toContain('messages_automation_probe')
    expect(isWriteTool('mail_automation_probe')).toBe(false)
    expect(isWriteTool('messages_automation_probe')).toBe(false)
    expect(Object.keys(WRITE_TOOL_HANDLERS)).not.toContain('mail_automation_probe')
    expect(Object.keys(WRITE_TOOL_HANDLERS)).not.toContain('messages_automation_probe')
  })

  it('uses snake_case names and object schemas', () => {
    for (const tool of WRITE_TOOL_DEFINITIONS) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/)
      expect(tool.description.length).toBeGreaterThan(20)
      expect(tool.inputSchema.type).toBe('object')
      for (const param of Object.keys(tool.inputSchema.properties)) {
        expect(param).toMatch(/^[a-z][a-z0-9_]*$/)
      }
    }
  })

  it('offers dry_run and confirm on every mutating tool', () => {
    for (const tool of WRITE_TOOL_DEFINITIONS) {
      if (tool.name === 'calendar_list_calendars') continue
      expect(Object.keys(tool.inputSchema.properties)).toContain('dry_run')
      expect(Object.keys(tool.inputSchema.properties)).toContain('confirm')
    }
  })

  it('recognizes write tools and rejects unknown ones', () => {
    expect(isWriteTool('mail_send')).toBe(true)
    expect(isWriteTool('mail_search')).toBe(false)
    expect(executeWriteToolLocally('reminders_add', {}).ok).toBe(false)
  })

  it('sets MCP isError for planned writes and omits it for verified sends', () => {
    const planned = mcpWriteResult({
      ok: false,
      planned: true,
      delivered: false,
      message: 'DRY RUN (mail_send): would send. Nothing was changed.'
    })
    expect(planned.isError).toBe(true)
    expect(planned.content[0].text).toContain('DRY RUN')
    expect(planned.content[0].text).not.toContain('verified in Sent')

    const verified = mcpWriteResult({
      ok: true,
      delivered: true,
      mailbox: 'sent',
      message: 'mail_send: sent (verified in Sent). mailbox: sent delivery: sent'
    })
    expect(verified.isError).toBeUndefined()
    expect(verified.content[0].text).toContain('verified in Sent')
  })

  it('keeps Automation probes off the MCP CallTool write surface', async () => {
    expect(isWriteTool('mail_automation_probe')).toBe(false)
    expect(isWriteTool('messages_automation_probe')).toBe(false)
    expect(executeWriteToolLocally('mail_automation_probe', {}).message).toContain('Unknown write tool')
    expect(executeWriteToolLocally('messages_automation_probe', {}).unsupported).toBe(true)
    const mail = await dispatchWriteTool('mail_automation_probe', {})
    const messages = await dispatchWriteTool('messages_automation_probe', {})
    expect(mail.ok).toBe(false)
    expect(mail.message).toContain('Unknown write tool')
    expect(messages.ok).toBe(false)
    expect(messages.message).toContain('Unknown write tool')
  })

  it('never ships a Reminders tool', () => {
    const source = fs.readFileSync(path.join(root, 'lib/writeTools.js'), 'utf8')
    expect(source.toLowerCase()).not.toContain('reminders_')
  })

  it('routes writes before the index gate so they work while the daemon holds the lock', () => {
    const indexSrc = fs.readFileSync(path.join(root, 'index.js'), 'utf8')
    const dispatchAt = indexSrc.indexOf('isWriteTool(name)')
    const switchAt = indexSrc.indexOf('switch (name)')

    expect(dispatchAt).toBeGreaterThan(-1)
    expect(dispatchAt).toBeLessThan(switchAt)
    const writeBlock = indexSrc.slice(dispatchAt, switchAt)
    expect(writeBlock).not.toContain('requireIndex')
    expect(indexSrc).toContain('requireIndex("emails")')
    expect(indexSrc).toContain('mcpWriteResult')
  })

  it('only the indexer daemon serves the write bridge', () => {
    const indexSrc = fs.readFileSync(path.join(root, 'index.js'), 'utf8')
    const daemonBranch = indexSrc.match(/if \(INDEXER_MODE && !INDEXER_WORKER\) \{([\s\S]*?)\n  \}/)?.[1]

    expect(daemonBranch).toContain('await startWriteBridge()')
    expect(daemonBranch.indexOf('startIndexerWorker()')).toBeGreaterThan(daemonBranch.indexOf('await startWriteBridge()'))
    expect(indexSrc).toContain('stopWriteBridge()')
  })

  it('starts the bridge before any index work, and survives a bad index', () => {
    const indexSrc = fs.readFileSync(path.join(root, 'index.js'), 'utf8')
    const bridgeAt = indexSrc.indexOf('await startWriteBridge()')
    const readinessAt = indexSrc.indexOf('await checkIfFirstRun()')

    expect(bridgeAt).toBeGreaterThan(-1)
    expect(bridgeAt).toBeLessThan(readinessAt)
    expect(indexSrc).toContain('Could not determine index state')
    expect(indexSrc).toContain('Indexing startup failed')
  })
})

describe('write smoke script routing (ship gate)', () => {
  it('uses the write bridge whenever the daemon is listening', async () => {
    const { resolveSmokePath } = await import('../../scripts/smoke-writes.js')
    const route = resolveSmokePath({ apply: true, bridgeUp: true, allowLocal: false, indexerMode: false })

    expect(route.proceed).toBe(true)
    expect(route.path).toBe('daemon')
    expect(route.reason).toContain('indexer daemon')
  })

  it('fails fast on --apply when no bridge is listening', async () => {
    const { resolveSmokePath } = await import('../../scripts/smoke-writes.js')
    const route = resolveSmokePath({ apply: true, bridgeUp: false, allowLocal: false, indexerMode: false })

    expect(route.proceed).toBe(false)
    expect(route.reason).toContain('LaunchAgent')
    expect(route.reason).toContain('--allow-local')
    expect(route.reason).toContain('refused')
  })

  it('allows an explicit local run and the daemon itself', async () => {
    const { resolveSmokePath } = await import('../../scripts/smoke-writes.js')
    expect(resolveSmokePath({ apply: true, bridgeUp: false, allowLocal: true, indexerMode: false }))
      .toMatchObject({ proceed: true, path: 'local' })
    expect(resolveSmokePath({ apply: true, bridgeUp: false, allowLocal: false, indexerMode: true }))
      .toMatchObject({ proceed: true, path: 'local' })
  })

  it('never blocks a dry run', async () => {
    const { resolveSmokePath } = await import('../../scripts/smoke-writes.js')
    expect(resolveSmokePath({ apply: false, bridgeUp: false, allowLocal: false, indexerMode: false }).proceed).toBe(true)
  })

  it('treats the live calendar listing as advisory during a dry run', async () => {
    const { calendarListSeverity } = await import('../../scripts/smoke-writes.js')
    expect(calendarListSeverity(false)).toBe('warning')
    expect(calendarListSeverity(true)).toBe('error')
  })

  it('does not claim a dry run changes nothing at all', async () => {
    const source = fs.readFileSync(path.join(root, 'scripts/smoke-writes.js'), 'utf8')
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8')

    expect(source).toContain('no creates, edits, or deletes')
    expect(source).toContain('live Calendar.app query')
    expect(source).toContain('make new outgoing message')
    expect(readme).toContain('dry_run')
    expect(readme).not.toMatch(/dry run changes nothing at all/i)
  })

  it('documents the permissions a user has to grant, not a Contacts/Calendars + button', () => {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8')
    const smoke = fs.readFileSync(path.join(root, 'scripts/smoke-writes.js'), 'utf8')

    expect(readme).toContain('System Settings → Privacy & Security → Automation')
    expect(readme).toContain('npm run smoke:writes -- --apply')
    expect(readme).not.toMatch(/smoke:writes --apply/)
    expect(readme).toContain('Full Disk Access')
    expect(readme).toContain('Do not add node with the **+** button')
    expect(readme).toContain('often have no Add button')
    expect(readme).not.toMatch(/Grok|anysphere|\bsand\b/i)
    expect(readme).not.toContain('Mac Mini')
    expect(readme).not.toContain('MacBook')

    expect(readme).toContain('Mail, Messages, Contacts, Calendar, and System Events')
    expect(readme).toContain('Leave **Mail, Messages, and Contacts** running')
    expect(readme).toContain('Calendar does not need to stay open')
    expect(smoke).toContain('Keep Contacts, Mail, and Messages running')
    expect(smoke).toContain('Calendar does not need to stay open (EventKit)')
    expect(readme).toContain('does not talk to those apps')
    expect(readme).toContain('only an explicit permission error does')
    expect(readme).toContain('apple-tools-mcp permissions')
    expect(readme).toContain('npx apple-tools-mcp permissions')
    expect(readme).toContain('npm run permissions')
    expect(readme).toContain('$(which node) $(which apple-tools-mcp) permissions')
    expect(readme).toContain('process.execPath')
    expect(readme).toContain('Terminal.app')
    expect(readme).toContain('only prints a reminder')
    expect(readme).toContain('optional `eventkit_id` from add')

    expect(smoke).toContain('Privacy & Security > Automation')
    expect(smoke).toContain('Do not add node via +')
    expect(smoke).toContain('Mail.app')
    expect(smoke).toContain('Messages.app')
    expect(smoke).toContain('TCC / Automation denied')
    expect(smoke).toContain('make new outgoing message')
    expect(smoke).toContain('mail_send')
    expect(smoke).toContain('never touches Mail')
    expect(smoke).toContain('probeMessagesAutomation')
    expect(smoke).toContain('probeMailAutomation')
    expect(smoke).toContain('never touches Messages')
    expect(smoke).toContain('delete-path failure')
    expect(smoke).toContain('osascript kind=')
    expect(smoke).toContain('EventKit fallback')
    expect(smoke).toContain('createdViaEventKit')
    expect(smoke).toContain('via: EventKit')
    expect(smoke).toContain('eventkit_id: eventKitId')
    expect(smoke).toMatch(/run\("calendar_edit"[\s\S]*eventkit_id:/)
    expect(smoke).toMatch(/run\("calendar_remove"[\s\S]*eventkit_id:/)
    expect(smoke).not.toMatch(/run\("mail_automation_probe"/)
    expect(smoke).not.toMatch(/run\("messages_automation_probe"/)
  })

  it('plans a live Mail compose so a TCC deny fails setup, not production', async () => {
    const {
      mailProbeSeverity,
      messagesProbeSeverity,
      planMailSmokeTouch,
      planMessagesSmokeTouch,
      mailDraftSmokeArgs
    } = await import('../../scripts/smoke-writes.js')

    expect(mailProbeSeverity(false)).toBe('warning')
    expect(mailProbeSeverity(true)).toBe('error')

    expect(planMailSmokeTouch({ apply: false, daemonPath: false })).toMatchObject({
      useLocalHelper: true,
      useMailDraft: false
    })
    expect(planMailSmokeTouch({ apply: true, daemonPath: true })).toMatchObject({
      useLocalHelper: true,
      useMailDraft: true
    })
    expect(planMailSmokeTouch({ apply: false, daemonPath: false }).reason).toContain('dry_run never touches Mail')

    expect(messagesProbeSeverity(true)).toBe('error')
    expect(planMessagesSmokeTouch().useLocalHelper).toBe(true)
    expect(planMessagesSmokeTouch().reason).toContain('never touches Messages')

    const draft = mailDraftSmokeArgs('20260920143000')
    expect(draft.subject).toContain('ATM Mail Automation probe')
    expect(draft.to[0]).toContain('atm-mail-probe-')
  })

  it('dispatches through the production write path, not the write modules directly', () => {
    const source = fs.readFileSync(path.join(root, 'scripts/smoke-writes.js'), 'utf8')

    expect(source).toContain('dispatchWriteTool')
    expect(source).toContain('result.planned === true')
    expect(source).not.toMatch(/from "\.\.\/lib\/contactsWrite\.js"/)
    expect(source).not.toMatch(/from "\.\.\/lib\/calendarWrite\.js"/)
  })
})

describe('write smoke script (QA prove-out helpers)', () => {
  it('defaults to a dry run and opts in with --apply', async () => {
    const { parseSmokeArgs } = await import('../../scripts/smoke-writes.js')
    expect(parseSmokeArgs([])).toEqual({ apply: false, keep: false, allowLocal: false, calendar: null })
    expect(parseSmokeArgs(['--apply'])).toEqual({ apply: true, keep: false, allowLocal: false, calendar: null })
    expect(parseSmokeArgs(['--apply', '--keep'])).toEqual({ apply: true, keep: true, allowLocal: false, calendar: null })
    expect(parseSmokeArgs(['--apply', '--calendar=Work']).calendar).toBe('Work')
    expect(parseSmokeArgs(['--apply', '--allow-local']).allowLocal).toBe(true)
  })

  it('reads the new ids back out of success messages', async () => {
    const { extractContactId, extractEventId } = await import('../../scripts/smoke-writes.js')
    expect(extractContactId('contacts_add: contact created. contact_id: ABCD-1234:ABPerson name: Ada'))
      .toBe('ABCD-1234:ABPerson')
    expect(extractContactId('contacts_add failed — ...')).toBeNull()
    expect(extractEventId('calendar_add: event created. event_id: EVT-UID-1 calendar: Work'))
      .toBe('EVT-UID-1')
    expect(extractEventId('calendar_add failed — ...')).toBeNull()
    const { extractEventKitId, pickSmokeCalendar } = await import('../../scripts/smoke-writes.js')
    expect(extractEventKitId('calendar_add: event created. event_id: EVT-1 eventkit_id: EK-1 via: EventKit'))
      .toBe('EK-1')
    expect(extractEventKitId('eventkit_id: 9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B calendar: Calendar'))
      .toBe('9B7ABDFC-DCB9-44D1-8429-6404A0E2DA3B:7F95121D-631F-4D8C-8E74-7BC9FD7B2E2B')
    const { createdViaEventKit } = await import('../../scripts/smoke-writes.js')
    expect(createdViaEventKit('calendar_add: event created. event_id: EVT-1 eventkit_id: EK-1 via: EventKit')).toBe(true)
    expect(createdViaEventKit('calendar_add: event created. event_id: EVT-1 calendar: Calendar')).toBe(false)
    expect(pickSmokeCalendar([
      { name: 'iCloud', writable: true, local: false },
      { name: 'Home', writable: true, local: true }
    ], null)).toEqual({ name: 'Home', reason: 'On My Mac (EventKit sourceType local)' })
    expect(pickSmokeCalendar([{ name: 'Work', writable: true }], 'Work').name).toBe('Work')
  })

  it('schedules the smoke event far enough out to miss real appointments', async () => {
    const { smokeEventWindow } = await import('../../scripts/smoke-writes.js')
    const now = new Date(2026, 8, 20, 12, 0, 0)
    const window = smokeEventWindow(now)

    expect(window.start).toMatch(/^\d{4}-\d{2}-\d{2} 03:00$/)
    expect(window.end).toMatch(/^\d{4}-\d{2}-\d{2} 04:00$/)
    expect(new Date(window.start).getTime() - now.getTime()).toBeGreaterThan(300 * 24 * 60 * 60 * 1000)
  })
})

describe('contacts write denial names the host entitlement limit', () => {
  it('reports the AddressBook gate rather than a bare AppleScript error', () => {
    osascript.mockImplementation(() => {
      throw new Error('execution error: Not authorized to send Apple events to Contacts. (-1743)')
    })
    const result = contactsAdd({ first_name: 'Ada', confirm: true })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('com.apple.security.personal-information.addressbook')
    expect(result.message).not.toContain('apple-tools-indexer')
    expect(result.message).toContain('reads')
  })

  it('keeps the calendar denial specific to the calendars entitlement', () => {
    osascript.mockImplementation(() => {
      throw new Error('execution error: Calendar got an error: Operation not permitted')
    })
    const result = calendarRemove({ event_id: 'EVT-1', confirm: true })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('com.apple.security.personal-information.calendars')
    expect(result.message).not.toContain('apple-tools-indexer')
    expect(result.message).not.toContain('addressbook')
  })
})

describe('dispatchWriteTool routing', () => {
  it('runs locally in the indexer daemon without probing the bridge', async () => {
    const probe = vi.fn()
    const runLocally = vi.fn(() => ({ ok: true, message: 'done' }))
    const result = await dispatchWriteTool('contacts_add', { first_name: 'Ada' }, {
      indexerMode: true,
      probe,
      runLocally
    })
    expect(probe).not.toHaveBeenCalled()
    expect(runLocally).toHaveBeenCalled()
    expect(result.message).toBe('done')
  })

  it('delegates a privacy-gated write to the daemon when the bridge answers', async () => {
    const request = vi.fn(async () => ({ delivered: true, response: { ok: true, message: 'daemon did it' } }))
    const runLocally = vi.fn()
    const result = await dispatchWriteTool('contacts_remove', { contact_id: 'x', confirm: true }, {
      indexerMode: false,
      probe: async () => true,
      request,
      runLocally
    })
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ tool: 'contacts_remove' }))
    expect(runLocally).not.toHaveBeenCalled()
    expect(result.message).toBe('daemon did it')
  })

  it('falls back to local execution when the bridge does not answer', async () => {
    const runLocally = vi.fn(() => ({ ok: true, message: 'local' }))
    const result = await dispatchWriteTool('calendar_add', {}, {
      indexerMode: false,
      probe: async () => true,
      request: async () => ({ delivered: false, response: null, error: 'ECONNREFUSED' }),
      runLocally
    })
    expect(runLocally).toHaveBeenCalled()
    expect(result.message).toBe('local')
  })

  it('falls back in-process when daemon mail_send reports System Events unsupported', async () => {
    const request = vi.fn(async () => ({
      delivered: true,
      response: {
        ok: false,
        unsupported: true,
        sendStarted: false,
        delivered: false,
        message: `mail_send failed — attempted to send. ${MAIL_GUI_SCRIPTING_GUIDANCE}`
      }
    }))
    const runLocally = vi.fn(() => ({ ok: true, delivered: true, message: 'in-process sent' }))
    const result = await dispatchWriteTool(
      'mail_send',
      { to: ['a@example.com'], subject: 'Hi', body: 'Hello' },
      {
        indexerMode: false,
        probe: async () => true,
        request,
        runLocally
      }
    )
    expect(runLocally).toHaveBeenCalled()
    expect(result.message).toBe('in-process sent')
    expect(result.ok).toBe(true)
  })

  it('explains the TCC host constraint when a local write is denied', async () => {
    const result = await dispatchWriteTool('contacts_add', {}, {
      indexerMode: false,
      probe: async () => false,
      runLocally: () => ({
        ok: false,
        message: 'contacts_add failed — Not authorized to send Apple events to Contacts. (-1743)'
      })
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Terminal.app')
    expect(result.message).toContain('process.execPath')
    expect(result.message).toContain('Do not start apple-tools-indexer')
    expect(result.message).not.toMatch(/LaunchAgent/)
  })

  it('appends Terminal host advice after handlers rewrite Contacts/Calendar/Messages/attribution copy', async () => {
    const cases = [
      ['contacts_add', CONTACTS_TCC_GUIDANCE],
      ['calendar_list_calendars', CALENDAR_TCC_GUIDANCE],
      ['messages_send', MESSAGES_TCC_GUIDANCE],
      ['contacts_add', ATTRIBUTION_GUIDANCE]
    ]
    for (const [tool, guidance] of cases) {
      const result = await dispatchWriteTool(tool, {}, {
        indexerMode: false,
        probe: async () => false,
        runLocally: () => ({
          ok: false,
          message: `${tool} failed — attempted to write. ${guidance}`
        })
      })
      expect(result.ok).toBe(false)
      expect(result.message).toContain(guidance)
      expect(result.message).toContain('Terminal.app')
      expect(result.message).toContain('Do not start apple-tools-indexer')
      expect(result.message).not.toMatch(/LaunchAgent/)
    }
  })

  it('appends Terminal host advice when a real contacts_add rewrite has no -1743 left', async () => {
    osascript.mockImplementation(() => {
      throw new Error('Not authorized to send Apple events to Contacts. (-1743)')
    })
    const result = await dispatchWriteTool('contacts_add', { first_name: 'Ada' }, {
      indexerMode: false,
      probe: async () => false
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(CONTACTS_TCC_GUIDANCE)
    expect(result.message).not.toContain('(-1743)')
    expect(result.message).toContain('Terminal.app')
    expect(result.message).toContain('Do not start apple-tools-indexer')
  })

  it('does not append host TCC advice to a Mail send timeout', async () => {
    const result = await dispatchWriteTool('mail_reply', {}, {
      indexerMode: false,
      probe: async () => false,
      runLocally: () => ({
        ok: false,
        message: `mail_reply failed — attempted to reply. ${MAIL_SEND_TIMEOUT_GUIDANCE}`
      })
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(MAIL_SEND_TIMEOUT_GUIDANCE)
    expect(result.message).not.toContain('Terminal.app')
    expect(result.message).not.toContain('Do not start apple-tools-indexer')
    expect(result.message).not.toContain('LaunchAgent')
  })

  it('appends Mini write-bridge copy when rewritten Contacts deny happens with a live socket', async () => {
    const result = await dispatchWriteTool('contacts_add', {}, {
      indexerMode: false,
      probe: async () => true,
      request: async () => ({ delivered: false, response: null, error: 'ECONNREFUSED' }),
      runLocally: () => ({
        ok: false,
        message: `contacts_add failed — attempted to add Ada. ${CONTACTS_TCC_GUIDANCE}`
      })
    })
    expect(result.message).toContain(CONTACTS_TCC_GUIDANCE)
    expect(result.message).toContain('indexer daemon was reachable')
    expect(result.message).not.toContain('Do not start apple-tools-indexer')
  })

  it('does not append TCC fallback advice when calendar_remove suppresses it', async () => {
    const result = await dispatchWriteTool('calendar_remove', { event_id: 'x', confirm: true }, {
      indexerMode: false,
      probe: async () => false,
      runLocally: () => ({
        ok: false,
        suppressTccAdvice: true,
        message: 'calendar_remove failed — Calendar.app delete timed out. osascript kind=timeout error=spawnSync osascript ETIMEDOUT codes=ETIMEDOUT'
      })
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('osascript kind=timeout')
    expect(result.message).not.toContain('No indexer daemon is running')
    expect(result.message).not.toContain('apple-tools-indexer')
  })
})
