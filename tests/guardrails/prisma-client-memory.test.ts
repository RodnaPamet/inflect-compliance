/**
 * One `PrismaClient` fits in a small heap.
 *
 * Prisma 7 describes every query argument of the schema in one packed table and,
 * as published, unpacks it when a client is constructed: one object for each
 * edge. This schema has 1.6 million, about 400 MB per client, and every
 * container makes at least one. On 2026-12-27 that no longer fitted: the worker
 * and the A2A service died seconds after each start and the web app was
 * restarted over and over (docs/implementation-notes/2026-12-27-prisma-memory.md).
 *
 * `patches/@prisma+client+*.patch` keeps the table packed. This constructs a
 * client in a process of its own whose heap the unpacked table cannot fit, so it
 * fails when the patch is lost, and when the schema outgrows the patch.
 */
import { spawnSync } from 'node:child_process';

const HEAP_MIB = 192;

const CONSTRUCT = `
    const { PrismaClient } = require('@prisma/client');
    const adapter = { provider: 'postgres', adapterName: 'none', connect() { throw new Error('not here'); } };
    const clients = [new PrismaClient({ adapter }), new PrismaClient({ adapter })];
    process.stdout.write('constructed ' + clients.length);
`;

describe('a PrismaClient does not unpack the whole schema', () => {
    it(`two clients are constructed inside a ${HEAP_MIB} MiB heap`, () => {
        const run = spawnSync(process.execPath, [`--max-old-space-size=${HEAP_MIB}`, '-e', CONSTRUCT], {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: { ...process.env, NODE_OPTIONS: '' },
            timeout: 60_000,
        });
        expect(run.stderr).not.toContain('heap out of memory');
        expect({ status: run.status, stdout: run.stdout }).toEqual({ status: 0, stdout: 'constructed 2' });
    }, 90_000);
});
