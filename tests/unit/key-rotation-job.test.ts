/**
 * Unit Test: Epic B.3 key-rotation job.
 *
 * Mocks Prisma + audit-writer + runJob so the test exercises the
 * job's control flow without hitting the DB:
 *
 *   - DEK re-wrap: unwrap + re-wrap + update both of the tenant's wrapped
 *     keys, on the condition that neither moved since it was read; clear
 *     the tenant key-manager caches; handle missing/invalid state cleanly.
 *   - v1 re-encrypt: iterate batches per (model, field), decrypt
 *     via dual-KEK, encrypt under primary, update row.
 *   - Idempotency gate: SELECT uses `LIKE 'v1:%'` so a second run
 *     finds nothing to do.
 *   - Per-row error isolation: one failed decrypt/update doesn't
 *     abort the batch.
 *   - Audit-log entries at start + complete.
 *   - Invalid identifier (typo'd model) fails loud.
 */

jest.mock('@/lib/observability/job-runner', () => ({
    runJob: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
}));

jest.mock('@/lib/observability/logger', () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    },
}));

// Audit writer — capture calls for assertion; never hit DB.
// Typed signature so mock.calls[0][0] infers correctly.
const appendAuditEntryMock = jest.fn(
    async (_entry: {
        tenantId: string;
        userId: string;
        actorType: string;
        entity: string;
        entityId: string;
        action: string;
        details: string | null;
        metadataJson?: Record<string, unknown>;
        requestId?: string | null;
    }) => undefined,
);
jest.mock('@/lib/audit/audit-writer', () => ({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    appendAuditEntry: (entry: any) => appendAuditEntryMock(entry),
}));

// Tenant-key-manager cache — verify it's invalidated on re-wrap.
const clearTenantDekCacheMock = jest.fn();
const clearTenantPreviousDekCacheMock = jest.fn();
const getTenantDekMock = jest.fn();
jest.mock('@/lib/security/tenant-key-manager', () => ({
    clearTenantDekCache: (id?: string) => clearTenantDekCacheMock(id),
    clearTenantPreviousDekCache: (id?: string) => clearTenantPreviousDekCacheMock(id),
    getTenantDek: (id: string) => getTenantDekMock(id),
    getTenantPreviousDek: async () => null,
}));

// Prisma mock — scripted per-call responses.
const tenantFindUnique = jest.fn();
const tenantUpdateMany = jest.fn();
const queryRawUnsafe = jest.fn();
const executeRawUnsafe = jest.fn();
const apiKeyFindUnique = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenant: {
            findUnique: (...args: unknown[]) => tenantFindUnique(...args),
            updateMany: (...args: unknown[]) => tenantUpdateMany(...args),
        },
        // The job re-reads the key it was requested with (#4386).
        tenantApiKey: {
            findUnique: (...args: unknown[]) => apiKeyFindUnique(...args),
            update: jest.fn(),
        },
        $queryRawUnsafe: (...args: unknown[]) => queryRawUnsafe(...args),
        $executeRawUnsafe: (...args: unknown[]) => executeRawUnsafe(...args),
    },
    prisma: {
        tenant: {
            findUnique: (...args: unknown[]) => tenantFindUnique(...args),
            updateMany: (...args: unknown[]) => tenantUpdateMany(...args),
        },
        tenantApiKey: {
            findUnique: (...args: unknown[]) => apiKeyFindUnique(...args),
            update: jest.fn(),
        },
        $queryRawUnsafe: (...args: unknown[]) => queryRawUnsafe(...args),
        $executeRawUnsafe: (...args: unknown[]) => executeRawUnsafe(...args),
    },
}));

import {
    runKeyRotation,
    _resetKeyRotationForTests,
    rotateGlobalColumns,
} from '@/app-layer/jobs/key-rotation';
import { keyRotationOutcome } from '@/app-layer/jobs/executor-registry';
import { logger } from '@/lib/observability/logger';
import {
    decryptField,
    decryptWithKey,
    encryptField,
    isEncryptedValue,
} from '@/lib/security/encryption';
import {
    generateDek,
    wrapDek,
    unwrapDek,
} from '@/lib/security/tenant-keys';

beforeEach(() => {
    jest.clearAllMocks();
    _resetKeyRotationForTests();

    // Default: model probe succeeds for any model on the first call.
    // Individual tests override.
    queryRawUnsafe.mockImplementation(async (sql: string) => {
        if (sql.includes('LIMIT 0')) return [];
        return [];
    });
    executeRawUnsafe.mockResolvedValue(1);
    tenantUpdateMany.mockResolvedValue({ count: 1 });
    getTenantDekMock.mockResolvedValue(generateDek());
});

describe('runKeyRotation — DEK re-wrap', () => {
    test('unwraps + re-wraps + writes; clears cache; audit entries present', async () => {
        // A workspace from before the `dk1:` form was written: its wrap is `v1:`.
        const originalDek = generateDek();
        const originalWrapped = encryptField(originalDek.toString('base64'));
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: originalWrapped, previousEncryptedDek: null });

        // No v1 ciphertexts anywhere.
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) return [];
            if (sql.includes("LIKE 'v1:%'")) return [];
            return [];
        });

        const result = await runKeyRotation({
            tenantId: 'tenant-A',
            initiatedByUserId: 'user-admin',
        });

        expect(result.dekRewrapped).toBe(true);
        expect(result.dekRewrapError).toBeUndefined();
        expect(result.totalErrors).toBe(0);
        // Exactly one write of the key columns, on the values it read.
        expect(tenantUpdateMany).toHaveBeenCalledTimes(1);
        const updateArgs = tenantUpdateMany.mock.calls[0][0];
        expect(updateArgs.where).toEqual({
            id: 'tenant-A',
            encryptedDek: originalWrapped,
            previousEncryptedDek: null,
        });
        expect(Object.keys(updateArgs.data)).toEqual(['encryptedDek']);
        const newWrapped = updateArgs.data.encryptedDek;
        // The rotation moves it to the form sealed under a key of its own.
        expect(newWrapped).toMatch(/^dk1:/);
        // Re-wrap produces DIFFERENT ciphertext (new IV) but the same
        // underlying DEK bytes.
        expect(newWrapped).not.toBe(originalWrapped);
        expect(unwrapDek(newWrapped).equals(originalDek)).toBe(true);

        // Both tenant-key caches were invalidated.
        expect(clearTenantDekCacheMock).toHaveBeenCalledWith('tenant-A');
        expect(clearTenantPreviousDekCacheMock).toHaveBeenCalledWith('tenant-A');

        // Audit entries at start + complete.
        expect(appendAuditEntryMock).toHaveBeenCalledTimes(2);
        const actions = appendAuditEntryMock.mock.calls.map(
            (c) => (c[0] as { action: string }).action,
        );
        expect(actions).toEqual([
            'KEY_ROTATION_STARTED',
            'KEY_ROTATION_COMPLETED',
        ]);
    });

    test('while a workspace rotation is open, both wrapped keys move together', async () => {
        const currentDek = generateDek();
        const previousDek = generateDek();
        const row = { encryptedDek: wrapDek(currentDek), previousEncryptedDek: wrapDek(previousDek) };
        tenantFindUnique.mockResolvedValueOnce(row);

        const result = await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'user-admin' });

        expect(result.dekRewrapped).toBe(true);
        expect(tenantUpdateMany).toHaveBeenCalledTimes(1);
        const { where, data } = tenantUpdateMany.mock.calls[0][0];
        expect(where).toEqual({ id: 'tenant-A', ...row });
        expect(unwrapDek(data.encryptedDek).equals(currentDek)).toBe(true);
        expect(unwrapDek(data.previousEncryptedDek).equals(previousDek)).toBe(true);
        expect(data.previousEncryptedDek).not.toBe(row.previousEncryptedDek);
    });

    test('key columns that moved since the read are read again, never overwritten', async () => {
        const before = { encryptedDek: wrapDek(generateDek()), previousEncryptedDek: null };
        const rotatedDek = generateDek();
        const after = { encryptedDek: wrapDek(rotatedDek), previousEncryptedDek: before.encryptedDek };
        tenantFindUnique.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
        tenantUpdateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });

        const result = await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'user-admin' });

        expect(result.dekRewrapped).toBe(true);
        expect(tenantUpdateMany).toHaveBeenCalledTimes(2);
        const second = tenantUpdateMany.mock.calls[1][0];
        expect(second.where).toEqual({ id: 'tenant-A', ...after });
        expect(unwrapDek(second.data.encryptedDek).equals(rotatedDek)).toBe(true);
    });

    test('key columns that move on every attempt are reported, not forced', async () => {
        tenantFindUnique.mockResolvedValue({ encryptedDek: wrapDek(generateDek()), previousEncryptedDek: null });
        tenantUpdateMany.mockResolvedValue({ count: 0 });

        const result = await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'user-admin' });

        expect(result.dekRewrapped).toBe(false);
        expect(result.dekRewrapError).toMatch(/changed during every attempt/);
        expect(result.totalErrors).toBe(1);
    });

    test('NULL encryptedDek → no-op re-wrap (lazy init handles it elsewhere)', async () => {
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: null, previousEncryptedDek: null });
        const r = await runKeyRotation({
            tenantId: 'tenant-B',
            initiatedByUserId: 'admin',
        });
        expect(r.dekRewrapped).toBe(true);
        expect(tenantUpdateMany).not.toHaveBeenCalled();
    });

    test('missing tenant → error counted, no crash', async () => {
        tenantFindUnique.mockResolvedValueOnce(null);
        const r = await runKeyRotation({
            tenantId: 'nope',
            initiatedByUserId: 'admin',
        });
        expect(r.dekRewrapped).toBe(false);
        expect(r.dekRewrapError).toBe('tenant not found');
        expect(r.totalErrors).toBeGreaterThanOrEqual(1);
    });

    test('encryptedDek not in v1/v2 envelope → flagged as error', async () => {
        tenantFindUnique.mockResolvedValueOnce({
            encryptedDek: 'garbage-not-encrypted',
            previousEncryptedDek: null,
        });
        const r = await runKeyRotation({
            tenantId: 'tenant-bad',
            initiatedByUserId: 'admin',
        });
        expect(r.dekRewrapped).toBe(false);
        expect(r.dekRewrapError).toMatch(/not a valid wrapped DEK/);
    });
});

describe('runKeyRotation — v1 ciphertext re-encrypt', () => {
    test('re-encrypts each v1 row: decrypt via primary KEK, encrypt under primary KEK', async () => {
        const dek = generateDek();
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: wrapDek(dek), previousEncryptedDek: null });

        // Only Risk has tenantId column (probe succeeds for Risk, fails
        // for the first ownership-chained model we hit).
        queryRawUnsafe.mockImplementation(async (sql: string, ...args) => {
            if (sql.includes('LIMIT 0')) {
                // Probe — return empty (column exists).
                return [];
            }
            // SELECT of v1 ciphertexts for this tenant + field.
            // First batch: 2 rows of v1 data. Subsequent batches empty.
            // First page: the keyset cursor is null.
            if (sql.includes("LIKE 'v1:%'") && args[2] === null) {
                const v1a = encryptField('legacy-one');
                const v1b = encryptField('legacy-two');
                const rows = [
                    { id: 'row-1', value: v1a },
                    { id: 'row-2', value: v1b },
                ];
                // Return the rows once, then empty.
                queryRawUnsafe.mockImplementation(async () => []);
                return rows;
            }
            return [];
        });

        const result = await runKeyRotation({
            tenantId: 'tenant-A',
            initiatedByUserId: 'admin',
        });

        expect(result.totalScanned).toBe(2);
        expect(result.totalRewritten).toBe(2);
        expect(result.totalErrors).toBe(0);
        // Two UPDATEs — both with fresh ciphertexts.
        const updateCalls = executeRawUnsafe.mock.calls.filter(
            (c) => typeof c[0] === 'string' && c[0].includes('UPDATE'),
        );
        expect(updateCalls).toHaveLength(2);
        for (const c of updateCalls) {
            const fresh = c[1] as string;
            expect(isEncryptedValue(fresh)).toBe(true);
        }
    });

    test('typed "v1:" text is encrypted in a field people type in, and an error in a sealed column', async () => {
        const dek = generateDek();
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: wrapDek(dek), previousEncryptedDek: null });
        queryRawUnsafe.mockImplementation(async (sql: string, ...args) => {
            if (sql.includes('LIMIT 0') || !sql.includes("LIKE 'v1:%'") || args[2] !== null) return [];
            if (sql.includes('"Risk"') && sql.includes('"threat"')) return [{ id: 'typed', value: 'v1: first draft' }];
            if (sql.includes('"IntegrationConnection"') && sql.includes('"secretEncrypted"')) {
                return [{ id: 'sealed', value: 'v1: first draft' }];
            }
            return [];
        });

        const result = await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'admin' });

        expect(result).toMatchObject({ totalScanned: 2, totalRewritten: 1, totalErrors: 1 });
        const updates = executeRawUnsafe.mock.calls.filter((c) => String(c[0]).includes('UPDATE'));
        expect(updates).toHaveLength(1);
        expect(updates[0]).toContain('typed');
        expect(decryptField(updates[0][1] as string)).toBe('v1: first draft');
        expect(logger.warn).toHaveBeenCalledWith('key-rotation.sealed_as_text', {
            component: 'key-rotation', tenantId: 'tenant-A', model: 'Risk', field: 'threat', id: 'typed',
            mayBeDamagedCiphertext: false,
        });
    });

    test('idempotent — no v1 rows found means no writes', async () => {
        tenantFindUnique.mockResolvedValueOnce({
            encryptedDek: wrapDek(generateDek()),
            previousEncryptedDek: null,
        });

        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) return [];
            return []; // no v1 rows
        });

        const result = await runKeyRotation({
            tenantId: 'tenant-clean',
            initiatedByUserId: 'admin',
        });

        expect(result.totalScanned).toBe(0);
        expect(result.totalRewritten).toBe(0);
        const updateCalls = executeRawUnsafe.mock.calls.filter(
            (c) => typeof c[0] === 'string' && c[0].includes('UPDATE'),
        );
        expect(updateCalls).toHaveLength(0);
    });

    test('per-row UPDATE failure isolated — batch continues', async () => {
        tenantFindUnique.mockResolvedValueOnce({
            encryptedDek: wrapDek(generateDek()),
            previousEncryptedDek: null,
        });

        let v1Served = false;
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) return [];
            if (!v1Served && sql.includes("LIKE 'v1:%'")) {
                v1Served = true;
                return [
                    { id: 'ok-1', value: encryptField('a') },
                    { id: 'fail-2', value: encryptField('b') },
                    { id: 'ok-3', value: encryptField('c') },
                ];
            }
            return [];
        });

        executeRawUnsafe.mockImplementation(async (_sql: string, _val: unknown, id: unknown) => {
            if (id === 'fail-2') throw new Error('db transient');
            return 1;
        });

        const result = await runKeyRotation({
            tenantId: 'tenant-mix',
            initiatedByUserId: 'admin',
        });

        // 3 scanned; 2 rewritten; 1 error; no crash.
        expect(result.totalScanned).toBe(3);
        expect(result.totalRewritten).toBe(2);
        expect(result.totalErrors).toBe(1);
    });

    test('skips manifest models without a tenantId column (ownership-chained)', async () => {
        tenantFindUnique.mockResolvedValueOnce({
            encryptedDek: wrapDek(generateDek()),
            previousEncryptedDek: null,
        });

        // Probe for EvidenceReview (no tenantId) throws; probe for
        // Risk succeeds. We can't easily filter here — instead, make
        // the probe for models containing "Review" or "Evidence" fail.
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) {
                if (sql.includes('"EvidenceReview"')) {
                    throw new Error('column "tenantId" does not exist');
                }
                return [];
            }
            return [];
        });

        const result = await runKeyRotation({
            tenantId: 'tenant-probe',
            initiatedByUserId: 'admin',
        });

        // EvidenceReview never appears in per-field results.
        const models = new Set(result.perField.map((f) => f.model));
        expect(models.has('EvidenceReview')).toBe(false);
        // Risk (has tenantId) was probed + processed (0 rows, but
        // present in the per-field breakdown).
        expect(models.has('Risk')).toBe(true);
    });

    test("a row that refuses the rewrite is sealed under the workspace's own key instead", async () => {
        const dek = generateDek();
        getTenantDekMock.mockResolvedValue(dek);
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: wrapDek(dek), previousEncryptedDek: null });
        let served = false;
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (served || !sql.includes("LIKE 'v1:%'")) return [];
            served = true;
            return [{ id: 'write-once', value: encryptField('kept') }];
        });
        executeRawUnsafe.mockImplementation(async (_sql: string, value: unknown) => {
            if (!String(value).startsWith('v2:')) throw new Error('write-once: refused');
            return 1;
        });

        const result = await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'admin' });

        expect({ rewritten: result.totalRewritten, errors: result.totalErrors }).toEqual({ rewritten: 1, errors: 0 });
        expect(decryptWithKey(dek, executeRawUnsafe.mock.calls.at(-1)![1] as string)).toBe('kept');
    });
});

describe('runKeyRotation — audit + observability', () => {
    test('records STARTED before processing, COMPLETED after', async () => {
        tenantFindUnique.mockResolvedValueOnce({
            encryptedDek: wrapDek(generateDek()),
            previousEncryptedDek: null,
        });

        await runKeyRotation({
            tenantId: 'tenant-audit',
            initiatedByUserId: 'admin-5',
        });

        // First call is STARTED, second is COMPLETED — order matters.
        expect(appendAuditEntryMock).toHaveBeenCalledTimes(2);
        const first = appendAuditEntryMock.mock.calls[0][0];
        const second = appendAuditEntryMock.mock.calls[1][0];
        expect(first.action).toBe('KEY_ROTATION_STARTED');
        expect(first.tenantId).toBe('tenant-audit');
        expect(first.userId).toBe('admin-5');

        expect(second.action).toBe('KEY_ROTATION_COMPLETED');
        expect(second.metadataJson).toHaveProperty('dekRewrapped', true);
        expect(second.metadataJson).toHaveProperty('totalScanned');
    });
});

/**
 * The grant that authorised the rotation must still hold when it runs (#4386).
 *
 * `POST /admin/key-rotation` admits an `admin:write` key, and the rotation sits
 * in a queue. A key revoked or expired in between no longer authorises the
 * request that queued it.
 *
 * LIVENESS ONLY. Unlike the other key-started jobs, this one acts with no
 * authority to narrow — it is a system act that does one fixed thing and reads
 * no permission — so there is no conjunction to apply, and the initiator's
 * membership is deliberately not a term: a rotation stopping because the admin
 * who asked has since left would leave keys unrotated.
 */
describe('runKeyRotation — the key that requested it is re-checked', () => {
    const liveKey = (over: Record<string, unknown> = {}) => ({
        id: 'key-1',
        tenantId: 'tenant-A',
        createdById: 'user-admin',
        scopes: ['admin:write'],
        revokedAt: null,
        expiresAt: null,
        agentId: null,
        maxAutonomyLevel: null,
        tenant: { slug: 'acme', deletedAt: null },
        ...over,
    });

    const KEY_OPTS = { tenantId: 'tenant-A', initiatedByUserId: 'user-admin', apiKeyId: 'key-1' };

    beforeEach(() => {
        tenantFindUnique.mockResolvedValue({ encryptedDek: wrapDek(generateDek()), previousEncryptedDek: null });
        queryRawUnsafe.mockImplementation(async () => []);
    });

    test('a session request never reads a key at all', async () => {
        await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'user-admin' });

        expect(apiKeyFindUnique).not.toHaveBeenCalled();
    });

    test('a live key rotates as before', async () => {
        apiKeyFindUnique.mockResolvedValue(liveKey());

        const result = await runKeyRotation(KEY_OPTS);

        expect(result.dekRewrapped).toBe(true);
    });

    test('a REVOKED key stops it, and names the reason', async () => {
        apiKeyFindUnique.mockResolvedValue(liveKey({ revokedAt: new Date() }));

        await expect(runKeyRotation(KEY_OPTS)).rejects.toThrow(
            /API key key-1 that requested this rotation is refused \(revoked\)/,
        );
    });

    test('an EXPIRED key stops it', async () => {
        apiKeyFindUnique.mockResolvedValue(liveKey({ expiresAt: new Date(Date.now() - 60_000) }));

        await expect(runKeyRotation(KEY_OPTS)).rejects.toThrow(/refused \(expired\)/);
    });

    test('a key from another tenant stops it', async () => {
        apiKeyFindUnique.mockResolvedValue(liveKey({ tenantId: 'tenant-B' }));

        await expect(runKeyRotation(KEY_OPTS)).rejects.toThrow(/refused \(other_tenant\)/);
    });

    test('a key whose tenant was soft-deleted stops it', async () => {
        apiKeyFindUnique.mockResolvedValue(liveKey({ tenant: { slug: 'acme', deletedAt: new Date() } }));

        await expect(runKeyRotation(KEY_OPTS)).rejects.toThrow(/refused \(tenant_deleted\)/);
    });

    test('the refusal happens BEFORE any work — no re-wrap, no audit start', async () => {
        apiKeyFindUnique.mockResolvedValue(liveKey({ revokedAt: new Date() }));

        await expect(runKeyRotation(KEY_OPTS)).rejects.toThrow(/refused/);

        // The point of the check: a rotation that half-ran on a dead grant is
        // worse than one that did not start.
        expect(tenantUpdateMany).not.toHaveBeenCalled();
        expect(appendAuditEntryMock).not.toHaveBeenCalled();
    });
});

describe('runKeyRotation — audit 2026-11 fixes', () => {
    test('pages by id, so a field with more v1 rows than one batch finishes (#5099)', async () => {
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: wrapDek(generateDek()), previousEncryptedDek: null });
        // A table whose rewritten rows stay `v1:` — exactly what the sweep
        // writes. The select honours the cursor; ignoring it returns the
        // first page for ever, which the call cap turns into a failure
        // instead of a hung test.
        const table = ['r1', 'r2', 'r3'].map((id) => ({ id, value: encryptField(`plain-${id}`) }));
        let selects = 0;
        queryRawUnsafe.mockImplementation(async (sql: string, ...args: unknown[]) => {
            if (sql.includes('LIMIT 0')) return [];
            if (!sql.includes('"Risk"') || !sql.includes("LIKE 'v1:%'")) return [];
            if (++selects > 20) throw new Error('select called too often: the sweep is not advancing');
            const [, limit, cursor] = args as [string, number, string | null];
            return table.filter((r) => cursor === null || r.id > cursor).slice(0, limit);
        });

        const result = await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'admin', batchSize: 2 });

        const risk = result.perField.filter((f) => f.model === 'Risk');
        expect(risk.reduce((n, f) => n + f.errors, 0)).toBe(0);
        // Every Risk field that reads the table scans each row once.
        for (const f of risk) expect(f.scanned).toBe(3);
    });

    test('a probe that fails for any reason but a missing column fails the run (#5108)', async () => {
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: wrapDek(generateDek()), previousEncryptedDek: null });
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) throw new Error('Connection terminated unexpectedly');
            return [];
        });

        await expect(
            runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'admin' }),
        ).rejects.toThrow(/Connection terminated/);
    });

    test('the rewrite is conditional on the value read, and a row that moved on is not counted (#5109)', async () => {
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: wrapDek(generateDek()), previousEncryptedDek: null });
        const old = encryptField('stale');
        let served = false;
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) return [];
            if (!served && sql.includes("LIKE 'v1:%'")) {
                served = true;
                return [{ id: 'edited', value: old }];
            }
            return [];
        });
        // The user saved a new value after the SELECT: the guarded UPDATE
        // matches no row.
        executeRawUnsafe.mockResolvedValue(0);

        const result = await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'admin' });

        const update = executeRawUnsafe.mock.calls.find(
            (c) => typeof c[0] === 'string' && c[0].includes('UPDATE'),
        )!;
        expect(update[0]).toMatch(/WHERE "id" = \$2 AND "\w+" = \$3$/);
        expect(update[3]).toBe(old);
        expect(result.totalRewritten).toBe(0);
        expect(result.totalErrors).toBe(0);
    });
});

describe('keyRotationOutcome (#5299)', () => {
    test('a clean sweep passes', () => {
        expect(keyRotationOutcome(0, true, undefined)).toEqual({ status: 'PASSED' });
    });

    test('row errors or a failed re-wrap fail the job', () => {
        expect(keyRotationOutcome(2, true, undefined)).toMatchObject({ status: 'ERROR' });
        const failedWrap = keyRotationOutcome(1, false, 'bad wrap');
        expect(failedWrap.status).toBe('ERROR');
        expect(failedWrap.errorMessage).toContain('bad wrap');
    });
});

/**
 * THE PII COLUMNS THE SWEEP USED TO SKIP (#5070).
 *
 * `pii-middleware` writes its own `*Encrypted` columns with v1 `encryptField`
 * and they are not in `ENCRYPTED_FIELDS`, so this sweep never saw them and
 * nothing else rewrote them. The runbook's "zero v1 rows, now remove
 * DATA_ENCRYPTION_KEY_PREVIOUS" was therefore true of the manifest and false
 * of the database, and the next read nulled every mapped PII field.
 */
describe('runKeyRotation — the PII columns (#5070)', () => {
    test('sweeps a TENANT-SCOPED PII column, by its physical column name', async () => {
        const dek = generateDek();
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: wrapDek(dek), previousEncryptedDek: null });
        const selected: string[] = [];
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) return [];
            if (sql.includes("LIKE 'v1:%'")) selected.push(sql);
            return [];
        });

        await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'admin' });

        // The physical column, because the sweep is raw SQL: on the mapped
        // models the Prisma field is `emailAtLinkTime` and the column
        // `emailAtLinkTimeEncrypted`.
        const linkSweep = selected.filter(
            (sql) => sql.includes('"UserIdentityLink"') && sql.includes('"emailAtLinkTimeEncrypted"'),
        );
        expect(linkSweep.length).toBeGreaterThan(0);
        // And it is scoped, or one tenant's rotation would rewrite another's.
        // Asserted as a derived boolean rather than `toContain` on an element
        // of a captured array: the subject is a binding the Class D ratchet
        // cannot resolve, so that form counts as an un-analysable read.
        const scoped = linkSweep.every((sql) => sql.includes('"tenantId" = $1'));
        expect({ scoped }).toEqual({ scoped: true });
    });

    test('does NOT try to sweep a global PII model per tenant', async () => {
        // `User` has no tenantId; a per-tenant SELECT against it would either
        // throw or, with a tenantId column added later, scope wrongly. The
        // job's own probe skips it, and that is why the global sweep exists.
        const dek = generateDek();
        tenantFindUnique.mockResolvedValueOnce({ encryptedDek: wrapDek(dek), previousEncryptedDek: null });
        const selected: string[] = [];
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) return [];
            if (sql.includes("LIKE 'v1:%'")) selected.push(sql);
            return [];
        });

        await runKeyRotation({ tenantId: 'tenant-A', initiatedByUserId: 'admin' });

        expect(selected.filter((sql) => sql.includes('FROM "public"."User"'))).toHaveLength(0);
        expect(selected.filter((sql) => sql.includes('FROM "public"."Account"'))).toHaveLength(0);
    });
});

describe('rotateGlobalColumns — the half a per-tenant job cannot do (#5070)', () => {
    test('sweeps User and Account with NO tenant predicate', async () => {
        const selected: string[] = [];
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes("LIKE 'v1:%'")) selected.push(sql);
            return [];
        });

        await rotateGlobalColumns();

        expect(selected.filter((sql) => sql.includes('FROM "public"."User"')).length)
            .toBeGreaterThan(0);
        expect(selected.filter((sql) => sql.includes('FROM "public"."Account"')).length)
            .toBeGreaterThan(0);
        // The discriminator: a tenant predicate here would return nothing on a
        // table that has no such column, and the sweep would report a clean
        // zero — the same false "done" that #5070 is about.
        const anyTenantPredicate = selected.some((sql) => sql.includes('"tenantId"'));
        expect({ anyTenantPredicate }).toEqual({ anyTenantPredicate: false });
    });

    test('rewrites what it finds, under the current primary KEK', async () => {
        let served = false;
        queryRawUnsafe.mockImplementation(async (sql: string) => {
            if (sql.includes("LIKE 'v1:%'") && !served) {
                served = true;
                return [{ id: 'u-1', value: encryptField('someone@example.com') }];
            }
            return [];
        });

        const out = await rotateGlobalColumns();

        expect({ scanned: out.scanned, rewritten: out.rewritten, errors: out.errors })
            .toEqual({ scanned: 1, rewritten: 1, errors: 0 });
        const updates = executeRawUnsafe.mock.calls.filter(
            (c) => typeof c[0] === 'string' && c[0].includes('UPDATE'),
        );
        expect(updates.length).toBeGreaterThan(0);
        expect(isEncryptedValue(updates[0][1] as string)).toBe(true);
    });
});
