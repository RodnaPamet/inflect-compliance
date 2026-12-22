/**
 * The agent-bound key's controls for a job the key queued (#5189): a stopped
 * agent's job is refused with a reason (not a throw), audited under the
 * `agent_key_job` gate; a kill is reported even when the register no longer
 * holds the agent; and a failing audit store never blocks the refusal.
 */
import { strictMock } from '../../helpers/strict-mock';

const mockFindAgent = jest.fn();
const mockResolveKill = jest.fn();
const mockAppendAudit = jest.fn();
const mockWarn = jest.fn();

jest.mock('@/lib/prisma', () => ({
    prisma: { registeredAgent: { findFirst: (...args: unknown[]) => mockFindAgent(...args) } },
    default: { registeredAgent: { findFirst: (...args: unknown[]) => mockFindAgent(...args) } },
}));
jest.mock('@/lib/agentic/kill-switch', () => ({
    ...jest.requireActual('@/lib/agentic/kill-switch'),
    resolveKillState: (...args: unknown[]) => mockResolveKill(...args),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...args: unknown[]) => mockAppendAudit(...args),
    }),
);
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { agentKeyJobRefusal, assertAgentKeyMayActAtRest } from '@/lib/agentic/agent-key-rest-gate';
import { makeRequestContext } from '../../helpers/make-context';

const ctxFor = (apiKeyId: string | undefined) => ({
    ...makeRequestContext('ADMIN', { tenantId: 'tenant-1' }),
    agentId: 'agent-1',
    apiKeyId,
});

beforeEach(() => {
    mockFindAgent.mockReset().mockResolvedValue({ status: 'ACTIVE' });
    mockResolveKill.mockReset().mockResolvedValue(null);
    mockAppendAudit.mockReset().mockResolvedValue(undefined);
    mockWarn.mockReset();
});

describe('agentKeyJobRefusal', () => {
    it('lets a job of an ACTIVE, unkilled agent run and writes nothing', async () => {
        await expect(agentKeyJobRefusal(ctxFor('key-1'), 'evidence-import')).resolves.toBeNull();
        expect(mockAppendAudit).not.toHaveBeenCalled();
    });

    it('refuses with a reason and audits the job gate, naming the job as the path', async () => {
        mockFindAgent.mockResolvedValue({ status: 'SUSPENDED' });
        await expect(agentKeyJobRefusal(ctxFor('key-1'), 'sharepoint-delta-sync')).resolves.toBe('agent_not_active');
        expect(mockAppendAudit.mock.calls[0][0].detailsJson).toMatchObject({
            gate: 'agent_key_job',
            reason: 'agent_not_active',
            agentStatus: 'SUSPENDED',
            method: 'JOB',
            path: 'sharepoint-delta-sync',
        });
    });

    it('reports a kill even when the register no longer holds the agent', async () => {
        mockFindAgent.mockResolvedValue(null);
        mockResolveKill.mockResolvedValue({ scope: 'AGENT', switchId: 'sw-1', engagedAt: new Date() });
        await expect(agentKeyJobRefusal(ctxFor('key-1'), 'evidence-import')).resolves.toBe('agent_killed');
        expect(mockAppendAudit.mock.calls[0][0].detailsJson).toMatchObject({
            reason: 'agent_killed',
            agentStatus: null,
            killScope: 'AGENT',
            killSwitchId: 'sw-1',
        });
    });

    it('reports a kill with the agent status it read when the agent is still held', async () => {
        mockFindAgent.mockResolvedValue({ status: 'ACTIVE' });
        mockResolveKill.mockResolvedValue({ scope: 'TENANT', switchId: 'sw-2', engagedAt: new Date() });
        await expect(agentKeyJobRefusal(ctxFor('key-1'), 'evidence-import')).resolves.toBe('agent_killed');
        expect(mockAppendAudit.mock.calls[0][0].detailsJson).toMatchObject({ agentStatus: 'ACTIVE', killScope: 'TENANT' });
    });
});

describe('the audit row for a context with no API key id', () => {
    it('records the key id as null in both the details and the metadata', async () => {
        mockFindAgent.mockResolvedValue({ status: 'DRAFT' });
        await expect(assertAgentKeyMayActAtRest(ctxFor(undefined), { method: 'GET', path: '/api/t/acme/risks' })).rejects.toMatchObject({
            status: 403,
        });
        const row = mockAppendAudit.mock.calls[0][0];
        expect(row.detailsJson).toMatchObject({ apiKeyId: null, agentId: 'agent-1' });
        expect(row.metadataJson).toEqual({ apiKeyId: null, reason: 'agent_not_active' });
        expect(row.entityId).toBe('agent-1');
    });
});

describe('an audit store that throws something other than an Error', () => {
    it('still refuses, and logs a fixed sentence for the thrown value', async () => {
        mockFindAgent.mockResolvedValue({ status: 'RETIRED' });
        mockAppendAudit.mockRejectedValue('storage offline');
        await expect(agentKeyJobRefusal(ctxFor('key-1'), 'evidence-import')).resolves.toBe('agent_not_active');
        expect(mockWarn).toHaveBeenCalledWith(
            'audit: failed to record agent-key REST AUTHZ_DENIED',
            expect.objectContaining({ tenantId: 'tenant-1', error: 'a non-Error value was thrown' }),
        );
    });
});
