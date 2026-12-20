/**
 * The MCP tool-call gate's arms the funnel tests do not reach
 * (`authorizeToolCall` in `src/lib/mcp/authorize.ts`).
 *
 * The gate under test is the REAL one, with a real policy-card evaluation, a
 * real read/write policy and real refusal rows. The stores it reads (the kill
 * switch, the credential, the breaker latch, the manifest pin) and the two
 * credential checks are mocked so each test can put one fact in front of the
 * gate and read what it decides: which refusal, which message, which audit
 * row, and what it records on the way.
 */
import { strictMock } from '../../helpers/strict-mock';

jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: jest.fn(async () => undefined),
    }),
);
jest.mock('@/lib/agentic/kill-switch', () => ({
    ...jest.requireActual('@/lib/agentic/kill-switch'),
    resolveKillState: jest.fn(async () => null),
}));
jest.mock('@/lib/agentic/agent-credential-state', () => ({
    ...jest.requireActual('@/lib/agentic/agent-credential-state'),
    checkCredentialLiveness: jest.fn(async () => null),
}));
jest.mock('@/lib/agentic/circuit-breaker-store', () => ({
    ...jest.requireActual('@/lib/agentic/circuit-breaker-store'),
    openBreakerGate: jest.fn(async () => null),
    recordAuthorizedCall: jest.fn(async () => undefined),
}));
jest.mock('@/lib/agentic/tool-manifest-store', () => ({
    ...jest.requireActual('@/lib/agentic/tool-manifest-store'),
    verifyToolManifestForTenant: jest.fn(),
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    ...jest.requireActual('@/lib/observability/integration-metrics'),
    recordToolManifestDrift: jest.fn(),
    recordPolicyCardRefusal: jest.fn(),
    recordPolicyCardEvaluation: jest.fn(),
    recordAgentBreakerRefusal: jest.fn(),
}));
jest.mock('@/lib/auth/api-key-auth', () => ({
    ...jest.requireActual('@/lib/auth/api-key-auth'),
    enforceApiKeyScope: jest.fn(),
}));
// Not spread over the real module: it imports this module's subject, and the
// gate needs only the capability check from it.
jest.mock('@/lib/mcp/auth', () => ({
    enforceMcpCapability: jest.fn(),
}));
jest.mock('@/app-layer/policies/common', () => {
    const actual = jest.requireActual('@/app-layer/policies/common');
    return {
        ...actual,
        assertCanRead: jest.fn(actual.assertCanRead),
        assertCanWrite: jest.fn(actual.assertCanWrite),
    };
});

import { appendAuditEntry } from '@/lib/audit';
import { enforceApiKeyScope } from '@/lib/auth/api-key-auth';
import { openBreakerGate, recordAuthorizedCall, type BreakerLatch } from '@/lib/agentic/circuit-breaker-store';
import { verifyToolManifestForTenant } from '@/lib/agentic/tool-manifest-store';
import { UNCLAMPED, type McpCapabilityClass } from '@/lib/agentic/autonomy-ceiling';
import type { ToolManifestVerdict } from '@/lib/mcp/tool-manifest';
import {
    recordPolicyCardRefusal,
    recordToolManifestDrift,
} from '@/lib/observability/integration-metrics';
import { enforceMcpCapability } from '@/lib/mcp/auth';
import { assertCanRead } from '@/app-layer/policies/common';
import { authorizeToolCall, type McpInvocation } from '@/lib/mcp/authorize';
import { logger } from '@/lib/observability/logger';
import type { McpToolAuthorization } from '@/lib/mcp/tools/types';
import { forbidden } from '@/lib/errors/types';
import { getPermissionsForRole } from '@/lib/permissions';
import { makeRequestContext } from '../../helpers/make-context';

const NOW = new Date('2026-12-19T12:00:00Z');

function invocation(over: Partial<McpInvocation> = {}): McpInvocation {
    const ctx = makeRequestContext('ADMIN');
    return {
        ctx,
        principal: {
            userId: ctx.userId,
            role: ctx.role,
            appPermissions: ctx.appPermissions,
            permissions: ctx.permissions,
        },
        agentId: null,
        governedAgentId: null,
        agentStanding: 'no_binding',
        grantedTools: null,
        offeredTools: ['list_risks'],
        externalTools: [],
        audience: null,
        autonomyCeiling: UNCLAMPED,
        riskTier: null,
        policyCard: null,
        credential: { apiKeyId: null, tokenExpiresAt: null },
        now: () => NOW,
        ...over,
    };
}

function tool(over: { authorize?: Partial<McpToolAuthorization>; capability?: 'read' | 'propose' | 'orchestrate'; capabilityClass?: McpCapabilityClass } = {}) {
    return {
        name: 'list_risks',
        description: 'List the risks in the register.',
        inputSchema: { type: 'object' },
        authorize: { basis: 'effective', policy: 'read', mirrors: 'GET /api/t/:slug/risks', ...over.authorize } as McpToolAuthorization,
        resourceScope: { resource: 'risks', action: 'read' as const },
        capability: over.capability,
        capabilityClass: over.capabilityClass ?? ('read' as McpCapabilityClass),
    };
}

const HASHES = { descriptionHash: 'd-live', schemaHash: 's-live', manifestHash: 'm-live', annotationsHash: 'a-live' };
const APPROVED = { descriptionHash: 'd-old', schemaHash: 's-old', manifestHash: 'm-old', annotationsHash: 'a-old' };

function verdict(over: Partial<ToolManifestVerdict>): ToolManifestVerdict {
    return {
        status: 'APPROVED',
        toolName: 'list_risks',
        live: HASHES,
        approved: HASHES,
        approvedRevision: 1,
        mustRefuse: false,
        isSecurityEvent: false,
        ...over,
    } as ToolManifestVerdict;
}

const auditRows = () => jest.mocked(appendAuditEntry).mock.calls.map(([row]) => row);

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(appendAuditEntry).mockResolvedValue(undefined as never);
    jest.mocked(verifyToolManifestForTenant).mockResolvedValue(verdict({}));
    jest.mocked(openBreakerGate).mockResolvedValue(null);
    jest.mocked(enforceApiKeyScope).mockImplementation(() => undefined);
    jest.mocked(enforceMcpCapability).mockImplementation(() => undefined);
    jest.mocked(assertCanRead).mockImplementation(jest.requireActual('@/app-layer/policies/common').assertCanRead);
});

describe('a refusal whose audit row cannot be written', () => {
    it.each([
        ['an Error', new Error('audit store down')],
        ['a value that is not an Error', 'audit store down'],
    ])('is still a refusal when the write throws %s', async (_label, thrown) => {
        jest.mocked(appendAuditEntry).mockRejectedValue(thrown);

        await expect(
            authorizeToolCall(invocation({ grantedTools: new Set() }), tool()),
        ).rejects.toMatchObject({ status: 403, message: expect.stringContaining('not granted the "list_risks" tool') });
        expect(appendAuditEntry).toHaveBeenCalledTimes(1);
    });
});

describe('the autonomy ceiling', () => {
    it('tells an agent with no assessed tier to raise its level or the key\'s maximum', async () => {
        await expect(
            authorizeToolCall(invocation({ autonomyCeiling: 1, riskTier: null }), tool({ capabilityClass: 'propose' })),
        ).rejects.toMatchObject({
            status: 403,
            message: expect.stringContaining("Raise the agent's registered autonomy level"),
        });
        expect(auditRows()).toEqual([
            expect.objectContaining({ detailsJson: expect.objectContaining({ reason: 'autonomy_denied', riskTier: null }) }),
        ]);
    });

    it('names the assessed tier that caps an agent', async () => {
        await expect(
            authorizeToolCall(invocation({ autonomyCeiling: 1, riskTier: 'HIGH' }), tool({ capabilityClass: 'propose' })),
        ).rejects.toMatchObject({
            status: 403,
            message: expect.stringContaining('Its assessed risk tier is HIGH, which caps it'),
        });
        expect(auditRows()).toEqual([
            expect.objectContaining({ detailsJson: expect.objectContaining({ reason: 'autonomy_denied', riskTier: 'HIGH' }) }),
        ]);
    });
});

describe('the policy card', () => {
    const DENYING_CARD = {
        inForce: { cardId: 'card_1', version: 2, value: { permittedTools: [], escalationTriggers: [] } as never },
        actionsThisRun: 0,
    };

    it('labels a refusal "unattributed" when the invocation carries a card but names no governed agent', async () => {
        await expect(
            authorizeToolCall(invocation({ policyCard: DENYING_CARD, governedAgentId: null }), tool()),
        ).rejects.toMatchObject({ status: 403, message: expect.stringContaining('does not permit "list_risks"') });

        expect(recordPolicyCardRefusal).toHaveBeenCalledWith(
            expect.objectContaining({ agentId: 'unattributed', rule: 'TOOL_NOT_PERMITTED' }),
        );
        expect(auditRows()).toEqual([
            expect.objectContaining({
                detailsJson: expect.objectContaining({
                    reason: 'policy_card_denied',
                    policyCardRule: 'TOOL_NOT_PERMITTED',
                    policyCardVersion: 2,
                }),
            }),
        ]);
    });
});

describe('the tool manifest pin', () => {
    it.each([
        ['an approved pin', APPROVED, 'a-old'],
        ['no approved pin', null, null],
    ])('records an annotations change against %s and lets the call through', async (_label, approved, expected) => {
        jest.mocked(verifyToolManifestForTenant).mockResolvedValue(
            verdict({ status: 'ANNOTATIONS_CHANGED', approved, mustRefuse: false, isSecurityEvent: true }),
        );

        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await expect(authorizeToolCall(invocation(), tool())).resolves.toEqual(expect.any(Function));

        expect(recordToolManifestDrift).toHaveBeenCalledWith({ tool: 'list_risks', status: 'ANNOTATIONS_CHANGED' });
        expect(auditRows()).toEqual([]);
        // The approved digest is reported as it is, or as null when nothing was pinned.
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('annotations changed'),
            expect.objectContaining({ approvedAnnotationsHash: expected, liveAnnotationsHash: 'a-live' }),
        );
        warn.mockRestore();
    });

    it('records nothing for a first observation that neither refuses nor alerts', async () => {
        jest.mocked(verifyToolManifestForTenant).mockResolvedValue(
            verdict({ status: 'UNPINNED', approved: null, approvedRevision: null }),
        );

        await authorizeToolCall(invocation(), tool());

        expect(recordToolManifestDrift).not.toHaveBeenCalled();
    });

    it('refuses a changed definition with the approved and live digests on the row', async () => {
        jest.mocked(verifyToolManifestForTenant).mockResolvedValue(
            verdict({ status: 'DESCRIPTION_CHANGED', approved: APPROVED, approvedRevision: 3, mustRefuse: true, isSecurityEvent: true }),
        );

        await expect(authorizeToolCall(invocation(), tool())).rejects.toMatchObject({
            status: 403,
            message: expect.stringContaining('has changed since it was approved'),
        });

        expect(auditRows()).toEqual([
            expect.objectContaining({
                detailsJson: expect.objectContaining({
                    reason: 'tool_manifest_unapproved',
                    manifestStatus: 'DESCRIPTION_CHANGED',
                    approvedManifestHash: 'm-old',
                    liveManifestHash: 'm-live',
                    approvedDescriptionHash: 'd-old',
                    approvedSchemaHash: 's-old',
                    approvedRevision: 3,
                }),
            }),
        ]);
    });

    it('refuses a definition with no approved pin, naming no approved digest', async () => {
        jest.mocked(verifyToolManifestForTenant).mockResolvedValue(
            verdict({ status: 'DEFINITION_CHANGED', approved: null, approvedRevision: null, mustRefuse: true, isSecurityEvent: true }),
        );

        await expect(authorizeToolCall(invocation(), tool())).rejects.toMatchObject({ status: 403 });

        expect(auditRows()).toEqual([
            expect.objectContaining({
                detailsJson: expect.objectContaining({
                    approvedManifestHash: null,
                    approvedDescriptionHash: null,
                    approvedSchemaHash: null,
                    liveDescriptionHash: 'd-live',
                }),
            }),
        ]);
    });
});

describe('the circuit breaker', () => {
    const OPEN: BreakerLatch = {
        state: 'OPEN',
        lastEvaluatedWindow: '2026-12-19T11',
        anomalousStreak: 3,
        streakSignals: ['VOLUME'],
        baselineEpoch: new Date('2026-12-01T00:00:00Z'),
        trippedAt: new Date('2026-12-19T11:30:00Z'),
        trippedSignals: ['VOLUME'],
    };

    it('refuses an agent whose breaker latched open, with when it tripped on the row', async () => {
        jest.mocked(openBreakerGate).mockResolvedValue(OPEN);

        await expect(
            authorizeToolCall(invocation({ governedAgentId: 'agent_1', agentId: 'agent_1', agentStanding: 'vouched' }), tool()),
        ).rejects.toMatchObject({ status: 403, message: expect.stringContaining('circuit breaker latched open') });

        expect(auditRows()).toEqual([
            expect.objectContaining({
                detailsJson: expect.objectContaining({
                    reason: 'circuit_breaker_open',
                    breakerSignals: ['VOLUME'],
                    trippedAt: '2026-12-19T11:30:00.000Z',
                }),
            }),
        ]);
    });

    it('names no trip time when the open latch records none', async () => {
        jest.mocked(openBreakerGate).mockResolvedValue({ ...OPEN, trippedAt: null });

        await expect(
            authorizeToolCall(invocation({ governedAgentId: 'agent_1', agentId: 'agent_1', agentStanding: 'vouched' }), tool()),
        ).rejects.toMatchObject({ status: 403 });

        expect(auditRows()).toEqual([
            expect.objectContaining({
                detailsJson: expect.objectContaining({ reason: 'circuit_breaker_open', trippedAt: null }),
            }),
        ]);
    });
});

describe('the credential checks', () => {
    it('passes a failure of the capability check that is not a refusal straight through, writing no row', async () => {
        const broken = new TypeError('scopes unreadable');
        jest.mocked(enforceMcpCapability).mockImplementation(() => {
            throw broken;
        });

        await expect(authorizeToolCall(invocation(), tool({ capability: 'propose' }))).rejects.toBe(broken);
        expect(auditRows()).toEqual([]);
    });

    it('turns a capability refusal into one denial row carrying the capability', async () => {
        jest.mocked(enforceMcpCapability).mockImplementation(() => {
            throw forbidden('API key does not have the "mcp:propose" capability scope.');
        });

        await expect(authorizeToolCall(invocation(), tool({ capability: 'propose' }))).rejects.toMatchObject({
            status: 403,
            message: 'API key does not have the "mcp:propose" capability scope.',
        });
        expect(auditRows()).toEqual([
            expect.objectContaining({
                detailsJson: expect.objectContaining({ reason: 'capability_denied', capability: 'propose' }),
            }),
        ]);
    });

    it('passes a failure of the scope check that is not a refusal straight through, writing no row', async () => {
        const broken = new TypeError('scope list unreadable');
        jest.mocked(enforceApiKeyScope).mockImplementation(() => {
            throw broken;
        });

        await expect(authorizeToolCall(invocation(), tool())).rejects.toBe(broken);
        expect(auditRows()).toEqual([]);
    });
});

describe('the shared read/write policy', () => {
    it('judges a principal-based write by the principal\'s permissions, not the effective ones', async () => {
        const inv = invocation();
        // The effective context could write; the human it speaks for cannot.
        inv.principal = { ...inv.principal, role: 'READER', permissions: getPermissionsForRole('READER') };

        await expect(
            authorizeToolCall(inv, tool({ authorize: { policy: 'write', basis: 'principal' } })),
        ).rejects.toMatchObject({ status: 403, message: 'Permission denied' });
        expect(auditRows()).toEqual([
            expect.objectContaining({
                detailsJson: expect.objectContaining({ reason: 'policy_denied', policy: 'write', basis: 'principal' }),
            }),
        ]);
    });

    it('admits a principal-based write when the principal may write', async () => {
        await expect(
            authorizeToolCall(invocation(), tool({ authorize: { policy: 'write', basis: 'principal' } })),
        ).resolves.toEqual(expect.any(Function));
        expect(auditRows()).toEqual([]);
    });

    it('passes a failure of the policy check that is not a refusal straight through, writing no row', async () => {
        const broken = new TypeError('permissions unreadable');
        jest.mocked(assertCanRead).mockImplementation(() => {
            throw broken;
        });

        await expect(authorizeToolCall(invocation(), tool())).rejects.toBe(broken);
        expect(auditRows()).toEqual([]);
    });
});

describe('a deferred charge', () => {
    it('observes the call once however many times its step is run', async () => {
        const inv = invocation({ governedAgentId: 'agent_1', agentId: 'agent_1', agentStanding: 'vouched' });

        const charge = await authorizeToolCall(inv, tool(), undefined, { deferCharge: true });
        expect(recordAuthorizedCall).not.toHaveBeenCalled();

        await charge();
        await charge();

        expect(recordAuthorizedCall).toHaveBeenCalledTimes(1);
        expect(recordAuthorizedCall).toHaveBeenCalledWith(inv.ctx.tenantId, 'agent_1', null, 'read', 'list_risks', NOW);
    });
});
