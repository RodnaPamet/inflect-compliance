/**
 * The nightly backfill that encrypts plaintext audit-pack snapshots, run
 * against a mocked Prisma client: the column census, each per-tenant outcome
 * (ERROR, ROTATION_IN_FLIGHT, KEY_CHANGED, NOTHING_TO_DO, ENCRYPTED) and how
 * the scheduled job reports a sweep that ended in error.
 */
jest.mock('@/lib/observability/job-runner', () => ({
    runJob: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
}));

jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockRecordMetric = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    ...jest.requireActual('@/lib/observability/integration-metrics'),
    recordAuditPackSnapshotEncryption: (...a: unknown[]) => mockRecordMetric(...a),
}));

const mockAppendAuditEntry = jest.fn();
jest.mock('@/lib/audit/audit-writer', () => ({
    appendAuditEntry: (...a: unknown[]) => mockAppendAuditEntry(...a),
}));

const mockEnsureTenantDek = jest.fn();
jest.mock('@/lib/security/tenant-key-manager', () => ({
    ensureTenantDek: (...a: unknown[]) => mockEnsureTenantDek(...a),
}));

const mockEncrypt = jest.fn();
const mockDecrypt = jest.fn();
jest.mock('@/lib/security/encryption', () => ({
    ...jest.requireActual('@/lib/security/encryption'),
    encryptWithKey: (...a: unknown[]) => mockEncrypt(...a),
    decryptWithKey: (...a: unknown[]) => mockDecrypt(...a),
}));

const mockQueryRaw = jest.fn();
const mockTenantFindUnique = jest.fn();
const mockTransaction = jest.fn();
jest.mock('@/lib/prisma', () => {
    const client = {
        tenant: { findUnique: (...a: unknown[]) => mockTenantFindUnique(...a) },
        $queryRawUnsafe: (...a: unknown[]) => mockQueryRaw(...a),
        $transaction: (...a: unknown[]) => mockTransaction(...a),
    };
    return { __esModule: true, default: client, prisma: client };
});

import {
    encryptTenantAuditPackSnapshots,
    runAuditPackSnapshotEncryptionSweep,
    runAuditPackSnapshotEncryptionJob,
    snapshotCensus,
} from '@/app-layer/jobs/audit-pack-snapshot-encryption';
import { generateDek, wrapDek } from '@/lib/security/tenant-keys';

const actual = jest.requireActual<typeof import('@/lib/security/encryption')>('@/lib/security/encryption');

const TENANT = 'tenant-a';
let wrapped: string;

type Row = { id: string; value: string };
/** Scripts the per-batch transaction: the locked tenant row, then the pages of plaintext rows. */
function scriptBatches(opts: {
    locked?: Array<{ encryptedDek: string | null; previousEncryptedDek: string | null }>;
    pages?: Row[][];
    updated?: number[];
}) {
    const pages = [...(opts.pages ?? [])];
    const updated = [...(opts.updated ?? [])];
    const executed: unknown[][] = [];
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
            $queryRawUnsafe: async (sql: string) => {
                if (sql.includes('FROM "Tenant"')) {
                    return opts.locked ?? [{ encryptedDek: wrapped, previousEncryptedDek: null }];
                }
                return pages.shift() ?? [];
            },
            $executeRawUnsafe: async (...a: unknown[]) => {
                executed.push(a);
                return updated.length > 0 ? updated.shift() : 1;
            },
        };
        return fn(tx);
    });
    return executed;
}

function census(c: Partial<Record<'total' | 'plaintext' | 'v2' | 'v1' | 'empty', bigint>>) {
    return [{ total: BigInt(0), plaintext: BigInt(0), v2: BigInt(0), v1: BigInt(0), empty: BigInt(0), ...c }];
}

beforeEach(() => {
    jest.clearAllMocks();
    wrapped = wrapDek(generateDek());
    mockTenantFindUnique.mockResolvedValue({ encryptedDek: wrapped, previousEncryptedDek: null });
    mockEncrypt.mockImplementation((k: Buffer, v: string) => actual.encryptWithKey(k, v));
    mockDecrypt.mockImplementation((k: Buffer, v: string) => actual.decryptWithKey(k, v));
    mockAppendAuditEntry.mockResolvedValue(undefined);
    // The per-tenant census in finish(): nothing left by default.
    mockQueryRaw.mockResolvedValue(census({}));
});

describe('snapshotCensus', () => {
    it('converts the bigint counts to numbers', async () => {
        mockQueryRaw.mockResolvedValueOnce(census({ total: BigInt(9), plaintext: BigInt(2), v2: BigInt(5), v1: BigInt(1), empty: BigInt(1) }));
        await expect(snapshotCensus(TENANT)).resolves.toEqual({ total: 9, plaintext: 2, v2: 5, v1: 1, empty: 1 });
        expect(mockQueryRaw.mock.calls[0][1]).toBe(TENANT);
    });

    it('reads an empty result as all zeros', async () => {
        mockQueryRaw.mockResolvedValueOnce([]);
        await expect(snapshotCensus()).resolves.toEqual({ total: 0, plaintext: 0, v2: 0, v1: 0, empty: 0 });
    });

    it('reads a row of nulls as all zeros', async () => {
        mockQueryRaw.mockResolvedValueOnce([{ total: null, plaintext: null, v2: null, v1: null, empty: null }]);
        await expect(snapshotCensus()).resolves.toEqual({ total: 0, plaintext: 0, v2: 0, v1: 0, empty: 0 });
    });
});

describe('encryptTenantAuditPackSnapshots — key resolution', () => {
    it('ends in ERROR when the tenant row is missing', async () => {
        mockTenantFindUnique.mockResolvedValue(null);
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r).toMatchObject({ outcome: 'ERROR', errors: 1, remaining: 0 });
        expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('does not touch a tenant whose DEK rotation is in flight', async () => {
        mockTenantFindUnique.mockResolvedValue({ encryptedDek: wrapped, previousEncryptedDek: 'old' });
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r.outcome).toBe('ROTATION_IN_FLIGHT');
        expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('creates a missing DEK, and ends in ERROR when the re-read still has none', async () => {
        mockTenantFindUnique
            .mockResolvedValueOnce({ encryptedDek: null, previousEncryptedDek: null })
            .mockResolvedValueOnce(null);
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(mockEnsureTenantDek).toHaveBeenCalledWith(TENANT);
        expect(r).toMatchObject({ outcome: 'ERROR', errors: 1 });
    });

    it('stops as ROTATION_IN_FLIGHT when the DEK it created is already rotating', async () => {
        mockTenantFindUnique
            .mockResolvedValueOnce({ encryptedDek: null, previousEncryptedDek: null })
            .mockResolvedValueOnce({ encryptedDek: wrapped, previousEncryptedDek: 'old' });
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r.outcome).toBe('ROTATION_IN_FLIGHT');
    });

    it('goes on with the DEK it created', async () => {
        mockTenantFindUnique
            .mockResolvedValueOnce({ encryptedDek: null, previousEncryptedDek: null })
            .mockResolvedValueOnce({ encryptedDek: wrapped, previousEncryptedDek: null });
        scriptBatches({ pages: [[{ id: 'i1', value: '{"note":"x"}' }]] });
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r).toMatchObject({ outcome: 'ENCRYPTED', encrypted: 1 });
    });

    it.each([
        ['an Error', new Error('kek gone')],
        ['a non-Error', 'kek gone'],
    ])('ends in ERROR when the key cannot be prepared (%s)', async (_l, thrown) => {
        mockTenantFindUnique.mockResolvedValueOnce({ encryptedDek: null, previousEncryptedDek: null });
        mockEnsureTenantDek.mockRejectedValueOnce(thrown);
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r).toMatchObject({ outcome: 'ERROR', errors: 1 });
    });
});

describe('encryptTenantAuditPackSnapshots — batches', () => {
    it('stops with KEY_CHANGED when the locked tenant row names another DEK', async () => {
        scriptBatches({ locked: [{ encryptedDek: 'different', previousEncryptedDek: null }] });
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r.outcome).toBe('KEY_CHANGED');
    });

    it('stops with KEY_CHANGED when the tenant row is gone under the lock', async () => {
        scriptBatches({ locked: [] });
        expect((await encryptTenantAuditPackSnapshots(TENANT)).outcome).toBe('KEY_CHANGED');
    });

    it('reports NOTHING_TO_DO when no plaintext row is left', async () => {
        scriptBatches({ pages: [[]] });
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r).toMatchObject({ outcome: 'NOTHING_TO_DO', scanned: 0 });
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('reads page after page while each one is full, and audits what it wrote', async () => {
        const executed = scriptBatches({
            pages: [
                [{ id: 'a', value: 'one' }, { id: 'b', value: 'two' }],
                [{ id: 'c', value: 'three' }],
            ],
            updated: [1, 0, 1],
        });
        const r = await encryptTenantAuditPackSnapshots(TENANT, { batchSize: 2 });
        expect(r).toMatchObject({ outcome: 'ENCRYPTED', scanned: 3, encrypted: 2, changedUnderneath: 1 });
        expect(mockTransaction).toHaveBeenCalledTimes(2);
        expect(executed.map((e) => e[2])).toEqual(['a', 'b', 'c']);
        expect(String(executed[0][1]).startsWith('v2:')).toBe(true);
        expect(mockAppendAuditEntry).toHaveBeenCalledWith(expect.objectContaining({
            action: 'AUDIT_PACK_SNAPSHOTS_ENCRYPTED',
            detailsJson: expect.objectContaining({ encrypted: 2, errors: 0 }),
        }));
    });

    it('counts a value that fails to encrypt or round-trip as an error and writes nothing for it', async () => {
        const executed = scriptBatches({
            pages: [[{ id: 'a', value: 'x' }, { id: 'b', value: 'y' }, { id: 'c', value: 'z' }]],
        });
        mockEncrypt
            .mockImplementationOnce(() => { throw new Error('cipher'); })
            .mockImplementationOnce(() => { throw 7; });
        mockDecrypt.mockReturnValueOnce('not z');
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r).toMatchObject({ outcome: 'ERROR', errors: 3, encrypted: 0 });
        expect(executed).toEqual([]);
    });

    it.each([
        ['an Error', new Error('serialization failure')],
        ['a non-Error', 'deadlock'],
    ])('ends in ERROR when a batch transaction fails (%s)', async (_l, thrown) => {
        mockTransaction.mockRejectedValue(thrown);
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r).toMatchObject({ outcome: 'ERROR', errors: 1, scanned: 0 });
    });

    it.each([
        ['an Error', new Error('audit down')],
        ['a non-Error', 'audit down'],
    ])('keeps the outcome when the audit row cannot be written (%s)', async (_l, thrown) => {
        scriptBatches({ pages: [[{ id: 'a', value: 'x' }]] });
        mockAppendAuditEntry.mockRejectedValueOnce(thrown);
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r).toMatchObject({ outcome: 'ENCRYPTED', encrypted: 1 });
    });

    it('reports remaining as -1 when the closing count fails, never as 0', async () => {
        scriptBatches({ pages: [[]] });
        mockQueryRaw.mockRejectedValueOnce(new Error('count failed'));
        const r = await encryptTenantAuditPackSnapshots(TENANT);
        expect(r.remaining).toBe(-1);
    });
});

describe('the sweep and the scheduled job', () => {
    it('records EMPTY_TABLE when the column holds no rows', async () => {
        mockQueryRaw.mockResolvedValue(census({}));
        const r = await runAuditPackSnapshotEncryptionSweep({});
        expect(r.tenants).toEqual([]);
        expect(mockRecordMetric).toHaveBeenCalledWith({ outcome: 'EMPTY_TABLE', encrypted: 0 });
    });

    it('records NO_PLAINTEXT for a named tenant whose rows are all enveloped', async () => {
        mockQueryRaw.mockResolvedValue(census({ total: BigInt(4), v2: BigInt(4) }));
        const r = await runAuditPackSnapshotEncryptionSweep({ tenantId: TENANT });
        expect(r.tenants).toEqual([]);
        expect(mockRecordMetric).toHaveBeenCalledWith({ outcome: 'NO_PLAINTEXT', encrypted: 0 });
        expect(mockTenantFindUnique).not.toHaveBeenCalled();
    });

    it('fails the job, without retry, when a tenant pass ends in ERROR', async () => {
        mockQueryRaw.mockImplementation(async (sql: string) => {
            if (sql.includes('DISTINCT')) return [{ tenantId: TENANT }];
            return census({ total: BigInt(1), plaintext: BigInt(1) });
        });
        mockTenantFindUnique.mockResolvedValue(null);
        const res = await runAuditPackSnapshotEncryptionJob({});
        expect(res).toMatchObject({
            success: false,
            errorMessage: '1 tenant pass(es) ended in ERROR',
            noRetry: true,
        });
        expect(res.details).toMatchObject({ errored: 1, tenants: 1 });
        expect(mockRecordMetric).toHaveBeenCalledWith({ outcome: 'ERROR', encrypted: 0 });
    });

    it('succeeds and sums the counts when every pass is clean', async () => {
        mockQueryRaw.mockImplementation(async () => census({ total: BigInt(1), plaintext: BigInt(1) }));
        scriptBatches({ pages: [[{ id: 'a', value: 'x' }]] });
        const res = await runAuditPackSnapshotEncryptionJob({ tenantId: TENANT });
        expect(res.success).toBe(true);
        expect(res).not.toHaveProperty('errorMessage');
        expect(res.itemsActioned).toBe(1);
    });
});
