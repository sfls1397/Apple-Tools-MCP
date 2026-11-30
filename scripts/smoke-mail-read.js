#!/usr/bin/env node

import fs from "fs";
import path from "path";
import { searchEmails } from "../search.js";
import { validateEmailPath, unfoldRfc822Headers } from "../lib/validators.js";
import { walkMailPages } from "../lib/mailRead.js";

const MAIL_DIR = path.join(process.env.HOME, "Library", "Mail");
const DEFAULT_QUERIES = ["receipt", "meeting", "invoice"];

export function checkReadable(filePath, mailDir = MAIL_DIR) {
  let validated;
  try {
    validated = validateEmailPath(filePath, mailDir);
  } catch (e) {
    return { ok: false, reason: `invalid path: ${e.message}` };
  }
  if (!fs.existsSync(validated)) return { ok: false, reason: "file not found" };
  const head = unfoldRfc822Headers(fs.readFileSync(validated, "utf-8").slice(0, 65536));
  if (!/^(From|Subject):/m.test(head)) return { ok: false, reason: "no From/Subject header" };
  return { ok: true };
}

export function checkPaging(filePath, { maxChars, mailDir = MAIL_DIR } = {}) {
  let validated;
  try {
    validated = validateEmailPath(filePath, mailDir);
    return walkMailPages(fs.readFileSync(validated), { maxChars, partialFile: /\.partial\.emlx$/i.test(validated) });
  } catch (e) {
    return { ok: false, pages: 0, reason: `unreadable: ${e.message}` };
  }
}

async function main(argv) {
  const limitArg = argv.find((a) => a.startsWith("--limit="));
  const limit = limitArg ? Number(limitArg.slice("--limit=".length)) || 10 : 10;
  const pageArg = argv.find((a) => a.startsWith("--page="));
  const maxChars = pageArg ? Number(pageArg.slice("--page=".length)) || undefined : undefined;
  const queries = argv.filter((a) => !a.startsWith("--"));
  let hits = 0;
  const failures = [];
  const endings = { complete: 0, end: 0 };
  let pageCount = 0;
  for (const query of queries.length ? queries : DEFAULT_QUERIES) {
    const result = await searchEmails(query, { limit });
    const rows = result?.results || [];
    for (const row of rows) {
      hits++;
      const check = checkReadable(row.filePath);
      if (!check.ok) {
        failures.push({ query, filePath: row.filePath, reason: check.reason });
        continue;
      }
      const paging = checkPaging(row.filePath, { maxChars });
      if (!paging.ok) {
        failures.push({ query, filePath: row.filePath, reason: `paging: ${paging.reason}` });
        continue;
      }
      endings[paging.ending]++;
      pageCount += paging.pages;
    }
    console.log(`"${query}": ${rows.length} hits`);
  }
  console.log(`mail_search hits checked: ${hits}, failing: ${failures.length}`);
  console.log(`mail_read paging: ${endings.complete} ended "Complete message", ${endings.end} ended "This is the end of the message", ${pageCount} pages walked`);
  for (const f of failures.slice(0, 10)) console.log(`  FAIL "${f.query}" ${f.reason}: ${f.filePath}`);
  if (hits === 0) return 2;
  return failures.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    console.error(e);
    process.exit(1);
  });
}
