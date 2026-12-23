import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import {
  buildFindSentByInReplyToScript,
  buildFindSentForwardScript,
  buildFindSentByRecipientAndSubjectScript,
  buildFindSentBySubjectScript,
  buildComposeScript,
  buildReplyScript,
  buildForwardScript,
  buildBulkTrashScript,
  buildUnjunkScript
} from '../../lib/mailWrite.js'

describe.runIf(process.platform === 'darwin')('Mail AppleScript', () => {
  it('compiles the compose, reply, forward, Sent verify and bulk move scripts with osacompile', () => {
    const to = ['a@example.com']
    const scripts = {
      compose: buildComposeScript({ to, cc: [], bcc: [], subject: 'Status update', body: 'Thanks\n---\nTXID: 1', send: true }),
      composeHtml: buildComposeScript({ to, cc: [], bcc: [], subject: 'Status update', body: '<p>Hi</p>', send: false, html: true }),
      reply: buildReplyScript({ messageId: 'abc@example.com', body: 'Thanks', replyAll: false, sendNow: true }),
      forward: buildForwardScript({ messageId: 'abc@example.com', to, body: 'FYI', sendNow: true }),
      sentByInReplyTo: buildFindSentByInReplyToScript('abc@example.com'),
      sentForward: buildFindSentForwardScript('abc@example.com', to),
      sentByRecipient: buildFindSentByRecipientAndSubjectScript('Status update', to, 'id@example.com'),
      sentBySubject: buildFindSentBySubjectScript('Status update', to),
      bulkTrash: buildBulkTrashScript([{ id: 1, message_id: 'abc@example.com', mailbox_path: 'INBOX', account_id: 'A' }], { budgetSec: 20 }),
      unjunk: buildUnjunkScript([{ id: 1, message_id: 'abc@example.com', mailbox_path: 'Junk', account_id: 'A' }], { budgetSec: 20 })
    }
    for (const [name, script] of Object.entries(scripts)) {
      expect(() => execFileSync('osacompile', ['-o', '/dev/null', '-e', script], { stdio: 'pipe' }), name).not.toThrow()
    }
  })
})
