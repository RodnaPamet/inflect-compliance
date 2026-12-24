/**
 * The Epic B encryption extension's edge shapes that its four existing suites
 * leave out, each a place where the wrong answer is silent.
 *
 * - DEK resolution: a key-bypass caller (seed, job, system) that DOES carry a
 *   tenant id must still get no tenant DEK; a lookup that throws something
 *   other than an `Error` must still be reported, not crash the warning.
 * - Fan-out (`*`) encrypt and decrypt, for a model the manifest does not name
 *   but whose payload or row carries a manifest field NAME: a value that is
 *   not a string, null, empty or (on a read) legacy plaintext must be left
 *   exactly as it is.
 * - Nested write shapes the walk descends into: a to-one `update`, and the
 *   `upsert` / `connectOrCreate` / `createMany` nests with a half missing or
 *   absent.
 * - The `$allOperations` dispatch for a write with no `args` at all, and an
 *   upsert that carries only its `update` half.
 *
 * Writes run without a tenant DEK (no audit context), so the global KEK (v1)
 * is in use and `encryptField` / `isEncryptedValue` are the oracle.
 */

jest.mock('@/lib/observability/logger', () => ({
    logger: {
        warn: jest.fn(),
        error: jest.fn(),
        info: jest.fn(),
        debug: jest.fn(),
    },
}));

jest.mock('@/lib/observability/metrics', () => ({
    recordFieldDecryptFailure: jest.fn(),
    recordTenantContextMismatch: jest.fn(),
}));

const mockAuditContext: { current: { tenantId?: string; source?: string } | undefined } = {
    current: undefined,
};
jest.mock('@/lib/audit-context', () => ({
    getAuditContext: () => mockAuditContext.current,
}));

const mockGetTenantDek = jest.fn<Promise<Buffer | null>, [string]>();
const mockGetTenantPreviousDek = jest.fn<Promise<Buffer | null>, [string]>();
jest.mock('@/lib/security/tenant-key-manager', () => ({
    getTenantDek: (tenantId: string) => mockGetTenantDek(tenantId),
    getTenantPreviousDek: (tenantId: string) => mockGetTenantPreviousDek(tenantId),
}));

import { decryptField, encryptField, isEncryptedValue } from '@/lib/security/encryption';
import { _internals, withEncryptionExtension } from '@/lib/db/encryption-middleware';
import { logger } from '@/lib/observability/logger';

const { resolveTenantDekPair, walkWriteArgument, walkReadResult } = _internals;

const NO_DEKS = { primary: null, previous: null, reason: 'by-design' } as const;
const PRIMARY = Buffer.alloc(32, 7);

beforeEach(() => {
    jest.mocked(logger.warn).mockClear();
    mockAuditContext.current = undefined;
    mockGetTenantDek.mockReset().mockResolvedValue(PRIMARY);
    mockGetTenantPreviousDek.mockReset().mockResolvedValue(null);
});

// ══════════════════════════════════════════════════════════════════════
// DEK resolution
// ══════════════════════════════════════════════════════════════════════

describe('resolveTenantDekPair', () => {
    it.each(['seed', 'job', 'system'])(
        'gives a %s caller no tenant DEK even when it carries a tenant id',
        async (source) => {
            mockAuditContext.current = { tenantId: 't-1', source };

            await expect(resolveTenantDekPair('Risk')).resolves.toEqual(NO_DEKS);
            expect(mockGetTenantDek).not.toHaveBeenCalled();
        },
    );

    it('resolves the tenant DEK for a request source that is not a bypass', async () => {
        mockAuditContext.current = { tenantId: 't-1', source: 'api' };

        await expect(resolveTenantDekPair('Risk')).resolves.toEqual({
            primary: PRIMARY,
            previous: null,
            reason: 'resolved',
        });
        expect(mockGetTenantDek).toHaveBeenCalledWith('t-1');
    });

    it('reports a primary lookup that throws a value that is not an Error as reason "unknown"', async () => {
        mockAuditContext.current = { tenantId: 't-1' };
        mockGetTenantDek.mockRejectedValueOnce('socket closed');

        await expect(resolveTenantDekPair('Risk')).resolves.toEqual({
            primary: null,
            previous: null,
            reason: 'resolve-failed',
        });
        expect(logger.warn).toHaveBeenCalledWith('encryption-middleware.dek_resolve_failed', {
            component: 'encryption-middleware',
            tenantId: 't-1',
            reason: 'unknown',
        });
        expect(mockGetTenantPreviousDek).not.toHaveBeenCalled();
    });

    it('keeps the primary when the previous-DEK lookup throws a value that is not an Error', async () => {
        mockAuditContext.current = { tenantId: 't-1' };
        mockGetTenantPreviousDek.mockRejectedValueOnce({ code: 'ETIMEDOUT' });

        await expect(resolveTenantDekPair('Risk')).resolves.toEqual({
            primary: PRIMARY,
            previous: null,
            reason: 'resolved',
        });
        expect(logger.warn).toHaveBeenCalledWith(
            'encryption-middleware.previous_dek_resolve_failed',
            { component: 'encryption-middleware', tenantId: 't-1', reason: 'unknown' },
        );
    });
});

// ══════════════════════════════════════════════════════════════════════
// Fan-out values that must be left alone
// ══════════════════════════════════════════════════════════════════════

describe('fan-out encrypt (target model unknown)', () => {
    it('encrypts a plaintext manifest field name and leaves every other value of one as it is', () => {
        const pasted = encryptField('sealed elsewhere');
        const payload: Record<string, unknown> = {
            threat: 'insider exfiltration',
            vulnerability: 42,
            treatmentNotes: pasted,
            rootCause: '',
            correctiveAction: null,
        };

        walkWriteArgument(payload, '*', null);

        expect(isEncryptedValue(payload.threat as string)).toBe(true);
        expect(payload.vulnerability).toBe(42);
        expect(decryptField(payload.treatmentNotes as string)).toBe(pasted);
        expect(payload.rootCause).toBe('');
        expect(payload.correctiveAction).toBeNull();
    });
});

describe('fan-out decrypt (target model unknown)', () => {
    it('decrypts a sealed manifest field name and leaves every other value of one as it is', () => {
        const row: Record<string, unknown> = {
            threat: encryptField('phishing'),
            vulnerability: 'legacy plaintext from before the rollout',
            treatmentNotes: 7,
            rootCause: '',
            correctiveAction: null,
            resolution: undefined,
        };

        walkReadResult(row, '*', NO_DEKS);

        expect(row.threat).toBe('phishing');
        expect(row.vulnerability).toBe('legacy plaintext from before the rollout');
        expect(row.treatmentNotes).toBe(7);
        expect(row.rootCause).toBe('');
        expect(row.correctiveAction).toBeNull();
        expect(row.resolution).toBeUndefined();
    });
});

// ══════════════════════════════════════════════════════════════════════
// Nested write shapes
// ══════════════════════════════════════════════════════════════════════

describe('walkWriteArgument — nested writes', () => {
    it('encrypts the fields of a to-one nested update', () => {
        const payload = {
            body: 'see the task',
            task: { update: { description: 'quarterly access review' } },
        };

        walkWriteArgument(payload, 'TaskComment', null);

        expect(isEncryptedValue(payload.body)).toBe(true);
        expect(isEncryptedValue(payload.task.update.description)).toBe(true);
        expect(payload.task.update.description).not.toContain('quarterly');
    });

    it('encrypts whichever half of a nested upsert is present', () => {
        const onlyCreate = { task: { upsert: { create: { description: 'new task' } } } };
        const onlyUpdate = { task: { upsert: { update: { resolution: 'closed out' } } } };

        walkWriteArgument(onlyCreate, 'TaskComment', null);
        walkWriteArgument(onlyUpdate, 'TaskComment', null);

        expect(isEncryptedValue(onlyCreate.task.upsert.create.description)).toBe(true);
        expect(isEncryptedValue(onlyUpdate.task.upsert.update.resolution)).toBe(true);
    });

    it('steps over nests whose value is absent, without throwing or touching their siblings', () => {
        const payload: Record<string, unknown> = {
            threat: 'ransomware',
            owner: { upsert: undefined },
            controls: { connectOrCreate: undefined },
            findings: { createMany: undefined },
            tasks: { createMany: { skipDuplicates: true } },
        };

        expect(() => walkWriteArgument(payload, 'Risk', null)).not.toThrow();

        expect(isEncryptedValue(payload.threat as string)).toBe(true);
        expect(payload.owner).toEqual({ upsert: undefined });
        expect(payload.controls).toEqual({ connectOrCreate: undefined });
        expect(payload.findings).toEqual({ createMany: undefined });
        expect(payload.tasks).toEqual({ createMany: { skipDuplicates: true } });
    });

    it('encrypts every row of a nested createMany', () => {
        const payload = {
            title: 'review',
            comments: { createMany: { data: [{ body: 'first' }, { body: 'second' }] } },
        };

        walkWriteArgument(payload, 'Task', null);

        const [first, second] = payload.comments.createMany.data;
        expect(isEncryptedValue(first.body)).toBe(true);
        expect(isEncryptedValue(second.body)).toBe(true);
    });
});

// ══════════════════════════════════════════════════════════════════════
// $allOperations dispatch
// ══════════════════════════════════════════════════════════════════════

interface OpParams {
    model: string;
    operation: string;
    args?: unknown;
    query: (a: unknown) => Promise<unknown>;
}
type Op = (p: OpParams) => Promise<unknown>;

function captureHandler(): Op {
    let captured: Op | null = null;
    const fake = {
        $extends: (cfg: unknown): unknown => {
            captured = (cfg as { query: { $allModels: { $allOperations: Op } } }).query.$allModels
                .$allOperations;
            return fake;
        },
    };
    withEncryptionExtension(fake);
    if (!captured) throw new Error('extension registered no $allOperations handler');
    return captured;
}

describe('withEncryptionExtension — writes with missing arguments', () => {
    it.each(['create', 'upsert'])(
        'forwards a %s that carries no arguments and still decrypts what comes back',
        async (operation) => {
            const handler = captureHandler();
            const query = jest.fn(async (): Promise<unknown> => ({
                id: 'r1',
                threat: encryptField('insider exfiltration'),
            }));

            const result = (await handler({ model: 'Risk', operation, args: undefined, query })) as {
                threat: string;
            };

            expect(query).toHaveBeenCalledWith(undefined);
            expect(result.threat).toBe('insider exfiltration');
        },
    );

    it('encrypts an upsert that carries only its update half', async () => {
        const handler = captureHandler();
        let seen: { update: { threat: string } } | undefined;
        const query = jest.fn(async (args: unknown): Promise<unknown> => {
            seen = JSON.parse(JSON.stringify(args)) as typeof seen;
            return null;
        });

        await handler({
            model: 'Risk',
            operation: 'upsert',
            args: { where: { id: 'r1' }, update: { threat: 'ransomware' } },
            query,
        });

        expect(isEncryptedValue(seen!.update.threat)).toBe(true);
        expect(seen!.update.threat).not.toContain('ransomware');
    });
});
