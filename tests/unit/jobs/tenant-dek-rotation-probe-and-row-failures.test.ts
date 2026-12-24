/**
 * Per-tenant DEK rotation sweep, run against a mocked Prisma client and the
 * columns each case names: how the tenantId probe classifies its failures, how
 * each per-row failure (unreadable, encrypt, concurrent write, UPDATE throw)
 * is counted, in the sweep and in the check after it, and that any error keeps
 * `previousEncryptedDek` in place. The previous key's hold is over in every case.
 */
jest.mock('@/lib/observability/job-runner', () => ({
    runJob: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
}));

jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockAppendAuditEntry = jest.fn();
jest.mock('@/lib/audit/audit-writer', () => ({
    appendAuditEntry: (...args: unknown[]) => mockAppendAuditEntry(...args),
}));

const mockClearDek = jest.fn();
const mockClearPrevious = jest.fn();
jest.mock('@/lib/security/tenant-key-manager', () => ({
    clearTenantDekCache: (id: string) => mockClearDek(id),
    clearTenantPreviousDekCache: (id: string) => mockClearPrevious(id),
}));

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn() }));

/** What the sweep walks: encrypted fields, and credentials whose table is probed. */
const mockColumns: {
    encrypted: Array<{ model: string; field: string; hasTenant: boolean }>;
    sealed: Record<string, readonly string[]>;
} = { encrypted: [], sealed: {} };
jest.mock('@/lib/db/encrypted-columns', () => ({
    ...jest.requireActual('@/lib/db/encrypted-columns'),
    encryptedColumns: () => mockColumns.encrypted,
    FORMERLY_SEALED_COLUMNS: [],
}));
jest.mock('@/lib/security/encrypted-fields', () => {
    const actual = jest.requireActual('@/lib/security/encrypted-fields');
    return Object.defineProperty({ ...actual }, 'TENANT_SEALED_COLUMNS', {
        enumerable: true,
        get: () => mockColumns.sealed,
    });
});

const mockEncrypt = jest.fn();
jest.mock('@/lib/security/encryption', () => {
    const actual = jest.requireActual('@/lib/security/encryption');
    return {
        ...actual,
        encryptWithKey: (...args: unknown[]) => mockEncrypt(...args),
    };
});

const mockTenantFindUnique = jest.fn();
const mockTenantUpdate = jest.fn();
const mockHold = jest.fn();
const mockQueryRaw = jest.fn();
const mockExecuteRaw = jest.fn();
jest.mock('@/lib/prisma', () => {
    const client = {
        tenant: {
            findUnique: (...a: unknown[]) => mockTenantFindUnique(...a),
            updateMany: (...a: unknown[]) => mockTenantUpdate(...a),
        },
        $queryRaw: (...a: unknown[]) => mockHold(...a),
        $queryRawUnsafe: (...a: unknown[]) => mockQueryRaw(...a),
        $executeRawUnsafe: (...a: unknown[]) => mockExecuteRaw(...a),
    };
    return { __esModule: true, default: client, prisma: client };
});

import { Prisma } from '@prisma/client';
import {
    runTenantDekRotation,
    _resetTenantDekRotationForTests,
    type TenantDekRotationProgress,
} from '@/app-layer/jobs/tenant-dek-rotation';
import { logger } from '@/lib/observability/logger';
import { generateDek, wrapDek } from '@/lib/security/tenant-keys';

const actualEncrypt = jest.requireActual<typeof import('@/lib/security/encryption')>(
    '@/lib/security/encryption',
).encryptWithKey;

const TENANT = 'tenant-dek-1';
let previousDek: Buffer;
let newDek: Buffer;

function undefinedColumn(): Prisma.PrismaClientKnownRequestError {
    return new Prisma.PrismaClientKnownRequestError('raw query failed', {
        code: 'P2010',
        clientVersion: 'test',
        meta: { code: '42703' },
    });
}

/**
 * Routes the job's raw SQL: probes, page reads and the re-read after a lost
 * UPDATE. A column's first page is the sweep's, its second the check's; an
 * Error in place of a page is thrown.
 */
function routeQueries(opts: {
    probe?: (model: string) => unknown;
    pages?: Record<string, Array<Array<{ id: string; value: string }> | Error>>;
    reread?: Array<{ value: string | null }>;
}) {
    const pages = Object.fromEntries(
        Object.entries(opts.pages ?? {}).map(([k, v]) => [k, [...v]]),
    );
    mockQueryRaw.mockImplementation(async (sql: string) => {
        const table = /FROM "public"\."(\w+)"/.exec(sql)?.[1] ?? '';
        if (sql.includes('LIMIT 0')) {
            if (opts.probe) {
                const out = opts.probe(table);
                if (out instanceof Error || typeof out === 'string') throw out;
            }
            return [];
        }
        if (sql.includes('WHERE "id" = $1')) return opts.reread ?? [];
        const page = pages[table]?.shift() ?? [];
        if (page instanceof Error) throw page;
        return page;
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    _resetTenantDekRotationForTests();
    mockColumns.encrypted = [];
    mockColumns.sealed = { Risk: ['threat'], User: ['name'] };
    previousDek = generateDek();
    newDek = generateDek();
    mockTenantFindUnique.mockResolvedValue({
        encryptedDek: wrapDek(newDek),
        previousEncryptedDek: wrapDek(previousDek),
    });
    mockTenantUpdate.mockResolvedValue({ count: 1 });
    mockHold.mockResolvedValue([{ over: true, until: new Date() }]);
    mockExecuteRaw.mockResolvedValue(1);
    mockEncrypt.mockImplementation((key: Buffer, plain: string) => actualEncrypt(key, plain));
    routeQueries({});
});

const run = (extra: Partial<Parameters<typeof runTenantDekRotation>[0]> = {}) =>
    runTenantDekRotation({ tenantId: TENANT, initiatedByUserId: 'user-petar', ...extra });

describe('tenant DEK lookups that refuse before the sweep', () => {
    it('throws when the tenant row does not exist', async () => {
        mockTenantFindUnique.mockResolvedValue(null);
        await expect(run()).rejects.toThrow(`tenant ${TENANT} not found`);
    });

    it('throws when a previous DEK exists but the current DEK is missing', async () => {
        mockTenantFindUnique.mockResolvedValue({
            encryptedDek: null,
            previousEncryptedDek: wrapDek(previousDek),
        });
        await expect(run()).rejects.toThrow('has a previous DEK but no current DEK');
        expect(mockClearDek).toHaveBeenCalledWith(TENANT);
        expect(mockClearPrevious).toHaveBeenCalledWith(TENANT);
    });

    it('throws when the current and previous wrapped DEKs hold the same key', async () => {
        mockTenantFindUnique.mockResolvedValue({
            encryptedDek: wrapDek(newDek),
            previousEncryptedDek: wrapDek(newDek),
        });
        await expect(run()).rejects.toThrow('current and previous DEK are the same key');
        expect(mockQueryRaw).not.toHaveBeenCalled();
    });

    it('records the request id on both audit rows', async () => {
        await run({ requestId: 'req-77' });
        const actions = mockAppendAuditEntry.mock.calls.map((c) => [c[0].action, c[0].requestId]);
        expect(actions).toEqual([
            ['TENANT_DEK_ROTATION_STARTED', 'req-77'],
            ['TENANT_DEK_ROTATION_COMPLETED', 'req-77'],
        ]);
    });
});

describe('tenantId column probe', () => {
    it('skips a model whose probe reports undefined_column (42703) and caches the answer', async () => {
        routeQueries({ probe: (m) => (m === 'User' ? undefinedColumn() : undefined) });
        const first = await run();
        expect(first.perField.map((f) => f.model)).toEqual(['Risk']);
        expect(first.previousEncryptedDekCleared).toBe(true);

        const probes = () =>
            mockQueryRaw.mock.calls.filter((c) => String(c[0]).includes('LIMIT 0')).length;
        expect(probes()).toBe(2);
        await run();
        // Both answers cached: no model is probed a second time.
        expect(probes()).toBe(2);
    });

    it('skips a model whose probe error message says the tenantId column does not exist', async () => {
        routeQueries({
            probe: (m) => (m === 'User' ? new Error('column "tenantId" does not exist') : undefined),
        });
        const res = await run();
        expect(res.perField.map((f) => f.model)).toEqual(['Risk']);
    });

    it('rethrows a known request error whose code is not undefined_column', async () => {
        const err = new Prisma.PrismaClientKnownRequestError('statement timeout', {
            code: 'P2010',
            clientVersion: 'test',
            meta: { code: '57014' },
        });
        routeQueries({ probe: (m) => (m === 'Risk' ? err : undefined) });
        await expect(run()).rejects.toBe(err);
        expect(mockTenantUpdate).not.toHaveBeenCalled();
    });

    it('rethrows a known request error that carries no meta', async () => {
        const err = new Prisma.PrismaClientKnownRequestError('connection reset', {
            code: 'P1017',
            clientVersion: 'test',
        });
        routeQueries({ probe: () => err });
        await expect(run()).rejects.toBe(err);
    });

    it('rethrows a non-Error probe failure unchanged', async () => {
        routeQueries({ probe: () => 'pool exhausted' });
        await expect(run()).rejects.toBe('pool exhausted');
    });

    it('refuses a model name that is not a SQL identifier', async () => {
        mockColumns.sealed = { 'Risk"; DROP': ['threat'] };
        await expect(run()).rejects.toThrow('invalid model identifier');
        expect(mockQueryRaw).not.toHaveBeenCalled();
    });

    it('refuses a field name that is not a SQL identifier', async () => {
        mockColumns.sealed = { Risk: ['threat-x'] };
        await expect(run()).rejects.toThrow('invalid field identifier');
    });
});

describe('the check before the previous key is retired', () => {
    const RISK = { model: 'Risk', field: 'threat', hasTenant: true };
    const SHARED = { model: 'Cve', field: 'summary', hasTenant: false };
    beforeEach(() => {
        mockColumns.encrypted = [RISK];
        mockColumns.sealed = {};
    });

    it.each([
        ['a workspace row that does not open under the new key', RISK],
        ['a shared row that the previous key still opens', SHARED],
    ])('keeps the previous key for %s', async (_label, column) => {
        mockColumns.encrypted = [column];
        routeQueries({
            pages: { [column.model]: [[], [{ id: 'late', value: actualEncrypt(previousDek, 'late write') }]] },
        });
        const res = await run();
        expect(res).toMatchObject({ totalErrors: 1, previousEncryptedDekCleared: false });
        expect(mockTenantUpdate).not.toHaveBeenCalled();
    });

    it('counts a column it cannot read as an error', async () => {
        routeQueries({ pages: { Risk: [[], new Error('read timeout')] } });
        const res = await run();
        expect(res).toMatchObject({ totalErrors: 1, previousEncryptedDekCleared: false });
        expect(mockTenantUpdate).not.toHaveBeenCalled();
    });

    it("retires the key past another workspace's value on a shared table", async () => {
        mockColumns.encrypted = [SHARED];
        const theirs = [{ id: 'c1', value: actualEncrypt(generateDek(), 'theirs') }];
        routeQueries({ pages: { Cve: [theirs, theirs] } });
        expect(await run()).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
    });

    it('keeps the previous key when the row no longer holds the two keys it checked', async () => {
        mockTenantUpdate.mockResolvedValue({ count: 0 });
        expect(await run()).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: false });
    });
});

describe('per-row sweep outcomes', () => {
    beforeEach(() => {
        mockColumns.encrypted = [{ model: 'Risk', field: 'threat', hasTenant: true }];
        mockColumns.sealed = {};
    });

    it('counts a failed page read as an error and keeps the previous DEK', async () => {
        mockQueryRaw.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) return [];
            throw new Error('read timeout');
        });
        const res = await run();
        expect(res.perField).toEqual([
            { model: 'Risk', field: 'threat', scanned: 0, rewritten: 0, skipped: 0, errors: 1 },
        ]);
        expect(res.previousEncryptedDekCleared).toBe(false);
        expect(mockTenantUpdate).not.toHaveBeenCalled();
    });

    it('counts a non-Error page-read failure as an error too', async () => {
        mockQueryRaw.mockImplementation(async (sql: string) => {
            if (sql.includes('LIMIT 0')) return [];
            throw 'socket closed';
        });
        const res = await run();
        expect(res.totalErrors).toBe(1);
    });

    it('counts a row that reads under neither DEK as an error, not a skip', async () => {
        const foreign = actualEncrypt(generateDek(), 'someone else');
        routeQueries({ pages: { Risk: [[{ id: 'r1', value: foreign }]] } });
        const res = await run();
        expect(res.totalErrors).toBe(1);
        expect(res.totalSkipped).toBe(0);
        expect(mockClearDek).toHaveBeenCalledTimes(2); // once at start, once on the error path
    });

    it('counts an encrypt failure (Error or not) per row and writes nothing', async () => {
        routeQueries({
            pages: {
                Risk: [[
                    { id: 'r1', value: actualEncrypt(previousDek, 'a') },
                    { id: 'r2', value: actualEncrypt(previousDek, 'b') },
                ]],
            },
        });
        mockEncrypt
            .mockImplementationOnce(() => { throw new Error('cipher broke'); })
            .mockImplementationOnce(() => { throw 42; });
        const res = await run();
        expect(res.totalErrors).toBe(2);
        expect(res.totalRewritten).toBe(0);
        expect(mockExecuteRaw).not.toHaveBeenCalled();
    });

    it('counts an UPDATE failure (Error or not) as an error', async () => {
        routeQueries({
            pages: {
                Risk: [[
                    { id: 'r1', value: actualEncrypt(previousDek, 'a') },
                    { id: 'r2', value: actualEncrypt(previousDek, 'b') },
                ]],
            },
        });
        mockExecuteRaw.mockRejectedValueOnce(new Error('deadlock')).mockRejectedValueOnce('gone');
        const res = await run();
        expect(res.totalErrors).toBe(2);
        expect(res.previousEncryptedDekCleared).toBe(false);
    });

    it.each([
        ['the row is gone', [] as Array<{ value: string | null }>],
        ['the field was cleared', [{ value: null }]],
        ['the field now holds a non-v2 value', [{ value: 'plain text' }]],
    ])('treats a lost conditional UPDATE as settled when %s', async (_label, reread) => {
        routeQueries({
            pages: { Risk: [[{ id: 'r1', value: actualEncrypt(previousDek, 'a') }]] },
            reread,
        });
        mockExecuteRaw.mockResolvedValue(0);
        const res = await run();
        expect(res.totalSkipped).toBe(1);
        expect(res.totalErrors).toBe(0);
        expect(res.previousEncryptedDekCleared).toBe(true);
    });

    it('treats a lost conditional UPDATE as settled when the new value reads under the new DEK', async () => {
        routeQueries({
            pages: { Risk: [[{ id: 'r1', value: actualEncrypt(previousDek, 'a') }]] },
            reread: [{ value: actualEncrypt(newDek, 'edited') }],
        });
        mockExecuteRaw.mockResolvedValue(0);
        const res = await run();
        expect(res.totalSkipped).toBe(1);
        expect(res.totalErrors).toBe(0);
    });

    it('counts a lost UPDATE whose current value is still under the old DEK as an error', async () => {
        routeQueries({
            pages: { Risk: [[{ id: 'r1', value: actualEncrypt(previousDek, 'a') }]] },
            reread: [{ value: actualEncrypt(previousDek, 'edited under old key') }],
        });
        mockExecuteRaw.mockResolvedValue(0);
        const res = await run();
        expect(res.totalErrors).toBe(1);
        expect(res.previousEncryptedDekCleared).toBe(false);
        const completed = mockAppendAuditEntry.mock.calls[1][0];
        expect(completed.metadataJson).toMatchObject({ totalErrors: 1, previousEncryptedDekCleared: false });
    });

    it('seals typed text that begins with the prefix, in a column people type in', async () => {
        routeQueries({ pages: { Risk: [[{ id: 'r1', value: 'v2: rollout plan' }]] } });
        const res = await run();
        expect(res.totalRewritten).toBe(1);
        expect(mockEncrypt).toHaveBeenCalledWith(newDek, 'v2: rollout plan');
        expect(logger.warn).toHaveBeenCalledWith('tenant-dek-rotation.sealed_as_text', {
            component: 'tenant-dek-rotation', tenantId: TENANT, model: 'Risk', field: 'threat', id: 'r1',
            mayBeDamagedCiphertext: false,
        });
    });

    it('counts the same text in a credential column as an error', async () => {
        mockColumns.encrypted = [];
        mockColumns.sealed = { Risk: ['threat'] };
        routeQueries({ pages: { Risk: [[{ id: 'r1', value: 'v2: rollout plan' }]] } });
        const res = await run();
        expect(res.totalErrors).toBe(1);
        expect(res.previousEncryptedDekCleared).toBe(false);
    });

    it("leaves another workspace's value on a shared table alone", async () => {
        mockColumns.encrypted = [{ model: 'Cve', field: 'summary', hasTenant: false }];
        const foreign = actualEncrypt(generateDek(), 'not ours');
        routeQueries({ pages: { Cve: [[{ id: 'c1', value: foreign }, { id: 'c2', value: 'v2: typed' }]] } });
        const res = await run();
        expect(res).toMatchObject({ totalSkipped: 2, totalErrors: 0, previousEncryptedDekCleared: true });
        expect(mockExecuteRaw).not.toHaveBeenCalled();
    });

    it.each([
        ["settled when another workspace's value replaced it", () => actualEncrypt(generateDek(), 'theirs'), 0],
        ['an error when the new value is under our old DEK', () => actualEncrypt(previousDek, 'ours'), 1],
    ])('a lost UPDATE on a shared table is %s', async (_label, current, errors) => {
        mockColumns.encrypted = [{ model: 'Cve', field: 'summary', hasTenant: false }];
        routeQueries({
            pages: { Cve: [[{ id: 'c1', value: actualEncrypt(previousDek, 'a') }]] },
            reread: [{ value: current() }],
        });
        mockExecuteRaw.mockResolvedValue(0);
        const res = await run();
        expect(res.totalErrors).toBe(errors);
        expect(res.previousEncryptedDekCleared).toBe(errors === 0);
    });

    it('keeps sweeping when the progress callback throws on every update', async () => {
        routeQueries({
            pages: { Risk: [[{ id: 'r1', value: actualEncrypt(previousDek, 'a') }]] },
        });
        const seen: TenantDekRotationProgress['phase'][] = [];
        const res = await run({
            batchSize: 1,
            onProgress: async (p) => {
                seen.push(p.phase);
                throw new Error('redis down');
            },
        });
        expect(res.totalRewritten).toBe(1);
        expect(res.previousEncryptedDekCleared).toBe(true);
        expect(seen).toEqual(['starting', 'sweeping', 'sweeping', 'finalising', 'complete']);
        // The rewrite used the new key.
        expect(mockEncrypt).toHaveBeenCalledWith(newDek, 'a');
    });
});
