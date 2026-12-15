// Writing records to a file (.csv/.tsv/.txt/.json/.jsonl/.xlsx), appending by default, with spreadsheet formula
// injection neutralised, and the minimal .xlsx/ZIP writer it needs.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import zlib from 'node:zlib';
import { DataError } from './data-error.mjs';
import { BOM, stripBom, detectDelimiter, parseCsv, SIG_EOCD, SIG_CENTRAL, SIG_LOCAL, crc32, readTable } from './table-read.mjs';

// ===========================================================================
// D. Writing records to a file
// ===========================================================================
//
// The other half of loadData: a replayed workflow that scrapes a list or marks which rows it finished needs
// somewhere to put the result, or the work is lost when the run ends. Appending is the default because it can
// never destroy data a previous run wrote; overwriting is an explicit choice.

export const WRITE_EXTS = ['.csv', '.tsv', '.txt', '.json', '.jsonl', '.ndjson', '.xlsx'];
export const WRITE_MAX_ROWS = 100000;

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const cellText = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * Neutralises CSV formula injection. A spreadsheet runs a cell that starts with = + - @ as a formula, and a value
 * scraped from a web page is attacker-controlled: `=HYPERLINK(...)` or `=cmd|...` in a cell runs when the user opens
 * the file. A leading apostrophe makes Excel show the text as text. Real numbers ("-5", "+1") are left alone.
 */
export function safeCell(s) {
  if (!/^[=+\-@\t\r]/.test(s)) return s;
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return s;
  return `'${s}`;
}

export function csvField(v, delim) {
  const s = safeCell(cellText(v));
  return s.includes(delim) || /["\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Writes atomically: a half-written file is worse than the old one. */
export function writeWhole(path, data) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/**
 * Writes `rows` (a record or an array of records) to `path`, choosing the format by extension.
 * `append` (default) adds to an existing file; `append: false` replaces it. Returns `{ path, written }`.
 *
 * - .csv/.tsv: records must be objects. A new file gets a header (keys in first-seen order) and a UTF-8 BOM so Excel
 *   reads accents correctly. Appending follows the EXISTING header and refuses a column it lacks, rather than
 *   silently shifting data into the wrong column.
 * - .jsonl: one JSON per line. .json: one array (appending re-writes it). .txt: one line per record.
 * - .xlsx: one sheet; appending reads the file and writes it again, adding columns if needed.
 */
export function writeTable(path, rows, { append = true } = {}) {
  const ext = extname(String(path)).toLowerCase();
  if (!WRITE_EXTS.includes(ext)) {
    throw new DataError(`"${path}": cannot write extension "${ext || '(none)'}". Use ${WRITE_EXTS.join(' ')}`);
  }
  const list = Array.isArray(rows) ? rows : [rows];
  if (!list.length) throw new DataError('There is nothing to write (no rows)');
  if (list.length > WRITE_MAX_ROWS) throw new DataError(`Too many rows in one write (${list.length}, max ${WRITE_MAX_ROWS})`);
  if (['.csv', '.tsv', '.xlsx'].includes(ext) && !list.every(isPlainObject)) {
    throw new DataError(`"${path}": every row written to ${ext} must be an object such as {"name": "...", "status": "..."}`);
  }
  mkdirSync(dirname(String(path)), { recursive: true });
  const exists = append && existsSync(path) && statSync(path).size > 0;

  if (ext === '.jsonl' || ext === '.ndjson') {
    const lines = list.map((r) => JSON.stringify(r)).join('\n') + '\n';
    if (exists) appendFileSync(path, endsWithNewline(path) ? lines : `\n${lines}`);
    else writeWhole(path, lines);
  } else if (ext === '.txt') {
    const lines = list.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)).replace(/\r?\n/g, ' ')).join('\n') + '\n';
    if (exists) appendFileSync(path, endsWithNewline(path) ? lines : `\n${lines}`);
    else writeWhole(path, lines);
  } else if (ext === '.json') {
    let old = [];
    if (exists) {
      try {
        old = JSON.parse(stripBom(readFileSync(path, 'utf8')));
      } catch (e) {
        throw new DataError(`"${path}" is not valid JSON: ${e.message}`);
      }
      if (!Array.isArray(old)) throw new DataError(`"${path}" must contain an ARRAY of records to append to`);
    }
    writeWhole(path, JSON.stringify([...old, ...list], null, 2) + '\n');
  } else if (ext === '.csv' || ext === '.tsv') {
    writeCsv(path, list, { exists, tsv: ext === '.tsv' });
  } else {
    const old = exists ? readTable(path) : [];
    writeWhole(path, buildXlsx([...old, ...list]));
  }
  return { path, written: list.length };
}

export function endsWithNewline(path) {
  const b = readFileSync(path);
  return b.length === 0 || b[b.length - 1] === 0x0a;
}

export function writeCsv(path, list, { exists, tsv }) {
  let header;
  let delim = tsv ? '\t' : ',';
  if (exists) {
    const txt = readFileSync(path, 'utf8');
    if (!tsv) delim = detectDelimiter(txt);
    header = (parseCsv(txt, { delimiter: delim, header: false })[0] ?? []).map(String);
    const extra = [...new Set(list.flatMap((r) => Object.keys(r)))].filter((k) => !header.includes(k));
    if (extra.length) {
      throw new DataError(`Column(s) ${extra.map((k) => `"${k}"`).join(', ')} are not in the header of "${path}" (${header.join(', ')}). Write to a new file, or use the existing column names`);
    }
  } else {
    header = [...new Set(list.flatMap((r) => Object.keys(r)))];
  }
  const line = (vals) => vals.map((v) => csvField(v, delim)).join(delim) + '\r\n';
  const body = list.map((r) => line(header.map((k) => r[k]))).join('');
  if (exists) appendFileSync(path, endsWithNewline(path) ? body : `\r\n${body}`);
  else writeWhole(path, BOM + line(header) + body);
}

// --- a minimal .xlsx writer -------------------------------------------------
//
// One sheet, inline strings (no shared-string table to keep in sync), numbers and booleans typed. Inline string
// cells are never formulas, so the formula-injection concern of CSV does not apply here.

export const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32Of(buf) {
  if (crc32) return crc32(buf);
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Packs `{ name: Buffer|string }` into a ZIP (deflate). Small files only: no ZIP64. */
export function zipFiles(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const packed = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32Of(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(SIG_CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIG_EOCD, 0);
  const count = Object.keys(files).length;
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export const xmlEsc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c])
  // Control characters are illegal in XML 1.0: Excel refuses the whole file over one of them.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

export function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function xlsxCell(v, ref) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(cellText(v))}</t></is></c>`;
}

/** An .xlsx (one sheet named "Sheet1") from an array of records; the header is every key in first-seen order. */
export function buildXlsx(records) {
  const header = [...new Set(records.flatMap((r) => Object.keys(r)))];
  const row = (vals, n) => `<row r="${n}">${vals.map((v, i) => xlsxCell(v, `${colName(i)}${n}`)).join('')}</row>`;
  const rows = [row(header, 1), ...records.map((r, i) => row(header.map((k) => r[k]), i + 2))].join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  return zipFiles({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': sheet,
  });
}
