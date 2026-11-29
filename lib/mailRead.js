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

export function formatMailRead(buf, { offset, maxChars } = {}) {
  const message = emlxMessageBytes(buf);
  const text = message.toString("latin1");
  const split = text.search(/\r?\n\r?\n/);
  const headers = unfoldRfc822Headers(split > 0 ? text.slice(0, split) : text);
  const rawBody = split > 0 ? text.slice(split).replace(/^\r?\n\r?\n/, "") : "";
  const body = readableBody(mimeTextParts(message), rawBody);
  const total = body.length;
  const { start, end } = pageBounds(total, offset, maxChars);
  const status = end < total
    ? `INCOMPLETE: characters ${start}-${end} of ${total}. The message continues; call mail_read again with offset=${end} to read the rest.`
    : start > 0
      ? `Characters ${start}-${end} of ${total}. This is the end of the message.`
      : `Complete message: ${total} characters.`;
  return `From: ${headerOf(headers, "From") || "Unknown"}
To: ${headerOf(headers, "To") || "Unknown"}
Subject: ${headerOf(headers, "Subject") || "No subject"}
Date: ${headerOf(headers, "Date") || "Unknown"}
${status}

${body.slice(start, end)}`;
}
