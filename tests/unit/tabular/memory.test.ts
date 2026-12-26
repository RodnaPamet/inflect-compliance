/**
 * Reading a table takes the same memory whatever its length: the stated bound
 * is 160 MB for the whole process, Node's own 45 MB included, with a JavaScript
 * heap that is not allowed past 64 MB. A reader that kept its rows, or a whole
 * worksheet, would not fit either.
 *
 * Measured in a process of its own (`tests/helpers/tabular-memory-probe.mjs`).
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const PROBE = path.join(__dirname, '../../helpers/tabular-memory-probe.mjs');
const HEAP_MB = 64;
const PROCESS_MB = 160;
/** Each takes about five seconds. The text joined badly (`flatText`) made the workbook take a minute and a half. */
const TIME_LIMIT_MS = 40_000;

async function probe(kind: 'csv' | 'xlsx', rows: number): Promise<{ rows: number; issues: number; cells: number; peakRssMb: number }> {
    // Jest's own NODE_OPTIONS would raise the heap this is about.
    const env = { ...process.env, NODE_OPTIONS: '' };
    const { stdout } = await promisify(execFile)(process.execPath, [`--max-old-space-size=${HEAP_MB}`, PROBE, kind, String(rows)], { env, timeout: TIME_LIMIT_MS });
    return JSON.parse(stdout) as Awaited<ReturnType<typeof probe>>;
}

it.each([
    // About 130 MB of text, read twice.
    ['a CSV file of a million rows', 'csv', 1_000_000],
    // The most an Excel file may have; about 90 MB of XML.
    ['a workbook of 200,000 rows', 'xlsx', 200_000],
] as const)('reads %s in flat memory', async (_name, kind, rows) => {
    const read = await probe(kind, rows);
    expect(read).toMatchObject({ rows, issues: 0, cells: (rows + 1) * 12 });
    expect(read.peakRssMb).toBeLessThan(PROCESS_MB);
}, 120_000);
