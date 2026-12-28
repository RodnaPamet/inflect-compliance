/**
 * Reading a table takes the same memory whatever its length: the stated bound
 * is 160 MB for the whole process, Node's own 45 MB included, with a JavaScript
 * heap that is not allowed past 64 MB. A reader that kept its rows, or a whole
 * worksheet, would not fit either.
 *
 * The young generation is held to 8 MB a side. It is Node's own working area,
 * filled whatever the reader does, and its default size changes with the
 * version: the same file peaks at 104 MB on Node 22 and at 209 MB on Node 24,
 * where a file three times as long peaks at 209 MB too.
 *
 * A workbook's shared text comes on top, up to its own limit of 96 MB, outside
 * the JavaScript heap.
 *
 * Measured in a process of its own (`tests/helpers/tabular-memory-probe.mjs`).
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { TABULAR_LIMITS } from '@/lib/tabular/types';

const PROBE = path.join(__dirname, '../../helpers/tabular-memory-probe.mjs');
const HEAP_MB = 64;
const PROCESS_MB = 160;
/** Each takes about five seconds. The text joined badly (`flatText`) made the workbook take a minute and a half. */
const TIME_LIMIT_MS = 40_000;

const SHARED_TEXT_MB = TABULAR_LIMITS.maxSharedStringBytes / 1024 ** 2;

async function probe(kind: 'csv' | 'xlsx' | 'long-header' | 'long-cell', rows: number, texts = 0): Promise<{ rows: number; issues: number; cells: number; peakRssMb: number }> {
    // Jest's own NODE_OPTIONS would raise the heap this is about.
    const env = { ...process.env, NODE_OPTIONS: '' };
    const { stdout } = await promisify(execFile)(process.execPath, [`--max-old-space-size=${HEAP_MB}`, '--max-semi-space-size=8', PROBE, kind, String(rows), String(texts)], { env, timeout: TIME_LIMIT_MS });
    return JSON.parse(stdout) as Awaited<ReturnType<typeof probe>>;
}

it.each([
    // About 130 MB of text, read twice.
    ['a CSV file of a million rows', 'csv', 1_000_000, 0, PROCESS_MB],
    // The most an Excel file may have; about 90 MB of XML.
    ['a workbook of 200,000 rows', 'xlsx', 200_000, 5_000, PROCESS_MB],
    // Shared text a tenth short of its limit: the most memory a file can take.
    ['a workbook of 200,000 rows and 600,000 different texts', 'xlsx', 200_000, 600_000, PROCESS_MB + SHARED_TEXT_MB],
] as const)('reads %s in flat memory', async (_name, kind, rows, texts, limitMb) => {
    const read = await probe(kind, rows, texts);
    expect(read).toMatchObject({ rows, issues: 0, cells: (rows + 1) * 12 });
    expect(read.peakRssMb).toBeLessThan(limitMb);
}, 120_000);

it.each([['its header', 'long-header'], ['a line', 'long-cell']] as const)('passes over a hundred million characters in one cell of %s without keeping them', async (_where, kind) => {
    // Kept, they are 200 MB in a heap of 64.
    const read = await probe(kind, 100_000_000);
    expect(read).toMatchObject({ rows: 3, issues: kind === 'long-cell' ? 1 : 0 });
    expect(read.peakRssMb).toBeLessThan(PROCESS_MB);
}, 120_000);
