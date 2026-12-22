/**
 * Nested writes against a real Postgres: what lands in the column, and what a
 * later read gives back.
 *
 * `tests/unit/db/nested-write-encryption.test.ts` proves the write walk over
 * every relation in the schema. This proves the two things a unit test cannot:
 * that Prisma really accepts each shape written the way the walk expects it, and
 * that the stored value is ciphertext the tenant's own reads turn back into text.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { clearTenantDekCache, createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { getCiphertextVersion } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn('nested writes store ciphertext and read back as text', () => {
    let raw: PrismaClient;
    let tenantId: string;
    let userId: string;
    let taskId: string;

    const inTenant: <T>(fn: Parameters<typeof runInTenantContext<T>>[1]) => Promise<T> = (fn) =>
        runInTenantContext(makeRequestContext('ADMIN', { tenantId, userId }), fn);

    /** The column as a database dump shows it, past every client extension. */
    async function storedBodies(ids: string[]): Promise<string[]> {
        const rows = await raw.$queryRaw<{ id: string; body: string }[]>`
            SELECT "id", "body" FROM "TaskComment" WHERE "id" = ANY(${ids})`;
        return ids.map((id) => rows.find((r) => r.id === id)!.body);
    }

    async function readBodies(ids: string[]): Promise<string[]> {
        const rows = await inTenant((db) =>
            db.taskComment.findMany({ where: { id: { in: ids } }, select: { id: true, body: true } }),
        );
        return ids.map((id) => rows.find((r) => r.id === id)!.body);
    }

    async function expectSealed(ids: string[], text: string): Promise<void> {
        const stored = await storedBodies(ids);
        expect(stored.map((body) => getCiphertextVersion(body))).toEqual(ids.map(() => 'v2'));
        expect(stored.filter((body) => body.includes(text))).toEqual([]);
        expect(await readBodies(ids)).toEqual(ids.map(() => text));
    }

    const newComment = (text: string) => ({ id: randomUUID(), body: text, createdByUserId: userId });

    async function seedComments(count: number): Promise<string[]> {
        const rows = Array.from({ length: count }, () => newComment('before'));
        await inTenant((db) =>
            db.taskComment.createMany({ data: rows.map((r) => ({ ...r, tenantId, taskId })) }),
        );
        return rows.map((r) => r.id);
    }

    beforeAll(async () => {
        raw = prismaTestClient();
        const suffix = randomUUID();
        tenantId = (await createTenantWithDek({ name: 'Nested', slug: `nested-${suffix}` })).id;
        userId = (
            await raw.user.create({ data: { email: `nested-${suffix}@example.com`, name: 'Nested' } })
        ).id;
        taskId = (
            await inTenant((db) =>
                db.task.create({ data: { tenantId, title: 'Parent', createdByUserId: userId } }),
            )
        ).id;
    });

    afterAll(async () => {
        if (tenantId) {
            await raw.task.deleteMany({ where: { tenantId } });
            await raw.riskTreatmentPlan.deleteMany({ where: { tenantId } });
            await raw.risk.deleteMany({ where: { tenantId } });
        }
        clearTenantDekCache();
        await raw.$disconnect();
    });

    test('update with where and data, one and a list', async () => {
        const [a, b, c] = await seedComments(3);
        await inTenant((db) =>
            db.task.update({
                where: { id: taskId },
                data: { comments: { update: { where: { id: a }, data: { body: 'edited' } } } },
            }),
        );
        await inTenant((db) =>
            db.task.update({
                where: { id: taskId },
                data: {
                    comments: {
                        update: [
                            { where: { id: b }, data: { body: 'edited' } },
                            { where: { id: c }, data: { body: { set: 'edited' } } },
                        ],
                    },
                },
            }),
        );
        await expectSealed([a, b, c], 'edited');
    });

    test('updateMany, one and a list', async () => {
        const [a, b, c] = await seedComments(3);
        await inTenant((db) =>
            db.task.update({
                where: { id: taskId },
                data: { comments: { updateMany: { where: { id: a }, data: { body: 'in bulk' } } } },
            }),
        );
        await inTenant((db) =>
            db.task.update({
                where: { id: taskId },
                data: {
                    comments: {
                        updateMany: [{ where: { id: { in: [b, c] } }, data: { body: 'in bulk' } }],
                    },
                },
            }),
        );
        await expectSealed([a, b, c], 'in bulk');
    });

    test('a list of upserts, both the updated and the created half', async () => {
        const [existing] = await seedComments(1);
        const added = newComment('upserted');
        await inTenant((db) =>
            db.task.update({
                where: { id: taskId },
                data: {
                    comments: {
                        upsert: [existing, added.id].map((id) => ({
                            where: { id },
                            create: added,
                            update: { body: 'upserted' },
                        })),
                    },
                },
            }),
        );
        await expectSealed([existing, added.id], 'upserted');
    });

    test('a list of connectOrCreate', async () => {
        const added = [newComment('connected or created'), newComment('connected or created')];
        await inTenant((db) =>
            db.task.update({
                where: { id: taskId },
                data: {
                    comments: {
                        connectOrCreate: added.map((create) => ({
                            where: { id: create.id },
                            create,
                        })),
                    },
                },
            }),
        );
        await expectSealed(added.map((r) => r.id), 'connected or created');
    });

    test('updateManyAndReturn stores ciphertext and answers in text', async () => {
        const ids = await seedComments(2);
        const returned = await inTenant((db) =>
            db.taskComment.updateManyAndReturn({
                where: { id: { in: ids } },
                data: { body: 'returned' },
                select: { body: true },
            }),
        );
        expect(returned).toEqual([{ body: 'returned' }, { body: 'returned' }]);
        await expectSealed(ids, 'returned');
    });

    test('a to-one update seals only what the reached model encrypts', async () => {
        const risk = await inTenant((db) => db.risk.create({ data: { tenantId, title: 'Risk' } }));
        const plan = await inTenant((db) =>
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

        for (const update of [
            { description: 'shown in the register', threat: 'first' },
            { data: { description: 'shown in the register', threat: 'second' } },
        ]) {
            await inTenant((db) =>
                db.riskTreatmentPlan.update({ where: { id: plan.id }, data: { risk: { update } } }),
            );
        }

        const [stored] = await raw.$queryRaw<{ description: string; threat: string }[]>`
            SELECT "description", "threat" FROM "Risk" WHERE "id" = ${risk.id}`;
        expect(stored.description).toBe('shown in the register');
        expect(getCiphertextVersion(stored.threat)).toBe('v2');
        // A read of the risk itself decrypts a risk's own fields and no others.
        const read = await inTenant((db) => db.risk.findFirstOrThrow({ where: { id: risk.id } }));
        expect(read).toMatchObject({ description: 'shown in the register', threat: 'second' });
    });
});
