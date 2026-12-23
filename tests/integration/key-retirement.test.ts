/**
 * A key is retired only once nothing is sealed under it.
 *
 * Several processes hold a workspace's key in memory: every app container and
 * the worker. A rotation in one of them is seen by the others only later, so
 * a row can be sealed under the previous key after the sweep has passed it.
 * These tests run two copies of the key manager in one process, each with its
 * own cache, and the two rotations across each other, and hold every row to
 * the one rule: some key on the `Tenant` row opens it, and once the previous
 * key is gone the current key alone does.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { elapseDekHold } from '../helpers/dek-rotation';
import { prisma as app } from '@/lib/prisma';
import { runWithAuditContext } from '@/lib/audit-context';
import { modelTable } from '@/lib/db/model-table';
import { FORMERLY_SEALED_COLUMNS } from '@/lib/db/encrypted-columns';
import { TENANT_SEALED_COLUMNS } from '@/lib/security/encrypted-fields';
import {
    _resetKeyCache,
    decryptWithKey,
    encryptField,
    encryptWithKey,
    hashForLookup,
} from '@/lib/security/encryption';
import { logger } from '@/lib/observability/logger';
import { unwrapDek, wrapDek } from '@/lib/security/tenant-keys';
import {
    _resetTenantDekCache,
    createTenantWithDek,
    getTenantDek,
    rotateTenantDek,
} from '@/lib/security/tenant-key-manager';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import { runKeyRotation } from '@/app-layer/jobs/key-rotation';

jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn().mockResolvedValue({ id: 'key-retirement-job' }),
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

// Throwaway key material for a test database; never a real key.
const KEY_A = 'key-retirement-test-key-a-0000000000000000000000'; // pragma: allowlist secret
const KEY_B = 'key-retirement-test-key-b-1111111111111111111111'; // pragma: allowlist secret

interface Process {
    keys: typeof import('@/lib/security/tenant-key-manager');
    job: typeof import('@/app-layer/jobs/tenant-dek-rotation');
    prisma: PrismaClient;
}

describeFn('a key is retired only once nothing is sealed under it', () => {
    const raw: PrismaClient = prismaTestClient();
    const tenantIds: string[] = [];
    let userId: string;
    let other: Process;
    const saved = {
        DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY,
        DATA_ENCRYPTION_KEY_PREVIOUS: process.env.DATA_ENCRYPTION_KEY_PREVIOUS,
        LOOKUP_HASH_KEY: process.env.LOOKUP_HASH_KEY,
    };

    function useMasterKeys(primary: string, previous?: string) {
        process.env.DATA_ENCRYPTION_KEY = primary;
        if (previous) process.env.DATA_ENCRYPTION_KEY_PREVIOUS = previous;
        else delete process.env.DATA_ENCRYPTION_KEY_PREVIOUS;
        _resetKeyCache();
        _resetTenantDekCache();
    }

    async function workspace() {
        const slug = `key-retire-${randomUUID().slice(0, 12)}`;
        const tenant = await createTenantWithDek({ name: slug, slug });
        tenantIds.push(tenant.id);
        return tenant.id;
    }

    /** A write as a request makes it: through the app's client, in the workspace's context. */
    const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
        runWithAuditContext({ tenantId, actorUserId: userId, source: 'api' }, fn);

    const writeRisk = (tenantId: string, threat: string) =>
        asTenant(tenantId, () => app.risk.create({ data: { tenantId, title: 'key-retirement', threat } }));

    const stored = async (model: string, field: string, id: string) =>
        (await raw.$queryRawUnsafe<Array<{ v: string }>>(
            `SELECT "${field}" AS v FROM ${modelTable(model)} WHERE id = $1`, id,
        ))[0].v;

    const wraps = (tenantId: string) =>
        raw.tenant.findUniqueOrThrow({
            where: { id: tenantId },
            select: { encryptedDek: true, previousEncryptedDek: true },
        });

    /** What the workspace's own row can still open the value with, or null. */
    async function opensUnder(tenantId: string, value: string): Promise<'current' | 'previous' | null> {
        const { encryptedDek, previousEncryptedDek } = await wraps(tenantId);
        const opens = (wrapped: string | null) => {
            if (!wrapped) return false;
            try {
                decryptWithKey(unwrapDek(wrapped), value);
                return true;
            } catch {
                return false;
            }
        };
        if (opens(encryptedDek)) return 'current';
        return opens(previousEncryptedDek) ? 'previous' : null;
    }

    const sweep = (tenantId: string) => runTenantDekRotation({ tenantId, initiatedByUserId: userId });

    beforeAll(async () => {
        const email = `key-retirement-${randomUUID().slice(0, 8)}@example.test`;
        // The lookup hashes keep their own key, so a swapped master key does not move them.
        process.env.LOOKUP_HASH_KEY = KEY_A;
        useMasterKeys(KEY_A);
        userId = (await raw.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await jest.isolateModulesAsync(async () => {
            other = {
                keys: await import('@/lib/security/tenant-key-manager'),
                job: await import('@/app-layer/jobs/tenant-dek-rotation'),
                prisma: (await import('@/lib/prisma')).prisma as unknown as PrismaClient,
            };
        });
    });

    beforeEach(() => useMasterKeys(KEY_A));

    afterAll(async () => {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        _resetKeyCache();
        _resetTenantDekCache();
        await raw.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const table of ['Risk', 'AuditWorkpaperNarrative']) {
                await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1)`, tenantIds);
            }
        });
        await deleteAuditRowsForTenants(raw, tenantIds);
        await raw.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        if (userId) await raw.user.deleteMany({ where: { id: userId } });
        await other.prisma.$disconnect();
        await app.$disconnect();
        await raw.$disconnect();
    });

    it('a row sealed by a process that has not seen the rotation can still be opened', async () => {
        const tenantId = await workspace();
        await getTenantDek(tenantId); // this process holds the key

        await other.keys.rotateTenantDek({ tenantId, initiatedByUserId: userId });
        const swept = await other.job.runTenantDekRotation({ tenantId, initiatedByUserId: userId });
        const late = await writeRisk(tenantId, 'written after the sweep');

        expect(await opensUnder(tenantId, await stored('Risk', 'threat', late.id))).toBe('previous');
        expect(swept).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: false });

        // Once every process must have seen the rotation, the next sweep moves
        // the late row and only then retires the key.
        await elapseDekHold(raw, tenantId);
        expect(await other.job.runTenantDekRotation({ tenantId, initiatedByUserId: userId })).toMatchObject({
            totalErrors: 0,
            previousEncryptedDekCleared: true,
        });
        expect((await wraps(tenantId)).previousEncryptedDek).toBeNull();
        expect(await opensUnder(tenantId, await stored('Risk', 'threat', late.id))).toBe('current');
    });

    it('the database refuses to drop the previous key early, whoever asks', async () => {
        const tenantId = await workspace();
        await rotateTenantDek({ tenantId, initiatedByUserId: userId });

        const drop = () => raw.tenant.update({ where: { id: tenantId }, data: { previousEncryptedDek: null } });
        await expect(drop()).rejects.toThrow(/TENANT_PREVIOUS_KEY_HELD/);
        await elapseDekHold(raw, tenantId);
        await expect(drop()).resolves.toMatchObject({ previousEncryptedDek: null });
    });

    it('a value kept for repair in a column no longer sealed is carried over', async () => {
        const tenantId = await workspace();
        const sealed = encryptWithKey(await getTenantDek(tenantId), 'kept for repair');
        const request = await raw.dataSubjectRequest.create({ data: { userId, type: 'EXPORT' } });
        try {
            // SQL, because the client under test would seal or open the value itself.
            await raw.$executeRaw`UPDATE "DataSubjectRequest" SET "fulfilmentNotes" = ${sealed} WHERE id = ${request.id}`;
            await rotateTenantDek({ tenantId, initiatedByUserId: userId });
            await elapseDekHold(raw, tenantId);

            expect(await sweep(tenantId)).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
            const value = await stored('DataSubjectRequest', 'fulfilmentNotes', request.id);
            expect(await opensUnder(tenantId, value)).toBe('current');
        } finally {
            await raw.dataSubjectRequest.delete({ where: { id: request.id } });
        }
    });

    it('both sweeps visit the credential columns, and the workspace one those no longer sealed', async () => {
        const tenantId = await workspace();
        const names = (columns: ReadonlyArray<{ model: string; field: string }>) =>
            columns.map((c) => `${c.model}.${c.field}`);
        const credentials = Object.entries(TENANT_SEALED_COLUMNS).flatMap(([m, fields]) => fields.map((f) => `${m}.${f}`));
        await rotateTenantDek({ tenantId, initiatedByUserId: userId });

        const dek = names((await sweep(tenantId)).perField);
        const kek = names((await runKeyRotation({ tenantId, initiatedByUserId: userId })).perField);

        expect(dek).toEqual(expect.arrayContaining([...credentials, ...names(FORMERLY_SEALED_COLUMNS)]));
        expect(kek).toEqual(expect.arrayContaining(credentials));
    });

    it('a master-key rotation during a workspace rotation carries both keys over', async () => {
        const tenantId = await workspace();
        const before = await writeRisk(tenantId, 'under the first key');
        await rotateTenantDek({ tenantId, initiatedByUserId: userId });
        const after = await writeRisk(tenantId, 'under the second key');

        useMasterKeys(KEY_B, KEY_A);
        expect(await runKeyRotation({ tenantId, initiatedByUserId: userId })).toMatchObject({
            dekRewrapped: true,
            totalErrors: 0,
        });
        useMasterKeys(KEY_B); // the outgoing master key is retired

        const read = (id: string) =>
            asTenant(tenantId, () => app.risk.findUniqueOrThrow({ where: { id }, select: { threat: true } }));
        expect((await read(before.id)).threat).toBe('under the first key');
        expect((await read(after.id)).threat).toBe('under the second key');
    });

    it('the current key cannot be replaced on its own while a rotation is open', async () => {
        const tenantId = await workspace();
        const stale = (await wraps(tenantId)).encryptedDek!;
        await rotateTenantDek({ tenantId, initiatedByUserId: userId });

        await expect(
            raw.tenant.update({ where: { id: tenantId }, data: { encryptedDek: wrapDek(unwrapDek(stale)) } }),
        ).rejects.toThrow(/TENANT_KEY_ROTATION_OPEN/);
    });

    it('a master-key value in a write-once row is carried over', async () => {
        const tenantId = await workspace();
        const id = randomUUID();
        await raw.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRaw`
                INSERT INTO "AuditWorkpaperNarrative" ("id", "tenantId", "workpaperId", "runId", "text", "createdAt")
                VALUES (${id}, ${tenantId}, ${randomUUID()}, ${randomUUID()}, ${encryptField('Concluded: pass')}, NOW())`;
        });

        useMasterKeys(KEY_B, KEY_A);
        expect(await runKeyRotation({ tenantId, initiatedByUserId: userId })).toMatchObject({ totalErrors: 0 });
        useMasterKeys(KEY_B);

        const value = await stored('AuditWorkpaperNarrative', 'text', id);
        expect(decryptWithKey(await getTenantDek(tenantId), value)).toBe('Concluded: pass');
    });

    it('text sealed as typed is stored under the new key, and the row is named in the log', async () => {
        const tenantId = await workspace();
        const typed = await writeRisk(tenantId, 'before');
        const damaged = await writeRisk(tenantId, 'before');
        const cut = `${(await stored('Risk', 'threat', damaged.id)).slice(0, 40)}!`;
        for (const [id, value] of [[typed.id, 'v2: rollout plan'], [damaged.id, cut]]) {
            await raw.$executeRaw`UPDATE "Risk" SET "threat" = ${value} WHERE id = ${id}`;
        }
        await rotateTenantDek({ tenantId, initiatedByUserId: userId });
        const warn = jest.spyOn(logger, 'warn');
        try {
            await sweep(tenantId);
            const named = warn.mock.calls
                .filter(([message]) => message === 'tenant-dek-rotation.sealed_as_text')
                .map(([, fields]) => fields);
            expect(named).toHaveLength(2);
            expect(named).toEqual(expect.arrayContaining([
                expect.objectContaining({ tenantId, model: 'Risk', field: 'threat', id: typed.id, mayBeDamagedCiphertext: false }),
                expect.objectContaining({ tenantId, model: 'Risk', field: 'threat', id: damaged.id, mayBeDamagedCiphertext: true }),
            ]));
            expect(JSON.stringify(named)).not.toContain('rollout plan');
            expect(JSON.stringify(named)).not.toContain(cut);
        } finally {
            warn.mockRestore();
        }
    });

    it('a row neither key opens keeps the previous key, also after the hold', async () => {
        const tenantId = await workspace();
        await raw.risk.create({
            data: { tenantId, title: 'foreign', threat: encryptWithKey(Buffer.alloc(32, 9), 'unknown key') },
        });
        await rotateTenantDek({ tenantId, initiatedByUserId: userId });
        await elapseDekHold(raw, tenantId);

        const result = await sweep(tenantId);

        expect(result.totalErrors).toBeGreaterThan(0);
        expect(result.previousEncryptedDekCleared).toBe(false);
        expect((await wraps(tenantId)).previousEncryptedDek).not.toBeNull();
    });
});
