/**
 * How much memory reading a table takes, measured in a process of its own.
 *
 *   node --max-old-space-size=64 --max-semi-space-size=8 tests/helpers/tabular-memory-probe.mjs <csv|xlsx> <rows> [shared texts]
 *   node … tests/helpers/tabular-memory-probe.mjs <long-header|long-cell> <characters>
 *
 * Bundles the reader as `scripts/build-worker.mjs` bundles the worker, writes a
 * table of that many rows a piece at a time, reads it, and prints one JSON
 * object: `{ rows, cells, peakRssMb }`. A process of its own because the
 * figure is the whole process's, and Jest's heap would hide it. The second form
 * reads a CSV file of three rows, one cell of which has that many characters.
 */
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, createDeflateRaw } from 'node:zlib';

import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const [kind, count] = [process.argv[2], Number(process.argv[3])];
/** Different texts in the workbook's shared list, each of about 130 bytes past the first few. */
const texts = Number(process.argv[4] ?? 5000);
const COLUMNS = 12;
const PIECE = 64 * 1024;

function* pieces(parts) {
    let text = '';
    for (const part of parts) {
        text += part;
        if (text.length < PIECE) continue;
        yield Buffer.from(text);
        text = '';
    }
    yield Buffer.from(text);
}

/** Looked at while it reads. The process's own `maxRSS` is no measure: it starts at the size of the process that started this one. */
let peak = 0;
const look = () => (peak = Math.max(peak, process.memoryUsage.rss()));

function* csvWithOneLongCell() {
    const long = function* () { for (let left = count; left > 0; left -= PIECE) { look(); yield 'я'.repeat(Math.min(PIECE, left)); } };
    yield 'Код;';
    if (kind === 'long-header') yield* long();
    yield 'Име\nА1;';
    if (kind === 'long-cell') yield* long();
    yield 'Гайка\nА2;Болт\nА3;Винт\n';
}

function* csv() {
    yield `${Array.from({ length: COLUMNS }, (_, i) => `Колона ${i}`).join(';')}\n`;
    for (let i = 0; i < count; i++) yield `АРТ-${i};"Артикул ${i % 9000}; кутия";Склад ${i % 7};01.03.2026;${i % 1000},5;12,40;1 234,56;${i};Клиент ${i % 800};бр.;=не формула;\n`;
}

function* sheet() {
    yield `<worksheet><sheetData><row r="1">${Array.from({ length: COLUMNS }, () => '<c t="s"><v>0</v></c>').join('')}</row>`;
    for (let i = 2; i <= count + 1; i++) {
        yield `<row r="${i}"><c r="A${i}" t="inlineStr"><is><t>ART-${i}</t></is></c><c r="B${i}" t="s"><v>${(i * 7919) % texts}</v></c>`;
        for (const c of 'CDEFGHIJK') yield `<c r="${c}${i}"><v>${(i * 37) % 100_000}.${i % 97}</v></c>`;
        yield `<c r="L${i}" t="b"><v>1</v></c></row>`;
    }
    yield '</sheetData></worksheet>';
}

/** A workbook written to a file, its sheet a piece at a time; the reader's own limits apply to it. */
async function writeWorkbook(file) {
    const rel = (id, type, target) => `<Relationship Id="${id}" Type="x/${type}" Target="${target}"/>`;
    const parts = [
        ['_rels/.rels', [`<Relationships>${rel('a', 'officeDocument', 'xl/workbook.xml')}</Relationships>`]],
        ['xl/workbook.xml', ['<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="a"/></sheets></workbook>']],
        ['xl/_rels/workbook.xml.rels', [`<Relationships>${rel('a', 'worksheet', 'sheet.xml')}${rel('b', 'sharedStrings', 'strings.xml')}</Relationships>`]],
        ['xl/strings.xml', (function* () { yield '<sst>'; for (let i = 0; i < texts; i++) yield `<si><t>Артикул номер ${i} – кутия${i < 5000 ? '' : ', с описание, дълго колкото в истински списък на наличности'}</t></si>`; yield '</sst>'; })()],
        ['xl/sheet.xml', sheet()],
    ];
    const out = await open(file, 'w');
    let at = 0;
    const write = async (bytes) => { await out.write(bytes, 0, bytes.length, at); at += bytes.length; };
    const directory = [];
    for (const [name, text] of parts) {
        const start = at;
        await write(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(22), Buffer.from([name.length, 0, 0, 0]), Buffer.from(name)]));
        const [from, deflate] = [at, createDeflateRaw({ level: 1 })];
        let [crc, size] = [0, 0];
        const written = (async () => { for await (const chunk of deflate) await write(chunk); })();
        for (const piece of pieces(text)) {
            crc = crc32(piece, crc);
            size += piece.length;
            if (!deflate.write(piece)) await once(deflate, 'drain');
        }
        deflate.end();
        await written;
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50, 0);
        entry.writeUInt16LE(8, 10);
        entry.writeUInt32LE(crc, 16);
        entry.writeUInt32LE(at - from, 20);
        entry.writeUInt32LE(size, 24);
        entry.writeUInt16LE(name.length, 28);
        entry.writeUInt32LE(start, 42);
        directory.push(entry, Buffer.from(name));
    }
    const listed = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(parts.length, 10);
    end.writeUInt32LE(listed.length, 12);
    end.writeUInt32LE(at, 16);
    await write(listed);
    await write(end);
    await out.close();
}

const directory = mkdtempSync(path.join(tmpdir(), 'tabular-probe-'));
try {
    const bundle = path.join(directory, 'tabular.mjs');
    await build({ entryPoints: [path.join(ROOT, 'src/lib/tabular/index.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'esm', logLevel: 'error' });
    const { openTabular } = await import(pathToFileURL(bundle).href);

    let source = () => Readable.from(pieces(kind === 'csv' ? csv() : csvWithOneLongCell()));
    if (kind === 'xlsx') {
        const file = path.join(directory, 'table.xlsx');
        await writeWorkbook(file);
        const handle = await open(file);
        source = () => handle.createReadStream({ autoClose: true });
    }
    const table = await openTabular(source);
    const rows = table.rows();
    let cells = 0;
    for await (const row of rows) {
        cells += row.cells.length;
        if (rows.stats.rows % 2_000 === 0) look();
    }
    await table.close();
    console.log(JSON.stringify({ rows: rows.stats.rows, issues: rows.stats.rowsWithIssues, cells, peakRssMb: Math.round(peak / 1024 ** 2) }));
} finally {
    rmSync(directory, { recursive: true, force: true });
}
