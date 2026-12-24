/**
 * Text a person wrote is stored sealed and read back as written, whatever it
 * looks like, through the application's own client on a real Postgres.
 *
 * `tests/unit/db/field-encryption-caller-text.test.ts` proves the walks. This
 * proves what only the real client can show: that Prisma hands each layer its
 * own copy of the arguments, so an object a caller reuses (a retry, one row
 * listed twice, both halves of an upsert) is sealed once per write, and that a
 * workspace's key rotation finds nothing it cannot read.
 */
// The rotation hands its sweep to the queue; this suite runs the sweep itself.
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn().mockResolvedValue({ id: 'caller-text-job' }),
}));

import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { elapseDekHold } from '../helpers/dek-rotation';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import prisma from '@/lib/prisma';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { withEncryptionExtension } from '@/lib/db/encryption-middleware';
import { runWithAuditContext } from '@/lib/audit-context';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import {
    clearTenantDekCache,
    createTenantWithDek,
    getTenantDek,
    rotateTenantDek,
} from '@/lib/security/tenant-key-manager';
import { decryptField, decryptWithKey, encryptField, encryptWithKey } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn('text that looks like an envelope is stored and read as text', () => {
    let raw: PrismaClient;
    let tenantId: string;
    let userId: string;
    let taskId: string;
    let dek: Buffer;
    /** Everything a caller could write that starts like an envelope. */
    let lookalikes: string[];

    const inTenant: <T>(fn: Parameters<typeof runInTenantContext<T>>[1]) => Promise<T> = (fn) =>
        runInTenantContext(makeRequestContext('ADMIN', { tenantId, userId }), fn);

    const comment = (body: string) => ({ id: randomUUID(), tenantId, taskId, createdByUserId: userId, body });

    /** The stored column, opened once with the workspace's current key. */
    async function openedOnce(ids: string[]): Promise<string[]> {
        const rows = await raw.$queryRaw<{ id: string; body: string }[]>`
            SELECT "id", "body" FROM "TaskComment" WHERE "id" = ANY(${ids})`;
        const key = await getTenantDek(tenantId);
        return ids.map((id) => decryptWithKey(key, rows.find((r) => r.id === id)!.body));
    }

    async function read(ids: string[]): Promise<string[]> {
        const rows = await inTenant((db) => db.taskComment.findMany({ where: { id: { in: ids } } }));
        return ids.map((id) => rows.find((r) => r.id === id)!.body);
    }

    async function expectStoredAs(ids: string[], texts: string[]): Promise<void> {
        expect(await openedOnce(ids)).toEqual(texts);
        expect(await read(ids)).toEqual(texts);
    }

    beforeAll(async () => {
        raw = prismaTestClient();
        const suffix = randomUUID();
        tenantId = (await createTenantWithDek({ name: 'Caller text', slug: `caller-text-${suffix}` })).id;
        // The name goes through the personal-data layer, composed over this one.
        userId = (
            await prisma.user.create({ data: { email: `caller-text-${suffix}@example.com`, name: 'v1: Ana' } })
        ).id;
        taskId = (
            await inTenant((db) => db.task.create({ data: { tenantId, title: 'Parent', createdByUserId: userId } }))
        ).id;
        dek = await getTenantDek(tenantId);
        lookalikes = [
            'v1: first draft',
            'v2: second draft',
            `v2:${Buffer.alloc(48, 7).toString('base64')}`,
            encryptField('sealed elsewhere'),
            encryptWithKey(dek, 'sealed elsewhere'),
        ];
    });

    afterAll(async () => {
        if (tenantId) {
            await raw.task.deleteMany({ where: { tenantId } });
            await raw.riskTreatmentPlan.deleteMany({ where: { tenantId } });
            await raw.risk.deleteMany({ where: { tenantId } });
            await deleteAuditRowsForTenants(raw, tenantId);
            await raw.tenant.deleteMany({ where: { id: tenantId } });
        }
        if (userId) await raw.user.deleteMany({ where: { id: userId } });
        clearTenantDekCache();
        await raw.$disconnect();
        await prisma.$disconnect();
    });

    test('create, createMany, update, { set } and a nested create', async () => {
        const single = lookalikes.map(comment);
        for (const data of single) await inTenant((db) => db.taskComment.create({ data }));
        await expectStoredAs(single.map((r) => r.id), lookalikes);

        const many = lookalikes.map(comment);
        await inTenant((db) => db.taskComment.createMany({ data: many }));
        await expectStoredAs(many.map((r) => r.id), lookalikes);

        const reversed = [...lookalikes].reverse();
        for (const [i, row] of many.entries()) {
            const body = i % 2 === 0 ? reversed[i] : { set: reversed[i] };
            await inTenant((db) => db.taskComment.update({ where: { id: row.id }, data: { body } }));
        }
        await expectStoredAs(many.map((r) => r.id), reversed);

        const nested = lookalikes.map((body) => ({ id: randomUUID(), createdByUserId: userId, body }));
        await inTenant((db) => db.task.update({ where: { id: taskId }, data: { comments: { create: nested } } }));
        await expectStoredAs(nested.map((r) => r.id), lookalikes);
    });

    test('an object the caller uses again is unchanged, and sealed once each time', async () => {
        for (const text of lookalikes) {
            const row = comment(text);
            const args = { data: row };

            // A transaction that rolls back after the write, run again as it was.
            await expect(
                inTenant(async (db) => {
                    await db.taskComment.create(args);
                    throw new Error('serialization failure');
                }),
            ).rejects.toThrow('serialization failure');
            await inTenant((db) => db.taskComment.create(args));
            expect(args.data).toBe(row);
            expect(row.body).toBe(text);
            await expectStoredAs([row.id], [text]);

            // One object as both halves of an upsert: updated, then created.
            await inTenant((db) => db.taskComment.upsert({ where: { id: row.id }, create: row, update: row }));
            await expectStoredAs([row.id], [text]);
            await inTenant((db) => db.taskComment.delete({ where: { id: row.id } }));
            await inTenant((db) => db.taskComment.upsert({ where: { id: row.id }, create: row, update: row }));
            await expectStoredAs([row.id], [text]);

            // One object listed twice in a single write.
            const { id: _id, ...shared } = row;
            const twice = await inTenant((db) => db.taskComment.createManyAndReturn({ data: [shared, shared] }));
            expect(twice.map((r) => r.body)).toEqual([text, text]);
            await expectStoredAs(twice.map((r) => r.id), [text, text]);
        }
    });

    test('a $transaction list, and a layer asked for a second time', async () => {
        // Outside a workspace context, so under the global key.
        const composedAgain = withEncryptionExtension(prisma);
        for (const text of lookalikes) {
            const rows = [comment(text), comment(text)];
            const update = { body: text };
            await composedAgain.$transaction([
                composedAgain.taskComment.create({ data: rows[0] }),
                prisma.taskComment.create({ data: rows[1] }),
                prisma.taskComment.updateMany({ where: { id: rows[0].id }, data: update }),
                prisma.taskComment.updateMany({ where: { id: rows[1].id }, data: update }),
            ]);
            const stored = await raw.$queryRaw<{ body: string }[]>`
                SELECT "body" FROM "TaskComment" WHERE "id" = ANY(${rows.map((r) => r.id)})`;
            expect(stored.map((r) => decryptField(r.body))).toEqual([text, text]);
            expect(await read(rows.map((r) => r.id))).toEqual([text, text]);
        }
    });

    test('the personal-data layer over this one: both columns read back as written', async () => {
        const row = comment('v2: second draft');
        await inTenant((db) => db.taskComment.create({ data: row }));
        const found = await runWithAuditContext({ tenantId, actorUserId: userId }, () =>
            prisma.taskComment.findUniqueOrThrow({
                where: { id: row.id },
                select: { body: true, createdBy: { select: { name: true } } },
            }),
        );
        expect(found).toEqual({ body: 'v2: second draft', createdBy: { name: 'v1: Ana' } });

        const [{ name }] = await raw.$queryRaw<{ name: string }[]>`
            SELECT "nameEncrypted" AS "name" FROM "User" WHERE "id" = ${userId}`;
        expect(decryptField(name)).toBe('v1: Ana');
    });

    test('a column nobody seals is never opened, however it is reached', async () => {
        const text = encryptWithKey(dek, 'sealed elsewhere');
        const risk = await inTenant((db) =>
            db.risk.create({ data: { tenantId, title: 'Risk', description: text, threat: text } }),
        );
        await inTenant((db) =>
            db.riskTreatmentPlan.create({
                data: {
                    tenantId,
                    riskId: risk.id,
                    strategy: 'MITIGATE',
                    ownerUserId: userId,
                    createdByUserId: userId,
                    targetDate: new Date('2030-01-01T00:00:00Z'),
                },
            }),
        );
        const plan = await inTenant((db) =>
            db.riskTreatmentPlan.findFirstOrThrow({ where: { riskId: risk.id }, include: { risk: true } }),
        );
        expect(plan.risk).toMatchObject({ description: text, threat: text });

        const metadataJson = { description: text, comments: [{ body: text }] };
        await inTenant((db) => db.task.update({ where: { id: taskId }, data: { metadataJson } }));
        const task = await inTenant((db) => db.task.findUniqueOrThrow({ where: { id: taskId } }));
        expect(task.metadataJson).toEqual(metadataJson);
    });

    test("the workspace's key rotation reads every one of them and finishes", async () => {
        const rows = lookalikes.map(comment);
        await inTenant((db) => db.taskComment.createMany({ data: rows }));

        await rotateTenantDek({ tenantId, initiatedByUserId: userId });
        await elapseDekHold(prisma, tenantId);
        const swept = await runTenantDekRotation({ tenantId, initiatedByUserId: userId });

        expect(swept.totalErrors).toBe(0);
        expect(swept.previousEncryptedDekCleared).toBe(true);
        await expectStoredAs(rows.map((r) => r.id), lookalikes);
    });
});
