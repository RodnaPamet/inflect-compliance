/**
 * A member's Work IQ sign-in over a fake store and fake Entra calls: which
 * connection makes Work IQ available, who may connect, how a consent round
 * trip ends (each refusal by its outcome and code, nothing stored), how a run
 * claims the staged token, and why a run's on-behalf-of token is refused.
 */
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
    runInGlobalContext: (fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/lib/security/tenant-sealed', () => ({
    openTenantSecret: (...a: unknown[]) => mockOpenSecret(...a),
}));
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...a: unknown[]) => mockLogEvent(...a),
}));
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/work-iq-consent', () => ({
    ...jest.requireActual('@/app-layer/integrations/providers/microsoft-agent-365/work-iq-consent'),
    exchangeWorkIqCode: (...a: unknown[]) => mockExchange(...a),
    buildWorkIqAuthorizeUrl: (input: { clientId: string; scope: string }) =>
        `https://login.example.test/authorize?client_id=${input.clientId}&scope=${input.scope}`,
}));
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/work-iq-obo', () => ({
    requestWorkIqOboToken: (...a: unknown[]) => mockObo(...a),
}));
jest.mock('@/app-layer/usecases/agent-entra-identity', () => ({
    readAgent365Connection: (...a: unknown[]) => mockReadConnection(...a),
    resolveOwnerSponsor: (...a: unknown[]) => mockSponsor(...a),
}));

import { makeRequestContext } from '../helpers/make-context';
import {
    claimWorkIqAtAdmission,
    claimWorkIqTokenForRun,
    completeWorkIqConsent,
    deleteExpiredWorkIqTokens,
    disconnectWorkIq,
    getWorkIqStatus,
    readWorkIqClient,
    runMayClaimWorkIq,
    startWorkIqConsent,
    tenantDb,
    workIqTokenForRun,
} from '@/app-layer/usecases/agent-365-work-iq';
import type { PrismaTx } from '@/lib/db-context';

const mockOpenSecret = jest.fn();
const mockLogEvent = jest.fn();
const mockExchange = jest.fn();
const mockObo = jest.fn();
const mockReadConnection = jest.fn();
const mockSponsor = jest.fn();

const connFindMany = jest.fn();
const tokenDeleteMany = jest.fn();
const tokenFindFirst = jest.fn();
const tokenCreate = jest.fn();
const tokenUpdateMany = jest.fn();
const grantFindMany = jest.fn();
const runFindFirst = jest.fn();
const identityFindFirst = jest.fn();

const mockDb = {
    integrationConnection: { findMany: connFindMany },
    agent365WorkIqToken: {
        deleteMany: tokenDeleteMany,
        findFirst: tokenFindFirst,
        create: tokenCreate,
        updateMany: tokenUpdateMany,
    },
    registeredAgentTool: { findMany: grantFindMany },
    workflowRun: { findFirst: runFindFirst },
    agentEntraIdentity: { findFirst: identityFindFirst },
};
const tx = mockDb as unknown as PrismaTx;

const ENTRA_TENANT = '11111111-1111-4111-8111-111111111111';
const BLUEPRINT = '22222222-2222-4222-8222-222222222222';
const WORK_IQ_CLIENT = '33333333-3333-4333-8333-333333333333';
const MEMBER_OID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-12-20T10:00:00Z');

const person = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-maria' });

function goodConnectionRow(overrides: Record<string, unknown> = {}) {
    return {
        id: 'conn-1',
        configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT, workIqClientId: WORK_IQ_CLIENT },
        secretEncrypted: 'sealed',
        ...overrides,
    };
}

function sealedSecrets(value: Record<string, unknown>) {
    mockOpenSecret.mockResolvedValue(JSON.stringify(value));
}

beforeEach(() => {
    jest.resetAllMocks();
    mockLogEvent.mockResolvedValue(undefined);
    tokenDeleteMany.mockResolvedValue({ count: 0 });
});

describe('readWorkIqClient', () => {
    const read = () => readWorkIqClient(tenantDb(person), 'tenant-1');

    it('is NO_CONNECTION with no enabled Agent 365 connection and AMBIGUOUS_CONNECTION with two', async () => {
        connFindMany.mockResolvedValueOnce([]);
        await expect(read()).resolves.toEqual({ ok: false, availability: 'NO_CONNECTION' });
        connFindMany.mockResolvedValueOnce([goodConnectionRow(), goodConnectionRow({ id: 'conn-2' })]);
        await expect(read()).resolves.toEqual({ ok: false, availability: 'AMBIGUOUS_CONNECTION' });
    });

    it('is NOT_CONFIGURED when the connection names no Work IQ app, including a connection with no config', async () => {
        connFindMany.mockResolvedValueOnce([goodConnectionRow({ configJson: null })]);
        await expect(read()).resolves.toEqual({ ok: false, availability: 'NOT_CONFIGURED' });
        expect(mockOpenSecret).not.toHaveBeenCalled();
    });

    it('is NOT_CONFIGURED with no stored secret, or a secret without the Work IQ app secret', async () => {
        connFindMany.mockResolvedValueOnce([goodConnectionRow({ secretEncrypted: null })]);
        await expect(read()).resolves.toEqual({ ok: false, availability: 'NOT_CONFIGURED' });
        connFindMany.mockResolvedValueOnce([goodConnectionRow()]);
        sealedSecrets({ clientSecret: 'blueprint-only' }); // pragma: allowlist secret
        await expect(read()).resolves.toEqual({ ok: false, availability: 'NOT_CONFIGURED' });
    });

    it('is CONNECTION_UNREADABLE when the secret does not open or parse', async () => {
        connFindMany.mockResolvedValueOnce([goodConnectionRow()]);
        mockOpenSecret.mockResolvedValueOnce('not json');
        await expect(read()).resolves.toEqual({ ok: false, availability: 'CONNECTION_UNREADABLE' });
    });

    it('is CONNECTION_UNREADABLE when a secret is present but an id is not a GUID', async () => {
        connFindMany.mockResolvedValueOnce([goodConnectionRow({ configJson: { tenantId: 'contoso', clientId: BLUEPRINT, workIqClientId: WORK_IQ_CLIENT } })]);
        sealedSecrets({ workIqClientSecret: 'wiq-secret' }); // pragma: allowlist secret
        await expect(read()).resolves.toEqual({ ok: false, availability: 'CONNECTION_UNREADABLE' });
    });

    it('answers the client, trimmed, with the default user scope for the blueprint', async () => {
        connFindMany.mockResolvedValueOnce([goodConnectionRow({ configJson: { tenantId: ` ${ENTRA_TENANT} `, clientId: BLUEPRINT, workIqClientId: WORK_IQ_CLIENT } })]);
        sealedSecrets({ workIqClientSecret: ' wiq-secret ' }); // pragma: allowlist secret
        const out = await read();
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        expect(out.client).toMatchObject({
            connectionId: 'conn-1',
            entraTenantId: ENTRA_TENANT,
            blueprintAppId: BLUEPRINT,
            clientId: WORK_IQ_CLIENT,
            clientSecret: 'wiq-secret', // pragma: allowlist secret
        });
        expect(out.client.scope).toContain(BLUEPRINT);
    });
});

describe('getWorkIqStatus', () => {
    it('reports the availability, the staged expiry and that a person with write may connect', async () => {
        connFindMany.mockResolvedValue([]);
        tokenFindFirst.mockResolvedValue({ expiresAt: new Date('2026-12-20T11:00:00Z') });
        const status = await getWorkIqStatus(person, NOW);
        expect(status).toEqual({
            availability: 'NO_CONNECTION',
            staged: { expiresAt: '2026-12-20T11:00:00.000Z' },
            mayConnect: true,
        });
        expect(tokenDeleteMany.mock.calls[0][0].where).toMatchObject({ userId: 'user-maria', runId: null, expiresAt: { lte: NOW } });
    });

    it('never offers connecting to an API key, and reports AVAILABLE with nothing staged', async () => {
        connFindMany.mockResolvedValue([goodConnectionRow()]);
        sealedSecrets({ workIqClientSecret: 'wiq-secret' }); // pragma: allowlist secret
        tokenFindFirst.mockResolvedValue(null);
        const key = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-maria', apiKeyId: 'key-1' });
        await expect(getWorkIqStatus(key, NOW)).resolves.toEqual({ availability: 'AVAILABLE', staged: null, mayConnect: false });
    });
});

describe('startWorkIqConsent', () => {
    const input = { redirectUri: 'https://app.example.test/cb', state: 's', codeChallenge: 'c' };

    it('refuses an agent by name', async () => {
        const agent = makeRequestContext('ADMIN', { tenantId: 'tenant-1', agentId: 'agent-1' });
        await expect(startWorkIqConsent(agent, input)).rejects.toMatchObject({
            status: 403,
            details: { reason: 'WORK_IQ_NOT_A_PERSON' },
        });
    });

    it('refuses with the availability when Work IQ is not set up', async () => {
        connFindMany.mockResolvedValue([]);
        await expect(startWorkIqConsent(person, input)).rejects.toMatchObject({
            status: 400,
            details: { reason: 'WORK_IQ_NOT_AVAILABLE', availability: 'NO_CONNECTION' },
        });
    });

    it('builds the sign-in URL from the connection\'s own app', async () => {
        connFindMany.mockResolvedValue([goodConnectionRow()]);
        sealedSecrets({ workIqClientSecret: 'wiq-secret' }); // pragma: allowlist secret
        const out = await startWorkIqConsent(person, input);
        expect(out.authorizeUrl).toContain(`client_id=${WORK_IQ_CLIENT}`);
    });
});

describe('completeWorkIqConsent', () => {
    const input = { code: 'code', codeVerifier: 'verifier', redirectUri: 'https://app.example.test/cb' };

    function available() {
        connFindMany.mockResolvedValue([goodConnectionRow()]);
        sealedSecrets({ workIqClientSecret: 'wiq-secret' }); // pragma: allowlist secret
    }

    function failureLogged(outcome: string, code: string) {
        const entry = mockLogEvent.mock.calls[0][2];
        expect(entry.action).toBe('AGENT365_WORK_IQ_CONNECT_FAILED');
        expect(entry.detailsJson.after).toEqual({ outcome, code });
        expect(tokenCreate).not.toHaveBeenCalled();
    }

    it('is not_available, audited with the availability, when Work IQ is not set up', async () => {
        connFindMany.mockResolvedValue([]);
        await expect(completeWorkIqConsent(person, input)).resolves.toBe('not_available');
        failureLogged('not_available', 'NO_CONNECTION');
        expect(mockExchange).not.toHaveBeenCalled();
    });

    it('maps an exchange refusal to its outcome', async () => {
        available();
        mockExchange.mockResolvedValue({ ok: false, refusal: 'CONSENT_REQUIRED' });
        await expect(completeWorkIqConsent(person, input)).resolves.toBe('consent_required');
        failureLogged('consent_required', 'CONSENT_REQUIRED');
    });

    it('is no_directory_match when the member has no account in the directory sync', async () => {
        available();
        mockExchange.mockResolvedValue({ ok: true, objectId: MEMBER_OID, accessToken: 't', expiresAt: NOW });
        mockSponsor.mockResolvedValue({ ok: false, reason: 'OWNER_NOT_IN_DIRECTORY' });
        await expect(completeWorkIqConsent(person, input)).resolves.toBe('no_directory_match');
        failureLogged('no_directory_match', 'OWNER_NOT_IN_DIRECTORY');
    });

    it('is not_your_account when the signed-in account is somebody else\'s', async () => {
        available();
        mockExchange.mockResolvedValue({ ok: true, objectId: MEMBER_OID, accessToken: 't', expiresAt: NOW });
        mockSponsor.mockResolvedValue({ ok: true, sponsorObjectId: '55555555-5555-4555-8555-555555555555' });
        await expect(completeWorkIqConsent(person, input)).resolves.toBe('not_your_account');
        failureLogged('not_your_account', 'ACCOUNT_IS_NOT_THE_MEMBERS');
    });

    it('stages the member\'s own token, replacing a staged one, and audits the connection', async () => {
        available();
        const expiresAt = new Date('2026-12-20T11:00:00Z');
        mockExchange.mockResolvedValue({ ok: true, objectId: MEMBER_OID, accessToken: 'member-token', expiresAt });
        mockSponsor.mockResolvedValue({ ok: true, sponsorObjectId: MEMBER_OID.toUpperCase() });
        tokenCreate.mockResolvedValue({ id: 'tok-1', expiresAt });
        await expect(completeWorkIqConsent(person, input)).resolves.toBe('connected');
        expect(tokenDeleteMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-1', userId: 'user-maria', runId: null });
        expect(tokenCreate.mock.calls[0][0].data).toMatchObject({
            connectionId: 'conn-1',
            entraObjectId: MEMBER_OID,
            tokenEncrypted: 'member-token',
        });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({ action: 'AGENT365_WORK_IQ_CONNECTED', entityId: 'tok-1' });
    });
});

describe('disconnectWorkIq', () => {
    it('refuses an API key by name', async () => {
        const key = makeRequestContext('ADMIN', { apiKeyId: 'key-1' });
        await expect(disconnectWorkIq(key)).rejects.toMatchObject({ status: 403, details: { reason: 'WORK_IQ_NOT_A_PERSON' } });
    });

    it('audits a removal and writes nothing when there was nothing staged', async () => {
        tokenDeleteMany.mockResolvedValueOnce({ count: 1 });
        await expect(disconnectWorkIq(person)).resolves.toEqual({ removed: true });
        expect(mockLogEvent.mock.calls[0][2].action).toBe('AGENT365_WORK_IQ_DISCONNECTED');
        tokenDeleteMany.mockResolvedValueOnce({ count: 0 });
        await expect(disconnectWorkIq(person)).resolves.toEqual({ removed: false });
        expect(mockLogEvent).toHaveBeenCalledTimes(1);
    });
});

describe('claimWorkIqTokenForRun', () => {
    const who = { tenantId: 'tenant-1', userId: 'user-maria' };

    it('is NOT_CONNECTED with nothing staged', async () => {
        tokenFindFirst.mockResolvedValue(null);
        await expect(claimWorkIqTokenForRun(tx, who, 'run-1', NOW)).resolves.toEqual({ ok: false, reason: 'NOT_CONNECTED' });
    });

    it('is EXPIRED when the conditional claim takes nothing', async () => {
        tokenFindFirst.mockResolvedValue({ id: 'tok-1', expiresAt: NOW });
        tokenUpdateMany.mockResolvedValue({ count: 0 });
        await expect(claimWorkIqTokenForRun(tx, who, 'run-1', NOW)).resolves.toEqual({ ok: false, reason: 'EXPIRED' });
    });

    it('is RUN_ALREADY_HOLDS_ONE on a unique violation and rethrows any other failure', async () => {
        tokenFindFirst.mockResolvedValue({ id: 'tok-1', expiresAt: NOW });
        tokenUpdateMany.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
        await expect(claimWorkIqTokenForRun(tx, who, 'run-1', NOW)).resolves.toEqual({ ok: false, reason: 'RUN_ALREADY_HOLDS_ONE' });
        tokenUpdateMany.mockRejectedValueOnce(new Error('db down'));
        await expect(claimWorkIqTokenForRun(tx, who, 'run-1', NOW)).rejects.toThrow('db down');
    });

    it('claims the staged token for the run', async () => {
        const expiresAt = new Date('2026-12-20T11:00:00Z');
        tokenFindFirst.mockResolvedValue({ id: 'tok-1', expiresAt });
        tokenUpdateMany.mockResolvedValue({ count: 1 });
        await expect(claimWorkIqTokenForRun(tx, who, 'run-1', NOW)).resolves.toEqual({ ok: true, expiresAt });
        expect(tokenUpdateMany.mock.calls[0][0].data).toEqual({ runId: 'run-1', claimedAt: NOW });
    });
});

describe('runMayClaimWorkIq', () => {
    it('admits only a run the member starts by hand as an agent', () => {
        expect(runMayClaimWorkIq({ agentId: 'agent-1' }, {})).toBe(true);
        expect(runMayClaimWorkIq({ agentId: 'agent-1', actorType: 'USER' }, { profileTrigger: 'ASK' })).toBe(true);
        expect(runMayClaimWorkIq({}, {})).toBe(false);
        expect(runMayClaimWorkIq({ agentId: 'agent-1', apiKeyId: 'key-1' }, {})).toBe(false);
        expect(runMayClaimWorkIq({ agentId: 'agent-1', actorType: 'JOB' }, {})).toBe(false);
        expect(runMayClaimWorkIq({ agentId: 'agent-1' }, { parentExecutionId: 'exec-1' })).toBe(false);
        expect(runMayClaimWorkIq({ agentId: 'agent-1' }, { profileTrigger: 'AUTOMATION' })).toBe(false);
        expect(runMayClaimWorkIq({ agentId: 'agent-1' }, { profileTrigger: 'DELEGATION' })).toBe(false);
    });
});

describe('claimWorkIqAtAdmission', () => {
    const who = { tenantId: 'tenant-1', userId: 'user-maria', agentId: 'agent-1' };

    it('is NO_WORK_IQ_GRANT for a run with no agent', async () => {
        await expect(claimWorkIqAtAdmission(tx, { tenantId: 'tenant-1', userId: 'user-maria' }, 'run-1', NOW)).resolves.toBe('NO_WORK_IQ_GRANT');
        expect(grantFindMany).not.toHaveBeenCalled();
    });

    it('is NO_WORK_IQ_GRANT when no grant names an external connection', async () => {
        grantFindMany.mockResolvedValue([{ toolName: 'mcp__nope' }]);
        await expect(claimWorkIqAtAdmission(tx, who, 'run-1', NOW)).resolves.toBe('NO_WORK_IQ_GRANT');
        expect(connFindMany).not.toHaveBeenCalled();
    });

    it('is NO_WORK_IQ_GRANT when the granted connection is not a Work IQ server', async () => {
        grantFindMany.mockResolvedValue([{ toolName: 'mcp__conn-9__fetch' }]);
        connFindMany.mockResolvedValue([{ configJson: null }, { configJson: { url: 'https://mcp.example.test/' } }]);
        await expect(claimWorkIqAtAdmission(tx, who, 'run-1', NOW)).resolves.toBe('NO_WORK_IQ_GRANT');
    });

    it('claims, or names the claim refusal, when the agent holds a Work IQ grant', async () => {
        grantFindMany.mockResolvedValue([{ toolName: 'mcp__conn-9__fetch' }, { toolName: 'mcp__conn-9__search' }]);
        connFindMany.mockResolvedValue([{ configJson: { url: 'https://workiq.svc.cloud.microsoft/mcp' } }]);
        tokenFindFirst.mockResolvedValueOnce({ id: 'tok-1', expiresAt: NOW });
        tokenUpdateMany.mockResolvedValueOnce({ count: 1 });
        await expect(claimWorkIqAtAdmission(tx, who, 'run-1', NOW)).resolves.toBe('CLAIMED');
        expect(connFindMany.mock.calls[0][0].where.id).toEqual({ in: ['conn-9'] });
        tokenFindFirst.mockResolvedValueOnce(null);
        await expect(claimWorkIqAtAdmission(tx, who, 'run-1', NOW)).resolves.toBe('NOT_CONNECTED');
    });
});

describe('workIqTokenForRun', () => {
    const member = { tokenEncrypted: 'member-token', entraObjectId: MEMBER_OID, expiresAt: new Date('2026-12-20T11:00:00Z') };
    const identity = { state: 'ACTIVE', connectionId: 'conn-1', entraTenantId: ENTRA_TENANT, blueprintAppId: BLUEPRINT, entraAppId: 'agent-app' };

    it('is NO_MEMBER_TOKEN when the run holds no live token', async () => {
        tokenFindFirst.mockResolvedValue(null);
        await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({ ok: false, refusal: 'NO_MEMBER_TOKEN' });
    });

    it('is RUN_HAS_NO_AGENT for a missing run and for a run with no agent', async () => {
        tokenFindFirst.mockResolvedValue(member);
        runFindFirst.mockResolvedValueOnce(null);
        await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({ ok: false, refusal: 'RUN_HAS_NO_AGENT' });
        runFindFirst.mockResolvedValueOnce({ agentId: null });
        await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({ ok: false, refusal: 'RUN_HAS_NO_AGENT' });
    });

    it('is AGENT_IDENTITY_NOT_ACTIVE without an identity, with a pending one, or with no app id', async () => {
        tokenFindFirst.mockResolvedValue(member);
        runFindFirst.mockResolvedValue({ agentId: 'agent-1' });
        for (const row of [null, { ...identity, state: 'PENDING' }, { ...identity, entraAppId: null }]) {
            identityFindFirst.mockResolvedValueOnce(row);
            await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({ ok: false, refusal: 'AGENT_IDENTITY_NOT_ACTIVE' });
        }
    });

    function readable() {
        tokenFindFirst.mockResolvedValue(member);
        runFindFirst.mockResolvedValue({ agentId: 'agent-1' });
        identityFindFirst.mockResolvedValue(identity);
    }

    it('prefixes a connection refusal with CONNECTION_', async () => {
        readable();
        mockReadConnection.mockResolvedValue({ ok: false, reason: 'CONNECTION_UNREADABLE' });
        await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({ ok: false, refusal: 'CONNECTION_CONNECTION_UNREADABLE' });
    });

    it('is CONNECTION_NOT_THE_IDENTITYS when the connection names another tenant or blueprint', async () => {
        readable();
        mockReadConnection.mockResolvedValueOnce({ ok: true, connection: { entraTenantId: '99999999-9999-4999-8999-999999999999', blueprintAppId: BLUEPRINT, clientSecret: 'x' } });
        await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({ ok: false, refusal: 'CONNECTION_NOT_THE_IDENTITYS' });
        mockReadConnection.mockResolvedValueOnce({ ok: true, connection: { entraTenantId: ENTRA_TENANT, blueprintAppId: '99999999-9999-4999-8999-999999999999', clientSecret: 'x' } });
        await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({ ok: false, refusal: 'CONNECTION_NOT_THE_IDENTITYS' });
        expect(mockObo).not.toHaveBeenCalled();
    });

    it('passes an exchange failure through, and answers the exchanged token on success', async () => {
        readable();
        mockReadConnection.mockResolvedValue({ ok: true, connection: { entraTenantId: ENTRA_TENANT.toUpperCase(), blueprintAppId: BLUEPRINT, clientSecret: 'blueprint-secret' } }); // pragma: allowlist secret
        mockObo.mockResolvedValueOnce({ ok: false, transient: 'RATE_LIMITED' });
        await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({ ok: false, transient: 'RATE_LIMITED' });
        mockObo.mockResolvedValueOnce({ ok: true, token: 'obo-token' });
        await expect(workIqTokenForRun(person, 'run-1', NOW)).resolves.toEqual({
            ok: true,
            token: 'obo-token',
            memberObjectId: MEMBER_OID,
            memberTokenExpiresAt: member.expiresAt,
        });
        expect(mockObo.mock.calls[1][0]).toMatchObject({ agentAppId: 'agent-app', memberAccessToken: 'member-token', memberObjectId: MEMBER_OID });
    });
});

describe('deleteExpiredWorkIqTokens', () => {
    it('deletes every expired token across tenants and answers the count', async () => {
        tokenDeleteMany.mockResolvedValue({ count: 3 });
        await expect(deleteExpiredWorkIqTokens(NOW)).resolves.toBe(3);
        expect(tokenDeleteMany.mock.calls[0][0]).toEqual({ where: { expiresAt: { lte: NOW } } });
    });
});
