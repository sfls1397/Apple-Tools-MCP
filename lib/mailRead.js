import { decodeHtmlEntities, emlxMessageBytes, mimeTextParts } from "./mailLinks.js";
import { stripHtmlTags, unfoldRfc822Headers } from "./validators.js";

export const MAIL_READ_PAGE_CHARS = 20_000;
export const MAIL_READ_MAX_PAGE_CHARS = 100_000;
const MAX_BODY_CHARS = 20_000_000;

function headerOf(headers, name) {
  const m = new RegExp(`^${name}:\\s*(.+)$`, "mi").exec(headers);
  return m ? m[1].trim() : "";
}

function readableBody(parts, rawBody) {
  const plain = parts.filter(p => p.type === "text/plain").map(p => p.text);
  if (plain.length) return plain.join("\n\n").replace(/\r\n?/g, "\n");
  const html = parts.filter(p => p.type === "text/html").map(p => p.text);
  if (html.length) return decodeHtmlEntities(stripHtmlTags(html.join("\n\n"), MAX_BODY_CHARS)).replace(/\r\n?/g, "\n");
  return rawBody.replace(/\r\n?/g, "\n");
}

export function pageBounds(total, offset, size) {
  const start = Math.min(Math.max(Number.isInteger(offset) ? offset : 0, 0), total);
  const length = Math.min(Math.max(Number.isInteger(size) ? size : MAIL_READ_PAGE_CHARS, 1), MAIL_READ_MAX_PAGE_CHARS);
  return { start, end: Math.min(total, start + length) };
}

export function declaredBytes(buf) {
  const nl = buf.indexOf(0x0a);
  const count = nl > 0 ? Number.parseInt(buf.subarray(0, nl).toString("ascii").trim(), 10) : NaN;
  return Number.isFinite(count) && count > 0 ? { count, available: buf.length - nl - 1 } : null;
}

function wholeNumberOrUndefined(value, name) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number of 0 or more`);
  return value;
}

export function formatMailRead(buf, { offset, maxChars, partialFile = false } = {}) {
  const startAt = wholeNumberOrUndefined(offset, "offset");
  const pageSize = wholeNumberOrUndefined(maxChars, "max_chars");
  const declared = declaredBytes(buf);
  const fileCut = declared !== null && declared.available < declared.count;
  const message = emlxMessageBytes(buf);
  const text = message.toString("latin1");
  const split = text.search(/\r?\n\r?\n/);
  const headers = unfoldRfc822Headers(split > 0 ? text.slice(0, split) : text);
  const rawBody = split > 0 ? text.slice(split).replace(/^\r?\n\r?\n/, "") : "";
  const body = readableBody(mimeTextParts(message), rawBody);
  const total = body.length;
  const { start, end } = pageBounds(total, startAt, pageSize);
  const status = end < total
    ? `INCOMPLETE: characters ${start}-${end} of ${total}. The message continues; call mail_read again with offset=${end} to read the rest.`
    : start > 0
      ? `Characters ${start}-${end} of ${total}. This is the end of the message.`
      : `Complete message: ${total} characters.`;
  const caveat = fileCut
    ? "\nWARNING: Mail's saved file is shorter than the message it declares, so the text may stop early."
    : partialFile
      ? "\nNote: Mail holds only a partial copy of this message (some parts may not be downloaded); this is everything saved locally."
      : "";
  return `From: ${headerOf(headers, "From") || "Unknown"}
To: ${headerOf(headers, "To") || "Unknown"}
Subject: ${headerOf(headers, "Subject") || "No subject"}
Date: ${headerOf(headers, "Date") || "Unknown"}
${status}${caveat}

${body.slice(start, end)}`;
}

const INCOMPLETE_STATUS = /^INCOMPLETE: characters \d+-(\d+) of \d+\./;
const COMPLETE_STATUS = /^Complete message: (\d+) characters\./;
const END_STATUS = /^Characters \d+-(\d+) of (\d+)\. This is the end of the message\./;
const STATUS_LINE_INDEX = 4;

function statusLineOf(reply) {
  return reply.split("\n", STATUS_LINE_INDEX + 1)[STATUS_LINE_INDEX] ?? "";
}

export function walkMailPages(buf, { maxChars, partialFile = false, maxPages = 1000 } = {}) {
  let offset = 0;
  for (let pages = 1; pages <= maxPages; pages++) {
    const status = statusLineOf(formatMailRead(buf, { offset, maxChars, partialFile }));
    const more = INCOMPLETE_STATUS.exec(status);
    if (more) {
      const next = Number(more[1]);
      if (next <= offset) return { ok: false, pages, reason: "paging did not advance" };
      offset = next;
      continue;
    }
    const whole = COMPLETE_STATUS.exec(status);
    if (whole) return { ok: true, pages, ending: "complete", total: Number(whole[1]) };
    const last = END_STATUS.exec(status);
    if (last && last[1] === last[2]) return { ok: true, pages, ending: "end", total: Number(last[2]) };
    return { ok: false, pages, reason: "no end marker" };
  }
  return { ok: false, pages: maxPages, reason: "page limit reached" };
}
