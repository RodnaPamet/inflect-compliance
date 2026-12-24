/**
 * The command that encrypts values which begin with an envelope prefix and are
 * not envelopes (`scripts/seal-prefixed-text.ts`), against a real Postgres:
 * what it calls text, what it leaves alone, which key it writes under, that a
 * write-once table admits the write, and that a key rotation which an unreadable
 * value held up finishes afterwards.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { elapseDekHold } from '../helpers/dek-rotation';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import prisma from '@/lib/prisma';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import {
    clearTenantDekCache,
    createTenantWithDek,
    getTenantDek,
    rotateTenantDek,
} from '@/lib/security/tenant-key-manager';
import { _resetKeyCache, decryptField, decryptWithKey, encryptField, encryptWithKey } from '@/lib/security/encryption';
import { encryptedColumns } from '@/lib/db/encrypted-columns';
import {
    sealPrefixedText,
    type ColumnResult,
    type SealOptions,
} from '../../scripts/seal-prefixed-text';

// A rotation hands its sweep to the queue; this suite runs the sweep itself.
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn().mockResolvedValue({ id: 'seal-prefixed-text-job' }),
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;

/** The shape of an envelope, and no key opens it. */
const UNREADABLE = `v2:${Buffer.alloc(48, 7).toString('base64')}`;

describeFn('values that begin with an envelope prefix and are not envelopes', () => {
    let raw: PrismaClient;
    let tenantId: string;
    let userId: string;
    let taskId: string;
    let lines: string[];
    const otherTenants: string[] = [];
    const cveId = `CVE-seal-${randomUUID()}`;

    const COMMENTS = { model: 'TaskComment', field: 'body', hasTenant: true };
    const DRY: SealOptions = { confirm: false, includeUnreadable: false, batchSize: 2 };
    const CONFIRM: SealOptions = { ...DRY, confirm: true };

    const run = async (options: SealOptions, columns = [COMMENTS]): Promise<ColumnResult[]> => {
        lines = [];
        return sealPrefixedText({ prisma: raw, log: (line) => lines.push(line) }, options, columns);
    };
    const lineOf = (id: string) => lines.filter((l) => l.includes(id));

    /** A comment stored exactly as given: no extension on the way in. */
    async function store(stored: string, tenant = tenantId, task = taskId): Promise<string> {
        const id = randomUUID();
        await raw.$executeRaw`
            INSERT INTO "TaskComment" ("id", "tenantId", "taskId", "createdByUserId", "body", "createdAt", "updatedAt")
            VALUES (${id}, ${tenant}, ${task}, ${userId}, ${stored}, NOW(), NOW())`;
        return id;
    }
    async function stored(id: string): Promise<string> {
        const [row] = await raw.$queryRaw<{ body: string }[]>`SELECT "body" FROM "TaskComment" WHERE "id" = ${id}`;
        return row.body;
    }
    /** A tenant with a task to hang comments on, made without the DEK helper. */
    async function plainTenant(encryptedDek: string | null): Promise<{ tenant: string; task: string }> {
        const tenant = (await raw.tenant.create({ data: { name: 'Seal other', slug: randomUUID(), encryptedDek } })).id;
        otherTenants.push(tenant);
        const task = await raw.task.create({ data: { tenantId: tenant, title: 'Parent', createdByUserId: userId } });
        return { tenant, task: task.id };
    }

    beforeAll(async () => {
        raw = prismaTestClient();
        const suffix = randomUUID();
        tenantId = (await createTenantWithDek({ name: 'Seal text', slug: `seal-text-${suffix}` })).id;
        userId = (await prisma.user.create({ data: { email: `seal-text-${suffix}@example.com` } })).id;
        taskId = (await raw.task.create({ data: { tenantId, title: 'Parent', createdByUserId: userId } })).id;
    });

    afterEach(async () => {
        await raw.taskComment.deleteMany({ where: { tenantId: { in: [tenantId, ...otherTenants] } } });
    });

    afterAll(async () => {
        if (tenantId) {
            const ids = [tenantId, ...otherTenants];
            await raw.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(`DELETE FROM "AuditWorkpaperNarrative" WHERE "tenantId" = $1`, tenantId);
            });
            await raw.cve.deleteMany({ where: { id: cveId } });
            await raw.policy.deleteMany({ where: { tenantId } });
            await raw.task.deleteMany({ where: { tenantId: { in: ids } } });
            await deleteAuditRowsForTenants(raw, ids);
            await raw.tenant.deleteMany({ where: { id: { in: ids } } });
        }
        if (userId) await raw.user.deleteMany({ where: { id: userId } });
        clearTenantDekCache();
        await raw.$disconnect();
        await prisma.$disconnect();
    });

    test('a dry run names the rows, prints no value, and writes nothing', async () => {
        const dek = await getTenantDek(tenantId);
        const values = {
            text: 'v1: first draft',
            unreadable: UNREADABLE,
            tenantSealed: encryptWithKey(dek, 'kept'),
            masterSealed: encryptField('kept'),
        };
        const ids = Object.fromEntries(
            await Promise.all(Object.entries(values).map(async ([k, v]) => [k, await store(v)] as const)),
        );

        const [result] = await run({ ...DRY, includeUnreadable: true });

        expect(result.errors).toBe(0);
        expect(lineOf(ids.text)).toEqual([expect.stringContaining('text -> would encrypt')]);
        expect(lineOf(ids.unreadable)).toEqual([expect.stringContaining('unreadable -> would encrypt')]);
        expect(lineOf(ids.tenantSealed)).toEqual([]);
        expect(lineOf(ids.masterSealed)).toEqual([]);
        for (const [k, v] of Object.entries(values)) expect(await stored(ids[k])).toBe(v);
        for (const v of Object.values(values)) expect(lines.join('\n')).not.toContain(v.slice(3));
    });

    test('a confirmed run encrypts the text under the tenant key, once, and leaves the rest', async () => {
        const dek = await getTenantDek(tenantId);
        const sealed = encryptWithKey(dek, 'v1: a text that was sealed properly');
        const kept = await store(sealed);
        const text = await Promise.all(['v1: one', 'v2: two', 'v2:', 'v1:c2hvcnQ='].map((t) => store(t)));
        const unreadable = await store(UNREADABLE);

        const [first] = await run(CONFIRM);

        expect(first).toMatchObject({ text: 4, encrypted: 4, errors: 0 });
        const opened = await Promise.all(text.map(async (id) => decryptWithKey(dek, await stored(id))));
        expect(opened).toEqual(['v1: one', 'v2: two', 'v2:', 'v1:c2hvcnQ=']);
        expect(await stored(kept)).toBe(sealed);
        expect(await stored(unreadable)).toBe(UNREADABLE);

        const [second] = await run(CONFIRM);
        expect(second).toMatchObject({ text: 0, encrypted: 0, errors: 0 });
        expect(lineOf(unreadable)).toEqual([expect.stringContaining('unreadable -> unreadable')]);
    });

    test('an unreadable value stops a page until it is encrypted as text, then reads as stored', async () => {
        const id = await store(UNREADABLE);
        const read = () =>
            runInTenantContext(makeRequestContext('ADMIN', { tenantId, userId }), (db) =>
                db.taskComment.findMany({ where: { id } }),
            );
        await expect(read()).rejects.toThrow();

        await run({ ...CONFIRM, includeUnreadable: true });

        expect((await read()).map((r) => r.body)).toEqual([UNREADABLE]);
    });

    test('columns encrypted by name, rows with no tenant and write-once tables', async () => {
        const policy = await raw.policy.create({ data: { tenantId, slug: randomUUID(), title: 'P' } });
        await raw.$executeRaw`UPDATE "Policy" SET "description" = 'v1: scope' WHERE "id" = ${policy.id}`;
        await raw.$executeRaw`
            INSERT INTO "Cve" ("id", "summary", "publishedAt", "lastModifiedAt")
            VALUES (${cveId}, 'v2: overflow', NOW(), NOW())`;
        const narrative = randomUUID();
        await raw.$transaction(async (tx) => {
            // Its parents are not what is under test; the UPDATE below runs with every trigger live.
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRaw`
                INSERT INTO "AuditWorkpaperNarrative" ("id", "tenantId", "workpaperId", "runId", "text", "createdAt")
                VALUES (${narrative}, ${tenantId}, ${randomUUID()}, ${randomUUID()}, 'v1: summary', NOW())`;
        });
        const wanted = new Set(['Policy.description', 'Cve.summary', 'AuditWorkpaperNarrative.text']);
        const columns = encryptedColumns().filter((c) => wanted.has(`${c.model}.${c.field}`));
        expect(columns).toHaveLength(wanted.size);

        const results = await run(CONFIRM, columns);

        expect(results.map((r) => r.errors)).toEqual([0, 0, 0]);
        const dek = await getTenantDek(tenantId);
        const valueOf = async (table: string, field: string, id: string) =>
            (await raw.$queryRawUnsafe<{ v: string }[]>(`SELECT "${field}" AS v FROM "${table}" WHERE id = $1`, id))[0].v;
        expect(decryptWithKey(dek, await valueOf('Policy', 'description', policy.id))).toBe('v1: scope');
        expect(decryptWithKey(dek, await valueOf('AuditWorkpaperNarrative', 'text', narrative))).toBe('v1: summary');
        expect(decryptField(await valueOf('Cve', 'summary', cveId))).toBe('v2: overflow');
    });

    test('a key rotation that an unreadable value held up finishes after the repair', async () => {
        const id = await store(UNREADABLE);
        await rotateTenantDek({ tenantId, initiatedByUserId: userId });
        await elapseDekHold(raw, tenantId);
        const sweep = () => runTenantDekRotation({ tenantId, initiatedByUserId: userId });
        expect(await sweep()).toMatchObject({ totalErrors: 1, previousEncryptedDekCleared: false });

        await run({ ...CONFIRM, includeUnreadable: true });

        expect(await sweep()).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
        clearTenantDekCache();
        expect(decryptWithKey(await getTenantDek(tenantId), await stored(id))).toBe(UNREADABLE);
    });

    test('a tenant whose key is missing or does not open is reported and left alone', async () => {
        const noKey = await plainTenant(null);
        const badKey = await plainTenant(UNREADABLE.replace('v2:', 'v1:'));
        const inNoKey = await store('v1: a', noKey.tenant, noKey.task);
        const inBadKey = await store('v1: b', badKey.tenant, badKey.task);
        const healthy = await store('v1: c');

        const [result] = await run(CONFIRM);

        expect(lineOf(inNoKey)).toEqual([expect.stringContaining('noKey')]);
        expect(lineOf(inBadKey)).toEqual([expect.stringContaining('failed: the key of this tenant does not open')]);
        expect(result).toMatchObject({ errors: 1, encrypted: 1 });
        expect(await stored(inNoKey)).toBe('v1: a');
        expect(await stored(inBadKey)).toBe('v1: b');
        expect(await stored(healthy)).not.toBe('v1: c');
    });

    test('it refuses to run under a master key that is not this database’s', async () => {
        const id = await store('v1: text');
        const own = process.env.DATA_ENCRYPTION_KEY;
        process.env.DATA_ENCRYPTION_KEY = 'another-deployment-key-of-enough-length';
        _resetKeyCache();
        try {
            await expect(run({ ...CONFIRM, includeUnreadable: true })).rejects.toThrow(/does not open the tenant keys/);
        } finally {
            if (own === undefined) delete process.env.DATA_ENCRYPTION_KEY;
            else process.env.DATA_ENCRYPTION_KEY = own;
            _resetKeyCache();
        }
        expect(await stored(id)).toBe('v1: text');
    });

    test('every column it covers can be read', async () => {
        const columns = encryptedColumns();
        expect(columns.length).toBeGreaterThan(0);
        expect(await run({ ...DRY, batchSize: 500 }, columns)).toHaveLength(columns.length);
    });
});
