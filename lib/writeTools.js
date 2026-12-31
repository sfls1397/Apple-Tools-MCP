
import {
  mailCompose,
  mailReply,
  mailForward,
  mailMark,
  mailArchive,
  mailTrash,
  mailUnjunk
} from "./mailWrite.js";
import { messagesSend } from "./messagesWrite.js";
import {
  calendarListCalendars,
  calendarAdd,
  calendarEdit,
  calendarRemove,
  calendarRsvp,
  RECURRENCE_FREQUENCIES,
  RSVP_RESPONSES
} from "./calendarWrite.js";
import { contactsAdd, contactsEdit, contactsRemove } from "./contactsWrite.js";
import { planWriteRoute, planAfterDelegation, tccFallbackAdvice } from "./writeRouting.js";
import { requestWriteViaBridge, probeSocket, defaultSocketPath } from "./writeBridge.js";
import { needsHostTccAdvice } from "./appleScript.js";
import { idempotentMailSend } from "./mailIdempotency.js";
import { mailSendReconcile, mailOutcome, fencedMailWrite } from "./mailReconciliation.js";
import { withoutDashes, dashNote } from "./noDashes.js";
import { MAIL_ATTACHMENTS_SCHEMA, validateMailAttachments } from "./mailAttachments.js";

const CONFIRM_PROPS = {
  dry_run: { type: "boolean", description: "Preview only: report what would happen and change nothing (default false)" },
  confirm: { type: "boolean", description: "Required for deletes and multi-recipient sends; without it the call only previews" }
};

const MESSAGE_TARGET_PROPS = {
  message_id: { type: "string", description: "RFC822 Message-ID of the email (from mail_search / mail_read results)" },
  file_path: { type: "string", description: "Alternative to message_id: the .emlx file_path from mail_search, resolved to its Message-ID" }
};

export const WRITE_TOOL_DEFINITIONS = [
  {
    name: "mail_send",
    description: "Send an email through Mail.app. Success requires Sent/Outbox verification, not merely an AppleScript return, and a Sent copy with no text is reported as a failure (Mail did send it blank; do not just retry). Multiple recipients require confirm=true. Durable claims never expire uncertainty or automatically retry; changing/removing a key cannot bypass pending or terminal not_sent lineage. Read structuredContent.mail_send: suppression/replay is not a new delivery and cannot advance a page ledger. Legacy pending claims cannot be reconciled. A later retry after terminal not_sent needs separate protected single-use authorization, not confirm or a new key. Dashes used as punctuation (em dash, en dash, a spaced hyphen) are rewritten as commas or words before anything is written; hyphens inside names and identifiers stay.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" }, description: "Recipient email addresses (required, at least one)" },
        cc: { type: "array", items: { type: "string" }, description: "CC email addresses" },
        bcc: { type: "array", items: { type: "string" }, description: "BCC email addresses" },
        subject: { type: "string", description: "Subject line (required)" },
        body: { type: "string", description: "Message body (required)" },
        idempotency_key: { type: "string", description: "Stable delivery key. A new key may name a genuinely new delivery only after an accepted or proven-unstarted outcome; changing/removing a key cannot bypass pending or terminal not_sent lineage." },
        retry_authorization_ref: { type: "string", description: "Protected, separately issued single-use retry approval reference. Not issued by reconciliation; unavailable without the reviewed deployment authority." },
        deployment_ref: { type: "string", description: "Protected complete-writer-exclusion deployment proof reference for an explicitly authorized retry." },
        body_format: { type: "string", enum: ["plain", "html", "rich"], description: "Plain text (default), html or rich. rich keeps the HTML formatting (headings, tables, colors, lists, links; use inline styles). html is tag-stripped; the body is pasted into Mail's compose window (System Events focus on the message body, then Cmd-A and clipboard paste). AppleScript content/html content is not set because it quote-wraps the Sent body" },
        attachments: MAIL_ATTACHMENTS_SCHEMA,
        ...CONFIRM_PROPS
      },
      required: ["to", "subject", "body"]
    }
  },
  {
    name: "mail_send_reconcile",
    description: "No-send claim adjudication. Legacy claims are always ineligible. begin establishes a persistent global writer fence before fresh evidence is collected; commit requires protected administrator-provisioned approval, complete Sent AND Outbox evidence, and exclusion of all old/queued/script writers. Missing authority refuses. Neither action sends, retries, wakes Mail, changes the page ledger, or issues retry permission.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["begin", "commit"] },
        claim_id: { type: "string", pattern: "^[a-f0-9]{64}$" },
        attempt: { type: "integer", minimum: 1 },
        revision: { type: "integer", minimum: 1 },
        fingerprint_algorithm: { type: "string", enum: ["sha256-mail-content-v1"] },
        fingerprint: { type: "string", pattern: "^[a-f0-9]{64}$" },
        idempotency_key: { type: "string" },
        deployment_ref: { type: "string", pattern: "^[a-f0-9]{64}$" },
        approval_ref: { type: "string", pattern: "^[a-f0-9]{64}$" },
        evidence_ref: { type: "string", pattern: "^[a-f0-9]{64}$" },
        fence_id: { type: "string", pattern: "^[a-f0-9]{64}$" },
        outcome: { type: "string", enum: ["sent", "not_sent"] },
        reason_code: { type: "string", enum: ["operator_verified_sent", "operator_verified_not_sent"] },
        ...CONFIRM_PROPS
      },
      required: ["action", "claim_id", "attempt", "revision", "fingerprint_algorithm", "fingerprint", "deployment_ref", "approval_ref"]
    }
  },
  {
    name: "mail_draft",
    description: "Save an email to Drafts without sending it. Drafts are never delivered, so no recipient confirmation is required. Dashes used as punctuation (em dash, en dash, a spaced hyphen) are rewritten as commas or words before anything is written; hyphens inside names and identifiers stay.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" }, description: "Recipient email addresses (required, at least one)" },
        cc: { type: "array", items: { type: "string" }, description: "CC email addresses" },
        bcc: { type: "array", items: { type: "string" }, description: "BCC email addresses" },
        subject: { type: "string", description: "Subject line" },
        body: { type: "string", description: "Message body" },
        body_format: { type: "string", enum: ["plain", "html", "rich"], description: "Plain text (default), html or rich. rich keeps the HTML formatting (headings, tables, colors, lists, links; use inline styles). html is tag-stripped; the body is pasted into Mail's compose window (System Events focus on the message body, then Cmd-A and clipboard paste). AppleScript content/html content is not set because it quote-wraps the Sent body" },
        attachments: MAIL_ATTACHMENTS_SCHEMA,
        ...CONFIRM_PROPS
      },
      required: ["to"]
    }
  },
  {
    name: "mail_reply",
    description: "Reply to an existing email. The reply text is pasted above the quoted original in a visible Mail window (System Events focus on the message body, then Command-Up and clipboard paste — not Cmd-A, which would replace the quote; AppleScript content is not set because Mail 16 leaves it empty). reply_all=true fans out to every original recipient and requires confirm=true. A real send is verified in Sent/Outbox before success, and a Sent copy without your reply text is reported as a failure (Mail did send it; do not just retry). A send hang is a timeout, not TCC, unless Mail reports -1743/-10004; hang recover uses In-Reply-To. Clients must Sent-check before retrying a timed-out send. Dashes used as punctuation (em dash, en dash, a spaced hyphen) are rewritten as commas or words before anything is written; hyphens inside names and identifiers stay.",
    inputSchema: {
      type: "object",
      properties: {
        ...MESSAGE_TARGET_PROPS,
        body: { type: "string", description: "Reply text, prepended above the quoted original via System Events paste (required). AppleScript content is not set." },
        reply_all: { type: "boolean", description: "Reply to all original recipients (default false)" },
        save_as_draft: { type: "boolean", description: "Save the reply to Drafts instead of sending (default false)" },
        ...CONFIRM_PROPS
      },
      required: ["body"]
    }
  },
  {
    name: "mail_forward",
    description: "Forward an existing email to new recipients. An optional note is pasted above the forwarded original in a visible Mail window (same System Events prepend as mail_reply; AppleScript content is not set). More than one recipient requires confirm=true. A real send is verified in Sent/Outbox before success, and a Sent copy without your note is reported as a failure (Mail did send it; do not just retry). A send hang is a timeout, not TCC, unless Mail reports -1743/-10004; hang recover matches intended To plus Fwd: subject or original Message-ID. Clients must Sent-check before retrying a timed-out send. Dashes used as punctuation (em dash, en dash, a spaced hyphen) are rewritten as commas or words before anything is written; hyphens inside names and identifiers stay.",
    inputSchema: {
      type: "object",
      properties: {
        ...MESSAGE_TARGET_PROPS,
        to: { type: "array", items: { type: "string" }, description: "Forward recipients (required, at least one)" },
        body: { type: "string", description: "Optional note pasted above the forwarded message (System Events prepend; omitted note skips paste)" },
        save_as_draft: { type: "boolean", description: "Save the forward to Drafts instead of sending (default false)" },
        ...CONFIRM_PROPS
      },
      required: ["to"]
    }
  },
  {
    name: "mail_mark",
    description: "Mark an email as read or unread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MESSAGE_TARGET_PROPS,
        status: { type: "string", enum: ["read", "unread"], description: "New read state (default read)" },
        ...CONFIRM_PROPS
      },
      required: []
    }
  },
  {
    name: "mail_archive",
    description: "Move an email to its account's Archive mailbox.",
    inputSchema: {
      type: "object",
      properties: {
        ...MESSAGE_TARGET_PROPS,
        ...CONFIRM_PROPS
      },
      required: []
    }
  },
  {
    name: "mail_trash",
    description: "Move email to Trash. Destructive: requires confirm=true, otherwise the call only reports what would be trashed. One message: message_id or file_path. Many: message_ids (up to 500, e.g. from mail_find) moves every copy of each (INBOX, Sent, Archive...) to that account's Trash; each copy's Message-ID is re-checked before it moves. A bulk call stops starting new moves after ~35s and reports 'remaining'; run it again for the rest.",
    inputSchema: {
      type: "object",
      properties: {
        ...MESSAGE_TARGET_PROPS,
        message_ids: { type: "array", items: { type: "string" }, description: "Bulk: RFC822 Message-IDs (from mail_find). Every copy outside Trash is moved. Do not combine with message_id / file_path." },
        ...CONFIRM_PROPS
      },
      required: []
    }
  },

  {
    name: "mail_unjunk",
    description: "Move the Junk copies of messages (message_ids, e.g. from mail_find with mailboxes ['junk']) to that account's Inbox, on the server for IMAP accounts. Copies in any other mailbox are never touched; nothing is deleted, marked or sent. Each copy's Message-ID is re-checked before it moves, and with from_name_contains the sender's display name must still contain that text (any case) or the copy stays in Junk. Not destructive, so no confirm is needed; dry_run previews. A call stops starting new moves after ~35s and reports 'remaining'; run it again for the rest.",
    inputSchema: {
      type: "object",
      properties: {
        message_ids: { type: "array", items: { type: "string" }, description: "RFC822 Message-IDs (up to 500). Only their Junk copies move." },
        from_name_contains: { type: "string", description: "Optional guard: move a copy only if its sender's display name still contains this text (case-insensitive)" },
        ...CONFIRM_PROPS
      },
      required: ["message_ids"]
    }
  },

  {
    name: "messages_send",
    description: "Send an iMessage or SMS. Address it with 'to' (E.164 phone numbers like +15551234567, or Apple ID emails) or with 'chat_id' (a chat GUID from chat.db, e.g. 'iMessage;-;+15551234567' or 'iMessage;+;chat123456'). Group chats and multiple recipients require confirm=true. Dashes used as punctuation (em dash, en dash, a spaced hyphen) are rewritten as commas or words before anything is written; hyphens inside names and identifiers stay.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" }, description: "Phone numbers in E.164 form or Apple ID emails" },
        chat_id: { type: "string", description: "Existing chat GUID; verified against the Messages database before sending" },
        text: { type: "string", description: "Message text (required unless attachment_path is given)" },
        attachment_path: { type: "string", description: "Absolute path to an existing file on this Mac to attach" },
        service: { type: "string", enum: ["auto", "imessage", "sms"], description: "Delivery service (default auto: iMessage, then SMS relay)" },
        ...CONFIRM_PROPS
      },
      required: []
    }
  },

  {
    name: "calendar_list_calendars",
    description: "List the calendars in Calendar.app with their writability, so events land on the intended calendar instead of the default.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "calendar_add",
    description: "Create a calendar event. Times must be explicit local datetimes (YYYY-MM-DD HH:MM). Supports recurrence (FREQ=DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT or UNTIL, BYDAY) and alerts in minutes before the start. Returns the new event id.",
    inputSchema: {
      type: "object",
      properties: {
        calendar_name: { type: "string", description: "Target calendar name from calendar_list_calendars (required)" },
        title: { type: "string", description: "Event title (required)" },
        start: { type: "string", description: "Start as YYYY-MM-DD HH:MM local time, or YYYY-MM-DD for all-day (required)" },
        end: { type: "string", description: "End as YYYY-MM-DD HH:MM local time (default: start + 1 hour)" },
        all_day: { type: "boolean", description: "Create an all-day event" },
        location: { type: "string", description: "Event location" },
        notes: { type: "string", description: "Event notes / description" },
        frequency: { type: "string", enum: RECURRENCE_FREQUENCIES, description: "Recurrence frequency" },
        interval: { type: "number", description: "Recurrence interval, e.g. 2 for every other week (1-366)" },
        count: { type: "number", description: "Number of occurrences (1-1000); cannot be combined with until" },
        until: { type: "string", description: "Repeat until this local datetime (YYYY-MM-DD HH:MM)" },
        by_day: { type: "array", items: { type: "string" }, description: "Weekly by-day list: MO TU WE TH FR SA SU" },
        recurrence: { type: "string", description: "Raw RRULE instead of the structured fields, e.g. FREQ=WEEKLY;INTERVAL=1;COUNT=10" },
        alerts_minutes_before: { type: "array", items: { type: "number" }, description: "Display alerts in minutes before the start (max 5, up to 40320)" },
        ...CONFIRM_PROPS
      },
      required: ["calendar_name", "title", "start"]
    }
  },
  {
    name: "calendar_edit",
    description: "Update an existing event by id. Pass only the fields to change. Setting alerts_minutes_before replaces the event's existing alerts.",
    inputSchema: {
      type: "object",
      properties: {
        event_id: { type: "string", description: "Event ID from calendar_date or calendar_add (required)" },
        eventkit_id: { type: "string", description: "EventKit eventIdentifier from calendar_add (via EventKit). Prefer this over Calendar.app uid lookup." },
        title: { type: "string", description: "New title" },
        start: { type: "string", description: "New start as YYYY-MM-DD HH:MM local time" },
        end: { type: "string", description: "New end as YYYY-MM-DD HH:MM local time" },
        location: { type: "string", description: "New location" },
        notes: { type: "string", description: "New notes / description" },
        frequency: { type: "string", enum: RECURRENCE_FREQUENCIES, description: "Recurrence frequency" },
        interval: { type: "number", description: "Recurrence interval (1-366)" },
        count: { type: "number", description: "Number of occurrences (1-1000)" },
        until: { type: "string", description: "Repeat until this local datetime" },
        by_day: { type: "array", items: { type: "string" }, description: "Weekly by-day list: MO TU WE TH FR SA SU" },
        recurrence: { type: "string", description: "Raw RRULE" },
        alerts_minutes_before: { type: "array", items: { type: "number" }, description: "Replacement alerts in minutes before the start" },
        replace_alerts: { type: "boolean", description: "Remove existing alerts even when no replacements are given" },
        ...CONFIRM_PROPS
      },
      required: ["event_id"]
    }
  },
  {
    name: "calendar_remove",
    description: "Delete a calendar event by id. Destructive: requires confirm=true, otherwise the call only reports what would be deleted.",
    inputSchema: {
      type: "object",
      properties: {
        event_id: { type: "string", description: "Event ID from calendar_date or calendar_add (required)" },
        eventkit_id: { type: "string", description: "Optional EventKit eventIdentifier returned by calendar_add (via EventKit). Needed so writeOnly EventKit can delete the event it created." },
        calendar_name: { type: "string", description: "Optional calendar from calendar_list_calendars; narrows the AppleScript delete so Calendar does not scan every calendar" },
        ...CONFIRM_PROPS
      },
      required: ["event_id"]
    }
  },
  {
    name: "calendar_rsvp",
    description: "Respond to a calendar invitation: accept, decline, or tentative.",
    inputSchema: {
      type: "object",
      properties: {
        event_id: { type: "string", description: "Event ID of the invitation (required)" },
        response: { type: "string", enum: RSVP_RESPONSES, description: "accept, decline, or tentative (required)" },
        attendee_email: { type: "string", description: "Your invited address, when the event lists several attendees" },
        ...CONFIRM_PROPS
      },
      required: ["event_id", "response"]
    }
  },

  {
    name: "contacts_add",
    description: "Create a contact in Contacts.app. Returns the new contact id.",
    inputSchema: {
      type: "object",
      properties: {
        first_name: { type: "string", description: "First name" },
        last_name: { type: "string", description: "Last name" },
        organization: { type: "string", description: "Company / organization" },
        job_title: { type: "string", description: "Job title" },
        emails: { type: "array", items: { type: "string" }, description: "Email addresses (max 10)" },
        email_label: { type: "string", description: "Label for the emails, e.g. work or home (default work)" },
        phones: { type: "array", items: { type: "string" }, description: "Phone numbers (max 10)" },
        phone_label: { type: "string", description: "Label for the phones, e.g. mobile or home (default mobile)" },
        ...CONFIRM_PROPS
      },
      required: []
    }
  },
  {
    name: "contacts_edit",
    description: "Update a contact by id. Emails and phones are added unless replace_emails / replace_phones is set; replacing with an empty list removes them and requires confirm=true.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "Contact ID from contacts_search or contacts_lookup (required)" },
        first_name: { type: "string", description: "New first name" },
        last_name: { type: "string", description: "New last name" },
        organization: { type: "string", description: "New organization" },
        job_title: { type: "string", description: "New job title" },
        emails: { type: "array", items: { type: "string" }, description: "Email addresses to add (or to replace with)" },
        email_label: { type: "string", description: "Label for those emails (default work)" },
        phones: { type: "array", items: { type: "string" }, description: "Phone numbers to add (or to replace with)" },
        phone_label: { type: "string", description: "Label for those phones (default mobile)" },
        replace_emails: { type: "boolean", description: "Remove existing emails before adding" },
        replace_phones: { type: "boolean", description: "Remove existing phones before adding" },
        ...CONFIRM_PROPS
      },
      required: ["contact_id"]
    }
  },
  {
    name: "contacts_remove",
    description: "Delete a contact by id. Destructive: requires confirm=true, otherwise the call only reports what would be deleted.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "Contact ID from contacts_search or contacts_lookup (required)" },
        ...CONFIRM_PROPS
      },
      required: ["contact_id"]
    }
  }
];

export const WRITE_TOOL_HANDLERS = {
  mail_send_reconcile: mailSendReconcile,
  mail_send: (args) => mailCompose(args, { draft: false }),
  mail_draft: (args) => mailCompose(args, { draft: true }),
  mail_reply: mailReply,
  mail_forward: mailForward,
  mail_mark: mailMark,
  mail_archive: mailArchive,
  mail_trash: mailTrash,
  mail_unjunk: mailUnjunk,
  messages_send: messagesSend,
  calendar_list_calendars: () => calendarListCalendars(),
  calendar_add: calendarAdd,
  calendar_edit: calendarEdit,
  calendar_remove: calendarRemove,
  calendar_rsvp: calendarRsvp,
  contacts_add: contactsAdd,
  contacts_edit: contactsEdit,
  contacts_remove: contactsRemove
};

export const SMOKE_ONLY_AUTOMATION_PROBES = ["mail_automation_probe", "messages_automation_probe"];

export const WRITE_TOOL_NAMES = Object.keys(WRITE_TOOL_HANDLERS);

export function isWriteTool(name) {
  return Object.prototype.hasOwnProperty.call(WRITE_TOOL_HANDLERS, name);
}

export function mcpWriteResult(writeResult) {
  const message = writeResult && writeResult.message ? writeResult.message : "write failed";
  const planned = Boolean(writeResult && writeResult.planned);
  const failed = !writeResult || writeResult.ok === false;
  return {
    content: [{ type: "text", text: message }],
    ...(writeResult?.mail_send ? { structuredContent: { mail_send: writeResult.mail_send } } : {}),
    ...((failed || planned || writeResult?.mail_send?.code === "accepted_replay") ? { isError: true } : {})
  };
}

const ATTACHMENT_BRIDGE_TOOLS = {
  mail_send: "mail_send_with_attachments_v1",
  mail_draft: "mail_draft_with_attachments_v1"
};

function attachmentBridgeTool(name, args) {
  return args?.attachments === undefined ? undefined : ATTACHMENT_BRIDGE_TOOLS[name];
}

export function executeWriteToolLocally(name, args = {}) {
  const handler = WRITE_TOOL_HANDLERS[name];
  if (!handler) {
    return { ok: false, message: `Unknown write tool: ${name}`, unsupported: true };
  }
  try {
    const { args: clean, count } = withoutDashes(name, args || {});
    if (attachmentBridgeTool(name, clean)) {
      if (count) {
        return { ok: false, sendStarted: false, message: `${name} refused: review the final body and subject without punctuation dashes before attaching files` };
      }
      try { validateMailAttachments(clean.attachments); } catch (error) {
        return { ok: false, sendStarted: false, message: `${name} refused: ${error.message}` };
      }
    }
    const run = () => {
      if (name === "mail_send") return idempotentMailSend(clean, () => handler(clean));
      if (name.startsWith("mail_") && name !== "mail_send_reconcile") return fencedMailWrite(() => handler(clean));
      return handler(clean);
    };
    const result = run();
    return count > 0 && result && typeof result.message === "string"
      ? { ...result, message: result.message + dashNote(count) }
      : result;
  } catch (e) {
    return { ok: false, message: `${name} failed: ${e.message}` };
  }
}

export function classifyWriteFailure(message) {
  const t = String(message || "");
  if (/System Events probe timed out/i.test(t)) return "probe_timeout";
  if (/GUI scripting is unavailable/i.test(t)) return "gui_scripting_unavailable";
  if (/denied Accessibility|assistive access|-25211/i.test(t)) return "accessibility_denied";
  if (/display is asleep|screen saver/i.test(t)) return "display_asleep_or_screen_saver";
  if (/focus proof failed|caret|Keyboard focus/i.test(t)) return "compose_focus";
  if (/timed out|ETIMEDOUT|-1712/i.test(t)) return "timeout";
  if (/-1743|-10004|not authorized to send Apple events/i.test(t)) return "automation_denied";
  if (/unconfirmed/i.test(t)) return "unconfirmed";
  return "other";
}

export function loggedBridgeHandler(run, log, now = () => Date.now()) {
  return async (tool, args) => {
    const started = now();
    let result;
    try {
      const composeTool = Object.keys(ATTACHMENT_BRIDGE_TOOLS).find(name => ATTACHMENT_BRIDGE_TOOLS[name] === tool);
      if (composeTool && args?.attachments === undefined) {
        return { ok: false, sendStarted: false, message: `${composeTool} refused: attachment manifest is required` };
      }
      result = await run(composeTool || tool, args);
    } catch (e) {
      log(`${new Date(started).toISOString()} write bridge: ${tool} threw after ${now() - started}ms (${classifyWriteFailure(e && e.message)})`);
      throw e;
    }
    const ok = Boolean(result && result.ok);
    const planned = !ok && Boolean(result && result.planned);
    const unconfirmed = !ok && !planned && Boolean(result && result.unconfirmed);
    const mailCode = result?.mail_send?.code;
    const outcome = mailCode ? mailCode : ok ? "ok" : planned ? "planned (dry run / needs confirm)" : unconfirmed ? "unconfirmed (transport status unknown)" : "failed";
    const reason = () => ` (${classifyWriteFailure(result && result.message)}${result && result.unsupported ? ", unsupported" : ""})`;
    const why = result?.sentCopyLost ? " (sent_copy_lost_text)" : ok || planned || unconfirmed ? "" : reason();
    log(`${new Date(started).toISOString()} write bridge: ${tool} ${outcome} in ${now() - started}ms${why}`);
    return result;
  };
}

export async function dispatchWriteTool(name, args = {}, deps = {}) {
  const {
    indexerMode = false,
    socketPath = defaultSocketPath(),
    probe = probeSocket,
    request = requestWriteViaBridge,
    runLocally = executeWriteToolLocally,
    log = () => {}
  } = deps;

  if (SMOKE_ONLY_AUTOMATION_PROBES.includes(name) || !isWriteTool(name)) {
    return { ok: false, message: `Unknown write tool: ${name}` };
  }

  let bridgeAvailable = false;
  if (!indexerMode) {
    bridgeAvailable = await probe(socketPath);
  }

  const route = planWriteRoute({ indexerMode, bridgeAvailable, toolName: name });

  let declined = null;
  if (route.target === "daemon") {
    const attachmentTool = attachmentBridgeTool(name, args);
    const { delivered, response, error, mayHaveStarted } = await request({ socketPath, tool: attachmentTool || name, args });
    if (attachmentTool && delivered && response?.unsupported && response.message === `Unknown write tool: ${attachmentTool}`) {
      return { ok: false, sendStarted: false, message: `${name} refused: the Mail writer does not support attachments` };
    }
    if (attachmentTool && delivered && response?.unsupported && response.sendStarted === false) {
      return response;
    }
    if (attachmentTool && (!delivered || !response || typeof response !== "object" || response.unsupported)) {
      if (!delivered && mayHaveStarted === false) {
        return { ok: false, sendStarted: false, message: `${name} refused: the attachment-aware Mail writer is unavailable` };
      }
      const isSend = name === "mail_send";
      const destination = isSend ? "Sent and Outbox" : "Drafts";
      return {
        ...(isSend ? mailOutcome("bridge_uncertain", { entry: "unknown" }) : {}),
        ok: false, unconfirmed: true,
        message: `${name}: unconfirmed attachment operation. Check ${destination} before any repeat.`
      };
    }
    if ((name === "mail_send" || name === "mail_send_reconcile" || name === "mail_reply" || name === "mail_forward" || name === "messages_send") &&
        ((!delivered && mayHaveStarted !== false) ||
         (delivered && (!response || typeof response !== "object" ||
           (response.unsupported && (name === "mail_send_reconcile" || response.sendStarted !== false)))))) {
      log(`Write bridge outcome unknown for ${name}; local fallback suppressed.`);
      return { ...(name.startsWith("mail_send") ? mailOutcome("bridge_uncertain", { entry: name === "mail_send_reconcile" ? "none" : "unknown" }) : {}), ok: false, unconfirmed: true, sendStarted: name === "mail_send_reconcile" ? false : undefined,
        message: `${name}: unconfirmed. The daemon may still complete the write. Check Sent/Outbox or the destination before retrying; no local resend was started.` };
    }
    const { fallbackLocal } = planAfterDelegation({ delivered, response });
    if (!fallbackLocal) {
      return response;
    }
    if (delivered && response && typeof response === "object") {
      declined = response;
      log(`Write bridge declined ${name} (${classifyWriteFailure(response.message)}); running locally.`);
    } else {
      log(`Write bridge unavailable for ${name} (${error || "no response"}); running locally.`);
    }
  }

  const result = runLocally(name, args);
  if (declined && result && result.ok === false && declined.message) {
    return {
      ...result,
      message: `${declined.message} (Reported by the indexer daemon, which holds the Automation/Accessibility grants. The local fallback in this process also failed: ${classifyWriteFailure(result.message)}.)`
    };
  }
  if (
    result &&
    result.ok === false &&
    result.suppressTccAdvice !== true &&
    needsHostTccAdvice(result.message)
  ) {
    return {
      ...result,
      message: `${result.message} ${tccFallbackAdvice({ bridgeAvailable, execPath: process.execPath })}`
    };
  }
  return result;
}
