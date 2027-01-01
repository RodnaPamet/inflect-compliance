/**
 * A worker that dies at any moment of an import (Infleqt Audit 6H): in the
 * check, inside a batch's transaction, between two, at the seal, while the
 * summaries are made, or when its database lets go of it. Real processes, killed.
 *
 * Whatever happened, every line is there once, with the hash and the summaries
 * of an import nobody disturbed. `DATASET_KILL_ROUNDS=40` kills more.
 */
import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { SALES, clientDataWorld, csvOf, type ClientDataWorld } from '../helpers/client-data-world';
import { buildDatasetWorker, type WorkerProcess } from '../helpers/dataset-worker';
import { draw } from '../helpers/pm-seeded-random';
import { DATASET_BATCH_ROWS } from '@/lib/audit-datasets/limits';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => undefined) }));
jest.setTimeout(600_000);

const prisma: PrismaClient = prismaTestClient();
const ROUNDS = Number(process.env.DATASET_KILL_ROUNDS ?? 2);
const KILLS_A_ROUND = 4;
const BATCHES = 8;
const ROWS = BATCHES * DATASET_BATCH_ROWS + 7;
const FILE = csvOf(SALES, ...Array.from({ length: ROWS }, (_, i) => [`A-${i % 900}`, `${String((i % 28) + 1).padStart(2, '0')}.${String((i % 12) + 1).padStart(2, '0')}.2025`, (i % 5) + 1, `${i % 700},25`]));

let world: ClientDataWorld;
let workers: Awaited<ReturnType<typeof buildDatasetWorker>>;
let connections: string;
let undisturbed: unknown;
let workTime = 0;

const datasetOf = (id: string) => prisma.auditDataset.findUniqueOrThrow({ where: { id } });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, holds: () => Promise<boolean>) {
    for (const from = Date.now(); !(await holds()); await pause(20)) if (Date.now() - from > 60_000) throw new Error(`never: ${what}`);
}

/** Everything an auditor and the later work read of it. */
async function whole(id: string) {
    const { status, rowsStored, rowsTotal, contentHash, quantityTotal, amountTotal, valueTotal, blankCells, warnings, leaseHolder, summaryStatus } = await datasetOf(id);
    const [lines] = await prisma.$queryRaw<unknown[]>`
        SELECT count(*)::int AS "count", count(DISTINCT "lineNo")::int AS "different", md5(string_agg(concat_ws('|', "lineNo", "itemCode", "onDate", "quantity", "amount"), ';' ORDER BY "lineNo")) AS "content"
          FROM "AuditDatasetSalesRow" WHERE "datasetId" = ${id}`;
    const summaries: unknown[] = [];
    for (const table of ['AuditDatasetItem', 'AuditDatasetItemMonth', 'AuditDatasetGroupMonth']) {
        summaries.push(...(await prisma.$queryRawUnsafe<unknown[]>(`
            SELECT count(*)::int AS "count", md5(string_agg(made::text, ';' ORDER BY made::text)) AS "content"
              FROM (SELECT to_jsonb(t) - 'datasetId' - 'tenantId' - 'id' AS made FROM "${table}" t WHERE "datasetId" = $1) x`, id)));
    }
    return { status, rowsStored, rowsTotal, contentHash, totals: [quantityTotal, amountTotal, valueTotal].map(String), blankCells, warnings, leaseHolder, summaryStatus, lines, summaries };
}

const waiting = async () => {
    const [tenantId] = world.tenants as [string];
    return { tenantId, id: await world.start(tenantId, (await world.sent(tenantId, FILE)).itemId) };
};
/** A dead worker's turn lapses after two minutes, which nobody waits for here. */
const lapse = (id: string) => prisma.$executeRaw`UPDATE "AuditDataset" SET "leaseExpiresAt" = now() - interval '1 second' WHERE "id" = ${id} AND "leaseHolder" IS NOT NULL`;
const inUse = async () => (await prisma.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE application_name = ${connections}`).length;

async function kill(worker: WorkerProcess, id: string) {
    worker.signal('SIGKILL');
    await worker.ended;
    // A commit that was on its way arrives, or does not, before the next worker comes.
    await until('its connections are gone', async () => (await inUse()) === 0);
    await lapse(id);
}
/** How it ended, or what it had said when a minute had passed. */
const endOf = (worker: WorkerProcess) => Promise.race([worker.ended, new Promise((resolve) => setTimeout(() => resolve(worker.said), 60_000).unref())]);
const WELL = { code: 0, signal: null };
async function finish(tenantId: string, id: string) {
    expect(await endOf(workers.start(tenantId, id))).toEqual(WELL);
    expect(await whole(id)).toEqual(undisturbed);
}

beforeAll(async () => {
    world = await clientDataWorld(prisma);
    connections = `${world.tenants[0]}-worker`;
    workers = await buildDatasetWorker(connections);
    const { tenantId, id } = await waiting();
    const worker = workers.start(tenantId, id);
    await worker.atWork;
    const from = Date.now();
    await worker.ended;
    workTime = Date.now() - from;
    undisturbed = await whole(id);
    expect(undisturbed).toMatchObject({ status: 'COMPLETE', rowsTotal: ROWS, summaryStatus: 'READY', lines: { count: ROWS, different: ROWS } });
    await world.clearDatasets();
});
afterEach(() => world.clearDatasets());
afterAll(async () => {
    await workers?.remove();
    await world?.remove();
    await prisma.$disconnect();
});

it('is whole after a worker is killed again and again, at any moment', async () => {
    const seed = Number(process.env.DATASET_KILL_SEED ?? Date.now() % 1_000_000);
    const random = draw(seed);
    const hit: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
        const { tenantId, id } = await waiting();
        for (let n = 0; n < KILLS_A_ROUND; n++) {
            const worker = workers.start(tenantId, id);
            await worker.atWork;
            await Promise.race([pause(random.int(0, workTime)), worker.ended]);
            await kill(worker, id);
            const { status, rowsStored, summaryStatus } = await datasetOf(id);
            hit.push(`${status} ${rowsStored} ${summaryStatus ?? '-'}`);
            if (summaryStatus === 'READY') break;
            // What is stored is what it says is stored, also right after the kill.
            expect([seed, await prisma.auditDatasetSalesRow.count({ where: { datasetId: id } })]).toEqual([seed, rowsStored]);
        }
        await finish(tenantId, id);
        await world.clearDatasets();
    }
    if (process.env.DATASET_KILL_ROUNDS) process.stdout.write(`seed ${seed}: ${hit.length} kills\n${hit.join('\n')}\n`);
});

/** Hold what the next step needs, so that the worker stands in the middle of it. */
async function killedWhileItWaitsFor(lock: string, reached: (id: string) => Promise<boolean>) {
    const { tenantId, id } = await waiting();
    const worker = workers.start(tenantId, id);
    await until('the step before', () => reached(id));
    await prisma.$transaction(async (holds) => {
        await holds.$executeRawUnsafe(lock);
        await until('the worker waits for it', async () => (await prisma.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE application_name = ${connections} AND wait_event_type = 'Lock'`).length > 0);
        worker.signal('SIGKILL');
        await worker.ended;
    }, { timeout: 90_000 });
    await until('its connections are gone', async () => (await inUse()) === 0);
    await lapse(id);
    return { tenantId, id, left: await datasetOf(id) };
}

it('stores a batch and its count together, or neither', async () => {
    const { tenantId, id, left } = await killedWhileItWaitsFor('LOCK TABLE "AuditDatasetSalesRow" IN SHARE MODE', async (at) => (await datasetOf(at)).rowsStored > 0);
    expect(left.status).toBe('LOADING');
    expect(await prisma.auditDatasetSalesRow.count({ where: { datasetId: id } })).toBe(left.rowsStored);
    await finish(tenantId, id);
});

it('is sealed whole by the next worker when one dies at the seal', async () => {
    const { tenantId, id, left } = await killedWhileItWaitsFor('LOCK TABLE "AuditEvidenceRequest" IN EXCLUSIVE MODE', async (at) => (await datasetOf(at)).rowsStored >= DATASET_BATCH_ROWS);
    expect(left).toMatchObject({ status: 'LOADING', rowsStored: ROWS, contentHash: null });
    await finish(tenantId, id);
});

it('has all of its summaries or none when a worker dies while it makes them', async () => {
    // The last of the three it writes: what stands before it is written by then.
    const { tenantId, id, left } = await killedWhileItWaitsFor('LOCK TABLE "AuditDatasetItem" IN SHARE MODE', async (at) => (await datasetOf(at)).rowsStored > 0);
    expect(left).toMatchObject({ status: 'COMPLETE', summaryStatus: 'PENDING' });
    const where = { datasetId: id };
    expect([await prisma.auditDatasetItemMonth.count({ where }), await prisma.auditDatasetGroupMonth.count({ where }), await prisma.auditDatasetItem.count({ where })]).toEqual([0, 0, 0]);
    await finish(tenantId, id);
});

it('goes on when the database lets go of a worker that lives', async () => {
    const { tenantId, id } = await waiting();
    const worker = workers.start(tenantId, id);
    const cut = (state: string) => prisma.$queryRawUnsafe<unknown[]>(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1 AND ${state}`, connections);
    for (const at of [1, 3, 5]) {
        await until(`batch ${at}`, async () => (await datasetOf(id)).rowsStored >= at * DATASET_BATCH_ROWS);
        await until('it is in the middle of something', async () => (await cut("state <> 'idle'")).length > 0);
        await cut('true');
        await pause(300);
        // The run could not give its turn back either.
        await lapse(id);
    }
    expect(await endOf(worker)).toEqual(WELL);
    expect(worker.said.join('\n')).toContain('BROKE');
    expect(await whole(id)).toEqual(undisturbed);
});

it('takes nothing from a worker that stood still while another finished its import', async () => {
    const { tenantId, id } = await waiting();
    const still = workers.start(tenantId, id);
    await until('some batches', async () => (await datasetOf(id)).rowsStored >= 3 * DATASET_BATCH_ROWS);
    still.signal('SIGSTOP');
    // Whatever it had on its way is there now, and its locks are its own transaction's.
    await prisma.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${connections} AND state LIKE 'idle in transaction%'`;
    await lapse(id);
    await finish(tenantId, id);
    still.signal('SIGCONT');
    expect(await endOf(still)).toEqual(WELL);
    expect(await whole(id)).toEqual(undisturbed);
});

it('is one import with two workers at it, of which one or the other dies', async () => {
    const { tenantId, id } = await waiting();
    const pair = [workers.start(tenantId, id), workers.start(tenantId, id)];
    await Promise.all(pair.map((worker) => worker.atWork));
    for (const at of [2, 5]) {
        await until(`batch ${at}`, async () => (await datasetOf(id)).rowsStored >= at * DATASET_BATCH_ROWS);
        const one = pair.shift()!;
        one.signal('SIGKILL');
        await one.ended;
        await lapse(id);
        pair.push(workers.start(tenantId, id));
    }
    expect(await Promise.all(pair.map(endOf))).toEqual([WELL, WELL]);
    expect(await whole(id)).toEqual(undisturbed);
});
