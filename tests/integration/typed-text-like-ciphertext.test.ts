/**
 * Text that starts like ciphertext, against a real Postgres.
 *
 * "v2: rollout plan" used to be stored unencrypted, because the write path took
 * the prefix for ciphertext, and then every read of the row tried to decrypt it
 * and failed. This proves that such text is saved, stored encrypted and read
 * back; that rows stored unencrypted by the old check read again; and that both
 * key rotations encrypt those rows instead of stopping on them.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { createTask, getTask, listTasks, updateTask } from '@/app-layer/usecases/task';
import { runKeyRotation } from '@/app-layer/jobs/key-rotation';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import {
    decryptField,
    decryptWithKey,
    encryptWithKey,
    getCiphertextVersion,
    hashForLookup,
} from '@/lib/security/encryption';
import { CIPHERTEXT_ENVELOPE_SQL_REGEX } from '@/lib/security/ciphertext-envelope';
import { generateDek, wrapDek } from '@/lib/security/tenant-keys';
import { clearTenantDekCache, createTenantWithDek } from '@/lib/security/tenant-key-manager';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn('text that starts like ciphertext', () => {
    const raw: PrismaClient = prismaTestClient();
    const tenantIds: string[] = [];
    const userIds: string[] = [];

    async function workspace() {
        const slug = `typed-${randomUUID()}`;
        const tenant = await createTenantWithDek({ name: 'Typed text', slug });
        const email = `${slug}@example.test`;
        const user = await raw.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Typed' } });
        await raw.tenantMembership.create({
            data: { tenantId: tenant.id, userId: user.id, role: 'OWNER', status: 'ACTIVE' },
        });
        tenantIds.push(tenant.id);
        userIds.push(user.id);
        const ctx = makeRequestContext('OWNER', { tenantId: tenant.id, tenantSlug: slug, userId: user.id });
        return { ctx, tenantId: tenant.id, userId: user.id };
    }

    /** The column as a database dump shows it, past every client extension. */
    async function stored(taskId: string): Promise<string> {
        const rows = await raw.$queryRaw<{ description: string }[]>`
            SELECT "description" FROM "Task" WHERE "id" = ${taskId}`;
        return rows[0].description;
    }

    /** Puts a value in the column as the old write path left it. */
    async function storeRaw(taskId: string, value: string): Promise<void> {
        await raw.$executeRaw`UPDATE "Task" SET "description" = ${value} WHERE "id" = ${taskId}`;
    }

    afterAll(async () => {
        await deleteAuditRowsForTenants(raw, tenantIds);
        await raw.task.deleteMany({ where: { tenantId: { in: tenantIds } } });
        clearTenantDekCache();
        await raw.$disconnect();
    });

    test.each(['v2: rollout plan', 'v1: first draft', `v2:${'QUJD'.repeat(12)}`])(
        'a task described as %j is saved, stored encrypted, listed and edited',
        async (typed) => {
            const { ctx } = await workspace();
            const task = await createTask(ctx, { title: 'Plan', description: typed });

            expect(getCiphertextVersion(await stored(task.id))).toBe('v2');
            expect(await stored(task.id)).not.toContain(typed);
            expect((await getTask(ctx, task.id)).description).toBe(typed);
            expect((await listTasks(ctx)).map((t) => t.id)).toEqual([task.id]);

            await updateTask(ctx, task.id, { description: `${typed}, revised` });
            expect((await getTask(ctx, task.id)).description).toBe(`${typed}, revised`);
        },
    );

    test('a row the old check stored unencrypted reads again, and an edit encrypts it', async () => {
        const { ctx } = await workspace();
        const task = await createTask(ctx, { title: 'Plan', description: 'before' });
        await storeRaw(task.id, 'v2: rollout plan');

        expect((await getTask(ctx, task.id)).description).toBe('v2: rollout plan');
        await updateTask(ctx, task.id, { description: 'v2: rollout plan' });
        expect(getCiphertextVersion(await stored(task.id))).toBe('v2');
    });

    test("a tenant key rotation encrypts such a row and still finishes", async () => {
        const { ctx, tenantId, userId } = await workspace();
        const typed = await createTask(ctx, { title: 'Typed', description: 'before' });
        const sealed = await createTask(ctx, { title: 'Sealed', description: 'an ordinary description' });
        await storeRaw(typed.id, 'v2: rollout plan');

        const oldWrapped = (await raw.tenant.findUniqueOrThrow({ where: { id: tenantId } })).encryptedDek!;
        const newDek = generateDek();
        await raw.tenant.update({
            where: { id: tenantId },
            data: { encryptedDek: wrapDek(newDek), previousEncryptedDek: oldWrapped },
        });
        const result = await runTenantDekRotation({ tenantId, initiatedByUserId: userId });

        expect(result).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
        expect(decryptWithKey(newDek, await stored(typed.id))).toBe('v2: rollout plan');
        expect(decryptWithKey(newDek, await stored(sealed.id))).toBe('an ordinary description');
        expect((await getTask(ctx, typed.id)).description).toBe('v2: rollout plan');
    });

    test('a tenant key rotation still stops on ciphertext that no key opens', async () => {
        const { ctx, tenantId, userId } = await workspace();
        const task = await createTask(ctx, { title: 'Lost', description: 'before' });
        const lost = encryptWithKey(generateDek(), 'sealed under a key nobody holds');
        await storeRaw(task.id, lost);

        const { encryptedDek } = await raw.tenant.findUniqueOrThrow({ where: { id: tenantId } });
        await raw.tenant.update({
            where: { id: tenantId },
            data: { encryptedDek: wrapDek(generateDek()), previousEncryptedDek: encryptedDek },
        });
        const result = await runTenantDekRotation({ tenantId, initiatedByUserId: userId });

        expect(result).toMatchObject({ totalErrors: 1, previousEncryptedDekCleared: false });
        expect(await stored(task.id)).toBe(lost);
    });

    test('a master key rotation encrypts "v1:" text instead of reporting it unreadable', async () => {
        const { ctx, tenantId, userId } = await workspace();
        const task = await createTask(ctx, { title: 'Typed', description: 'before' });
        await storeRaw(task.id, 'v1: first draft');

        const result = await runKeyRotation({ tenantId, initiatedByUserId: userId });

        expect(result.totalErrors).toBe(0);
        expect(decryptField(await stored(task.id))).toBe('v1: first draft');
        expect((await getTask(ctx, task.id)).description).toBe('v1: first draft');
    });

    test('Postgres and the application agree on what is ciphertext', async () => {
        const samples = [
            encryptWithKey(generateDek(), ''),
            encryptWithKey(generateDek(), 'a sentence'),
            'v2: rollout plan',
            'v2:final',
            `v2:${'A'.repeat(37)}`,
            `v1:${'A'.repeat(38)}`,
            `v2:${'A'.repeat(60)}\n`,
        ];
        const rows = await raw.$queryRawUnsafe<{ value: string; plain: boolean }[]>(
            `SELECT value, value !~ '${CIPHERTEXT_ENVELOPE_SQL_REGEX}' AS plain FROM unnest($1::text[]) AS value`,
            samples,
        );
        expect(rows.map((r) => r.plain)).toEqual(samples.map((s) => getCiphertextVersion(s) === null));
    });
});
