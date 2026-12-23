import { describe, it, expect } from 'vitest'
import {
  planWrite,
  plannedWriteResult,
  isMessagesHandle,
  validateEmailList,
  validateMessageId,
  validateEventId,
  validateContactId,
  validateChatGuid,
  validateCalendarName,
  validateLabel,
  validateBody,
  validateSubject,
  writeErrorMessage,
  isFlagTrue,
  MAX_RECIPIENTS,
  MAX_BODY_LENGTH
} from '../../lib/writeGuards.js'

describe('write guards', () => {
  it('runs a write only when it is not a dry run and any delete or multi-recipient send is confirmed', () => {
    const rows = [
      [{ destructive: true, dryRun: true, confirm: true }, 'dry_run'],
      [{ destructive: true }, 'needs_confirm'],
      [{ destructive: true, confirm: true }, 'execute'],
      [{ recipientCount: 1 }, 'execute'],
      [{ recipientCount: 2 }, 'needs_confirm'],
      [{ recipientCount: 9, confirm: true }, 'execute']
    ]
    for (const [options, decision] of rows) {
      const plan = planWrite({ action: 'mail_send', summary: 'send', ...options })
      expect([plan.decision, plan.proceed], JSON.stringify(options)).toEqual([decision, decision === 'execute'])
    }
    expect([true, 'true', false, 'yes', undefined].map(isFlagTrue)).toEqual([true, true, false, false, false])
  })

  it('reports a dry run or unconfirmed write as planned, never delivered', () => {
    for (const options of [{ dryRun: true }, { recipientCount: 2 }]) {
      const result = plannedWriteResult(planWrite({ action: 'mail_send', summary: 'send mail to a@example.com', ...options }))
      expect(result).toMatchObject({ ok: false, planned: true, delivered: false })
      expect(result.message).toContain('a@example.com')
    }
  })

  it('takes recipients from arrays, comma lists and display names and rejects the whole list on one bad address', () => {
    expect(validateEmailList('Jo Doe <jo@example.com>, peter+tag@mail.example.co.uk', 'to'))
      .toEqual({ error: null, addresses: ['jo@example.com', 'peter+tag@mail.example.co.uk'] })
    expect(validateEmailList('jo@example.com, ,', 'to')).toEqual({ error: null, addresses: ['jo@example.com'] })
    for (const list of [['ok@example.com', 'nope'], ['a@b'], ['a@b.com; do shell script "x"']]) {
      const result = validateEmailList(list, 'to')
      expect(result.addresses, list.join()).toEqual([])
      expect(result.error).toBeTruthy()
    }
    const many = Array.from({ length: MAX_RECIPIENTS + 1 }, (_, i) => `user${i}@example.com`)
    expect(validateEmailList(many, 'to').error).toContain('limit')
  })

  it('accepts real handles and ids and rejects injection in them', () => {
    expect(['+15551234567', '(555) 123-4567', 'peter@example.com', '12', '"; do shell script "x"'].map(isMessagesHandle))
      .toEqual([true, true, true, false, false])
    expect(validateMessageId('<abc123@mail.example.com>')).toBe('abc123@mail.example.com')
    expect(validateMessageId('abc" & do shell script "whoami')).toBeNull()
    expect(validateMessageId(undefined)).toBeNull()
    const rows = [
      [validateEventId, '7F3A9C21-1234-4A00-9B77-DEADBEEF0001', 'evt"; delete every event'],
      [validateContactId, 'ABCD1234-5678:ABPerson', 'id with space'],
      [validateChatGuid, 'iMessage;+;chat123456789', 'chat"evil'],
      [validateCalendarName, 'Work', 'Cal"injection'],
      [validateCalendarName, 'Home', 'line\nbreak'],
      [validateChatGuid, 'iMessage;-;+15551234567', 'chat\nbreak'],
      [validateLabel, 'mobile', 'work"; delete']
    ]
    for (const [validate, good, bad] of rows) {
      expect(validate(good), good).toBe(good)
      expect(validate(bad), bad).toBeNull()
    }
  })

  it('refuses a missing or oversized body and a control character in a subject', () => {
    expect(validateBody(undefined, { required: true }).error).toBeTruthy()
    expect(validateBody('hello', { required: true }).text).toBe('hello')
    expect(validateBody('x'.repeat(MAX_BODY_LENGTH + 1)).error).toContain('limit')
    expect(validateSubject('ok subject').error).toBeNull()
    expect(validateSubject('bad\u0007subject').error).toBeTruthy()
  })

  it('names the target in a failure, never the message body, and keeps it short', () => {
    const body = 'confidential contents of the email'
    const message = writeErrorMessage('mail_send', 'send mail to a@b.com', new Error(`Mail got an error: ${body} ${'y'.repeat(5000)}`), [body])
    expect(message).toContain('mail_send failed')
    expect(message).toContain('a@b.com')
    expect(message).toContain('Mail got an error: [redacted]')
    expect(message).not.toContain('confidential contents')
    expect(message.length).toBeLessThan(500)
  })
})
