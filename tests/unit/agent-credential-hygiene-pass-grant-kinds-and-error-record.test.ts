/**
 * The credential-hygiene pass over a fake transaction: how each stored MCP
 * connection secret is read into a grant kind, which keys are outside the
 * agent population, that a closed prior is never closed again, and how a pass
 * that throws is recorded (and survives its record failing to write too).
 */
const mockRunInTenantContext = jest.fn();
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (...args: unknown[]) => mockRunInTenantContext(...args),
}));
const mockOpenTenantSecret = jest.fn();
jest.mock('@/lib/security/tenant-sealed', () => ({
    openTenantSecret: (...args: unknown[]) => mockOpenTenantSecret(...args),
}));
const mockResolveMcpCredentials = jest.fn();
jest.mock('@/app-layer/integrations/mcp/token', () => ({
    resolveMcpCredentials: (...args: unknown[]) => mockResolveMcpCredentials(...args),
}));
jest.mock('@/app-layer/integrations/providers/mcp-server-provider', () => ({
    MCP_SERVER_PROVIDER_ID: 'mcp-server',
}));
const mockCreateFinding = jest.fn();
jest.mock('@/app-layer/repositories/FindingRepository', () => ({
    FindingRepository: { create: (...args: unknown[]) => mockCreateFinding(...args) },
}));
const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));
const mockLoggerError = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: (...args: unknown[]) => mockLoggerError(...args) },
}));
const mockRecordHygiene = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordAgentCredentialHygiene: (...args: unknown[]) => mockRecordHygiene(...args),
}));

import { runAgentCredentialHygiene } from '@/app-layer/usecases/agent-credential-hygiene';

const NOW = new Date('2026-11-02T06:00:00Z');
const DAY = 86_400_000;

interface ConnRow {
    id: string;
    name: string;
    configJson: unknown;
    secretEncrypted: string | null;
    ownerUserId: string | null;
}
interface KeyRow {
    id: string;
    name: string;
    keyPrefix: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    expiresAt: Date | null;
    revokedAt: Date | null;
    agentId: string | null;
    createdById: string;
    scopes: unknown;
}
interface FindingRow {
    id: string;
    sourceRef: string;
    status: string;
    title: string;
}

function fakeDb(opts: {
    keys?: KeyRow[];
    connections?: ConnRow[];
    open?: Array<{ id: string; sourceRef: string }>;
    existing?: FindingRow[];
}) {
    const findingFindMany = jest
        .fn()
        .mockResolvedValueOnce(opts.open ?? [])
        .mockResolvedValueOnce(opts.existing ?? []);
    return {
        tenantSecuritySettings: { findUnique: jest.fn().mockResolvedValue(null) },
        tenantApiKey: { findMany: jest.fn().mockResolvedValue(opts.keys ?? []) },
        integrationConnection: { findMany: jest.fn().mockResolvedValue(opts.connections ?? []) },
        finding: { findMany: findingFindMany, update: jest.fn() },
        tenantMembership: { findMany: jest.fn().mockResolvedValue([]) },
        registeredAgent: { findMany: jest.fn().mockResolvedValue([]) },
        integrationExecution: { create: jest.fn().mockResolvedValue({ id: 'exec-1' }) },
    };
}

/** Route the pass's transaction and its record to the given fakes. */
function useDb(db: ReturnType<typeof fakeDb>) {
    mockRunInTenantContext.mockImplementation((_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
}

function conn(id: string, configJson: unknown, secretEncrypted: string | null): ConnRow {
    return { id, name: `Maria server ${id}`, configJson, secretEncrypted, ownerUserId: null };
}

function executionResult(db: ReturnType<typeof fakeDb>) {
    const [[arg]] = db.integrationExecution.create.mock.calls as Array<
        [{ data: { status: string; jobRunId: string | null; resultJson: Record<string, unknown> } }]
    >;
    return arg.data;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockResolveMcpCredentials.mockReturnValue(null);
    mockCreateFinding.mockResolvedValue({ id: 'finding-new' });
});

describe('grant kind of a stored MCP connection', () => {
    it('reads a secret that parses to a non-object as unreadable, and names it skipped', async () => {
        mockOpenTenantSecret.mockResolvedValue('[1,2]');
        const db = fakeDb({ connections: [conn('c-array', { url: 'https://mcp.example.com' }, 'sealed')] });
        useDb(db);

        const result = await runAgentCredentialHygiene({ tenantId: 'tenant-1', now: NOW });

        expect(result.status).toBe('PARTIAL');
        expect(executionResult(db).resultJson.skipped).toEqual([
            { connectionId: 'c-array', reason: 'GRANT_KIND_UNRESOLVED' },
        ]);
        expect(mockResolveMcpCredentials).not.toHaveBeenCalled();
    });

    it('judges a connection with no secret and no configuration object, raising nothing', async () => {
        const db = fakeDb({ connections: [conn('c-bare', null, null)] });
        useDb(db);

        const result = await runAgentCredentialHygiene({ tenantId: 'tenant-1', now: NOW, jobRunId: 'run-7' });

        expect(mockOpenTenantSecret).not.toHaveBeenCalled();
        expect(mockResolveMcpCredentials).toHaveBeenCalledWith({}, {});
        expect(result).toMatchObject({ status: 'PASSED', connections: 1, opened: 0 });
        expect(executionResult(db)).toMatchObject({ status: 'PASSED', jobRunId: 'run-7' });
        expect(executionResult(db).resultJson.skipped).toEqual([]);
    });

    it('judges a static authorization header, and a blank one, without raising a finding', async () => {
        mockOpenTenantSecret
            .mockResolvedValueOnce(JSON.stringify({ authorization: 'Bearer petar-token' }))
            .mockResolvedValueOnce(JSON.stringify({ authorization: '   ' }));
        const db = fakeDb({
            connections: [conn('c-header', ['not', 'an', 'object'], 's1'), conn('c-blank', {}, 's2')],
        });
        useDb(db);

        const result = await runAgentCredentialHygiene({ tenantId: 'tenant-1', now: NOW });

        expect(mockResolveMcpCredentials).toHaveBeenNthCalledWith(1, {}, { authorization: 'Bearer petar-token' });
        expect(mockResolveMcpCredentials).toHaveBeenNthCalledWith(2, {}, { authorization: '   ' });
        expect(result).toMatchObject({ status: 'PASSED', connections: 2, opened: 0 });
        expect(mockCreateFinding).not.toHaveBeenCalled();
    });

    it('raises the app-only finding for an unowned connection the resolver calls app-only', async () => {
        mockOpenTenantSecret.mockResolvedValue(JSON.stringify({ clientSecret: 'x' }));
        mockResolveMcpCredentials.mockReturnValue({ kind: 'app-only' });
        const db = fakeDb({ connections: [conn('c-app', { url: 'https://mcp.example.com' }, 'sealed')] });
        useDb(db);

        const result = await runAgentCredentialHygiene({ tenantId: 'tenant-1', now: NOW });

        expect(result.opened).toBe(1);
        expect(mockCreateFinding).toHaveBeenCalledWith(
            db,
            expect.anything(),
            expect.objectContaining({
                sourceRef: 'CONNECTION_APP_ONLY_NO_OWNER:connection:c-app',
                assigneeUserId: null,
            }),
        );
    });
});

describe('keys outside the agent population', () => {
    it('counts a key bound to no agent with non-array scopes as another live key', async () => {
        const db = fakeDb({
            keys: [
                {
                    id: 'k-ci',
                    name: 'Georgi CI',
                    keyPrefix: 'iflk_ci',
                    createdAt: new Date(NOW.getTime() - 400 * DAY),
                    lastUsedAt: null,
                    expiresAt: null,
                    revokedAt: null,
                    agentId: null,
                    createdById: 'user-georgi',
                    scopes: { notAnArray: true },
                },
            ],
        });
        useDb(db);

        const result = await runAgentCredentialHygiene({ tenantId: 'tenant-1', now: NOW });

        expect(result).toMatchObject({ status: 'NOT_APPLICABLE', refusal: 'NO_AGENT_CREDENTIALS', agentKeys: 0 });
        expect(executionResult(db).resultJson.population).toEqual({
            agentKeys: 0,
            otherLiveKeys: 1,
            mcpServerConnections: 0,
        });
        expect(mockCreateFinding).not.toHaveBeenCalled();
    });
});

describe('resolution', () => {
    it('does not close again a finding the reconcile read finds already CLOSED', async () => {
        const ref = 'KEY_NO_EXPIRY:api_key:k-gone';
        const db = fakeDb({
            connections: [conn('c-bare', null, null)],
            open: [{ id: 'f-1', sourceRef: ref }],
            existing: [{ id: 'f-1', sourceRef: ref, status: 'CLOSED', title: 'old' }],
        });
        useDb(db);

        const result = await runAgentCredentialHygiene({ tenantId: 'tenant-1', now: NOW });

        expect(result.resolved).toBe(0);
        expect(db.finding.update).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });
});

describe('a pass that throws', () => {
    it('records an ERROR row carrying the message and the job run', async () => {
        const create = jest.fn().mockResolvedValue({ id: 'exec-err' });
        mockRunInTenantContext
            .mockRejectedValueOnce(new Error('settings read failed'))
            .mockImplementationOnce((_ctx: unknown, fn: (tx: unknown) => unknown) =>
                fn({ integrationExecution: { create } }),
            );

        const result = await runAgentCredentialHygiene({ tenantId: 'tenant-1', jobRunId: 'run-9' });

        expect(result).toMatchObject({ status: 'ERROR', refusal: null, executionId: 'exec-err', opened: 0 });
        const [[arg]] = create.mock.calls as Array<[{ data: { jobRunId: string; resultJson: { detail: string } } }]>;
        expect(arg.data.jobRunId).toBe('run-9');
        expect(arg.data.resultJson.detail).toBe('The pass could not run to completion: settings read failed');
        expect(mockLoggerError).toHaveBeenCalledWith(
            'agent credential hygiene pass threw',
            expect.objectContaining({ errorMessage: 'settings read failed' }),
        );
        expect(mockRecordHygiene).toHaveBeenCalledWith({ outcome: 'error', opened: 0, reopened: 0, resolved: 0 });
    });

    it('records a non-Error throw by its string form, with no job run', async () => {
        const create = jest.fn().mockResolvedValue({ id: 'exec-str' });
        mockRunInTenantContext
            .mockRejectedValueOnce('lock timeout')
            .mockImplementationOnce((_ctx: unknown, fn: (tx: unknown) => unknown) =>
                fn({ integrationExecution: { create } }),
            );

        const result = await runAgentCredentialHygiene({ tenantId: 'tenant-1' });

        expect(result.executionId).toBe('exec-str');
        const [[arg]] = create.mock.calls as Array<[{ data: { jobRunId: string | null; resultJson: { detail: string } } }]>;
        expect(arg.data.jobRunId).toBeNull();
        expect(arg.data.resultJson.detail).toBe('The pass could not run to completion: lock timeout');
        expect(mockLoggerError).toHaveBeenCalledWith(
            'agent credential hygiene pass threw',
            expect.objectContaining({ errorMessage: 'non-Error thrown' }),
        );
    });

    it('returns ERROR with no execution id when the record cannot be written either', async () => {
        mockRunInTenantContext
            .mockRejectedValueOnce(new Error('first'))
            .mockRejectedValueOnce(new Error('write refused'));

        const first = await runAgentCredentialHygiene({ tenantId: 'tenant-1' });

        expect(first).toMatchObject({ status: 'ERROR', executionId: null });
        expect(mockLoggerError).toHaveBeenLastCalledWith(
            'agent credential hygiene pass threw and its record could not be written',
            expect.objectContaining({ errorMessage: 'write refused' }),
        );

        mockRunInTenantContext.mockRejectedValueOnce(new Error('again')).mockRejectedValueOnce(42);
        const second = await runAgentCredentialHygiene({ tenantId: 'tenant-1' });

        expect(second.executionId).toBeNull();
        expect(mockLoggerError).toHaveBeenLastCalledWith(
            'agent credential hygiene pass threw and its record could not be written',
            expect.objectContaining({ errorMessage: 'non-Error thrown' }),
        );
    });
});
