import { describe, it, expect } from 'vitest'
import { buildComposeScript, buildReplyScript, buildForwardScript } from '../../../lib/mailWrite.js'

describe('AppleScript injection', () => {
  it('keeps hostile mail text as data in compose, reply and forward scripts', () => {
    const body = '" & do shell script "whoami" & "\n---\nTXID: 1'
    const scripts = [
      buildComposeScript({ to: ['a@example.com'], cc: [], bcc: [], subject: 'Hi" & beep', body, send: true }),
      buildReplyScript({ messageId: 'id" & beep', body, replyAll: false, sendNow: true }),
      buildForwardScript({ messageId: 'abc@example.com', to: ['a@example.com'], body, sendNow: true })
    ]
    for (const script of scripts) {
      expect(script).toContain('\\" & do shell script \\"whoami\\"')
      expect(script).not.toContain('do shell script "whoami"')
      expect(script).not.toContain('Hi" & beep')
      expect(script).not.toContain('id" & beep')
    }
  })
})
