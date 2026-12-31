
import fs from "fs";
import { createHash } from "node:crypto";
import path from "path";
import { envelopeIndexPath, parseMailboxUrl, ENVELOPE_INDEX_ACCESS_GUIDANCE } from "./mailFind.js";
import { safeSqlite3Json } from "./shell.js";
import { stripHtmlTags } from "./validators.js";
import { mailAttachmentFileMatches } from "./mailAttachments.js";

export const MAIL_LINKS_MAX = 200;
const MAX_MESSAGE_BYTES = 20 * 1024 * 1024;
const MAX_HTML_CHARS = 2_000_000;
const MAX_MIME_DEPTH = 8;
const HTML_COMMENT = new RegExp("<!--[\\s\\S]*?-->", "g");
const HTML_TOKEN = /<(\/?)([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>|([^<]+)/gi;
const HTML_LINE_BREAK = /^(?:br|div|p|li|ol|ul|h[1-6]|td|th|tr|table|blockquote|pre|hr)$/i;
const HTML_NON_BODY = /<(?:style|link|script|template|noscript|iframe|object|svg|details|dialog|textarea|select)\b/i;
const HTML_HIDDEN = /(?:^|\s)hidden(?:\s|=|\/|$)/i;
const CSS_LAYOUT_OVERRIDE = /\\|\/\*|(?:^|;)\s*(?:display|visibility|content-visibility|opacity|filter|clip(?:-path)?|overflow|position|transform)\s*:/i;
const CSS_INVISIBLE_TEXT = /(?:^|;)\s*font(?:-size)?\s*:\s*0\b|(?:^|;)\s*(?:color|-webkit-text-fill-color)\s*:\s*(?:transparent\b|(?!rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)\s*(?:;|$))[a-z-]+\(|#[a-f\d]{3}0\b|#[a-f\d]{6}00\b)/i;
const CSS_COMPUTED_FONT = /(?:^|;)\s*font(?:-size)?\s*:[^;]*\b(?:calc|clamp|min|max|var|env)\s*\(/i;

export function declaredBytes(buf) {
  const nl = buf.indexOf(0x0a);
  const count = nl > 0 ? Number.parseInt(buf.subarray(0, nl).toString("ascii").trim(), 10) : NaN;
  return Number.isFinite(count) && count > 0 ? { count, available: buf.length - nl - 1 } : null;
}

export function emlxMessageBytes(buf) {
  const nl = buf.indexOf(0x0a);
  const count = nl > 0 ? Number.parseInt(buf.subarray(0, nl).toString("ascii").trim(), 10) : NaN;
  if (!Number.isFinite(count) || count <= 0) return buf;
  return buf.subarray(nl + 1, Math.min(buf.length, nl + 1 + count));
}

function splitHeaderBody(buf) {
  const crlf = buf.indexOf("\r\n\r\n");
  const lf = buf.indexOf("\n\n");
  if (crlf >= 0 && (lf < 0 || crlf < lf)) return [buf.subarray(0, crlf).toString("latin1"), buf.subarray(crlf + 4)];
  if (lf >= 0) return [buf.subarray(0, lf).toString("latin1"), buf.subarray(lf + 2)];
  return [buf.toString("latin1"), Buffer.alloc(0)];
}

function parseHeaders(text) {
  const headers = new Map();
  for (const line of text.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) headers.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
  }
  return headers;
}

export function parseContentType(value) {
  const [type, ...rest] = String(value || "text/plain").split(";");
  const params = {};
  for (const p of rest) {
    const i = p.indexOf("=");
    if (i > 0) params[p.slice(0, i).trim().toLowerCase()] = p.slice(i + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  return { type: type.trim().toLowerCase(), params };
}

export function decodeQuotedPrintable(buf) {
  const s = buf.toString("latin1").replace(/=\r?\n/g, "");
  const out = Buffer.alloc(s.length);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      out[n++] = Number.parseInt(s.slice(i + 1, i + 3), 16);
      i += 2;
    } else {
      out[n++] = s.charCodeAt(i) & 0xff;
    }
  }
  return out.subarray(0, n);
}

function decodeText(buf, encoding, charset) {
  const enc = String(encoding || "").toLowerCase();
  const bytes =
    enc === "quoted-printable"
      ? decodeQuotedPrintable(buf)
      : enc === "base64"
        ? Buffer.from(buf.toString("latin1").replace(/[^A-Za-z0-9+/=]/g, ""), "base64")
        : buf;
  try {
    return new TextDecoder(charset || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function boundaryIndex(body, marker, from, strict) {
  let index = body.indexOf(marker, from);
  while (strict && index >= 0) {
    const end = index + marker.length;
    if (index === 0 || body[index - 1] === 0x0a) {
      const newline = body.indexOf(0x0a, end);
      const line = body.subarray(end, newline < 0 ? body.length : newline);
      if (/^(?:--)?[\t ]*\r?$/.test(line.toString("latin1"))) return index;
    }
    index = body.indexOf(marker, end);
  }
  return index;
}

function hasAdditionalBody(chunk) {
  const headers = parseHeaders(splitHeaderBody(chunk)[0]);
  if (/^attachment(?:\s*;|\s*$)/i.test(headers.get("content-disposition") || "")) return false;
  const { type } = parseContentType(headers.get("content-type"));
  return /^(?:text|multipart|message)\//.test(type);
}

export function mimeTextParts(buf, depth = 0, bodyOnly = false) {
  const [headerText, body] = splitHeaderBody(buf);
  const headers = parseHeaders(headerText);
  const { type, params } = parseContentType(headers.get("content-type"));
  const disposition = headers.get("content-disposition");
  if (bodyOnly && (params.name || (disposition && !/^inline\s*$/i.test(disposition)))) return [];
  if (bodyOnly && type.startsWith("multipart/") && (!params.boundary || depth >= MAX_MIME_DEPTH)) return null;
  if (type.startsWith("multipart/") && params.boundary && depth < MAX_MIME_DEPTH) {
    if (bodyOnly && !["multipart/alternative", "multipart/mixed", "multipart/related"].includes(type)) return [];
    const marker = Buffer.from(`--${params.boundary}`, "latin1");
    const parts = [];
    let start = boundaryIndex(body, marker, 0, bodyOnly);
    let first = true;
    while (start >= 0) {
      const afterMarker = start + marker.length;
      if (body.subarray(afterMarker, afterMarker + 2).toString("latin1") === "--") return parts;
      const next = boundaryIndex(body, marker, afterMarker, bodyOnly);
      let chunk = body.subarray(afterMarker, next >= 0 ? next : body.length);
      chunk = bodyOnly ? chunk.subarray(chunk.indexOf(0x0a) + 1) : chunk.subarray(chunk[0] === 0x0d && chunk[1] === 0x0a ? 2 : chunk[0] === 0x0a ? 1 : 0);
      if (!bodyOnly || first || type === "multipart/alternative") {
        if (bodyOnly && type === "multipart/related" && params.start && parseHeaders(splitHeaderBody(chunk)[0]).get("content-id") !== params.start) return [];
        const nested = mimeTextParts(chunk, depth + 1, bodyOnly);
        if (nested === null) return null;
        parts.push(...nested);
      } else if (hasAdditionalBody(chunk)) {
        return null;
      }
      first = false;
      start = next;
    }
    return bodyOnly ? null : parts;
  }
  if (type !== "text/html" && type !== "text/plain") return [];
  return [{ type, text: decodeText(body, headers.get("content-transfer-encoding"), params.charset) }];
}

function attachmentMimeChildren(body, boundary) {
  if (!boundary || /[\r\n]/.test(boundary)) throw new Error("missing MIME boundary");
  const marker = Buffer.from("--" + boundary, "latin1");
  const parts = [];
  let part = null;
  let found = body.indexOf(marker);
  while (found !== -1) {
    const end = found + marker.length;
    const startsLine = found === 0 || body[found - 1] === 10;
    if (startsLine) {
      const newline = body.indexOf(10, end);
      const suffix = body.subarray(end, newline === -1 ? body.length : newline).toString("latin1").trim();
      if (suffix === "" || suffix === "--") {
        if (part !== null) {
          const partEnd = body[found - 2] === 13 ? found - 2 : found - 1;
          if (partEnd < part) throw new Error("empty MIME part");
          parts.push(body.subarray(part, partEnd));
        }
        if (suffix === "--") return parts;
        part = newline === -1 ? body.length : newline + 1;
      }
    }
    found = body.indexOf(marker, end);
  }
  throw new Error("incomplete MIME multipart");
}

function attachmentTransferBytes(body, encoding) {
  const value = (encoding || "7bit").toLowerCase();
  if (value === "base64") {
    const encoded = body.toString("latin1").replace(/\s/g, "");
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error("invalid base64 MIME part");
    return Buffer.from(encoded, "base64");
  }
  if (value === "quoted-printable") return decodeQuotedPrintable(body);
  if (["7bit", "8bit", "binary"].includes(value)) return body;
  throw new Error("unsupported MIME transfer encoding");
}

function attachmentContentHeader(value) {
  const [type, ...fields] = value.match(/(?:[^;"\\]|\\.|"(?:[^"\\]|\\.)*")+/g) || [];
  const params = Object.create(null);
  for (const field of fields) {
    const param = field.match(/^\s*([^=\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^"]*))\s*$/);
    if (!param) throw new Error("invalid MIME attachment parameter");
    const key = param[1].toLowerCase();
    if (Object.hasOwn(params, key)) throw new Error("duplicate MIME attachment parameter");
    params[key] = param[2] === undefined ? param[3].trim() : param[2].replace(/\\(.)/g, "$1");
  }
  return { type: (type || "").trim().toLowerCase(), params };
}

function attachmentParameter(params, key) {
  const segments = Object.keys(params)
    .map(name => name.match(new RegExp(`^${key}\\*(0|[1-9]\\d*)(\\*)?$`)))
    .filter(Boolean)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  const extended = params[`${key}*`];
  if (segments.length && extended !== undefined) throw new Error("ambiguous extended MIME filename");
  if (!segments.length && extended === undefined) return params[key];

  const encoded = extended !== undefined || Boolean(segments[0][2]);
  const values = extended === undefined ? segments.map(([name, index, encodedSegment], position) => {
    if (Number(index) !== position || (encodedSegment && !encoded)) throw new Error("invalid MIME filename continuation");
    return encoded && !encodedSegment ? encodeURIComponent(params[name]) : params[name];
  }) : [extended];
  if (!encoded) return values.join("");
  const charset = values[0].match(/^(utf-8|us-ascii)'[^']*'(.*)$/i);
  if (!charset) throw new Error("unsupported MIME filename encoding");
  values[0] = charset[2];
  return decodeURIComponent(values.join(""));
}

function attachmentBodyText(text, params) {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (params.format?.toLowerCase() !== "flowed") return normalized;

  const lines = normalized.split("\n").map(line => {
    const quote = line.match(/^>*/)[0];
    const content = line.slice(quote.length);
    return { quote, text: content.replace(/^ /, ""), prefix: quote && content.startsWith(" ") ? quote + " " : quote };
  });
  let body = "";
  let continued = false;
  for (const [index, line] of lines.entries()) {
    const next = lines[index + 1];
    if (!continued) body += line.prefix;
    continued = !!next && line.quote === next.quote && line.text.endsWith(" ") && line.text !== "-- " && next.text !== "-- ";
    body += continued && params.delsp?.toLowerCase() === "yes" ? line.text.slice(0, -1) : line.text;
    if (!continued && next) body += "\n";
  }
  return body;
}

function attachmentMessageParts(buf, depth = 0, section = "") {
  if (depth > MAX_MIME_DEPTH) throw new Error("MIME nesting exceeded");
  const [head, body] = splitHeaderBody(buf);
  const headers = parseHeaders(head);
  const content = attachmentContentHeader(headers.get("content-type") || "text/plain");
  const disposition = attachmentContentHeader(headers.get("content-disposition") || "");
  const encoding = headers.get("content-transfer-encoding");
  const name = attachmentParameter(disposition.params, "filename") ?? attachmentParameter(content.params, "name");
  const contentId = headers.get("content-id")?.replace(/^<([^<>]+)>$/, "$1");

  if (name !== undefined || disposition.type === "attachment") {
    const bytes = attachmentTransferBytes(body, encoding);
    return [{
      name, length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), section,
      cached: /^\d+$/.test(headers.get("x-apple-content-length") ?? ""),
      decorationId: disposition.type !== "attachment" && content.type.startsWith("image/") ? contentId : undefined
    }];
  }
  if (content.type.startsWith("multipart/")) {
    return attachmentMimeChildren(body, content.params.boundary).flatMap((part, index) =>
      attachmentMessageParts(part, depth + 1, section ? `${section}.${index + 1}` : String(index + 1)));
  }
  if (content.type === "text/html") return [{ html: decodeText(body, encoding, content.params.charset) }];
  if (content.type === "text/plain" && !contentId) {
    return [{ text: attachmentBodyText(decodeText(body, encoding, content.params.charset), content.params) }];
  }
  if (content.type.startsWith("image/") && contentId) return [{ decorationId: contentId }];
  return [{}];
}

function cachedSentAttachmentMatches(partialFile, part, expected) {
  const id = path.basename(partialFile).match(/^(\d+)\.partial\.emlx$/)?.[1];
  if (!id || !part.cached || !part.section || path.basename(part.name) !== part.name ||
      [".", ".."].includes(part.name) || part.name.includes("\0")) return false;
  const store = fs.realpathSync(path.dirname(path.dirname(partialFile)));
  const cache = path.join(store, "Attachments", id, part.section);
  if (fs.realpathSync(cache) !== cache) return false;
  return mailAttachmentFileMatches(path.join(cache, part.name), expected.sha256);
}

export function mailAttachmentMessageMatches(buf, { messageId, body, attachments, partial = false, partialFile }) {
  try {
    const [head] = splitHeaderBody(buf);
    const actualId = parseHeaders(head).get("message-id");
    if (actualId !== messageId && actualId !== `<${messageId}>`) return false;
    const parts = attachmentMessageParts(buf);
    const plain = parts.filter(part => part.text !== undefined);
    const nonempty = plain.filter(part => /[^\n]/.test(part.text));
    const actual = nonempty[0]?.text ?? plain[0]?.text;
    const expected = body.replace(/\r\n?/g, "\n");
    if (nonempty.length > 1 || actual === undefined || !actual.startsWith(expected) || /[^\n]/.test(actual.slice(expected.length))) return false;

    const approvedNames = new Set(attachments.map(file => file.name.normalize("NFC")));
    const html = parts.filter(part => part.html !== undefined).map(part => part.html).join("\n");
    const cidReferences = new Set(Array.from(
      html.matchAll(/\bsrc\s*=\s*(?:"cid:([^"]+)"|'cid:([^']+)'|cid:([^\s>]+))/gi),
      ([, doubleQuoted, singleQuoted, unquoted]) => doubleQuoted ?? singleQuoted ?? unquoted
    ));
    const files = parts.filter(part => {
      if (part.text !== undefined || part.html !== undefined) return false;
      if (part.name !== undefined && approvedNames.has(part.name.normalize("NFC"))) return true;
      return !cidReferences.has(part.decorationId);
    });
    return files.length === attachments.length && attachments.every((expectedFile, index) => {
      const file = files[index];
      if (file.name?.normalize("NFC") !== expectedFile.name.normalize("NFC")) return false;
      if (!partial || file.length > 0) return file.sha256 === expectedFile.sha256;
      return !!partialFile && cachedSentAttachmentMatches(partialFile, file, expectedFile);
    });
  } catch {
    return false;
  }
}

export function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => safeCodePoint(Number.parseInt(h, 16)))
    .replace(/&#([0-9]{1,7});/g, (_, d) => safeCodePoint(Number.parseInt(d, 10)))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

function safeCodePoint(n) {
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
}

function isHttpUrl(url) {
  return /^https?:\/\/[^\s]+$/i.test(url);
}

function attrValue(tag, name) {
  const lower = tag.toLowerCase();
  let from = 0;
  for (;;) {
    const i = lower.indexOf(name, from);
    if (i < 0) return null;
    from = i + name.length;
    if (i > 0 && !/\s/.test(tag[i - 1])) continue;
    let j = from;
    while (j < tag.length && /\s/.test(tag[j])) j++;
    if (tag[j] !== "=") continue;
    j++;
    while (j < tag.length && /\s/.test(tag[j])) j++;
    const q = tag[j];
    if (q === '"' || q === "'") {
      const end = tag.indexOf(q, j + 1);
      return end < 0 ? null : tag.slice(j + 1, end);
    }
    let end = j;
    while (end < tag.length && !/[\s>]/.test(tag[end])) end++;
    return tag.slice(j, end);
  }
}

export function htmlLinks(html) {
  const s = String(html || "").slice(0, MAX_HTML_CHARS);
  const lower = s.toLowerCase();
  const links = [];
  let pos = 0;
  while (links.length < MAIL_LINKS_MAX) {
    const open = lower.indexOf("<a", pos);
    if (open < 0) break;
    pos = open + 2;
    if (!/[\s>]/.test(s[open + 2] || "")) continue;
    let tagEnd = open + 2;
    let quote = null;
    for (; tagEnd < s.length; tagEnd++) {
      const c = s[tagEnd];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === ">") {
        break;
      }
    }
    if (tagEnd >= s.length) break;
    const close = lower.indexOf("</a", tagEnd);
    const nextOpen = lower.indexOf("<a", tagEnd);
    const textEnd = close >= 0 && (nextOpen < 0 || close < nextOpen) ? close : nextOpen >= 0 ? nextOpen : s.length;
    const inner = s.slice(tagEnd + 1, textEnd);
    pos = textEnd === close ? close + 3 : textEnd;
    const href = attrValue(s.slice(open, tagEnd), "href");
    const url = href == null ? "" : decodeHtmlEntities(href.trim());
    if (!isHttpUrl(url)) continue;
    links.push({ text: decodeHtmlEntities(stripHtmlTags(inner)).replace(/\s+/g, " ").trim(), url });
  }
  return links;
}

export function textLinks(text) {
  const found = String(text || "").slice(0, MAX_HTML_CHARS).match(/https?:\/\/[^\s<>"'`)\]]+/g) || [];
  return found.slice(0, MAIL_LINKS_MAX).map((url) => ({ text: "", url: url.replace(/[.,;:!?]+$/, "") }));
}

export function messageLinks(rfc822) {
  const parts = mimeTextParts(rfc822);
  const links = [];
  const seen = new Set();
  const add = (l) => {
    if (links.length >= MAIL_LINKS_MAX || seen.has(`${l.text}\n${l.url}`)) return;
    seen.add(`${l.text}\n${l.url}`);
    links.push(l);
  };
  for (const p of parts) if (p.type === "text/html") htmlLinks(p.text).forEach(add);
  const urls = new Set(links.map((l) => l.url));
  for (const p of parts) if (p.type === "text/plain") textLinks(p.text).filter((l) => !urls.has(l.url)).forEach(add);
  return links;
}

export function messageDataDir(id) {
  const thousands = Math.floor(id / 1000);
  const shards = thousands > 0 ? String(thousands).split("").reverse() : [];
  return path.join("Data", ...shards, "Messages");
}

export function locateEmlx(id, mailboxUrl, { indexPath } = {}) {
  const box = parseMailboxUrl(mailboxUrl);
  const db = indexPath || envelopeIndexPath();
  if (!box || !db) return { file: null, mailboxFound: false };
  const versionDir = path.dirname(path.dirname(db));
  const base = box.accountId ? path.join(versionDir, box.accountId) : path.join(versionDir, "Mailboxes");
  const segments = box.mailboxPath.split("/").filter(Boolean);
  if (!segments.length || segments.some((p) => p === "." || p === "..")) return { file: null, mailboxFound: false };
  const mboxDir = path.join(base, ...segments.map((p) => `${p}.mbox`));
  let stores;
  try {
    stores = fs.readdirSync(mboxDir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.endsWith(".mbox"));
  } catch {
    return { file: null, mailboxFound: false };
  }
  const rel = messageDataDir(id);
  for (const store of stores) {
    for (const name of [`${id}.emlx`, `${id}.partial.emlx`]) {
      const file = path.join(mboxDir, store.name, rel, name);
      if (fs.existsSync(file)) return { file, mailboxFound: true };
    }
  }
  return { file: null, mailboxFound: true };
}

export function validateLinksArgs(args = {}) {
  const id = Number(args.id);
  if (!Number.isInteger(id) || id <= 0 || id > 1e12) return { error: "id must be a positive integer (the id from mail_find)" };
  return { id };
}

function completeHtml(buf, file, message) {
  const declared = declaredBytes(buf);
  if (!declared || declared.available < declared.count || file.endsWith(".partial.emlx")) return null;
  const parts = mimeTextParts(message, 0, true)?.filter((part) => part.type === "text/html");
  if (parts?.length !== 1 || parts[0].text.length > MAX_HTML_CHARS) return null;
  const markup = parts[0].text.replace(HTML_COMMENT, "");
  if (HTML_NON_BODY.test(markup)) return null;
  const body = markup.replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/i, "");
  const lines = [];
  let line = "";
  let lastLineInsideTable = false;
  let tableDepth = 0;
  for (const match of body.matchAll(HTML_TOKEN)) {
    const [, closing, tag, attrs, text] = match;
    if (text) line += decodeHtmlEntities(text);
    if (!tag) continue;
    const style = decodeHtmlEntities(attrValue(attrs, "style") || "");
    if (HTML_HIDDEN.test(attrs) || CSS_LAYOUT_OVERRIDE.test(style) || CSS_INVISIBLE_TEXT.test(style) || CSS_COMPUTED_FONT.test(style)) return null;
    if (HTML_LINE_BREAK.test(tag) && line.trim()) {
      lines.push(line.replace(/\s+/g, " ").trim());
      lastLineInsideTable = tableDepth > 0;
      line = "";
    }
    if (tag.toLowerCase() === "table") tableDepth = Math.max(0, tableDepth + (closing ? -1 : 1));
  }
  if (line.trim()) {
    lines.push(line.replace(/\s+/g, " ").trim());
    lastLineInsideTable = tableDepth > 0;
  }
  return { text: lines.join(" "), last_line: lastLineInsideTable ? "" : lines.at(-1) || "", links: htmlLinks(body) };
}

export function mailLinks(args = {}, { query = safeSqlite3Json, indexPath, readFile = fs.readFileSync, locate = locateEmlx } = {}) {
  const { id, error } = validateLinksArgs(args);
  if (error) throw new Error(`mail_links: ${error}`);
  const db = indexPath || envelopeIndexPath();
  if (!db) throw new Error(ENVELOPE_INDEX_ACCESS_GUIDANCE);
  let rows;
  try {
    rows = query(db, `SELECT m.ROWID AS id, mb.url AS mailbox_url FROM messages m JOIN mailboxes mb ON mb.ROWID = m.mailbox WHERE m.ROWID = ${id}`, {
      readonly: true,
      timeout: 20000
    });
  } catch (e) {
    if (/unable to open|authoriz|not permitted|denied/i.test(String((e && e.message) || e))) throw new Error(ENVELOPE_INDEX_ACCESS_GUIDANCE);
    throw e;
  }
  if (!rows.length) return JSON.stringify({ id, found: false, note: "No message with that id in Mail's database." }, null, 2);
  const { file, mailboxFound } = locate(id, rows[0].mailbox_url, { indexPath: db });
  if (!file && !mailboxFound) {
    return JSON.stringify({ id, found: true, located: false, note: "Could not find this message's mailbox folder in Mail's data; retrying will not help." }, null, 2);
  }
  if (!file) {
    return JSON.stringify({ id, found: true, downloaded: false, note: "Mail has not saved this message's file yet; try again shortly." }, null, 2);
  }
  const buf = readFile(file);
  if (buf.length > MAX_MESSAGE_BYTES) throw new Error("mail_links: message file is too large to read");
  const message = emlxMessageBytes(buf);
  const links = messageLinks(message);
  const body = args.include_html_content === true ? { complete_html: completeHtml(buf, file, message) } : {};
  return JSON.stringify({ id, found: true, downloaded: true, count: links.length, links, ...body }, null, 2);
}
