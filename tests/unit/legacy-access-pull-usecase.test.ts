/**
 * The legacy access pull's refusals and bookkeeping, one branch at a time.
 *
 * `tests/integration/legacy-access-pull.test.ts` runs the pull end to end
 * against a real database and the real mapping, drift check, ingest and hash.
 * What it cannot reach without bending the database is here: a connection that
 * is gone by the time the run opens, a stored mapping beside an unusable
 * endpoint or secret, a read that stopped without naming why, a population past
 * the product's cap, a database that holds fewer rows than were written, and
 * the request route's own lookup and audit row. Every collaborator that dials,
 * decrypts or writes is replaced, so each case states exactly the one fact it
 * is about.
 */
import type { StoredMapping } from '@/lib/legacy-access/canonical';
import { LegacyIngestError } from '@/lib/legacy-access/ingest';
import { makeRequestContext } from '../helpers/make-context';

const mockDb = {
    integrationConnection: {
        count: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
    },
    integrationExecution: {
        create: jest.fn(),
        update: jest.fn(),
    },
    legacyAccessSnapshot: {
        create: jest.fn(),
        update: jest.fn(),
    },
    legacyAccount: {
        createMany: jest.fn(),
        count: jest.fn(),
    },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));

jest.mock('@/app-layer/context-system', () => ({
    buildSystemContext: (o: { tenantId: string }) => ({ tenantId: o.tenantId, userId: 'system:legacy-access-pull' }),
}));

const mockAcquire = jest.fn();
const mockRelease = jest.fn();
jest.mock('@/app-layer/integrations/connection-lock', () => ({
    acquireSyncLock: (...a: unknown[]) => mockAcquire(...a),
    releaseSyncLock: (...a: unknown[]) => mockRelease(...a),
}));

const mockMarkAuthFailure = jest.fn();
const mockClearAuthFailure = jest.fn();
jest.mock('@/app-layer/integrations/connection-health', () => ({
    markAuthFailure: (...a: unknown[]) => mockMarkAuthFailure(...a),
    clearAuthFailure: (...a: unknown[]) => mockClearAuthFailure(...a),
}));

jest.mock('@/app-layer/integrations/providers/legacy-mcp', () => ({
    LEGACY_MCP_PROVIDER_ID: 'legacy-mcp',
}));

const mockOpenSecret = jest.fn();
jest.mock('@/lib/security/tenant-sealed', () => ({
    openTenantSecret: (...a: unknown[]) => mockOpenSecret(...a),
}));

const mockPull = jest.fn();
jest.mock('@/lib/mcp/client', () => ({
    pullSnapshot: (...a: unknown[]) => mockPull(...a),
}));

const mockReadMapping = jest.fn();
jest.mock('@/app-layer/usecases/legacy-access-mapping', () => ({
    readStoredMapping: (...a: unknown[]) => mockReadMapping(...a),
}));

const mockMapRows = jest.fn();
const mockAssertNoDrift = jest.fn();
jest.mock('@/lib/legacy-access/ingest', () => ({
    ...jest.requireActual('@/lib/legacy-access/ingest'),
    mapRows: (...a: unknown[]) => mockMapRows(...a),
    assertNoSchemaDrift: (...a: unknown[]) => mockAssertNoDrift(...a),
}));

jest.mock('@/lib/legacy-access/canonical', () => ({
    ...jest.requireActual('@/lib/legacy-access/canonical'),
    computePayloadHash: () => 'payload-hash-1',
}));

const mockEnqueue = jest.fn();
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: (...a: unknown[]) => mockEnqueue(...a),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...a: unknown[]) => mockLogEvent(...a),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: {
        info: jest.fn(),
        warn: (...a: unknown[]) => mockWarn(...a),
        debug: jest.fn(),
        error: jest.fn(),
    },
}));

import {
    LEGACY_SNAPSHOT_MAX_ACCOUNTS,
    requestLegacyAccessPull,
    runLegacyAccessPull,
} from '@/app-layer/usecases/legacy-access-pull';

const MAPPING = {
    version: 3,
    columnSetFingerprint: 'fp-1',
    fields: { accountKey: 'login', email: 'mail' },
    entitlements: { kind: 'none' },
} as unknown as StoredMapping;

const CONN = {
    id: 'conn-1',
    provider: 'legacy-mcp',
    configJson: { endpointUrl: ' https://shim.example.test/mcp ' },
    secretEncrypted: 'sealed',
};

const MANIFEST = {
    columns: [{ name: 'login' }, { name: 'mail' }],
    layout: 'wide' as const,
    snapshot: { id: 'remote-snap-7' },
};

function account(key: string) {
    return {
        accountKey: key,
        username: key,
        displayName: null,
        givenName: null,
        familyName: null,
        email: `${key}@example.test`,
        employeeNumber: null,
        department: null,
        title: null,
        managerRef: null,
        status: 'ACTIVE',
        lastLoginAt: null,
        createdAt: new Date('2026-01-02T00:00:00Z'),
        expiresAt: null,
        entitlements: ['reader'],
        isPrivileged: false,
        accountType: 'HUMAN',
    };
}

function ingestOf(accounts: unknown[], overshared: string[] = []) {
    return { accounts, overshared, declaredDenied: [], unparsedDates: 0 };
}

function completePull(extra: Record<string, unknown> = {}) {
    return { manifest: MANIFEST, rows: [{ login: 'a' }, { login: 'b' }], complete: true, overshared: [], ...extra };
}

const INPUT = { tenantId: 'tenant-1', connectionId: 'conn-1' };

beforeEach(() => {
    jest.clearAllMocks();
    mockAcquire.mockResolvedValue('lock-token');
    mockRelease.mockResolvedValue(undefined);
    mockDb.integrationConnection.findFirst.mockResolvedValue(CONN);
    mockDb.integrationExecution.create.mockResolvedValue({ id: 'exec-1' });
    mockDb.integrationExecution.update.mockResolvedValue({});
    mockDb.legacyAccessSnapshot.create.mockResolvedValue({ id: 'snap-1', populationCoverage: 'UNKNOWN' });
    mockDb.legacyAccessSnapshot.update.mockResolvedValue({});
    mockDb.legacyAccount.createMany.mockResolvedValue({ count: 0 });
    mockDb.integrationConnection.updateMany.mockResolvedValue({ count: 1 });
    mockReadMapping.mockReturnValue(MAPPING);
    mockOpenSecret.mockResolvedValue(JSON.stringify({ bearerToken: ' tok-1 ' }));
    mockAssertNoDrift.mockReturnValue(undefined);
});

function executionUpdates() {
    return mockDb.integrationExecution.update.mock.calls.map((c) => c[0].data);
}

describe('runLegacyAccessPull — before the run opens', () => {
    it('reports NOT_APPLICABLE when the lock is refused because the connection does not exist', async () => {
        mockAcquire.mockResolvedValue(null);
        mockDb.integrationConnection.count.mockResolvedValue(0);
        const r = await runLegacyAccessPull(INPUT);
        expect(r.status).toBe('NOT_APPLICABLE');
        expect(r.executionId).toBeNull();
        expect(mockRelease).not.toHaveBeenCalled();
        expect(mockDb.integrationExecution.create).not.toHaveBeenCalled();
    });

    it('reports SKIPPED_LOCKED when another pull holds the lock', async () => {
        mockAcquire.mockResolvedValue(null);
        mockDb.integrationConnection.count.mockResolvedValue(1);
        const r = await runLegacyAccessPull(INPUT);
        expect(r.status).toBe('SKIPPED_LOCKED');
        expect(mockPull).not.toHaveBeenCalled();
    });

    it('records an ERROR execution, with the caller\'s trigger, when the connection vanished under the lock', async () => {
        mockDb.integrationConnection.findFirst.mockResolvedValue(null);
        const r = await runLegacyAccessPull({ ...INPUT, triggeredBy: 'manual' });

        expect(r).toMatchObject({ status: 'NOT_APPLICABLE', executionId: 'exec-1', snapshotId: null });
        const data = mockDb.integrationExecution.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            connectionId: undefined,
            provider: 'legacy-mcp',
            status: 'ERROR',
            errorMessage: 'Legacy access connection not found',
            triggeredBy: 'manual',
        });
        expect(data.completedAt).toBeInstanceOf(Date);
        expect(mockPull).not.toHaveBeenCalled();
        expect(mockRelease).toHaveBeenCalledWith(mockDb, 'conn-1', 'lock-token');
    });

    it('opens a RUNNING execution triggered as scheduled when no trigger is named', async () => {
        mockReadMapping.mockReturnValue(null);
        await runLegacyAccessPull(INPUT);
        const data = mockDb.integrationExecution.create.mock.calls[0][0].data;
        expect(data).toMatchObject({ status: 'RUNNING', triggeredBy: 'scheduled', connectionId: 'conn-1' });
        expect(data.errorMessage).toBeUndefined();
        expect(data.completedAt).toBeUndefined();
    });
});

describe('runLegacyAccessPull — refusals that never dial', () => {
    it('refuses MAPPING_MISSING without a snapshot when no mapping is saved', async () => {
        mockReadMapping.mockReturnValue(null);
        const r = await runLegacyAccessPull(INPUT);
        expect(r).toMatchObject({ status: 'NOT_APPLICABLE', refusalReason: 'MAPPING_MISSING', executionId: 'exec-1' });
        expect(executionUpdates()[0]).toMatchObject({
            status: 'ERROR',
            errorMessage: 'No legacy access mapping is saved for this connection',
        });
        expect(mockDb.legacyAccessSnapshot.create).not.toHaveBeenCalled();
    });

    it.each([
        ['no configuration at all', { configJson: null }],
        ['an endpoint that is not text', { configJson: { endpointUrl: 42 } }],
        ['a blank endpoint', { configJson: { endpointUrl: '   ' } }],
    ])('refuses before dialling with %s', async (_label, patch) => {
        mockDb.integrationConnection.findFirst.mockResolvedValue({ ...CONN, ...patch });
        const r = await runLegacyAccessPull(INPUT);
        expect(r.refusalReason).toBe('MAPPING_MISSING');
        expect(executionUpdates()[0]).toMatchObject({
            status: 'ERROR',
            errorMessage: 'Connection is missing its endpoint or bearer token',
        });
        expect(mockPull).not.toHaveBeenCalled();
    });

    it('refuses before dialling when no secret is stored, without trying to open one', async () => {
        mockDb.integrationConnection.findFirst.mockResolvedValue({ ...CONN, secretEncrypted: null });
        const r = await runLegacyAccessPull(INPUT);
        expect(r.refusalReason).toBe('MAPPING_MISSING');
        expect(mockOpenSecret).not.toHaveBeenCalled();
        expect(mockPull).not.toHaveBeenCalled();
    });

    it.each([
        ['a secret that is not an object', JSON.stringify('just-a-string')],
        ['a secret that is JSON null', 'null'],
        ['a bearer token that is not text', JSON.stringify({ bearerToken: 12345 })],
        ['a secret that is not JSON', '{not json'],
    ])('refuses before dialling with %s', async (_label, opened) => {
        mockOpenSecret.mockResolvedValue(opened);
        const r = await runLegacyAccessPull(INPUT);
        expect(r.refusalReason).toBe('MAPPING_MISSING');
        expect(mockPull).not.toHaveBeenCalled();
    });

    it('reads a secret that will not decrypt as absent rather than throwing a credential message', async () => {
        mockOpenSecret.mockRejectedValue(new Error('unable to authenticate data under key v2'));
        const r = await runLegacyAccessPull(INPUT);
        expect(r.refusalReason).toBe('MAPPING_MISSING');
        expect(mockRelease).toHaveBeenCalled();
    });
});

describe('runLegacyAccessPull — reading', () => {
    it('dials the trimmed endpoint and token with the mapping\'s projection and the product cap', async () => {
        mockPull.mockResolvedValue(completePull());
        mockMapRows.mockReturnValue(ingestOf([]));
        mockDb.legacyAccount.count.mockResolvedValue(0);
        await runLegacyAccessPull(INPUT);
        expect(mockPull).toHaveBeenCalledWith({
            url: 'https://shim.example.test/mcp',
            token: 'tok-1',
            fields: ['login', 'mail'],
            maxTotalRows: LEGACY_SNAPSHOT_MAX_ACCOUNTS,
        });
        expect(mockClearAuthFailure).toHaveBeenCalledWith(mockDb, 'conn-1', 'legacy-mcp');
    });

    it('marks the connection\'s credential rejected on an authentication failure and stores nothing', async () => {
        mockPull.mockResolvedValue({
            manifest: null,
            rows: [],
            complete: false,
            overshared: [],
            reason: { kind: 'authentication-failed', message: 'the server refused the credential' },
        });
        const r = await runLegacyAccessPull(INPUT);
        expect(mockMarkAuthFailure).toHaveBeenCalledTimes(1);
        const [, connId, err, , provider] = mockMarkAuthFailure.mock.calls[0];
        expect(connId).toBe('conn-1');
        expect(provider).toBe('legacy-mcp');
        expect(err.constructor.name).toBe('IntegrationAuthError');
        expect(mockClearAuthFailure).not.toHaveBeenCalled();
        expect(r.refusalReason).toBe('ROW_SCHEMA_INVALID');
        expect(mockDb.legacyAccount.createMany).not.toHaveBeenCalled();
    });

    it('touches neither credential flag when a read fails without a manifest for another reason', async () => {
        mockPull.mockResolvedValue({
            manifest: null,
            rows: [],
            complete: false,
            overshared: [],
            reason: { kind: 'timeout', message: 'the server did not answer in time' },
        });
        const r = await runLegacyAccessPull(INPUT);
        expect(mockMarkAuthFailure).not.toHaveBeenCalled();
        expect(mockClearAuthFailure).not.toHaveBeenCalled();
        expect(r.refusalReason).toBe('ROW_SCHEMA_INVALID');
    });

    it('records a read that stopped without naming why as INCOMPLETE_READ with our own sentence', async () => {
        mockPull.mockResolvedValue({ ...completePull(), complete: false });
        const r = await runLegacyAccessPull(INPUT);
        expect(r).toMatchObject({
            status: 'PARTIAL',
            refusalReason: 'INCOMPLETE_READ',
            refusalDetail: 'the read did not cover every advertised page',
            payloadHash: null,
        });
        expect(mockDb.legacyAccessSnapshot.create.mock.calls[0][0].data).toMatchObject({
            status: 'PARTIAL',
            refusalReason: 'INCOMPLETE_READ',
            rowsReceived: 2,
            remoteSnapshotId: '',
        });
        expect(executionUpdates()[0]).toMatchObject({ status: 'PARTIAL', errorMessage: 'INCOMPLETE_READ' });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({ action: 'LEGACY_ACCESS_SNAPSHOT_REFUSED' });
        expect(mockWarn).toHaveBeenCalledWith('legacy access pull refused', expect.objectContaining({ reason: 'INCOMPLETE_READ' }));
    });

    it('names the transport\'s reason when a read was torn', async () => {
        mockPull.mockResolvedValue({
            ...completePull(),
            complete: false,
            reason: { kind: 'torn-snapshot', message: 'page 3 named another snapshot' },
        });
        const r = await runLegacyAccessPull(INPUT);
        expect(r).toMatchObject({ refusalReason: 'TORN_SNAPSHOT', refusalDetail: 'page 3 named another snapshot' });
    });

    it('refuses a denylisted column that crossed the wire before anything else, naming only the column', async () => {
        mockPull.mockResolvedValue({ ...completePull(), complete: false, overshared: ['password_hash', 'nickname'] });
        const r = await runLegacyAccessPull(INPUT);
        expect(r.refusalReason).toBe('OVERSHARED_DENIED_COLUMN');
        expect(r.refusalDetail).toContain('password_hash');
        expect(r.refusalDetail).not.toContain('nickname');
        expect(mockMapRows).not.toHaveBeenCalled();
    });

    it.each([
        ['a long layout the mapping read as wide', { kind: 'wide', columns: ['role'] }, 'long'],
        ['a wide layout the mapping read as long', { kind: 'long', column: 'role' }, 'wide'],
    ])('refuses %s as schema drift', async (_label, entitlements, layout) => {
        mockReadMapping.mockReturnValue({ ...MAPPING, entitlements });
        mockPull.mockResolvedValue(completePull({ manifest: { ...MANIFEST, layout } }));
        const r = await runLegacyAccessPull(INPUT);
        expect(r.refusalReason).toBe('SCHEMA_DRIFT');
        expect(r.refusalDetail).toContain(`"${layout}" entitlement layout`);
        expect(mockMapRows).not.toHaveBeenCalled();
    });

    it('admits a long layout the mapping expects as long', async () => {
        mockReadMapping.mockReturnValue({ ...MAPPING, entitlements: { kind: 'long', column: 'role' } });
        mockPull.mockResolvedValue(completePull({ manifest: { ...MANIFEST, layout: 'long' } }));
        mockMapRows.mockReturnValue(ingestOf([]));
        mockDb.legacyAccount.count.mockResolvedValue(0);
        const r = await runLegacyAccessPull(INPUT);
        expect(r.status).toBe('COMPLETE');
    });

    it('records an ingest fault as its own refusal', async () => {
        mockPull.mockResolvedValue(completePull());
        mockMapRows.mockImplementation(() => {
            throw new LegacyIngestError('DUPLICATE_ACCOUNT_KEY', 'account key "a" appears twice');
        });
        const r = await runLegacyAccessPull(INPUT);
        expect(r).toMatchObject({ refusalReason: 'DUPLICATE_ACCOUNT_KEY', refusalDetail: 'account key "a" appears twice' });
    });

    it('lets any other failure escape, still releasing the lock', async () => {
        mockPull.mockResolvedValue(completePull());
        mockMapRows.mockImplementation(() => {
            throw new TypeError('mapping bug');
        });
        await expect(runLegacyAccessPull(INPUT)).rejects.toThrow('mapping bug');
        expect(mockRelease).toHaveBeenCalledWith(mockDb, 'conn-1', 'lock-token');
        expect(mockDb.legacyAccessSnapshot.create).not.toHaveBeenCalled();
    });

    it('refuses a population past the product cap before storing anything', async () => {
        mockPull.mockResolvedValue(completePull());
        mockMapRows.mockReturnValue(ingestOf(new Array(LEGACY_SNAPSHOT_MAX_ACCOUNTS + 1).fill(null)));
        const r = await runLegacyAccessPull(INPUT);
        expect(r.refusalReason).toBe('CAP_EXCEEDED');
        expect(r.refusalDetail).toContain(`${LEGACY_SNAPSHOT_MAX_ACCOUNTS + 1} accounts exceeds`);
        expect(mockDb.legacyAccount.createMany).not.toHaveBeenCalled();
    });
});

describe('runLegacyAccessPull — storing', () => {
    it('stores every account, marks the snapshot COMPLETE with its hash and the execution PASSED', async () => {
        mockPull.mockResolvedValue(completePull());
        mockMapRows.mockReturnValue(ingestOf([account('a'), account('b')]));
        mockDb.legacyAccount.count.mockResolvedValue(2);

        const r = await runLegacyAccessPull(INPUT);

        expect(r).toEqual({
            executionId: 'exec-1',
            snapshotId: 'snap-1',
            status: 'COMPLETE',
            rowCount: 2,
            payloadHash: 'payload-hash-1',
            refusalReason: null,
            refusalDetail: null,
            overshared: [],
            populationCoverage: 'UNKNOWN',
        });
        const row = mockDb.legacyAccount.createMany.mock.calls[0][0].data[0];
        expect(row).toMatchObject({ tenantId: 'tenant-1', snapshotId: 'snap-1', accountKey: 'a' });
        expect(row.sourceCreatedAt).toEqual(new Date('2026-01-02T00:00:00Z'));
        expect(row).not.toHaveProperty('createdAt');
        expect(mockDb.legacyAccessSnapshot.create.mock.calls[0][0].data).not.toHaveProperty('populationCoverage');
        expect(mockDb.legacyAccessSnapshot.update.mock.calls[0][0].data).toMatchObject({
            status: 'COMPLETE',
            payloadHash: 'payload-hash-1',
            rowCount: 2,
        });
        const exec = executionUpdates()[0];
        expect(exec.status).toBe('PASSED');
        expect(exec).not.toHaveProperty('errorMessage');
        expect(mockDb.integrationConnection.updateMany.mock.calls[0][0].data).toEqual({
            oversharingObservedAt: null,
            oversharingColumns: [],
        });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({
            action: 'LEGACY_ACCESS_SNAPSHOT_PULLED',
            detailsJson: expect.objectContaining({ payloadHash: 'payload-hash-1', rowCount: 2, populationCoverage: 'UNKNOWN' }),
        });
    });

    it('writes accounts in bounded batches', async () => {
        const many = Array.from({ length: 1001 }, (_, i) => account(`k${i}`));
        mockPull.mockResolvedValue(completePull());
        mockMapRows.mockReturnValue(ingestOf(many));
        mockDb.legacyAccount.count.mockResolvedValue(1001);
        await runLegacyAccessPull(INPUT);
        expect(mockDb.legacyAccount.createMany.mock.calls.map((c) => c[0].data.length)).toEqual([500, 500, 1]);
    });

    it('records a complete read of an empty table as COMPLETE, with a NOT_APPLICABLE execution', async () => {
        mockPull.mockResolvedValue(completePull({ rows: [] }));
        mockMapRows.mockReturnValue(ingestOf([]));
        mockDb.legacyAccount.count.mockResolvedValue(0);
        const r = await runLegacyAccessPull(INPUT);
        expect(r).toMatchObject({ status: 'COMPLETE', rowCount: 0 });
        expect(mockDb.legacyAccount.createMany).not.toHaveBeenCalled();
        expect(executionUpdates()[0].status).toBe('NOT_APPLICABLE');
    });

    it('marks the snapshot PARTIAL and the execution ERROR when the database holds fewer rows than were written', async () => {
        mockPull.mockResolvedValue(completePull());
        mockMapRows.mockReturnValue(ingestOf([account('a'), account('b')]));
        mockDb.legacyAccount.count.mockResolvedValue(1);

        const r = await runLegacyAccessPull(INPUT);

        expect(r).toMatchObject({
            status: 'PARTIAL',
            rowCount: 1,
            payloadHash: null,
            refusalReason: 'INTERNAL_ERROR',
            refusalDetail: null,
        });
        const snap = mockDb.legacyAccessSnapshot.update.mock.calls[0][0].data;
        expect(snap).toMatchObject({
            status: 'PARTIAL',
            refusalReason: 'INTERNAL_ERROR',
            refusalDetail: 'wrote 2 accounts but 1 are stored',
            rowCount: 1,
        });
        expect(snap).not.toHaveProperty('payloadHash');
        expect(executionUpdates()[0]).toMatchObject({
            status: 'ERROR',
            errorMessage: 'snapshot row count disagreed with the write',
        });
    });

    it('flags the union of stripped and unmapped columns on the connection, sorted, and reports them', async () => {
        mockPull.mockResolvedValue(completePull({ overshared: ['zeta', 'nickname'] }));
        mockMapRows.mockReturnValue(ingestOf([account('a')], ['nickname', 'alpha']));
        mockDb.legacyAccount.count.mockResolvedValue(1);

        const r = await runLegacyAccessPull(INPUT);

        expect(r.overshared).toEqual(['alpha', 'nickname', 'zeta']);
        const data = mockDb.integrationConnection.updateMany.mock.calls[0][0].data;
        expect(data.oversharingColumns).toEqual(['alpha', 'nickname', 'zeta']);
        expect(data.oversharingObservedAt).toBeInstanceOf(Date);
        expect(mockWarn).toHaveBeenCalledWith(
            'legacy MCP server returned columns the projection did not request',
            expect.objectContaining({ oversharedCount: 3, declaredDeniedCount: 0 })
        );
    });
});

describe('requestLegacyAccessPull', () => {
    const admin = makeRequestContext('ADMIN', { tenantId: 'tenant-1' });

    it('refuses a member who is not an administrator before reading anything', async () => {
        await expect(requestLegacyAccessPull(makeRequestContext('EDITOR'), 'conn-1')).rejects.toThrow();
        expect(mockDb.integrationConnection.findFirst).not.toHaveBeenCalled();
        expect(mockEnqueue).not.toHaveBeenCalled();
    });

    it('answers 404 for a connection the tenant does not hold, and enqueues nothing', async () => {
        mockDb.integrationConnection.findFirst.mockResolvedValue(null);
        await expect(requestLegacyAccessPull(admin, 'conn-x')).rejects.toMatchObject({ status: 404 });
        expect(mockDb.integrationConnection.findFirst.mock.calls[0][0].where).toEqual({ id: 'conn-x', tenantId: 'tenant-1' });
        expect(mockEnqueue).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('enqueues the pull and records who asked and the job it became', async () => {
        mockDb.integrationConnection.findFirst.mockResolvedValue({ id: 'conn-1' });
        mockEnqueue.mockResolvedValue({ id: 'job-9' });

        const r = await requestLegacyAccessPull(admin, 'conn-1');

        expect(r).toEqual({ jobId: 'job-9' });
        expect(mockEnqueue).toHaveBeenCalledWith('legacy-access-pull', { tenantId: 'tenant-1', connectionId: 'conn-1' });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({
            entityType: 'IntegrationConnection',
            entityId: 'conn-1',
            action: 'LEGACY_ACCESS_PULL_REQUESTED',
            detailsJson: expect.objectContaining({ jobId: 'job-9', requestedByUserId: admin.userId }),
        });
    });

    it('records null rather than omitting a job id or requester the queue and context did not give', async () => {
        mockDb.integrationConnection.findFirst.mockResolvedValue({ id: 'conn-1' });
        mockEnqueue.mockResolvedValue({});
        const anonymous = { ...admin, userId: undefined } as unknown as typeof admin;

        const r = await requestLegacyAccessPull(anonymous, 'conn-1');

        expect(r).toEqual({ jobId: undefined });
        expect(mockLogEvent.mock.calls[0][2].detailsJson).toMatchObject({ jobId: null, requestedByUserId: null });
    });
});
