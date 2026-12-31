/**
 * The MCP door's refusals that the route tests do not reach (`src/lib/mcp/auth.ts`).
 *
 * The functions under test are the REAL ones. The key lookups, the register,
 * the principal resolution and the per-request reads are mocked so each test
 * can put one fact in front of the gate and read what it decides: which status,
 * which message, and which audit row. The exchanged tokens are minted with the
 * real signer, so the token path's own checks run as they do in production.
 */
import { NextRequest } from 'next/server';

import { strictMock } from '../../helpers/strict-mock';

jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: jest.fn(async () => undefined),
    }),
);
jest.mock('@/lib/auth/api-key-auth', () => ({
    ...jest.requireActual('@/lib/auth/api-key-auth'),
    verifyApiKey: jest.fn(),
    resolveApiKeyById: jest.fn(),
}));
jest.mock('@/lib/agentic/agent-registration-gate', () => ({
    ...jest.requireActual('@/lib/agentic/agent-registration-gate'),
    assertRegisteredAgent: jest.fn(),
    evaluateAgentRegistration: jest.fn(),
}));
jest.mock('@/lib/agentic/agent-authority', () => ({
    ...jest.requireActual('@/lib/agentic/agent-authority'),
    resolveAgentAuthority: jest.fn(),
}));
jest.mock('@/lib/agentic/agent-tool-exposure', () => ({
    ...jest.requireActual('@/lib/agentic/agent-tool-exposure'),
    listGrantedToolNames: jest.fn(async () => new Set<string>()),
}));
jest.mock('@/lib/agentic/policy-card-store', () => ({
    ...jest.requireActual('@/lib/agentic/policy-card-store'),
    loadPolicyCardInForce: jest.fn(async () => null),
}));
// Not spread over the real module: loading it here would load its graph, which
// reaches this module's subject, before the mock is registered.
jest.mock('@/lib/mcp/tools/external-tools', () => ({
    resolveExternalReadTools: jest.fn(async () => []),
}));
jest.mock('@/lib/edition/tenant-edition', () => ({
    ...jest.requireActual('@/lib/edition/tenant-edition'),
    tenantRefusesSideDoor: jest.fn(async () => false),
}));

import { appendAuditEntry } from '@/lib/audit';
import { resolveApiKeyById, verifyApiKey } from '@/lib/auth/api-key-auth';
import {
    assertRegisteredAgent,
    evaluateAgentRegistration,
    type AgentGateVerdict,
} from '@/lib/agentic/agent-registration-gate';
import { PrincipalUnresolvedError, resolveAgentAuthority } from '@/lib/agentic/agent-authority';
import { listGrantedToolNames } from '@/lib/agentic/agent-tool-exposure';
import { loadPolicyCardInForce } from '@/lib/agentic/policy-card-store';
import { tenantRefusesSideDoor } from '@/lib/edition/tenant-edition';
import { resolveExternalReadTools } from '@/lib/mcp/tools/external-tools';
import {
    assertRunStartNotByExchangeOnlyKey,
    authenticateMcpRequest,
    buildMcpInvocation,
    enforceMcpCapability,
    exchangeMcpToken,
    resolveMcpInvocation,
    verifyMcpCredential,
} from '@/lib/mcp/auth';
import { MCP_RESOURCES_AUDIENCE, mintExchangedToken, systemClock } from '@/lib/mcp/token-exchange';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../../helpers/make-context';

const SURFACE = { method: 'POST', path: '/api/mcp' };
const TOKEN_SURFACE = { method: 'POST', path: '/api/mcp/token' };

/** No agent bound: an ordinary integration key in a tenant not enforcing the register. */
const NO_AGENT: AgentGateVerdict = {
    enforcing: false,
    agentId: null,
    subjectAgentId: null,
    standing: 'no_binding',
    autonomyLevel: null,
    riskTier: null,
    monthlyTokenBudget: null,
    reason: null,
};

function keyCtx(over: Partial<RequestContext> = {}): RequestContext {
    return { ...makeRequestContext('ADMIN'), apiKeyId: 'key_1', apiKeyScopes: ['mcp:read'], ...over };
}

/** An ACTIVE agent the register vouches for, in a tenant enforcing the register. */
const VOUCHED: AgentGateVerdict = {
    enforcing: true,
    agentId: 'agent_1',
    subjectAgentId: 'agent_1',
    standing: 'vouched',
    autonomyLevel: 3,
    riskTier: 'LOW',
    monthlyTokenBudget: null,
    reason: null,
};

/** A valid key lookup, in the shape `verifyApiKey` resolves to. */
function validKey(ctx: RequestContext, organizationId: string | null = null) {
    return { valid: true, ctx, apiKey: { tenant: { organizationId } } } as never;
}

function mcpRequest(headers: Record<string, string>): NextRequest {
    return new NextRequest('https://app.test/api/mcp', { method: 'POST', headers });
}

const auditRows = () => jest.mocked(appendAuditEntry).mock.calls.map(([row]) => row);

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(appendAuditEntry).mockResolvedValue(undefined as never);
    jest.mocked(assertRegisteredAgent).mockResolvedValue(NO_AGENT);
    jest.mocked(evaluateAgentRegistration).mockResolvedValue(NO_AGENT);
    jest.mocked(tenantRefusesSideDoor).mockResolvedValue(false);
    jest.mocked(listGrantedToolNames).mockResolvedValue(new Set<string>());
    jest.mocked(loadPolicyCardInForce).mockResolvedValue(null);
    jest.mocked(resolveExternalReadTools).mockResolvedValue([]);
    jest.mocked(resolveAgentAuthority).mockImplementation(async (ctx) => ({
        ctx,
        principal: {
            userId: ctx.userId,
            role: ctx.role,
            appPermissions: ctx.appPermissions,
            permissions: ctx.permissions,
        },
    }));
});

describe('verifying the credential', () => {
    it('refuses a request with no Bearer credential before any key is looked up', async () => {
        await expect(verifyMcpCredential(mcpRequest({}))).rejects.toMatchObject({
            status: 401,
            message: 'MCP requires a Bearer TenantApiKey',
        });
        expect(verifyApiKey).not.toHaveBeenCalled();
    });

    it('looks the key up with the first forwarded hop and keeps the injected clock', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));
        const clock = () => new Date('2026-12-19T12:00:00Z');

        const verified = await verifyMcpCredential(
            mcpRequest({ authorization: 'Bearer iflk_abc', 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }),
            { now: clock },
        );

        expect(verifyApiKey).toHaveBeenCalledWith('iflk_abc', '203.0.113.7');
        expect(verified.now).toBe(clock);
        expect(verified.surface).toEqual(SURFACE);
        expect(verified.audience).toBeNull();
    });

    it.each([
        ['the real-ip header with no forwarded hop', { 'x-real-ip': '198.51.100.2' }, '198.51.100.2'],
        ['no address header at all', {}, null],
    ])('falls back to %s', async (_label, headers, expectedIp) => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));

        await verifyMcpCredential(mcpRequest({ authorization: 'Bearer iflk_abc', ...headers }));

        expect(verifyApiKey).toHaveBeenCalledWith('iflk_abc', expectedIp);
    });

    it('refuses a key that carries no scopes as having no MCP capability', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx({ apiKeyScopes: undefined })));

        await expect(verifyMcpCredential(mcpRequest({ authorization: 'Bearer iflk_abc' }))).rejects.toMatchObject({
            status: 403,
            message: expect.stringContaining('does not have an MCP capability scope'),
        });
    });

    it('refuses an exchanged token whose issuing key now belongs to another tenant', async () => {
        const { token } = mintExchangedToken({
            tenantId: 'tenant-the-token-names',
            apiKeyId: 'key_1',
            agentId: null,
            audience: ['list_risks'],
        });
        jest.mocked(resolveApiKeyById).mockResolvedValue(validKey(keyCtx({ tenantId: 'tenant-the-key-is-in' })));

        await expect(verifyMcpCredential(mcpRequest({ authorization: `Bearer ${token}` }))).rejects.toMatchObject({
            status: 401,
            message: 'MCP token does not match its issuing credential.',
        });
        expect(resolveApiKeyById).toHaveBeenCalledWith('key_1', null);
        expect(verifyApiKey).not.toHaveBeenCalled();
    });

    it('carries an exchanged token\'s audience and expiry when its tenant and its key agree', async () => {
        const ctx = keyCtx();
        const minted = mintExchangedToken({
            tenantId: ctx.tenantId,
            apiKeyId: 'key_1',
            agentId: null,
            audience: ['list_risks'],
        });
        jest.mocked(resolveApiKeyById).mockResolvedValue(validKey(ctx));

        const verified = await verifyMcpCredential(mcpRequest({ authorization: `Bearer ${minted.token}` }));

        expect(verified.audience).toEqual(['list_risks']);
        expect(verified.tokenExpiresAt).toEqual(minted.expiresAt);
    });
});

describe('authenticating in one call', () => {
    it('runs on the system clock when no clock is given, and builds the invocation for the key', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));

        const { ctx, invocation } = await authenticateMcpRequest(mcpRequest({ authorization: 'Bearer iflk_abc' }));

        expect(invocation.now).toBe(systemClock);
        expect(invocation.ctx).toBe(ctx);
        // No governed agent: no grant list to consult, and the key is the credential.
        expect(invocation.grantedTools).toBeNull();
        expect(invocation.credential).toEqual({ apiKeyId: 'key_1', tokenExpiresAt: null });
        expect(assertRegisteredAgent).toHaveBeenCalledWith(expect.objectContaining({ apiKeyId: 'key_1' }), SURFACE);
    });
});

describe('a credential whose principal no longer resolves', () => {
    it('is refused with one AUTHZ_DENIED row naming the key and no agent', async () => {
        jest.mocked(resolveAgentAuthority).mockRejectedValue(new PrincipalUnresolvedError('principal_removed'));

        await expect(buildMcpInvocation(keyCtx({ agentId: undefined }), NO_AGENT, SURFACE)).rejects.toMatchObject({
            status: 403,
            message: expect.stringContaining('has been removed from this tenant'),
        });

        expect(auditRows()).toEqual([
            expect.objectContaining({
                action: 'AUTHZ_DENIED',
                entity: 'TenantApiKey',
                entityId: 'key_1',
                detailsJson: expect.objectContaining({ gate: 'agent_principal', reason: 'principal_removed', agentId: null }),
            }),
        ]);
    });

    it.each([
        ['an Error', new Error('audit store down')],
        ['a value that is not an Error', 'audit store down'],
    ])('is still refused when writing the audit row throws %s', async (_label, thrown) => {
        jest.mocked(resolveAgentAuthority).mockRejectedValue(new PrincipalUnresolvedError('principal_deactivated'));
        jest.mocked(appendAuditEntry).mockRejectedValue(thrown);

        await expect(buildMcpInvocation(keyCtx(), NO_AGENT, SURFACE)).rejects.toMatchObject({
            status: 403,
            message: expect.stringContaining('has been deactivated'),
        });
    });

    it('passes any other failure of the resolution through untouched, and writes no row', async () => {
        const failure = new Error('connection reset');
        jest.mocked(resolveAgentAuthority).mockRejectedValue(failure);

        await expect(buildMcpInvocation(keyCtx(), NO_AGENT, SURFACE)).rejects.toBe(failure);
        expect(appendAuditEntry).not.toHaveBeenCalled();
    });
});

describe('a key that requires the exchange, refused at the start of a run', () => {
    const exchangeOnly = (): RequestContext => ({
        ...makeRequestContext('ADMIN'),
        apiKeyRequiresTokenExchange: true,
        apiKeyId: undefined,
        agentId: undefined,
    });

    it('names an unknown key and no agent when the context carries neither', async () => {
        await expect(assertRunStartNotByExchangeOnlyKey(exchangeOnly(), SURFACE)).rejects.toMatchObject({
            status: 403,
            message: expect.stringContaining('an agent run'),
        });

        expect(auditRows()).toEqual([
            expect.objectContaining({
                entityId: 'unknown-api-key',
                detailsJson: expect.objectContaining({ apiKeyId: null, agentId: null, gate: 'token_exchange_required' }),
                metadataJson: { apiKeyId: null, reason: 'TOKEN_EXCHANGE_REQUIRED' },
            }),
        ]);
    });

    it.each([
        ['an Error', new Error('audit store down')],
        ['a value that is not an Error', 'audit store down'],
    ])('is still refused when writing the audit row throws %s', async (_label, thrown) => {
        jest.mocked(appendAuditEntry).mockRejectedValue(thrown);

        await expect(assertRunStartNotByExchangeOnlyKey(exchangeOnly(), SURFACE)).rejects.toMatchObject({ status: 403 });
    });
});

describe('exchanging a key for a token', () => {
    it.each([
        ['a scope set with no MCP capability', ['risks:read']],
        ['no scopes at all', undefined],
    ])('refuses %s before the registration gate', async (_label, scopes) => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx({ apiKeyScopes: scopes })));
        const clock = () => new Date('2026-12-19T12:00:00Z');

        await expect(
            exchangeMcpToken('iflk_abc', { audience: ['list_risks'] }, TOKEN_SURFACE, {
                clientIp: '203.0.113.7',
                now: clock,
            }),
        ).rejects.toMatchObject({ status: 403, message: expect.stringContaining('does not have an MCP capability scope') });

        expect(verifyApiKey).toHaveBeenCalledWith('iflk_abc', '203.0.113.7');
        expect(assertRegisteredAgent).not.toHaveBeenCalled();
    });

    it('refuses an external tool when no grant list applies, with the tool call\'s own denial row', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));

        await expect(
            exchangeMcpToken('iflk_abc', { audience: ['mcp__conn1__search'] }, TOKEN_SURFACE),
        ).rejects.toMatchObject({ status: 403, message: expect.stringContaining('"mcp__conn1__search" tool') });

        expect(auditRows()).toEqual([
            expect.objectContaining({
                entity: 'McpTool',
                entityId: 'mcp__conn1__search',
                detailsJson: expect.objectContaining({ reason: 'tool_not_granted', stage: 'token_exchange' }),
            }),
        ]);
    });

    it('refuses a credential that resolved without a key id, issuing nothing', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx({ apiKeyId: undefined })));

        await expect(exchangeMcpToken('iflk_abc', { audience: ['list_risks'] }, TOKEN_SURFACE)).rejects.toMatchObject({
            status: 401,
            message: 'This credential cannot be exchanged for an MCP token.',
        });
        expect(auditRows().map((row) => row.action)).not.toContain('MCP_TOKEN_EXCHANGED');
    });

    it.each([
        ['an Error', new Error('audit store down')],
        ['a value that is not an Error', 'audit store down'],
    ])('still issues the token when its issuance row throws %s', async (_label, thrown) => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));
        jest.mocked(appendAuditEntry).mockRejectedValue(thrown);

        const minted = await exchangeMcpToken(
            'iflk_abc',
            { audience: ['list_risks', 'list_risks'] },
            TOKEN_SURFACE,
        );

        expect(minted.token.startsWith('ifxt_')).toBe(true);
        expect(minted.audience).toEqual(['list_risks']);
        expect(minted.agentId).toBeNull();
        expect(appendAuditEntry).toHaveBeenCalledWith(expect.objectContaining({ action: 'MCP_TOKEN_EXCHANGED' }));
    });
});

describe('the MCP capability scope check', () => {
    it.each([
        ['a session context with no key scopes', undefined, 'read'],
        ['the full wildcard', ['*'], 'propose'],
        ['the MCP wildcard', ['mcp:*'], 'orchestrate'],
        ['the exact capability', ['mcp:propose'], 'propose'],
    ] as const)('admits %s', (_label, scopes, capability) => {
        expect(() =>
            enforceMcpCapability(keyCtx({ apiKeyScopes: scopes ? [...scopes] : undefined }), capability),
        ).not.toThrow();
    });

    it('refuses a key holding only another MCP capability, naming the one it lacks', () => {
        expect(() => enforceMcpCapability(keyCtx({ apiKeyScopes: ['mcp:read'] }), 'propose')).toThrow(
            expect.objectContaining({
                status: 403,
                message: 'API key does not have the "mcp:propose" capability scope.',
            }),
        );
    });
});

describe('the edition and the key lookup at the MCP door', () => {
    it('refuses a key whose lookup failed, carrying the lookup\'s reason', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue({ valid: false, reason: 'revoked' } as never);

        await expect(
            verifyMcpCredential(mcpRequest({ authorization: 'Bearer iflk_abc' })),
        ).rejects.toMatchObject({ status: 401, message: 'API key authentication failed: revoked' });
        expect(tenantRefusesSideDoor).not.toHaveBeenCalled();
    });

    it('refuses a key in a workspace whose edition has no MCP, asking with the key\'s organization', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx(), 'org_audit'));
        jest.mocked(tenantRefusesSideDoor).mockResolvedValue(true);

        await expect(
            verifyMcpCredential(mcpRequest({ authorization: 'Bearer iflk_abc' })),
        ).rejects.toMatchObject({ status: 403, message: 'MCP is not part of Infleqt Audit.' });
        expect(tenantRefusesSideDoor).toHaveBeenCalledWith({ organizationId: 'org_audit' }, 'mcp');
    });

    it('carries an exchanged token\'s audience and expiry into the invocation it authenticates', async () => {
        const ctx = keyCtx();
        jest.mocked(resolveApiKeyById).mockResolvedValue(validKey(ctx));
        const minted = mintExchangedToken({
            apiKeyId: 'key_1',
            tenantId: ctx.tenantId,
            agentId: null,
            audience: ['list_risks'],
        });

        const { invocation } = await authenticateMcpRequest(
            mcpRequest({ authorization: `Bearer ${minted.token}` }),
        );

        expect(invocation.audience).toEqual(['list_risks']);
        expect(invocation.credential).toEqual({ apiKeyId: 'key_1', tokenExpiresAt: minted.expiresAt });
    });
});

describe('the workflow engine\'s entry into the tool funnel', () => {
    const CARD = { cardId: 'card_1', version: 4, value: {} as never };

    it('reads the vouched agent\'s grants and card, and carries the run\'s actions so far', async () => {
        const ctx = keyCtx();
        const grants = new Set(['list_risks']);
        jest.mocked(evaluateAgentRegistration).mockResolvedValue(VOUCHED);
        jest.mocked(listGrantedToolNames).mockResolvedValue(grants);
        jest.mocked(loadPolicyCardInForce).mockResolvedValue(CARD);

        const invocation = await resolveMcpInvocation(ctx, { actionsAlready: 3, runId: 'run_9' });

        expect(listGrantedToolNames).toHaveBeenCalledWith(ctx.tenantId, 'agent_1');
        expect(loadPolicyCardInForce).toHaveBeenCalledWith(ctx.tenantId, 'agent_1');
        expect(invocation.grantedTools).toBe(grants);
        expect(invocation.policyCard).toEqual({ inForce: CARD, actionsThisRun: 3 });
        expect(invocation.audience).toBeNull();
        expect(invocation.riskTier).toBe('LOW');
        // The external catalogues are read against the card's version as the pin.
        expect(resolveExternalReadTools).toHaveBeenCalledWith(expect.anything(), grants, 4, { runId: 'run_9' });
    });

    it('starts a run\'s card budget at nothing when no options are given', async () => {
        jest.mocked(evaluateAgentRegistration).mockResolvedValue(VOUCHED);
        jest.mocked(loadPolicyCardInForce).mockResolvedValue(CARD);

        const invocation = await resolveMcpInvocation(keyCtx());

        expect(invocation.policyCard).toEqual({ inForce: CARD, actionsThisRun: 0 });
        expect(invocation.now).toBe(systemClock);
    });

    it('reads no external catalogue when the run says not to', async () => {
        jest.mocked(evaluateAgentRegistration).mockResolvedValue(VOUCHED);

        const invocation = await resolveMcpInvocation(keyCtx(), { externalCatalogues: 'NOT_READ' });

        expect(resolveExternalReadTools).not.toHaveBeenCalled();
        expect(invocation.externalTools).toEqual([]);
    });
});

describe('what an exchange refuses before it mints', () => {
    it('refuses to exchange a token that is itself an exchanged token, without looking any key up', async () => {
        const minted = mintExchangedToken({
            apiKeyId: 'key_1',
            tenantId: 'tenant-1',
            agentId: null,
            audience: ['list_risks'],
        });

        await expect(
            exchangeMcpToken(minted.token, { audience: ['list_controls'] }, TOKEN_SURFACE),
        ).rejects.toMatchObject({ status: 400, message: expect.stringContaining('cannot be exchanged again') });
        expect(verifyApiKey).not.toHaveBeenCalled();
    });

    it('refuses a subject key whose lookup failed', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue({ valid: false, reason: 'expired' } as never);

        await expect(
            exchangeMcpToken('iflk_abc', { audience: ['list_risks'] }, TOKEN_SURFACE),
        ).rejects.toMatchObject({ status: 401, message: 'API key authentication failed: expired' });
        expect(verifyApiKey).toHaveBeenCalledWith('iflk_abc', null);
    });

    it('refuses a key in a workspace whose edition has no MCP before the registration gate', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx(), 'org_audit'));
        jest.mocked(tenantRefusesSideDoor).mockResolvedValue(true);

        await expect(
            exchangeMcpToken('iflk_abc', { audience: ['list_risks'] }, TOKEN_SURFACE),
        ).rejects.toMatchObject({ status: 403, message: 'MCP is not part of Infleqt Audit.' });
        expect(assertRegisteredAgent).not.toHaveBeenCalled();
    });

    it('refuses an audience entry that names no MCP tool', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));

        await expect(
            exchangeMcpToken('iflk_abc', { audience: ['not_a_tool'] }, TOKEN_SURFACE),
        ).rejects.toMatchObject({ status: 400, message: expect.stringContaining('"not_a_tool" is not an MCP tool') });
        expect(auditRows().map((row) => row.action)).not.toContain('MCP_TOKEN_EXCHANGED');
    });

    it('lets the resources surface through without asking the grant list', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));
        jest.mocked(assertRegisteredAgent).mockResolvedValue(VOUCHED);

        const minted = await exchangeMcpToken('iflk_abc', { audience: [MCP_RESOURCES_AUDIENCE] }, TOKEN_SURFACE);

        expect(minted.audience).toEqual([MCP_RESOURCES_AUDIENCE]);
        expect(auditRows().map((row) => row.action)).toEqual(['MCP_TOKEN_EXCHANGED']);
    });

    it('refuses a catalogue tool the vouched agent is not granted', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));
        jest.mocked(assertRegisteredAgent).mockResolvedValue(VOUCHED);
        jest.mocked(listGrantedToolNames).mockResolvedValue(new Set(['list_risks']));

        await expect(
            exchangeMcpToken('iflk_abc', { audience: ['list_risks', 'list_controls'] }, TOKEN_SURFACE),
        ).rejects.toMatchObject({ status: 403, message: expect.stringContaining('"list_controls" tool') });
        expect(auditRows()).toEqual([
            expect.objectContaining({
                entity: 'McpTool',
                entityId: 'list_controls',
                detailsJson: expect.objectContaining({ reason: 'tool_not_granted', stage: 'token_exchange' }),
            }),
        ]);
    });

    it('issues a token naming the vouched agent for a tool it is granted', async () => {
        jest.mocked(verifyApiKey).mockResolvedValue(validKey(keyCtx()));
        jest.mocked(assertRegisteredAgent).mockResolvedValue(VOUCHED);
        jest.mocked(listGrantedToolNames).mockResolvedValue(new Set(['list_risks']));

        const minted = await exchangeMcpToken('iflk_abc', { audience: ['list_risks'] }, TOKEN_SURFACE);

        expect(minted.agentId).toBe('agent_1');
        expect(minted.audience).toEqual(['list_risks']);
    });
});
