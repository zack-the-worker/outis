// Reading a file into a list of records: CSV/TSV (delimiter sniffing), JSON and JSON Lines, and .xlsx parsed by hand
// (ZIP central directory + inflateRawSync + bounded XML regexes), all capped in size.
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import zlib from 'node:zlib';
import { DataError } from './data-error.mjs';

// ===========================================================================
// A. Reading a file into a list of records
// ===========================================================================

export const BOM = '﻿';
export const stripBom = (s) => (s.startsWith(BOM) ? s.slice(1) : s);

// Delimiter candidates when the caller does not say. Ordered by how rare they are in real
// data: tab and `;` almost never appear in content, `,` does, so `,` is only chosen
// on a tie.
export const DELIMITERS = ['\t', ';', ','];

/**
 * Guesses the delimiter by counting on the FIRST LINE, outside quoted regions.
 *
 * Only the first line because it is the header - it does not contain commas in content the way
 * data rows do (`"Hanoi, Vietnam"`), so counting there is the least noisy.
 */
export function detectDelimiter(text) {
  const s = stripBom(String(text ?? ''));
  const counts = new Map(DELIMITERS.map((d) => [d, 0]));
  let inQuotes = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') {
      if (inQuotes && s[i + 1] === '"') i++; // "" is one quote character, not a close followed by an open
      else inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === '\n' || ch === '\r') break;
    if (counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
  }
  let best = ',';
  let bestN = 0;
  for (const d of DELIMITERS) {
    if (counts.get(d) > bestN) {
      best = d;
      bestN = counts.get(d);
    }
  }
  return best;
}

/**
 * CSV per RFC 4180: a quoted cell may contain the delimiter, newlines and `""`.
 *
 * With `header: true` (the default) each row becomes an object keyed by column name; with `false`
 * each row is an array. The delimiter is guessed if not passed.
 */
export function parseCsv(text, { delimiter, header = true } = {}) {
  const s = stripBom(String(text ?? ''));
  const d = delimiter ?? detectDelimiter(s);
  if (typeof d !== 'string' || d.length !== 1) {
    throw new DataError(`The delimiter must be exactly one character, got ${JSON.stringify(delimiter)}`);
  }

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let quoteStart = -1; // so the error can point at where the quote was opened
  let i = 0;
  const endRow = () => {
    row.push(field);
    rows.push(row);
    row = [];
    field = '';
  };

  while (i < s.length) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    // A double quote only opens a quoted region at the START of a cell. A quote mid-cell is a
    // regular character (RFC 4180 forbids it, but real data is full of things like `5" screen`).
    if (ch === '"' && field === '') {
      inQuotes = true;
      quoteStart = i;
      i++;
      continue;
    }
    if (ch === d) {
      row.push(field);
      field = '';
      i++;
      continue;
    }
    if (ch === '\r' && s[i + 1] === '\n') {
      endRow();
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      endRow();
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  if (inQuotes) {
    const lineNo = s.slice(0, quoteStart).split('\n').length;
    throw new DataError(`Corrupt CSV: a double quote opened on line ${lineNo} is never closed`);
  }
  if (field !== '' || row.length) endRow();

  // Blank lines (including the last one after a trailing newline) are not records.
  const data = rows.filter((r) => !(r.length === 1 && r[0] === ''));
  return header ? toRecords(data) : data;
}

/**
 * The first row becomes the column names, the following rows become objects.
 *
 * All three column-mismatch cases show up in real files, so they are handled explicitly rather than letting `undefined`
 * leak down into the workflow (a `{{account}}` turning into the text "undefined" means posting the wrong thing to a social network):
 * - empty column name  -> `col_<number>`
 * - duplicate column name -> append `_2`, `_3`
 * - row with missing cells -> empty value; row with extra cells -> `col_<number>`
 */
export function toRecords(rows) {
  if (!rows.length) return [];
  const used = new Set();
  const cols = rows[0].map((raw, i) => {
    let name = String(raw ?? '').trim();
    if (name === '') name = `col_${i + 1}`;
    if (used.has(name)) {
      let n = 2;
      while (used.has(`${name}_${n}`)) n++;
      name = `${name}_${n}`;
    }
    used.add(name);
    return name;
  });
  return rows.slice(1).map((r) => {
    const rec = {};
    cols.forEach((c, i) => {
      rec[c] = r[i] ?? '';
    });
    for (let i = cols.length; i < r.length; i++) rec[`col_${i + 1}`] = r[i];
    return rec;
  });
}

/** One JSON per line. Blank lines are skipped; a bad line is reported with its exact line number. */
export function parseJsonLines(text) {
  const out = [];
  const lines = stripBom(String(text ?? '')).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === '') continue;
    try {
      out.push(JSON.parse(t));
    } catch (e) {
      throw new DataError(`Line ${i + 1} is not JSON: ${e.message}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// ZIP: enough to open an .xlsx file, no more
// ---------------------------------------------------------------------------
//
// An .xlsx is a ZIP file containing XML. We cannot add a dependency, so we read the structure ourselves:
// from the end-of-central-directory at the end of the file out to the central directory, and only then to the local
// file header of each entry. Do NOT scan sequentially from the start of the file for the local header signature:
// that signature can appear by chance inside compressed data, and entries that use a data
// descriptor have a size of 0 in the local header. The central directory is the authoritative index,
// so read from there.

export const SIG_EOCD = 0x06054b50;
export const SIG_EOCD64 = 0x06064b50;
export const SIG_LOCATOR64 = 0x07064b50;
export const SIG_CENTRAL = 0x02014b50;
export const SIG_LOCAL = 0x04034b50;

export const crc32 = typeof zlib.crc32 === 'function' ? zlib.crc32 : null;

export function findEocd(buf) {
  // The trailing comment is at most 0xFFFF long, so the EOCD sits in the last 64 KB. Scan backwards.
  const min = Math.max(0, buf.length - 0xffff - 22);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  throw new DataError('Not a ZIP (.xlsx) file: end-of-central-directory not found');
}

// Caps for files read from disk. readTable keeps the whole file in RAM (an .xlsx twice: zipped and unzipped), and a
// small ZIP can inflate to gigabytes, so both sizes are bounded.
export const READ_MAX_BYTES = 100 * 2 ** 20;
export const UNZIP_MAX_BYTES = 512 * 2 ** 20;
export const mb = (n) => `${Math.round(n / 2 ** 20)} MB`;

/** Unzips a ZIP file in memory into a Map<name, Buffer>; refuses when the entries inflate to more than maxBytes in total. */
export function unzip(buffer, { maxBytes = UNZIP_MAX_BYTES } = {}) {
  let total = 0;
  const tooLarge = () => new DataError(`ZIP contents are too large (over ${mb(maxBytes)} unzipped)`);
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) throw new DataError('File too short to be a ZIP');
  const eocd = findEocd(buf);
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  // ZIP64: files over 4 GB or over 65535 entries record an "overflow" value and keep the real number in
  // a separate record. Rare for .xlsx but cheap to read, whereas guessing is wrong silently.
  if (count === 0xffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== SIG_LOCATOR64) {
      throw new DataError('ZIP claims ZIP64 but has no locator - corrupt file');
    }
    const rec = Number(buf.readBigUInt64LE(loc + 8));
    if (buf.readUInt32LE(rec) !== SIG_EOCD64) throw new DataError('Corrupt ZIP64 record');
    count = Number(buf.readBigUInt64LE(rec + 32));
    cdOffset = Number(buf.readBigUInt64LE(rec + 48));
  }

  const files = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CENTRAL) {
      throw new DataError(`Corrupt central directory at entry ${n + 1}`);
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    let compSize = buf.readUInt32LE(p + 20);
    let rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);

    if (flags & 0x1) throw new DataError(`"${name}" is password-protected - cannot be opened`);

    // Extra field: only read the ZIP64 block (id 0x0001), and only the fields that actually overflowed,
    // because they appear in exactly that order and only when the 32-bit value is 0xFFFFFFFF.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = buf.readUInt16LE(e);
      const size = buf.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (rawSize === 0xffffffff) {
          rawSize = Number(buf.readBigUInt64LE(q));
          q += 8;
        }
        if (compSize === 0xffffffff) {
          compSize = Number(buf.readBigUInt64LE(q));
          q += 8;
        }
        if (localOffset === 0xffffffff) {
          localOffset = Number(buf.readBigUInt64LE(q));
          q += 8;
        }
      }
      e += 4 + size;
    }
    p += 46 + nameLen + extraLen + commentLen;

    // The local header repeats the name and extra, but the EXTRA LENGTH here usually differs from the central
    // directory (writers often insert alignment padding). It must be re-read from the local header; the
    // central directory's number must not be used to compute where the data starts.
    if (buf.readUInt32LE(localOffset) !== SIG_LOCAL) throw new DataError(`Corrupt local header for "${name}"`);
    const dataAt = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const comp = buf.subarray(dataAt, dataAt + compSize);

    if (total + rawSize > maxBytes) throw tooLarge();
    let data;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) {
      // The directory's size can lie; maxOutputLength stops the inflater itself.
      try {
        data = zlib.inflateRawSync(comp, { maxOutputLength: Math.max(1, maxBytes - total) });
      } catch (e) {
        if (e.code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
        throw e;
      }
    }
    else throw new DataError(`"${name}" is compressed with method ${method}; only store (0) and deflate (8) can be read`);

    if (data.length !== rawSize) throw new DataError(`"${name}" inflated to ${data.length} bytes, the directory says ${rawSize}`);
    total += data.length;
    // CRC is the only way to detect a half-downloaded file; `zlib.crc32` exists since Node 22.2
    // so we only check when it is present, rather than turning it into a version requirement.
    if (crc32 && crc32(data) !== crc) throw new DataError(`"${name}" has a bad CRC - corrupt file`);
    files.set(name, data);
  }
  return files;
}

// ---------------------------------------------------------------------------
// XML: read with regexes, on purpose
// ---------------------------------------------------------------------------
//
// Writing a correct XML parser is a library's job, and we may not add a
// dependency. But XML generated by Excel is machine-written for machines to read: no CDATA, no
// odd namespaces, no DOCTYPE, every tag laid out one uniform way. So here regexes are
// enough PROVIDED they are only used for the few known tags (`<si>`, `<c>`, `<row>`…) and entities are
// always decoded. Do not reuse this for hand-written XML.

export const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(s) {
  return String(s).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

export const attrOf = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`)) || tag.match(new RegExp(`\\s${name}\\s*=\\s*'([^']*)'`));
  return m ? decodeXml(m[1]) : undefined;
};

/** Gathers the text of an `<si>` or `<is>`: Excel splits a cell into several `<r><t>` when it has formatting. */
export function textRuns(inner) {
  // `<rPh>` is phonetic furigana in the Japanese edition, not cell content.
  const body = String(inner).replace(/<rPh[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of body.matchAll(/<t\b[^>]*\/>|<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += m[1] ? decodeXml(m[1]) : '';
  return out;
}

// ---------------------------------------------------------------------------
// XLSX
// ---------------------------------------------------------------------------

/** "C" -> 2, "AB" -> 27. Returns -1 if the ref has no letter part. */
export function colIndex(ref) {
  let n = 0;
  let seen = false;
  for (const ch of String(ref)) {
    const c = ch.charCodeAt(0);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64);
    else if (c >= 97 && c <= 122) n = n * 26 + (c - 96);
    else break;
    seen = true;
  }
  return seen ? n - 1 : -1;
}

// Excel's built-in numFmtIds for dates/times. 27-36 and 50-58 are East Asian calendars
// (Japan, Taiwan) - still dates, so they count.
export const BUILTIN_DATE_FMT = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56,
  57, 58,
]);
export const BUILTIN_TIME_ONLY = new Set([18, 19, 20, 21, 45, 46, 47]);

/** Whether a format code is a date/time. Quoted text must be stripped first, because `#,##0 "days"` is not a date. */
export function dateKindOfCode(code) {
  const bare = String(code)
    .replace(/\\./g, '') // escaped character: \d
    .replace(/"[^"]*"/g, '') // literal text: "days"
    .replace(/\[(?![hms]\])[^\]]*\]/gi, ''); // [Red], [$-409]; keep [h] [m] [s] because those are elapsed time
  if (!/[ymd]/i.test(bare) && !/[hs]/i.test(bare)) return null;
  if (/[yd]/i.test(bare)) return 'date';
  if (/m{3,}/.test(bare)) return 'date'; // mmm = month name; a lone m may be minutes
  return /[hs]/i.test(bare) ? 'time' : 'date';
}

/**
 * Excel stores dates as NUMBERS (serial dates). We convert them, because otherwise
 * the "post date" in a user's file arrives in the workflow as 45678 - nobody can use
 * that, and nobody would guess it is a date.
 *
 * Both traps are handled here:
 * - Excel treats 1900 as a leap year (serial 60 = 29/02/1900, a day that does not exist). So
 *   the epoch is 31/12/1899 and 1 must be subtracted for every serial from 60 upwards.
 * - Workbooks created on old Macs count from 01/01/1904 (`date1904` in workbook.xml).
 *
 * The result is a "YYYY-MM-DD" string (or "YYYY-MM-DDTHH:MM:SS" when there is a fractional day) and
 * has NO time zone: an Excel cell carries no time zone, and attaching "Z" would invent information.
 */
export function excelSerialToDate(serial, { date1904 = false, timeOnly = false } = {}) {
  const n = Number(serial);
  if (!Number.isFinite(n)) return '';
  const days = date1904 ? n : n < 60 ? n : n - 1;
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  // Round to the second: 0.1 of a day cannot be represented exactly in a float, left alone
  // 09:00:00 comes out as 08:59:59.999.
  const ms = Math.round((base + days * 86400000) / 1000) * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const iso = d.toISOString();
  if (timeOnly) return iso.slice(11, 19);
  return Number.isInteger(n) ? iso.slice(0, 10) : iso.slice(0, 19);
}

export function parseStyles(xml) {
  const custom = new Map();
  for (const m of String(xml).matchAll(/<numFmt\b[^>]*\/>/g)) {
    const id = Number(attrOf(m[0], 'numFmtId'));
    if (Number.isFinite(id)) custom.set(id, attrOf(m[0], 'formatCode') ?? '');
  }
  // Only take from <cellXfs>: <cellStyleXfs> holds the formats of STYLES, not of cells,
  // and a cell's `s` attribute indexes into cellXfs.
  const block = String(xml).match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  const kinds = [];
  if (block) {
    for (const m of block[1].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)) {
      const id = Number(attrOf(m[0], 'numFmtId') ?? 0);
      let kind = null;
      if (custom.has(id)) kind = dateKindOfCode(custom.get(id));
      else if (BUILTIN_DATE_FMT.has(id)) kind = BUILTIN_TIME_ONLY.has(id) ? 'time' : 'date';
      kinds.push(kind);
    }
  }
  return kinds;
}

export function parseSheetXml(xml, { shared, styleKinds, date1904, dates }) {
  const rows = [];
  for (const rm of String(xml).matchAll(/<row\b[^>]*\/>|<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const inner = rm[1];
    if (!inner) continue; // empty <row/>: no cells at all
    const cells = [];
    let next = 0; // next column when a cell has no `r` (rare, but valid)
    for (const cm of inner.matchAll(/<c\b([^>]*?)\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      // Only read attributes from the OPENING TAG. Taking the whole element would make an inlineStr cell containing
      // the text `r="..."` in its content get misread as a cell coordinate.
      const tag = cm[1] ?? cm[2] ?? '';
      const body = cm[3] ?? '';
      const ref = attrOf(tag, 'r');
      // EMPTY CELLS ARE DROPPED from the XML entirely: a row with A and C has only two <c> tags. The real position
      // lives in the `r` attribute ("C3"), so it must be read and empty cells inserted into the gap.
      // Skipping this step shifts every column after an empty cell by one - the worst kind of silent breakage
      // when the data goes straight into a posting workflow.
      let col = ref ? colIndex(ref) : -1;
      if (col < 0) col = next;
      next = col + 1;
      while (cells.length < col) cells.push('');

      const type = attrOf(tag, 't');
      const vm = body.match(/<v\b[^>]*\/>|<v\b[^>]*>([\s\S]*?)<\/v>/);
      const raw = vm ? (vm[1] ?? '') : '';
      let value;
      if (type === 's') {
        const i = Number(raw);
        value = shared[i] ?? '';
      } else if (type === 'inlineStr') {
        const is = body.match(/<is\b[^>]*>([\s\S]*?)<\/is>/);
        value = is ? textRuns(is[1]) : '';
      } else if (type === 'str') {
        value = decodeXml(raw); // string returned by a formula (the value is already stored)
      } else if (type === 'b') {
        value = raw === '1';
      } else if (type === 'e') {
        value = decodeXml(raw); // "#N/A", "#REF!" - kept as is so the reader sees it is an error
      } else if (raw === '') {
        value = '';
      } else {
        const num = Number(raw);
        const kind = styleKinds[Number(attrOf(tag, 's') ?? -1)];
        value =
          dates !== 'serial' && kind && Number.isFinite(num)
            ? excelSerialToDate(num, { date1904, timeOnly: kind === 'time' })
            : Number.isFinite(num)
              ? num
              : decodeXml(raw);
      }
      cells.push(value);
    }
    // A completely empty row is not a record (like a blank CSV line).
    if (cells.some((c) => c !== '')) rows.push(cells);
  }
  // Only when every row has the same length can `toRecords` line the columns up correctly.
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  for (const r of rows) while (r.length < width) r.push('');
  return rows;
}

export function resolveRelTarget(target) {
  // A Target in xl/_rels/workbook.xml.rels is relative to the xl/ folder, unless it starts with "/".
  let t = String(target).replace(/^\.\//, '');
  if (t.startsWith('/')) return t.slice(1);
  const parts = `xl/${t}`.split('/');
  const out = [];
  for (const seg of parts) {
    if (seg === '..') out.pop();
    else if (seg !== '.') out.push(seg);
  }
  return out.join('/');
}

/**
 * Reads an .xlsx into `{ [sheet name]: array of records }`.
 *
 * Why the sheet name is the key: it is what the user sees in Excel and what they
 * write into the workflow config ("take the Accounts sheet"). Going by `sheet1.xml`, the file
 * name and the display order do not always match - so here the name comes from
 * `xl/workbook.xml` and is then traced to the real file through `xl/_rels/workbook.xml.rels`.
 *
 * NOT supported (reports an error or says so plainly rather than returning something wrong):
 * - old .xls (BIFF, a completely different binary format) and .xlsb - `readTable` reports its own error.
 * - Password-protected files - `unzip` reports an error.
 * - Formulas: takes the STORED VALUE (`<v>`), does not recalculate. A file written by another machine
 *   that has not been recalculated may have empty cells; this is a deliberate limit, writing an
 *   Excel formula engine is a separate project.
 * - Merged cells: only the top-left cell carries the value, the others are empty - exactly as Excel stores it.
 */
export function parseXlsx(buffer, { header = true, dates = 'iso' } = {}) {
  const zip = unzip(buffer);
  const text = (name) => {
    const b = zip.get(name);
    return b ? stripBom(b.toString('utf8')) : null;
  };

  const workbook = text('xl/workbook.xml');
  if (!workbook) {
    throw new DataError('Missing xl/workbook.xml - this file is a ZIP but not an .xlsx');
  }
  const date1904 = /date1904\s*=\s*"(1|true)"/i.test(workbook);
  const sharedXml = text('xl/sharedStrings.xml');
  // Shared strings: Excel does not repeat text in each cell but keeps one table and the cell only stores
  // an index (`t="s"`). Without reading this table every text cell comes out as a number.
  const shared = sharedXml ? [...sharedXml.matchAll(/<si\b[^>]*\/>|<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => (m[1] ? textRuns(m[1]) : '')) : [];
  const styleKinds = parseStyles(text('xl/styles.xml') ?? '');

  const relsXml = text('xl/_rels/workbook.xml.rels') ?? '';
  const rels = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*\/>/g)) {
    const id = attrOf(m[0], 'Id');
    const target = attrOf(m[0], 'Target');
    if (id && target) rels.set(id, resolveRelTarget(target));
  }

  const out = {};
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*\/>/g)];
  for (const m of sheets) {
    const name = attrOf(m[0], 'name') ?? `Sheet${Object.keys(out).length + 1}`;
    const rid = attrOf(m[0], 'r:id') ?? attrOf(m[0], 'id');
    // Without rels, fall back to the file-name-by-order convention - still better than dropping the whole sheet.
    const path = (rid && rels.get(rid)) || `xl/worksheets/sheet${Object.keys(out).length + 1}.xml`;
    const xml = text(path);
    if (xml === null) continue;
    const rows = parseSheetXml(xml, { shared, styleKinds, date1904, dates });
    out[name] = header ? toRecords(rows) : rows;
  }
  if (!Object.keys(out).length) throw new DataError('.xlsx has no readable sheet');
  return out;
}

// ---------------------------------------------------------------------------
// readTable
// ---------------------------------------------------------------------------

/**
 * Reads a file on disk into an array of records, choosing the parser by file extension.
 *
 * `.xlsx` returns ONE sheet (chosen with `sheet`: a name or a 0-based index, defaulting to the
 * first sheet) rather than the whole object - so every extension returns the same shape and callers
 * do not have to branch. To get the whole workbook call `parseXlsx` directly.
 */
export function readTable(path, { sheet, delimiter, header = true, dates = 'iso', maxBytes = READ_MAX_BYTES } = {}) {
  const ext = extname(String(path)).toLowerCase();
  let buf;
  let fd;
  try {
    // Size check and read go through ONE open file: checking the path and then reading it again would let the file be
    // swapped for a bigger one in between.
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    if (size > maxBytes) throw new DataError(`"${path}" is too large to read (${mb(size)}, max ${mb(maxBytes)})`);
    buf = readFileSync(fd);
  } catch (e) {
    if (e instanceof DataError) throw e;
    throw new DataError(`Cannot read "${path}": ${e.code === 'ENOENT' ? 'no such file' : e.message}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }

  if (ext === '.xlsx') {
    const book = parseXlsx(buf, { header, dates });
    const names = Object.keys(book);
    if (sheet === undefined || sheet === null || sheet === '') return book[names[0]];
    const key = typeof sheet === 'number' || /^\d+$/.test(String(sheet)) ? names[Number(sheet)] : sheet;
    if (!key || !(key in book)) {
      throw new DataError(`"${path}" has no sheet "${sheet}". Sheets: ${names.join(', ')}`);
    }
    return book[key];
  }

  const txt = buf.toString('utf8');
  if (ext === '.csv') return parseCsv(txt, { delimiter, header });
  if (ext === '.tsv') return parseCsv(txt, { delimiter: delimiter ?? '\t', header });
  if (ext === '.jsonl' || ext === '.ndjson') return parseJsonLines(txt);
  if (ext === '.txt') {
    // Raw list (one proxy or account per line): returns an array of lines, dropping blank ones.
    return stripBom(txt)
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+$/, ''))
      .filter((l) => l !== '');
  }
  if (ext === '.json') {
    let v;
    try {
      v = JSON.parse(stripBom(txt));
    } catch (e) {
      throw new DataError(`"${path}" is not valid JSON: ${e.message}`);
    }
    if (!Array.isArray(v)) {
      // Do not guess "which key holds the array": a wrong guess makes the workflow run on data
      // completely different from what the user meant, with nobody knowing.
      throw new DataError(`"${path}" must contain an ARRAY of records, but it is ${v === null ? 'null' : typeof v}`);
    }
    return v;
  }
  if (ext === '.xls' || ext === '.xlsb') {
    throw new DataError(`"${path}": the ${ext} format (old binary) cannot be read. Open it in Excel and save it again as .xlsx`);
  }
  throw new DataError(`"${path}": extension "${ext || '(none)'}" is not supported. Use .csv .tsv .txt .json .jsonl .xlsx`);
}
