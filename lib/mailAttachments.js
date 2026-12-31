import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MAIL_ATTACHMENT_COUNT = 3;

export const MAIL_ATTACHMENTS_SCHEMA = {
  type: "array",
  minItems: MAIL_ATTACHMENT_COUNT,
  maxItems: MAIL_ATTACHMENT_COUNT,
  description: "Exactly three approved readable regular files. Plain body only. Each entry names the exact file and its approved SHA-256.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["path", "name", "sha256"],
    properties: {
      path: { type: "string", description: "Absolute path on the Mail host" },
      name: { type: "string", description: "Exact approved basename" },
      sha256: { type: "string", pattern: "^[a-f0-9]{64}$", description: "SHA-256 of the approved file bytes" }
    }
  }
};

export function validateMailAttachments(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length !== MAIL_ATTACHMENT_COUNT) {
    throw new Error("attachments must list exactly three approved files");
  }
  const names = new Set();
  for (const file of value) {
    if (!file || Object.keys(file).length !== 3 || typeof file.path !== "string" ||
        !path.isAbsolute(file.path) || ["\u0000", "\r", "\n"].some(char => file.path.includes(char)) ||
        typeof file.name !== "string" || !file.name ||
        path.basename(file.path) !== file.name || file.name === "." || file.name === ".." ||
        typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new Error("each attachment needs an absolute path, its approved basename and a lowercase SHA-256");
    }
    const name = file.name.normalize("NFC").toLowerCase();
    if (names.has(name)) throw new Error("attachment basenames must be distinct");
    names.add(name);
  }
  return value;
}

function checkBytes(file, stagedPath) {
  if (!fs.lstatSync(file.path).isFile()) throw new Error("not a regular file");
  const input = fs.openSync(file.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(input);
    if (!stat.isFile()) throw new Error("not a regular file");
    const output = stagedPath ? fs.openSync(stagedPath, "wx", 0o600) : null;
    try {
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(65536);
      let remaining = stat.size;
      while (remaining > 0) {
        const count = fs.readSync(input, buffer, 0, Math.min(buffer.length, remaining), null);
        if (!count) throw new Error("file shortened");
        const chunk = buffer.subarray(0, count);
        hash.update(chunk);
        if (output !== null) fs.writeFileSync(output, chunk);
        remaining -= count;
      }
      if (fs.readSync(input, buffer, 0, 1, null) || hash.digest("hex") !== file.sha256) {
        throw new Error("file bytes differ from the approved manifest");
      }
    } finally {
      if (output !== null) fs.closeSync(output);
    }
  } finally {
    fs.closeSync(input);
  }
}

export function mailAttachmentFileMatches(filePath, sha256) {
  try {
    checkBytes({ path: filePath, sha256 }, null);
    return true;
  } catch {
    return false;
  }
}

export function withMailAttachmentFiles(files, { stage }, run) {
  let directory;
  try {
    let checked;
    try {
      directory = stage ? fs.mkdtempSync(path.join(os.tmpdir(), "apple-tools-mail-")) : null;
      checked = files.map(file => {
        const stagedPath = directory ? path.join(directory, file.name) : null;
        checkBytes(file, stagedPath);
        return { ...file, path: stagedPath || file.path };
      });
    } catch {
      return { ok: false, sendStarted: false, message: "The attachment files could not be read or did not match the approved manifest." };
    }
    return run(checked);
  } finally {
    if (directory) {
      try { fs.rmSync(directory, { force: true, recursive: true }); } catch {}
    }
  }
}
