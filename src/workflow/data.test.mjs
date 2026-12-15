// Tests for data.mjs: reading files into records, calling external APIs, pulling values out.
//
// No binary fixtures: the .xlsx files in the tests are PACKED RIGHT HERE with
// zlib.deflateRawSync, written to a temp folder and deleted after the run. Reason: an
// .xlsx committed to the repo has an unreadable diff, and nobody can tell whether it
// contains exactly the nasty cases (an empty cell in the middle, shared strings, serial dates).
//
// The HTTP part stands up a real server with node:http on 127.0.0.1 - timeouts, size
// limits and SSRF blocking can only be proven with real sockets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect as netConnect } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, utimesSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Import the whole module (not a named import) because `crc32` only exists since Node 22.2 - a named
// import of a non-existent export is an error the moment the file loads.
import zlib, { deflateRawSync } from 'node:zlib';
import {
  DataError,
  addressIssue,
  decodeXml,
  detectDelimiter,
  excelSerialToDate,
  getPath,
  httpRequest,
  listDownloads,
  parseCsv,
  parseJsonLines,
  parseXlsx,
  pickRandom,
  randomInt,
  readTable,
  toRecords,
  unzip,
  writeTable,
} from './data.mjs';

// ===========================================================================
// CSV
// ===========================================================================

test('CSV: cells with commas, newlines and embedded double quotes', () => {
  const csv = 'ten,ghi_chu\n"Thảo, Đỗ","dòng 1\ndòng 2"\n"nút ""Đăng""",ok\n'; // lang-exempt: UTF-8 round trip of Vietnamese diacritics
  assert.deepEqual(parseCsv(csv), [
    { ten: 'Thảo, Đỗ', ghi_chu: 'dòng 1\ndòng 2' }, // lang-exempt: UTF-8 round trip of Vietnamese diacritics
    { ten: 'nút "Đăng"', ghi_chu: 'ok' }, // lang-exempt: UTF-8 round trip of Vietnamese diacritics
  ]);
});

test('CSV: CRLF and BOM', () => {
  const csv = '﻿a,b\r\n1,2\r\n';
  assert.deepEqual(parseCsv(csv), [{ a: '1', b: '2' }]);
});

test('CSV: a newline inside a cell keeps its CRLF form within the quotes', () => {
  const rows = parseCsv('a\n"x\r\ny"\n', { header: false });
  assert.deepEqual(rows, [['a'], ['x\r\ny']]);
});

test('CSV: auto-detects semicolon and tab', () => {
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(detectDelimiter('a\tb\n1\t2'), '\t');
  assert.deepEqual(parseCsv('name;email\nbob;t@x.vn'), [{ name: 'bob', email: 't@x.vn' }]);
  assert.deepEqual(parseCsv('name\temail\nbob\tt@x.vn'), [{ name: 'bob', email: 't@x.vn' }]);
});

test('CSV: a comma inside a cell does not make the delimiter guess wrong', () => {
  // The header line uses `;`, the data line has a comma inside quotes - guess from the first line.
  assert.equal(detectDelimiter('name;address\nbob;"Hanoi, Vietnam"'), ';');
});

test('CSV: a file with only a header returns an empty array', () => {
  assert.deepEqual(parseCsv('a,b,c\n'), []);
  assert.deepEqual(parseCsv('a,b,c'), []);
});

test('CSV: a row with missing columns gets empty strings, a row with extra columns loses no data', () => {
  const rows = parseCsv('a,b,c\n1,2\n1,2,3,4\n');
  assert.deepEqual(rows[0], { a: '1', b: '2', c: '' });
  assert.deepEqual(rows[1], { a: '1', b: '2', c: '3', col_4: '4' });
});

test('CSV: an empty header and a duplicate header both get usable keys', () => {
  assert.deepEqual(toRecords([['name', '', 'name'], ['a', 'b', 'c']]), [{ name: 'a', col_2: 'b', name_2: 'c' }]);
});

test('CSV: header:false returns arrays', () => {
  assert.deepEqual(parseCsv('a,b\n1,2\n', { header: false }), [['a', 'b'], ['1', '2']]);
});

test('CSV: a blank line in the middle and an empty cell at the end of a line', () => {
  assert.deepEqual(parseCsv('a,b\n1,\n\n2,3\n', { header: false }), [['a', 'b'], ['1', ''], ['2', '3']]);
});

test('CSV: an unclosed double quote throws instead of swallowing the rest', () => {
  assert.throws(() => parseCsv('a,b\n"unclosed,2\n'), DataError);
});

test('JSON Lines: skips blank lines, reports the exact line number when corrupt', () => {
  assert.deepEqual(parseJsonLines('{"a":1}\n\n{"a":2}\n'), [{ a: 1 }, { a: 2 }]);
  assert.throws(() => parseJsonLines('{"a":1}\nnot json\n'), /Line 2/);
});

// ===========================================================================
// XLSX - pack a real file ourselves, then read it back
// ===========================================================================

// Hand-written CRC32: `zlib.crc32` only exists since Node 22.2, and a test should not depend on a
// version just to generate a sample file.
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

/** Packs a ZIP with the right structure: local header + central directory + EOCD. */
function zipBuffer(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content, opts = {}] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = opts.store ? data : deflateRawSync(data);
    const crc = crc32(data);
    // The extra field exists only in the local header: just like real writers that often insert alignment padding,
    // and it is where a reader that wrongly uses the central directory's extra length ends up off by bytes.
    const extra = opts.localExtra ? Buffer.alloc(opts.localExtra) : Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6); // UTF-8 name
    local.writeUInt16LE(opts.store ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(extra.length, 28);
    locals.push(local, nameBuf, extra, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(opts.store ? 0 : 8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + extra.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const WORKBOOK = `<?xml version="1.0"?>
<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Accounts" sheetId="1" r:id="rId1"/>
    <sheet name="Content" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

const RELS = `<?xml version="1.0"?>
<Relationships>
  <Relationship Id="rId1" Type="x" Target="worksheets/sheet_a.xml"/>
  <Relationship Id="rId2" Type="x" Target="/xl/worksheets/sheet_b.xml"/>
</Relationships>`;

// `t="s"` points into this table. String 4 is deliberately split into several <r><t> (Excel does that when
// a cell has several text formats), string 5 has XML entities.
const SHARED = `<?xml version="1.0"?>
<sst count="7">
  <si><t>name</t></si>
  <si><t>age</t></si>
  <si><t>date</t></si>
  <si><t>Alice</t></si>
  <si><r><t>Hello </t></r><r><t>world</t></r></si>
  <si><t>A &amp; B &#x1F600;</t></si>
  <si><t xml:space="preserve"> has spaces </t></si>
</sst>`;

// cellXfs: index 0 is a plain number, index 1 is numFmtId 14 (built-in date), index 2 is a
// custom format containing the quoted text "days" - NOT a date.
const STYLES = `<?xml version="1.0"?>
<styleSheet>
  <numFmts><numFmt numFmtId="164" formatCode="#,##0 &quot;days&quot;"/></numFmts>
  <cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0"/>
    <xf numFmtId="14" applyNumberFormat="1"/>
    <xf numFmtId="164" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;

// Row 2 DELIBERATELY HAS NO <c> TAG FOR COLUMN B - exactly how Excel stores an empty cell. Row 3 has
// an inlineStr and a numeric cell using format 164 (must not be treated as a date).
const SHEET_A = `<?xml version="1.0"?>
<worksheet><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
  <row r="2"><c r="A2" t="s"><v>3</v></c><c r="C2" s="1"><v>45678</v></c></row>
  <row r="3"><c r="A3" t="inlineStr"><is><t>Cell r="trap"</t></is></c><c r="B3" s="2"><v>30</v></c><c r="C3" t="s"><v>4</v></c></row>
  <row r="4"/>
  <row r="5"><c r="A5" t="s"><v>5</v></c><c r="B5" t="b"><v>1</v></c><c r="C5" t="e"><v>#N/A</v></c></row>
</sheetData></worksheet>`;

const SHEET_B = `<?xml version="1.0"?>
<worksheet><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c></row>
  <row r="2"><c r="A2" t="s"><v>6</v></c></row>
</sheetData></worksheet>`;

const xlsx = () =>
  zipBuffer([
    ['[Content_Types].xml', '<Types/>', { store: true }],
    ['xl/workbook.xml', WORKBOOK],
    ['xl/_rels/workbook.xml.rels', RELS, { localExtra: 6 }],
    ['xl/sharedStrings.xml', SHARED],
    ['xl/styles.xml', STYLES],
    ['xl/worksheets/sheet_a.xml', SHEET_A],
    ['xl/worksheets/sheet_b.xml', SHEET_B],
  ]);

test('ZIP: reads both store and deflate entries, via the central directory', () => {
  const files = unzip(xlsx());
  assert.equal(files.get('[Content_Types].xml').toString(), '<Types/>');
  assert.ok(files.get('xl/workbook.xml').toString().includes('Accounts'));
});

test('ZIP: a file that is not a ZIP gives a clear error', () => {
  assert.throws(() => unzip(Buffer.from('this is not a zip, longer than 22 bytes')), /end-of-central-directory not found/);
});

test('ZIP: a bad CRC reports a corrupt file', (t) => {
  // The reader deliberately only checks CRC when Node has `zlib.crc32` (since 22.2), so the test does the same.
  if (typeof zlib.crc32 !== 'function') return t.skip('This Node has no zlib.crc32');
  const buf = xlsx();
  // Flip a byte in the data of the entry stored as store (it can be edited in place, same length).
  const i = buf.indexOf(Buffer.from('<Types/>'));
  assert.ok(i > 0);
  buf[i + 1] = 0x58;
  assert.throws(() => unzip(buf), /CRC/);
});

test('XLSX: sheet names come from workbook.xml, not from file names', () => {
  const book = parseXlsx(xlsx());
  assert.deepEqual(Object.keys(book), ['Accounts', 'Content']);
});

test('XLSX: shared strings; an empty cell in the middle does not shift columns', () => {
  const rows = parseXlsx(xlsx())['Accounts'];
  // Row 2: has A and C, NO B. The `date` column must be cell C, not slide over to B.
  assert.deepEqual(rows[0], { name: 'Alice', age: '', date: '2025-01-21' });
});

test('XLSX: strings split over several <r><t>, XML entities, inlineStr, boolean, error cells', () => {
  const rows = parseXlsx(xlsx())['Accounts'];
  assert.equal(rows[1].name, 'Cell r="trap"', 'r= inside the content is not misread as a coordinate');
  assert.equal(rows[1].date, 'Hello world', 'several <r><t> must be joined');
  assert.equal(rows[1].age, 30, 'a custom format with the quoted text "days" is still a number');
  assert.equal(rows[2].name, 'A & B 😀', 'both named and numeric entities (outside the BMP) are decoded');
  assert.equal(rows[2].age, true);
  assert.equal(rows[2].date, '#N/A');
});

test('XLSX: a completely empty row does not become a record', () => {
  assert.equal(parseXlsx(xlsx())['Accounts'].length, 3);
});

test('XLSX: serial dates convert to ISO, and can be kept as is with dates:"serial"', () => {
  assert.equal(parseXlsx(xlsx())['Accounts'][0].date, '2025-01-21');
  assert.equal(parseXlsx(xlsx(), { dates: 'serial' })['Accounts'][0].date, 45678);
});

test('XLSX: Excel\'s 1900 leap year bug', () => {
  // Serial 59 = 28/02/1900, serial 61 = 01/03/1900. Serial 60 is 29/02/1900, which does NOT
  // exist - Excel still counts it, so every date from there on must subtract one.
  assert.equal(excelSerialToDate(59), '1900-02-28');
  assert.equal(excelSerialToDate(61), '1900-03-01');
  assert.equal(excelSerialToDate(45678), '2025-01-21');
  assert.equal(excelSerialToDate(45678.5), '2025-01-21T12:00:00');
  assert.equal(excelSerialToDate(0.75, { timeOnly: true }), '18:00:00');
  assert.equal(excelSerialToDate(1, { date1904: true }), '1904-01-02');
});

test('XLSX: header:false returns an array of rows, with empty cells inserted in the right place', () => {
  const rows = parseXlsx(xlsx(), { header: false })['Accounts'];
  assert.deepEqual(rows[1], ['Alice', '', '2025-01-21']);
});

test('XLSX: a valid ZIP without workbook.xml says so plainly', () => {
  assert.throws(() => parseXlsx(zipBuffer([['a.txt', 'hello']])), /not an \.xlsx/);
});

test('decodeXml: named and numeric entities', () => {
  assert.equal(decodeXml('a &amp; b &lt;c&gt; &quot;d&quot; &#39; &#x41;'), 'a & b <c> "d" \' A');
});

// ===========================================================================
// readTable
// ===========================================================================

test('readTable: picks the parser by file extension', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-data-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = (n) => join(dir, n);

  writeFileSync(p('a.csv'), 'name,proxy\nbob,socks5://x\n');
  writeFileSync(p('a.tsv'), 'name\tproxy\nbob\tsocks5://x\n');
  writeFileSync(p('a.txt'), 'line 1\n\nline 2\n');
  writeFileSync(p('a.jsonl'), '{"i":1}\n{"i":2}\n');
  writeFileSync(p('a.json'), '[{"i":1}]');
  writeFileSync(p('a.xlsx'), xlsx());

  assert.deepEqual(readTable(p('a.csv')), [{ name: 'bob', proxy: 'socks5://x' }]);
  assert.deepEqual(readTable(p('a.tsv')), [{ name: 'bob', proxy: 'socks5://x' }]);
  assert.deepEqual(readTable(p('a.txt')), ['line 1', 'line 2']);
  assert.deepEqual(readTable(p('a.jsonl')), [{ i: 1 }, { i: 2 }]);
  assert.deepEqual(readTable(p('a.json')), [{ i: 1 }]);
  assert.equal(readTable(p('a.xlsx'))[0].name, 'Alice', 'without a sheet argument it takes the first sheet');
  assert.equal(readTable(p('a.xlsx'), { sheet: 'Content' })[0].name, ' has spaces ');
  assert.equal(readTable(p('a.xlsx'), { sheet: 1 })[0].name, ' has spaces ');
});

test('readTable: readable errors for an odd extension, a wrong sheet, a corrupt file, a missing file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-data-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = (n) => join(dir, n);
  writeFileSync(p('a.xlsx'), xlsx());
  writeFileSync(p('a.docx'), 'x');
  writeFileSync(p('a.xls'), 'x');
  writeFileSync(p('broken.json'), '{not json}');
  writeFileSync(p('obj.json'), '{"a":1}');

  assert.throws(() => readTable(p('a.xlsx'), { sheet: 'Nonexistent' }), /Sheets: Accounts, Content/);
  assert.throws(() => readTable(p('a.docx')), /is not supported/);
  assert.throws(() => readTable(p('a.xls')), /save it again as \.xlsx/);
  assert.throws(() => readTable(p('broken.json')), /is not valid JSON/);
  assert.throws(() => readTable(p('obj.json')), /must contain an ARRAY/);
  assert.throws(() => readTable(p('missing.csv')), /no such file/);
});

// ===========================================================================
// HTTP
// ===========================================================================

async function startServer(t, handler) {
  const srv = createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => {
    srv.closeAllConnections?.();
    srv.close();
  });
  const port = srv.address().port;
  return { port, base: `http://127.0.0.1:${port}` };
}

test('HTTP: parses JSON by content-type, returns status and headers as is', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(201, { 'content-type': 'application/json; charset=utf-8', 'x-note': 'ok' });
    res.end(JSON.stringify({ otp: '123456', deep: { items: [{ code: 'A' }] } }));
  });
  const r = await httpRequest({ url: `${base}/otp`, allowLocal: true });
  assert.equal(r.status, 201);
  assert.equal(r.headers['x-note'], 'ok');
  assert.equal(r.body.otp, '123456');
  assert.equal(getPath(r.body, 'deep.items[0].code'), 'A');
});

test('HTTP: a 4xx is an answer, not an exception', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('no code yet');
  });
  const r = await httpRequest({ url: base, allowLocal: true });
  assert.equal(r.status, 404);
  assert.equal(r.body, 'no code yet');
});

test('HTTP: a JSON content-type with non-JSON content keeps the text and reports the reason', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('<html>502 Bad Gateway</html>');
  });
  const r = await httpRequest({ url: base, allowLocal: true });
  assert.equal(r.status, 500);
  assert.match(r.body, /Bad Gateway/);
  assert.ok(r.jsonError);
});

test('HTTP: sends a JSON body and arbitrary headers', async (t) => {
  let seen = null;
  const { base } = await startServer(t, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen = { method: req.method, auth: req.headers.authorization, type: req.headers['content-type'], body: Buffer.concat(chunks).toString() };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  const r = await httpRequest({
    url: base,
    method: 'POST',
    headers: { Authorization: 'Bearer abc' },
    body: { name: 'alice' },
    allowLocal: true,
  });
  assert.equal(r.body.ok, true);
  assert.equal(seen.method, 'POST');
  assert.equal(seen.auth, 'Bearer abc');
  assert.match(seen.type, /application\/json/);
  assert.deepEqual(JSON.parse(seen.body), { name: 'alice' });
});

test('HTTP: a timeout stops the call instead of hanging', async (t) => {
  const { base } = await startServer(t, () => {
    /* never answers */
  });
  const t0 = Date.now();
  await assert.rejects(() => httpRequest({ url: base, timeoutMs: 200, allowLocal: true }), /Timed out/);
  assert.ok(Date.now() - t0 < 3000, 'must give up right away rather than wait for the default socket timeout');
});

test('HTTP: exceeding the size limit (with content-length) is rejected', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('x'.repeat(50000));
  });
  await assert.rejects(() => httpRequest({ url: base, maxBytes: 1000, allowLocal: true }), /over the limit|exceeds/);
});

test('HTTP: exceeding the size limit when the server sends chunked cuts it off midway', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'transfer-encoding': 'chunked' });
    let n = 0;
    const timer = setInterval(() => {
      if (n++ > 50 || !res.write('x'.repeat(4096))) clearInterval(timer);
    }, 5);
    res.on('close', () => clearInterval(timer));
  });
  await assert.rejects(() => httpRequest({ url: base, maxBytes: 2000, allowLocal: true }), /exceeds/);
});

test('HTTP: absurd timeoutMs/maxBytes are reported at once, not read as "no limit"', async () => {
  await assert.rejects(() => httpRequest({ url: 'http://x.vn', timeoutMs: 0 }), /"timeoutMs" must be a positive number/);
  await assert.rejects(() => httpRequest({ url: 'http://x.vn', maxBytes: 0 }), /"maxBytes" must be a positive number/);
});

test('HTTP: follows redirects and returns the final URL', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    if (req.url === '/from') {
      res.writeHead(302, { location: '/to' });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('arrived');
  });
  const r = await httpRequest({ url: `${base}/from`, allowLocal: true });
  assert.equal(r.body, 'arrived');
  assert.equal(r.url, `${base}/to`);
  assert.equal(r.redirects.length, 1);
});

test('HTTP: a request carrying credentials only follows same-origin redirects', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    if (req.url === '/same') {
      res.writeHead(307, { location: '/to' });
      return res.end();
    }
    if (req.url === '/other') {
      // 127.0.0.1 -> localhost: same machine but a different origin.
      res.writeHead(307, { location: base.replace('127.0.0.1', 'localhost') + '/to' });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  const opts = { allowLocal: true, headers: { 'x-api-key': 'sk-1' }, sameOriginRedirectsOnly: true };
  assert.equal((await httpRequest({ url: `${base}/same`, ...opts })).body, 'ok');
  await assert.rejects(() => httpRequest({ url: `${base}/other`, ...opts }), /Not following redirect \(307\) to http:\/\/localhost/);
});

test('HTTP: a redirect loop is stopped by maxRedirects', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(302, { location: '/loop' });
    res.end();
  });
  await assert.rejects(() => httpRequest({ url: `${base}/loop`, allowLocal: true, maxRedirects: 2 }), /More than 2 redirects/);
});

// --- SSRF -------------------------------------------------------------------

test('SSRF: with the allowLocal flag off, 127.0.0.1 cannot be called', async (t) => {
  const { base } = await startServer(t, (req, res) => res.end('ok'));
  await assert.rejects(() => httpRequest({ url: base }), /loopback/);
});

test('SSRF: a domain pointing at loopback is blocked too (checked after DNS resolution)', async (t) => {
  const { port } = await startServer(t, (req, res) => res.end('ok'));
  // "localhost" is not an IP so it only shows up at the resolution step - this is the case a domain-name
  // blocklist misses.
  await assert.rejects(() => httpRequest({ url: `http://localhost:${port}/` }), /internal|loopback/);
});

test('SSRF: a redirect from a valid host to an internal address is blocked AT THE REDIRECT STEP', async (t) => {
  // The first hop is allowed (loopback + allowLocal), the second points at the cloud metadata service.
  // Checking only the first URL lets exactly this case through.
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/' });
    res.end();
  });
  await assert.rejects(
    () => httpRequest({ url: `${base}/from`, allowLocal: true }),
    (e) => e instanceof DataError && /Redirect/.test(e.message) && /169\.254/.test(e.message),
  );
});

test('SSRF: a redirect into the LAN is blocked even when allowLocal is on', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(302, { location: 'http://10.1.2.3/admin' });
    res.end();
  });
  await assert.rejects(() => httpRequest({ url: base, allowLocal: true }), /Redirect.*10\.0\.0\.0\/8/s);
});

test('SSRF: only http/https accepted', async () => {
  for (const u of ['file:///etc/passwd', 'ftp://x.vn/a', 'gopher://127.0.0.1:7777/']) {
    await assert.rejects(() => httpRequest({ url: u, allowLocal: true }), /only accepts http\/https/);
  }
});

test('SSRF: the table of internal addresses', () => {
  const blocked = [
    '127.0.0.1', '127.1.2.3', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '169.254.169.254', '169.254.0.1', '100.64.0.1', '0.0.0.0', '192.0.0.1',
    '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1',
  ];
  for (const ip of blocked) assert.ok(addressIssue(ip), `${ip} must be blocked`);

  const allowed = ['8.8.8.8', '1.1.1.1', '144.79.13.137', '172.32.0.1', '172.15.0.1', '192.167.0.1', '2606:4700::1111', '::ffff:8.8.8.8'];
  for (const ip of allowed) assert.equal(addressIssue(ip), null, `${ip} must be allowed`);

  // The flag only opens loopback, not the whole internal network - the LAN is SOMEONE ELSE's machines.
  assert.equal(addressIssue('127.0.0.1', { allowLocal: true }), null);
  assert.equal(addressIssue('::1', { allowLocal: true }), null);
  assert.ok(addressIssue('192.168.1.1', { allowLocal: true }));
  assert.ok(addressIssue('169.254.169.254', { allowLocal: true }), 'metadata is never opened');
});

test('SSRF: fe80::1%en0 (with a zone id) is still recognised as link-local', () => {
  assert.match(addressIssue('fe80::1%en0') ?? '', /link-local/);
});

// ===========================================================================
// getPath, pickRandom, randomInt
// ===========================================================================

test('getPath: nested paths, arrays, keys with spaces', () => {
  const o = { a: { b: [{ c: 1 }, { c: 2 }] }, 'full name': 'x', n: 0, f: false };
  assert.equal(getPath(o, 'a.b[1].c'), 2);
  assert.equal(getPath(o, 'a.b.0.c'), 1);
  assert.equal(getPath(o, '["full name"]'), 'x');
  assert.equal(getPath(o, 'n'), 0);
  assert.equal(getPath(o, 'f'), false);
  assert.deepEqual(getPath(o, 'a.b').length, 2);
});

test('getPath: missing gives undefined, never throws', () => {
  const o = { a: 1 };
  for (const p of ['b', 'a.b.c', 'a[0].x', '', 'x.y[9][9]', '__proto__.polluted', 'constructor.name']) {
    assert.equal(getPath(o, p), undefined, p);
  }
  assert.equal(getPath(null, 'a'), undefined);
  assert.equal(getPath(undefined, 'a'), undefined);
  assert.equal(getPath({ a: 1 }, null), undefined);
});

test('randomInt: both ends are reachable, rng can be injected', () => {
  assert.equal(randomInt(1, 6, { rng: () => 0 }), 1);
  assert.equal(randomInt(1, 6, { rng: () => 0.999999 }), 6);
  assert.equal(randomInt(1, 6, { rng: () => 0.5 }), 4);
  assert.equal(randomInt(5, 5, { rng: () => 0.7 }), 5);
  assert.throws(() => randomInt(5, 1), DataError);
  assert.throws(() => randomInt('x', 1), DataError);
});

test('pickRandom: picks by a fake rng, an empty list is an error', () => {
  const items = ['a', 'b', 'c'];
  assert.equal(pickRandom(items, { rng: () => 0 }), 'a');
  assert.equal(pickRandom(items, { rng: () => 0.99 }), 'c');
  assert.throws(() => pickRandom([], { rng: () => 0 }), /is empty/);
  assert.throws(() => pickRandom('abc'), /needs an array/);
});

test('pickRandom: even distribution on the real rng (at least it never steps outside the array)', () => {
  const items = [1, 2, 3, 4];
  const seen = new Set();
  for (let i = 0; i < 400; i++) seen.add(pickRandom(items));
  assert.deepEqual([...seen].sort(), items, 'every element has a chance, and no foreign element appears');
});

// --- going through the profile's proxy -------------------------------------
//
// `tunnel` is where the workflow's `http` op shares the tab's route out to the Internet. Here it is replaced
// by a function that connects straight to the test server: what needs checking is whether httpRequest USES that function,
// and whether TLS/`lookup` are handled correctly - not whether SOCKS5 works
// (that is the forwarder's job, and it has its own tests).

test('HTTP: the tunnel is used instead of a socket it opens itself', async (t) => {
  const { port, base } = await startServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ host: req.headers.host }));
  });
  const calls = [];
  const tunnel = (host, p) => {
    calls.push([host, p]);
    return new Promise((res, rej) => {
      const s = netConnect(port, '127.0.0.1');
      s.once('connect', () => res(s));
      s.once('error', rej);
    });
  };
  // A domain that cannot be resolved on this machine: if httpRequest sneakily opened its own socket it
  // would fail at DNS. Getting through means it really went via `tunnel`.
  const r = await httpRequest({ url: 'http://nonexistent.invalid/x', tunnel });
  assert.equal(r.status, 200);
  assert.deepEqual(calls, [['nonexistent.invalid', 80]]);
  assert.equal(r.body.host, 'nonexistent.invalid', 'the Host header is still the real destination, not the proxy');
  assert.ok(base);
});

test('HTTP: with a tunnel, a URL that is a bare internal IP is STILL blocked', async (t) => {
  // The DNS fence stops working through a proxy (the proxy resolves the name), but the check on
  // bare IPs remains - and it must remain, because a workflow calling `http` on 169.254.169.254
  // through a proxy is asking the PROXY MACHINE for its credentials.
  const tunnel = () => assert.fail('no connection may be opened');
  for (const u of ['http://127.0.0.1:80/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/']) {
    await assert.rejects(() => httpRequest({ url: u, tunnel }), /blocked/, u);
  }
});

test('HTTP: the tunnel does not lose the fence on the redirect hop', async (t) => {
  const { port } = await startServer(t, (req, res) => {
    res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
  });
  const tunnel = () =>
    new Promise((res, rej) => {
      const s = netConnect(port, '127.0.0.1');
      s.once('connect', () => res(s));
      s.once('error', rej);
    });
  await assert.rejects(() => httpRequest({ url: 'http://api.example.test/from', tunnel }), /Redirect.*blocked/s);
});

// ===========================================================================
// Writing records to a file (the workflow writeData op)
// ===========================================================================

const tmpOut = (t) => {
  const d = mkdtempSync(join(tmpdir(), 'outis-write-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

test('writeTable csv: a new file gets a header from the keys, a BOM for Excel, and quoting where needed', (t) => {
  const f = join(tmpOut(t), 'out.csv');
  const r = writeTable(f, [{ name: 'An, Ha', note: 'say "hi"' }, { name: 'Binh', extra: 3 }]);
  assert.deepEqual(r, { path: f, written: 2 });
  const txt = readFileSync(f, 'utf8');
  assert.ok(txt.startsWith('\ufeff'), 'without a BOM Excel shows Vietnamese as mojibake');
  assert.equal(txt.slice(1), 'name,note,extra\r\n"An, Ha","say ""hi""",\r\nBinh,,3\r\n');
  assert.deepEqual(readTable(f), [{ name: 'An, Ha', note: 'say "hi"', extra: '' }, { name: 'Binh', note: '', extra: '3' }]);
});

test('writeTable csv: append keeps the existing header and refuses a column it does not have', (t) => {
  const f = join(tmpOut(t), 'out.csv');
  writeTable(f, { id: 1, status: 'done' });
  writeTable(f, { status: 'skip', id: 2 });
  assert.deepEqual(readTable(f), [{ id: '1', status: 'done' }, { id: '2', status: 'skip' }], 'columns follow the header, not the key order of the new row');
  assert.throws(() => writeTable(f, { id: 3, oops: 'x' }), (e) => e instanceof DataError && /"oops".*not in the header/.test(e.message));
});

test('writeTable csv: a cell that starts like a formula is neutralised, because web data is untrusted', (t) => {
  const f = join(tmpOut(t), 'out.csv');
  writeTable(f, [{ v: '=HYPERLINK("http://evil")' }, { v: '-5' }, { v: '@SUM(A1)' }, { v: '+1' }]);
  const vals = readTable(f).map((r) => r.v);
  assert.deepEqual(vals, ["'=HYPERLINK(\"http://evil\")", '-5', "'@SUM(A1)", '+1'], 'numbers stay numbers; text starting with = or @ would run as a formula in Excel');
});

test('writeTable: overwrite replaces the file instead of appending', (t) => {
  const f = join(tmpOut(t), 'out.jsonl');
  writeTable(f, [{ a: 1 }, { a: 2 }]);
  writeTable(f, { a: 3 });
  assert.deepEqual(readTable(f), [{ a: 1 }, { a: 2 }, { a: 3 }]);
  writeTable(f, [{ a: 9 }], { append: false });
  assert.deepEqual(readTable(f), [{ a: 9 }]);
});

test('writeTable json and txt', (t) => {
  const d = tmpOut(t);
  const j = join(d, 'out.json');
  writeTable(j, { a: 1 });
  writeTable(j, [{ a: 2 }]);
  assert.deepEqual(JSON.parse(readFileSync(j, 'utf8')), [{ a: 1 }, { a: 2 }]);
  writeFileSync(join(d, 'bad.json'), '{"not":"an array"}');
  assert.throws(() => writeTable(join(d, 'bad.json'), { a: 1 }), /must contain an ARRAY/);

  const x = join(d, 'out.txt');
  writeTable(x, ['proxy-1', 'line\nbreak']);
  writeTable(x, { k: 1 });
  assert.equal(readFileSync(x, 'utf8'), 'proxy-1\nline break\n{"k":1}\n', 'one record per line, so a newline inside a value must not split it');
});

test('writeTable xlsx: round-trips through readTable, and append adds rows and new columns', (t) => {
  const f = join(tmpOut(t), 'out.xlsx');
  writeTable(f, [{ name: 'Lan', score: 9.5 }, { name: 'Nam <b>&', score: 7 }]);
  assert.deepEqual(readTable(f), [{ name: 'Lan', score: 9.5 }, { name: 'Nam <b>&', score: 7 }]);
  writeTable(f, { name: 'Hoa', city: 'Hue' });
  assert.deepEqual(readTable(f), [
    { name: 'Lan', score: 9.5, city: '' },
    { name: 'Nam <b>&', score: 7, city: '' },
    { name: 'Hoa', score: '', city: 'Hue' },
  ]);
});

test('writeTable: refuses an unknown extension and a csv row that is not an object', (t) => {
  const d = tmpOut(t);
  assert.throws(() => writeTable(join(d, 'x.doc'), { a: 1 }), (e) => e instanceof DataError && /\.csv/.test(e.message));
  assert.throws(() => writeTable(join(d, 'x.csv'), ['plain']), (e) => e instanceof DataError && /object/.test(e.message));
  assert.throws(() => writeTable(join(d, 'x.csv'), []), (e) => e instanceof DataError && /nothing to write/.test(e.message));
});

// ===========================================================================
// Downloads folder
// ===========================================================================

test('listDownloads: newest first, Chrome\'s .crdownload marked incomplete, a missing folder is empty', (t) => {
  const d = tmpOut(t);
  assert.deepEqual(listDownloads(join(d, 'none')), []);
  writeFileSync(join(d, 'old.pdf'), 'x');
  writeFileSync(join(d, 'new.csv'), 'abc');
  writeFileSync(join(d, 'Unconfirmed 1.crdownload'), 'yy');
  writeFileSync(join(d, '.DS_Store'), '');
  mkdirSync(join(d, 'sub'));
  const now = Date.now() / 1000;
  utimesSync(join(d, 'old.pdf'), now - 100, now - 100);
  utimesSync(join(d, 'new.csv'), now - 10, now - 10);
  utimesSync(join(d, 'Unconfirmed 1.crdownload'), now, now);
  const list = listDownloads(d);
  assert.deepEqual(list.map((f) => [f.name, f.size, f.complete]), [
    ['Unconfirmed 1.crdownload', 2, false],
    ['new.csv', 3, true],
    ['old.pdf', 1, true],
  ]);
  assert.equal(list[1].path, join(d, 'new.csv'));
  assert.match(list[1].modifiedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('HTTP: raw gives the bytes as a Buffer whatever the content-type, for saving a file', async (t) => {
  const { base } = await startServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"a":1}');
  });
  const r = await httpRequest({ url: base, allowLocal: true, raw: true });
  assert.ok(Buffer.isBuffer(r.body));
  assert.equal(r.body.toString(), '{"a":1}');
});

test('listDownloads: a file renamed away between listing and stat (Chrome finishing a .crdownload) is skipped, not an error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-race-'));
  writeFileSync(join(dir, 'a.csv'), 'x');
  writeFileSync(join(dir, 'b.csv.crdownload'), 'y');
  const stat = (p) => {
    if (p.endsWith('.crdownload')) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    return statSync(p);
  };
  // Throwing here turned a finished download into a 500 from the API and a crashed waitDownload step.
  assert.deepEqual(listDownloads(dir, { stat }).map((f) => f.name), ['a.csv']);
  rmSync(dir, { recursive: true, force: true });
});

test('readTable refuses a file over maxBytes before reading it into memory', (t) => {
  // readTable holds the whole file (and an .xlsx twice: zipped and unzipped) in RAM; a 500 MB file would take the server down.
  const dir = mkdtempSync(join(tmpdir(), 'sb-data-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'big.csv'), 'a\n' + 'x\n'.repeat(1000));
  assert.throws(() => readTable(join(dir, 'big.csv'), { maxBytes: 1024 }), (e) => e instanceof DataError && /too large/.test(e.message));
  assert.equal(readTable(join(dir, 'big.csv')).length, 1000, 'the default cap leaves normal files alone');
});

test('unzip caps the total inflated size (zip bomb)', () => {
  assert.throws(() => unzip(xlsx(), { maxBytes: 100 }), (e) => e instanceof DataError && /too large/.test(e.message));
  assert.ok(unzip(xlsx()).size > 0);
});
