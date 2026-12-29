/**
 * The clean-up after somebody lost sight of a project goes through it once more when no
 * transaction that began before the act can still be open (`project-outsiders.ts`). So the
 * time it waits is longer than the longest one the module allows itself, whoever adds one.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { SETTLED_AFTER_MS } from '@/app-layer/usecases/pm/project-outsiders';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const DIR = path.join(process.cwd(), 'src/app-layer/usecases/pm');
/** `timeout: 60_000` in the options of a transaction, or the constant it is written as. */
const LIMIT = /\b(?:timeout:|[A-Z_]*TIMEOUT_MS =)\s*([\d_]+)/g;

const limits = fs.readdirSync(DIR).flatMap((file) =>
    [...fs.readFileSync(path.join(DIR, file), 'utf8').matchAll(LIMIT)].map((m) => ({ file, ms: Number(m[1]!.replaceAll('_', '')) })),
);

it('waits longer than any transaction of the module may live', () => {
    // An import writes a chunk of its rows for up to two minutes, and names people in it.
    expect(limits).toContainEqual({ file: 'import-chain.ts', ms: 120_000 });
    expect(limits.length).toBeGreaterThan(5);
    expect([...limits, { file: 'every other', ms: TENANT_TX_OPTIONS.timeout }].filter(({ ms }) => ms >= SETTLED_AFTER_MS)).toEqual([]);
});
