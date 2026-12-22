/**
 * A STOPPED AGENT'S QUEUED WRITES DO NOT LEAVE.
 *
 * A write is opened in one transaction and sent in another. A row no person
 * approved is sent only while its agent is ACTIVE, its circuit breaker is not
 * open and no kill is in force; a platform or workspace kill holds approved rows
 * too; and a write a person approved leaves on that decision when only its agent
 * was stopped. Real rows, the real kill and breaker reads, a real dispatch pass;
 * only the wire is mocked.
 */
const callToolMock = jest.fn();
jest.mock('@/app-layer/integrations/mcp/client', () => ({
    ...jest.requireActual('@/app-layer/integrations/mcp/client'),
    callTool: (...a: unknown[]) => callToolMock(...a),
}));
jest.mock('@/app-layer/integrations/mcp/token', () => ({
    ...jest.requireActual('@/app-layer/integrations/mcp/token'),
    authorizationFor: jest.fn(async () => 'Bearer test-token'),
}));

// The bounds of an unattended write have their own suite; here every one passes,
// so the only thing that can hold a row is the agent's own stop.
jest.mock('@/app-layer/usecases/external-write-automatic', () => ({
    ...jest.requireActual('@/app-layer/usecases/external-write-automatic'),
    automaticBoundRefusalAtSend: jest.fn(async () => null),
}));

import { MembershipStatus, Role, type PrismaClient } from '@prisma/client';

import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { externalToolName } from '@/lib/mcp/external-tool-name';
import { upsertIntegrationConnection } from '@/app-layer/usecases/integrations';
import { openApprovedExternalWrite } from '@/app-layer/usecases/external-write-approval';
import { getJournalWrite } from '@/app-layer/usecases/external-write-journal';
import { agentStopRefusalAtSend } from '@/app-layer/usecases/external-write-agent-stop';
import { SERVICE_PRINCIPAL_DISABLE_TOOL } from '@/lib/agentic/service-principal-disable';
import { automaticBoundRefusalAtSend } from '@/app-layer/usecases/external-write-automatic';
import { runExternalWriteDispatch } from '@/app-layer/usecases/external-write-dispatch';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const T = 'extstop-tenant';
const URL = 'https://stop.example.test/mcp';
const HASH = 'a'.repeat(64);
const PRIOR = { workEmail: 'a@example.test' };

let ctx: ReturnType<typeof makeRequestContext>;
let agentId: string;
let connectionId: string;
let write: string;

beforeAll(async () => {
    await resetDatabase(prisma);
    const email = `owner@${T}.test`;
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(email) } });
    await createTenantWithDek({ id: T, name: T, slug: T });
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await prisma.tenantMembership.create({
        data: { tenantId: T, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE },
    });
    ctx = makeRequestContext('OWNER', { tenantId: T, tenantSlug: T, userId: user.id });
    const saved = await upsertIntegrationConnection(ctx, {
        provider: 'mcp-server',
        name: 'stop',
        configJson: { url: URL },
        secrets: { authorization: 'Bearer fixture-value-7b30' }, // pragma: allowlist secret — a fixture
    });
    connectionId = saved.id;
    write = externalToolName(saved.id, 'set_work_email');
    const read = externalToolName(saved.id, 'get_worker');
    await prisma.integrationConnection.update({
        where: { id: saved.id },
        data: { externalWriteMode: 'AUTOMATIC', externalWriteModeSince: new Date('2026-01-01T00:00:00Z') },
    });
    for (const toolName of [write, read]) {
        await prisma.mcpToolManifestPin.create({
            data: {
                tenantId: T,
                toolName,
                descriptionHash: HASH,
                schemaHash: HASH,
                manifestHash: HASH,
                approvalSource: 'APPROVED',
                approvedByUserId: user.id,
            },
        });
    }
    await prisma.externalToolPriorStateRead.create({
        data: { tenantId: T, writeToolName: write, readToolName: read, approvedByUserId: user.id },
    });
});

afterAll(async () => {
    await prisma.platformAgentKillSwitch.deleteMany({ where: { reason: T } });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.$disconnect();
});

beforeEach(async () => {
    callToolMock.mockReset();
    callToolMock.mockResolvedValue(PRIOR);
    await prisma.platformAgentKillSwitch.deleteMany({ where: { reason: T } });
    await prisma.agentKillSwitch.deleteMany({ where: { tenantId: T } });
    await prisma.externalWriteJournal.deleteMany({ where: { tenantId: T } });
    // A fresh agent each time: RETIRED is terminal.
    const aiSystem = await prisma.aiSystem.create({
        data: { tenantId: T, name: 'stop', riskTier: 'MINIMAL', createdByUserId: ctx.userId },
    });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId: T,
            aiSystemId: aiSystem.id,
            name: 'stop-probe',
            autonomyLevel: 4,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: ctx.userId,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
    agentId = agent.id;
});

/** One due row, opened as a person's approval or as an unattended write. */
async function dueRow(mode: 'AUTOMATIC' | 'PROPOSE_ONLY'): Promise<string> {
    const id = await openApprovedExternalWrite(ctx, {
        id: `prp_${agentId}`,
        payloadJson: JSON.stringify({
            connectionId,
            connectionName: 'stop',
            endpointUrl: URL,
            toolName: write,
            arguments: { employeeEmail: 'a@example.test' },
            advertisedToolName: 'set_work_email',
            priorState: PRIOR,
        }),
        agentId,
        runId: null,
    });
    await prisma.externalWriteJournal.update({ where: { id }, data: { mode } });
    return id;
}

const kill = (scope: 'TENANT' | 'AGENT') =>
    prisma.agentKillSwitch.create({
        data: {
            tenantId: T,
            agentId: scope === 'AGENT' ? agentId : null,
            reason: 'a test stop',
            engagedByUserId: ctx.userId,
        },
    });

const breaker = (state: 'OPEN' | 'CLOSED') =>
    prisma.agentCircuitBreaker.create({
        data: {
            tenantId: T,
            agentId,
            state,
            trippedAt: new Date(),
            trippedWindow: '2026-01-01T00',
            trippedSignals: ['TOOL_MIX'],
        },
    });

const writeWasSent = () => callToolMock.mock.calls.some((c) => c[1] === 'set_work_email');

async function dispatchAndRead(id: string) {
    const result = await runExternalWriteDispatch({ tenantId: T });
    const row = await getJournalWrite(ctx, id);
    return { result, outcome: row?.outcome, detail: row?.detail ?? '' };
}

describe('a write no person approved', () => {
    it('leaves while its agent is active and nothing is stopped', async () => {
        expect((await dispatchAndRead(await dueRow('AUTOMATIC'))).outcome).toBe('APPLIED');
        expect(writeWasSent()).toBe(true);
    });

    it.each(['TENANT', 'AGENT'] as const)('does not leave under a %s kill', async (scope) => {
        const id = await dueRow('AUTOMATIC');
        await kill(scope);
        const { outcome, detail, result } = await dispatchAndRead(id);
        expect(callToolMock).not.toHaveBeenCalled();
        expect(outcome).toBe('FAILED');
        expect(detail).toContain(`A ${scope} kill switch`);
        expect(result.refused).toBe(1);
    });

    it('does not leave under a PLATFORM kill', async () => {
        const id = await dueRow('AUTOMATIC');
        await prisma.platformAgentKillSwitch.create({ data: { reason: T, engagedByRef: 'test' } });
        const { outcome } = await dispatchAndRead(id);
        expect(callToolMock).not.toHaveBeenCalled();
        expect(outcome).toBe('FAILED');
    });

    it.each(['SUSPENDED', 'RETIRED', 'DRAFT'] as const)('does not leave for a %s agent', async (status) => {
        const id = await dueRow('AUTOMATIC');
        await prisma.registeredAgent.update({ where: { id: agentId }, data: { status } });
        const { outcome, detail } = await dispatchAndRead(id);
        expect(callToolMock).not.toHaveBeenCalled();
        expect(outcome).toBe('FAILED');
        expect(detail).toMatch(/not active/);
    });

    it('does not leave while its agent\'s circuit breaker is open', async () => {
        const id = await dueRow('AUTOMATIC');
        await breaker('OPEN');
        const { outcome, detail, result } = await dispatchAndRead(id);
        expect(callToolMock).not.toHaveBeenCalled();
        expect(outcome).toBe('FAILED');
        expect(detail).toMatch(/circuit breaker is open/);
        expect(result.refused).toBe(1);
    });

    it('leaves when its agent\'s circuit breaker is closed', async () => {
        const id = await dueRow('AUTOMATIC');
        await breaker('CLOSED');
        expect((await dispatchAndRead(id)).outcome).toBe('APPLIED');
    });

    it('does not leave when the breaker opens while its approved bounds are being checked', async () => {
        const id = await dueRow('AUTOMATIC');
        jest.mocked(automaticBoundRefusalAtSend).mockImplementationOnce(async () => {
            await breaker('OPEN');
            return null;
        });
        expect((await dispatchAndRead(id)).outcome).toBe('FAILED');
        expect(writeWasSent()).toBe(false);
    });

    it('stays held after the kill is lifted: a stopped write is settled, not postponed', async () => {
        const id = await dueRow('AUTOMATIC');
        await kill('AGENT');
        await runExternalWriteDispatch({ tenantId: T });
        await prisma.agentKillSwitch.deleteMany({ where: { tenantId: T } });
        expect((await dispatchAndRead(id)).outcome).toBe('FAILED');
        expect(writeWasSent()).toBe(false);
    });
});

describe('a write a person approved', () => {
    it('does not leave under a workspace kill', async () => {
        const id = await dueRow('PROPOSE_ONLY');
        await kill('TENANT');
        expect((await dispatchAndRead(id)).outcome).toBe('FAILED');
        expect(callToolMock).not.toHaveBeenCalled();
    });

    it('leaves on that person\'s decision when only its agent was stopped', async () => {
        const id = await dueRow('PROPOSE_ONLY');
        await kill('AGENT');
        await breaker('OPEN');
        await prisma.registeredAgent.update({ where: { id: agentId }, data: { status: 'SUSPENDED' } });
        expect((await dispatchAndRead(id)).outcome).toBe('APPLIED');
        expect(writeWasSent()).toBe(true);
    });

    it('does not leave when the workspace is stopped while the prior state is being read', async () => {
        const id = await dueRow('PROPOSE_ONLY');
        callToolMock.mockImplementation(async (_t: unknown, name: string) => {
            if (name === 'get_worker') await kill('TENANT');
            return PRIOR;
        });
        expect((await dispatchAndRead(id)).outcome).toBe('FAILED');
        expect(writeWasSent()).toBe(false);
    });
});

describe('a write that names no agent', () => {
    it('is held by a workspace kill, except the disable that is itself part of a stop', async () => {
        await kill('TENANT');
        const row = { agentId: null, mode: 'AUTOMATIC' };
        const held = await agentStopRefusalAtSend(ctx, { ...row, advertisedToolName: 'set_work_email' });
        expect(held?.code).toBe('AGENT_KILLED');
        expect(
            await agentStopRefusalAtSend(ctx, { ...row, advertisedToolName: SERVICE_PRINCIPAL_DISABLE_TOOL }),
        ).toBeNull();
        // Only the job's own row, which names no agent: an agent's call of a
        // tool with that name is held like any other.
        expect(
            await agentStopRefusalAtSend(ctx, { ...row, agentId, advertisedToolName: SERVICE_PRINCIPAL_DISABLE_TOOL }),
        ).not.toBeNull();
    });
});
