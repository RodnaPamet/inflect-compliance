/**
 * Both key rotations reach every column the field-encryption layer writes.
 *
 * That layer encrypts the manifest's fields and, on any other model, a text
 * column that shares a manifest field's name (`Policy.description`,
 * `AccessReviewConnectedDecision.notes`, `Cve.summary`, …). Both sweeps walked
 * the manifest alone. A rotation left the rest under the key it then retired,
 * and reported success, so nobody could read them again.
 *
 * Each test runs the real rotation and then reads with the old key gone.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { elapseDekHold } from '../helpers/dek-rotation';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import prisma from '@/lib/prisma';
import { encryptedColumns } from '@/lib/db/encrypted-columns';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { globalRotationColumns, rotateGlobalColumns, runKeyRotation } from '@/app-layer/jobs/key-rotation';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import {
    clearTenantDekCache,
    createTenantWithDek,
    getTenantDek,
    rotateTenantDek,
} from '@/lib/security/tenant-key-manager';
import {
    _resetKeyCache,
    decryptField,
    decryptWithKey,
    encryptField,
    encryptWithKey,
    getCiphertextVersion,
} from '@/lib/security/encryption';

// A rotation hands its sweep to the queue; this suite runs the sweep itself.
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn().mockResolvedValue({ id: 'every-encrypted-column-job' }),
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;

/** Another master key. Throwaway material for a test database. */
const NEXT_MASTER = 'every-encrypted-column-next-master-key-0000'; // pragma: allowlist secret
const KEY_VARS = ['DATA_ENCRYPTION_KEY', 'DATA_ENCRYPTION_KEY_PREVIOUS', 'LOOKUP_HASH_KEY'] as const;

const namesOf = (columns: ReadonlyArray<{ model: string; field: string }>) =>
    columns.map((c) => `${c.model}.${c.field}`);

describeFn('a key rotation reaches every encrypted column', () => {
    const raw: PrismaClient = prismaTestClient();
    const savedKeys = KEY_VARS.map((name) => [name, process.env[name]] as const);
    const tenantIds: string[] = [];
    const cveIds: string[] = [];
    let userId: string;

    async function workspace(): Promise<string> {
        const slug = `every-column-${randomUUID()}`;
        const { id } = await createTenantWithDek({ name: 'Every column', slug });
        tenantIds.push(id);
        return id;
    }

    const contextOf = (tenantId: string) => makeRequestContext('ADMIN', { tenantId, userId });

    /** A policy written the way the product writes it, sealed on the way in. */
    async function policy(tenantId: string, description: string): Promise<string> {
        const row = await runInTenantContext(contextOf(tenantId), (db) =>
            db.policy.create({ data: { tenantId, slug: randomUUID(), title: 'P', description } }),
        );
        return row.id;
    }
    const readPolicy = (tenantId: string, id: string) =>
        runInTenantContext(contextOf(tenantId), (db) => db.policy.findUniqueOrThrow({ where: { id } }));

    /** A recorded access-review decision holding `notes` exactly as given. */
    async function decision(tenantId: string, notes: string): Promise<string> {
        const id = randomUUID();
        await raw.$transaction(async (tx) => {
            // Its parents are not what is under test; every UPDATE below runs with the triggers live.
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRaw`
                INSERT INTO "AccessReviewConnectedDecision"
                    ("id", "tenantId", "accessReviewId", "subjectRef", "snapshotJson",
                     "decision", "decidedAt", "decidedByUserId", "notes", "createdAt", "updatedAt")
                VALUES (${id}, ${tenantId}, ${randomUUID()}, ${id}, '{}'::jsonb,
                        'CONFIRM', NOW(), ${userId}, ${notes}, NOW(), NOW())`;
        });
        return id;
    }

    /** A row of a table every tenant shares, holding `summary` exactly as given. */
    async function sharedRow(summary: string): Promise<string> {
        const id = `CVE-every-column-${randomUUID()}`;
        cveIds.push(id);
        await raw.$executeRaw`
            INSERT INTO "Cve" ("id", "summary", "publishedAt", "lastModifiedAt")
            VALUES (${id}, ${summary}, NOW(), NOW())`;
        return id;
    }

    /** The column as a database dump shows it, past every client extension. */
    async function stored(table: string, field: string, id: string): Promise<string> {
        const rows = await raw.$queryRawUnsafe<{ v: string }[]>(
            `SELECT "${field}" AS v FROM "${table}" WHERE id = $1`,
            id,
        );
        return rows[0].v;
    }

    function useMasterKeys(primary: string, previous?: string): void {
        process.env.DATA_ENCRYPTION_KEY = primary;
        if (previous === undefined) delete process.env.DATA_ENCRYPTION_KEY_PREVIOUS;
        else process.env.DATA_ENCRYPTION_KEY_PREVIOUS = previous;
        _resetKeyCache();
        clearTenantDekCache();
    }

    beforeAll(async () => {
        userId = (await prisma.user.create({ data: { email: `every-column-${randomUUID()}@example.test` } })).id;
    });

    afterEach(() => {
        for (const [name, value] of savedKeys) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        _resetKeyCache();
        clearTenantDekCache();
    });

    afterAll(async () => {
        await raw.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.accessReviewConnectedDecision.deleteMany({ where: { tenantId: { in: tenantIds } } });
        });
        await raw.cve.deleteMany({ where: { id: { in: cveIds } } });
        await raw.policy.deleteMany({ where: { tenantId: { in: tenantIds } } });
        await deleteAuditRowsForTenants(raw, tenantIds);
        await raw.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        if (userId) await raw.user.deleteMany({ where: { id: userId } });
        await raw.$disconnect();
        await prisma.$disconnect();
    });

    test('a workspace rotation: every value reads under the new key, and another workspace is untouched', async () => {
        const tenantId = await workspace();
        const other = await workspace();
        const oldDek = await getTenantDek(tenantId);
        const policyId = await policy(tenantId, 'Who may enter the server room');
        const typedId = await policy(tenantId, 'before');
        await raw.$executeRaw`UPDATE "Policy" SET "description" = 'v2: rollout plan' WHERE "id" = ${typedId}`;
        const decisionId = await decision(tenantId, encryptWithKey(oldDek, 'Still needs it'));
        const ownShared = await sharedRow(encryptWithKey(oldDek, 'A heap overflow'));
        const othersSealed = encryptWithKey(await getTenantDek(other), 'Not ours');
        const othersShared = await sharedRow(othersSealed);

        await rotateTenantDek({ tenantId, initiatedByUserId: userId });
        await elapseDekHold(raw, tenantId);
        const result = await runTenantDekRotation({ tenantId, initiatedByUserId: userId });

        expect(result).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
        expect(namesOf(result.perField)).toEqual(expect.arrayContaining(namesOf(encryptedColumns())));
        clearTenantDekCache();
        const dek = await getTenantDek(tenantId);
        expect(dek.equals(oldDek)).toBe(false);
        expect((await readPolicy(tenantId, policyId)).description).toBe('Who may enter the server room');
        expect((await readPolicy(tenantId, typedId)).description).toBe('v2: rollout plan');
        expect(decryptWithKey(dek, await stored('Policy', 'description', typedId))).toBe('v2: rollout plan');
        expect(decryptWithKey(dek, await stored('AccessReviewConnectedDecision', 'notes', decisionId))).toBe('Still needs it');
        expect(decryptWithKey(dek, await stored('Cve', 'summary', ownShared))).toBe('A heap overflow');
        expect(await stored('Cve', 'summary', othersShared)).toBe(othersSealed);
    });

    test('a workspace rotation keeps the old key while a value opens under neither', async () => {
        const tenantId = await workspace();
        const id = await policy(tenantId, 'before');
        const lost = encryptWithKey(Buffer.alloc(32, 7), 'under a key nobody holds');
        await raw.$executeRaw`UPDATE "Policy" SET "description" = ${lost} WHERE "id" = ${id}`;

        await rotateTenantDek({ tenantId, initiatedByUserId: userId });
        await elapseDekHold(raw, tenantId);
        const result = await runTenantDekRotation({ tenantId, initiatedByUserId: userId });

        expect(result).toMatchObject({ totalErrors: 1, previousEncryptedDekCleared: false });
        expect(await stored('Policy', 'description', id)).toBe(lost);
    });

    test('a master-key rotation: every value reads once the old key is retired', async () => {
        const tenantId = await workspace();
        const oldMaster = process.env.DATA_ENCRYPTION_KEY ?? '';
        // As the runbook's first step does, so the lookup hashes stay put.
        process.env.LOOKUP_HASH_KEY = oldMaster;
        const policyId = await policy(tenantId, 'before');
        const sealed = encryptField('Written before workspaces had keys');
        await raw.$executeRaw`UPDATE "Policy" SET "description" = ${sealed} WHERE "id" = ${policyId}`;
        const typedId = await policy(tenantId, 'before');
        await raw.$executeRaw`UPDATE "Policy" SET "description" = 'v1: first draft' WHERE "id" = ${typedId}`;
        const decisionId = await decision(tenantId, encryptField('Still needs it'));

        useMasterKeys(NEXT_MASTER, oldMaster);
        const result = await runKeyRotation({ tenantId, initiatedByUserId: userId });
        useMasterKeys(NEXT_MASTER);

        expect(result.totalErrors).toBe(0);
        expect([...namesOf(result.perField), ...namesOf(globalRotationColumns())]).toEqual(
            expect.arrayContaining(namesOf(encryptedColumns())),
        );
        expect(() => decryptField(sealed)).toThrow();
        expect(decryptField(await stored('Policy', 'description', policyId))).toBe('Written before workspaces had keys');
        expect(decryptField(await stored('Policy', 'description', typedId))).toBe('v1: first draft');
        expect(decryptField(await stored('AccessReviewConnectedDecision', 'notes', decisionId))).toBe('Still needs it');
    });

    test('the global sweep covers the tables every workspace shares', async () => {
        const before = encryptField('A heap overflow');
        const sealedId = await sharedRow(before);
        const typedId = await sharedRow('v1: first draft');

        await rotateGlobalColumns();

        const after = await stored('Cve', 'summary', sealedId);
        expect(after).not.toBe(before);
        expect(decryptField(after)).toBe('A heap overflow');
        const typed = await stored('Cve', 'summary', typedId);
        expect(getCiphertextVersion(typed)).toBe('v1');
        expect(decryptField(typed)).toBe('v1: first draft');
    });

    test('a recorded decision takes a new seal on its notes, and no other change', async () => {
        const tenantId = await workspace();
        const dek = await getTenantDek(tenantId);
        const id = await decision(tenantId, encryptWithKey(dek, 'Still needs it'));
        const fresh = encryptWithKey(dek, 'Still needs it');

        await expect(
            raw.$executeRaw`UPDATE "AccessReviewConnectedDecision" SET "notes" = 'edited' WHERE "id" = ${id}`,
        ).rejects.toThrow(/ACCESS_REVIEW_DECISION_STAMPED/);
        await expect(
            raw.$executeRaw`
                UPDATE "AccessReviewConnectedDecision" SET "notes" = ${fresh}, "decision" = 'REVOKE' WHERE "id" = ${id}`,
        ).rejects.toThrow(/ACCESS_REVIEW_DECISION_STAMPED/);
        await expect(
            raw.$executeRaw`UPDATE "AccessReviewConnectedDecision" SET "notes" = NULL WHERE "id" = ${id}`,
        ).rejects.toThrow(/ACCESS_REVIEW_DECISION_STAMPED/);
        await expect(
            raw.$executeRaw`UPDATE "AccessReviewConnectedDecision" SET "notes" = ${fresh} WHERE "id" = ${id}`,
        ).resolves.toBe(1);
    });
});
