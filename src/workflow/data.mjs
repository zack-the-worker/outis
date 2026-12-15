// Data for workflows: load lists from files, call external APIs, pull values out.
//
// Why this exists: a replayed workflow is only valuable when its CONTENT changes on each run -
// a list of accounts, a list of posts, an OTP code fetched from an external service. Without
// this layer, publishing each post would still need a model call to read the data, losing exactly
// what workflows exist to save. Other anti-detect browsers call this group of jobs
// "Data Processing" and "Get Data".
//
// Two constraints shape the whole file:
//
// 1. NO external libraries (see docs/engineering-notes.md: the launcher, forwarder and Local API all keep
//    this rule). So .xlsx has to be read by parsing the ZIP structure ourselves and calling `inflateRawSync`
//    from `node:zlib`, with XML read by bounded regexes - see the note at `parseXlsx`.
//
// 2. A URL can come from the `{{param}}` of a workflow shared by SOMEONE ELSE. So
//    `httpRequest` treats every URL as hostile: it blocks internal addresses *after* DNS resolution,
//    re-checks after EVERY redirect, and limits size and time. Details in the
//    "Safety when calling external APIs" section.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DataError } from './data-error.mjs';

// The jobs live in the sibling modules below: reading .csv/.json/.xlsx into records (table-read.mjs), calling external
// APIs behind the SSRF guard (httprequest.mjs) and writing records to a file (table-write.mjs). This file pulls values out
// of data and lists the downloads folder; everything is imported from here.
export { DataError } from './data-error.mjs';
export { detectDelimiter, parseCsv, toRecords, parseJsonLines, READ_MAX_BYTES, UNZIP_MAX_BYTES, unzip, decodeXml, excelSerialToDate, parseXlsx, readTable } from './table-read.mjs';
export { addressIssue, httpRequest } from './httprequest.mjs';
export { writeTable, zipFiles, buildXlsx } from './table-write.mjs';

// ===========================================================================
// C. Pulling values out of data
// ===========================================================================

// Keys that lead to the prototype: reading `__proto__` returns JavaScript's own stuff rather than the
// user's data, and workflows often build the path from a {{param}}.
const BANNED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Reads by a path like `a.b[0].c`. Returns `undefined` when absent, never throws.
 *
 * Not throwing is deliberate: callers are almost always "take the token from an API response", and
 * real responses change shape unexpectedly. Stopping the whole workflow over a missing field is
 * for the workflow itself to decide, not for the reader function.
 */
export function getPath(obj, path) {
  if (obj === null || obj === undefined || path === null || path === undefined) return undefined;
  const keys = [];
  for (const m of String(path).matchAll(/\[\s*(?:"([^"]*)"|'([^']*)'|(-?\d+))\s*\]|([^.[\]]+)/g)) {
    keys.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  }
  if (!keys.length) return undefined;
  let cur = obj;
  for (const k of keys) {
    if (cur === null || cur === undefined) return undefined;
    if (BANNED_KEYS.has(k)) return undefined;
    if (typeof cur !== 'object' && typeof cur !== 'string') return undefined;
    cur = cur[k];
  }
  return cur;
}

/**
 * A random integer in [min, max], both ends inclusive.
 *
 * `rng` can be injected because everything random in this project has to be testable - the same reason
 * as the humanize layer in browser.mjs.
 */
export function randomInt(min, max, { rng = Math.random } = {}) {
  const lo = Math.ceil(Number(min));
  const hi = Math.floor(Number(max));
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) throw new DataError(`randomInt needs two numbers, got (${min}, ${max})`);
  if (hi < lo) throw new DataError(`randomInt: max (${max}) is less than min (${min})`);
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/**
 * Picks a random element.
 *
 * An empty list is an ERROR rather than `undefined`: the real caller is "pick an account to
 * post from", and a silent `undefined` would carry on into later steps and then break somewhere
 * entirely unrelated.
 */
export function pickRandom(list, { rng = Math.random } = {}) {
  if (!Array.isArray(list)) throw new DataError(`pickRandom needs an array, got ${typeof list}`);
  if (!list.length) throw new DataError('pickRandom: the list is empty');
  return list[randomInt(0, list.length - 1, { rng })];
}


// ===========================================================================
// E. The downloads folder of a profile
// ===========================================================================

/**
 * Files in a profile's download folder, newest first. Chrome writes a download as `*.crdownload` and renames it
 * when done, so `complete: false` means still downloading. Hidden files and folders are skipped.
 */
export function listDownloads(dir, { stat = statSync } = {}) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isFile() || d.name.startsWith('.')) continue;
    const path = join(dir, d.name);
    let st;
    try {
      st = stat(path);
    } catch {
      continue; // renamed or removed since the listing (Chrome finishing a download): the next listing has it
    }
    out.push({ name: d.name, path, size: st.size, modifiedAt: st.mtime.toISOString(), complete: !d.name.endsWith('.crdownload'), mtimeMs: st.mtimeMs });
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.map(({ mtimeMs, ...f }) => f);
}
