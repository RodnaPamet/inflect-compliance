/**
 * Microsoft Agent 365, Step 3a (#6338): the owner's telemetry opt-in and the
 * outbox the settle trigger writes, on real rows.
 *
 * Owner decisions of 2026-12-12 / -13, each held here:
 *   - OPT-IN PER WORKSPACE, BY THE OWNER, ACKNOWLEDGED: turning it on needs
 *     `admin.tenant_lifecycle`, a person, and `acknowledged: true`, and is
 *     refused without exactly one enabled Agent 365 connection. An ADMIN, an
 *     API key, an agent and a job are refused. The database refuses an
 *     enabled switch that names nobody.
 *   - EXPLICIT PER AGENT: a run is queued only for an agent whose Agent 365
 *     identity is ACTIVE, and only while the opt-in is on.
 * And: one export per run, whatever writes the status; a terminal status
 * written at INSERT queues too; turning the opt-in off cancels what waits;
 * one tenant never sees or changes another's.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { createRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import { getAgent365TelemetrySetting, setAgent365Telemetry } from '@/app-layer/usecases/agent-365-telemetry-setting';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T1 = `a3t-one-${SUITE}`;
const T2 = `a3t-two-${SUITE}`;
const TENANTS = [T1, T2];

interface Seeded { ownerUserId: string; agentId: string; otherAgentId: string; identityId: string; connectionId: string }
const seeded: Record<string, Seeded> = {};
const emailOf = (t: string) => `owner@${t}.test`;
const ctxFor = (t: string, role = 'OWNER', over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId: t, tenantSlug: t, userId: seeded[t].ownerUserId, ...over });

async function seedTenant(t: string): Promise<void> {
    await createTenantWithDek({ id: t, name: t, slug: t });
    const user = await prisma.user.create({ data: { email: emailOf(t), emailHash: hashForLookup(emailOf(t)) } });
    await prisma.tenantMembership.create({ data: { tenantId: t, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    seeded[t] = { ownerUserId: user.id } as Seeded;
    const agentIds: string[] = [];
    for (const name of ['Registered', 'Unregistered']) {
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: t, name: `${name} host ${t}`, ownerUserId: user.id } });
        const agent = await createRegisteredAgent(ctxFor(t), {
            aiSystemId: aiSystem.id,
            name: `${name} ${t}`,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'COMPENSABLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: user.id,
        });
        agentIds.push(agent.id);
    }
    const connection = await prisma.integrationConnection.create({
        data: { tenantId: t, provider: 'microsoft-agent-365', name: 'Agent 365', isEnabled: true, configJson: {} },
    });
    const identity = await prisma.agentEntraIdentity.create({
        data: {
            tenantId: t,
            registeredAgentId: agentIds[0],
            connectionId: connection.id,
            state: 'ACTIVE',
            entraTenantId: randomUUID(),
            blueprintAppId: randomUUID(),
            entraObjectId: randomUUID(),
            entraAppId: randomUUID(),
            sponsorObjectId: randomUUID(),
            registeredByUserId: user.id,
            registeredAt: new Date(),
        },
    });
    Object.assign(seeded[t], { agentId: agentIds[0], otherAgentId: agentIds[1], identityId: identity.id, connectionId: connection.id });
}

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: TENANTS } };
    await prisma.agent365TelemetryExport.deleteMany({ where: t });
    await prisma.workflowRun.deleteMany({ where: t });
    await prisma.agentEntraIdentity.deleteMany({ where: t });
    await prisma.integrationConnection.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    await prisma.tenantSecuritySettings.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({ where: { emailHash: { in: TENANTS.map((x) => hashForLookup(emailOf(x))) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

beforeAll(async () => {
    await clearOwnRows();
    for (const t of TENANTS) await seedTenant(t);
});
afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

const reasonOf = async (p: Promise<unknown>): Promise<string | undefined> => {
    try {
        await p;
        return undefined;
    } catch (err) {
        return ((err as { details?: { reason?: string } }).details?.reason) ?? (err as Error).name;
    }
};

async function runFor(t: string, agentId: string | null, status: 'RUNNING' | 'COMPLETED' | 'FAILED' = 'RUNNING') {
    return prisma.workflowRun.create({ data: { tenantId: t, workflowKey: 'posture-review', status, agentId } });
}
const exportsOf = (runId: string) => prisma.agent365TelemetryExport.findMany({ where: { runId } });

// ═════════════════════════════════════════════════════════════════════

describe('the owner turns Agent 365 telemetry on', () => {
    it('starts off, with the connection and the identity counted', async () => {
        expect(await getAgent365TelemetrySetting(ctxFor(T1))).toEqual({
            enabled: false,
            acknowledgedAt: null,
            connection: 'CONNECTED',
            activeIdentities: 1,
            pendingExports: 0,
            recent: { sent: 0, notSent: 0, lastProblem: null },
        });
    });

    it('refuses an ADMIN, an API key, an agent and a job, reading as well as writing', async () => {
        expect(await reasonOf(getAgent365TelemetrySetting(ctxFor(T1, 'ADMIN')))).toBe('AGENT365_TELEMETRY_IS_OWNER_TIER');
        expect(await reasonOf(setAgent365Telemetry(ctxFor(T1, 'ADMIN'), { enabled: true, acknowledged: true }))).toBe(
            'AGENT365_TELEMETRY_IS_OWNER_TIER',
        );
        for (const over of [{ apiKeyId: 'key_1' }, { agentId: seeded[T1].agentId }, { actorType: 'JOB' as const }]) {
            expect(await reasonOf(setAgent365Telemetry(ctxFor(T1, 'OWNER', over), { enabled: true, acknowledged: true }))).toBe(
                'AGENT365_TELEMETRY_NOT_A_PERSON',
            );
        }
    });

    it('refuses without the acknowledgement', async () => {
        expect(await reasonOf(setAgent365Telemetry(ctxFor(T1), { enabled: true }))).toBe('AGENT365_TELEMETRY_NOT_ACKNOWLEDGED');
        expect(await reasonOf(setAgent365Telemetry(ctxFor(T1), { enabled: true, acknowledged: false }))).toBe(
            'AGENT365_TELEMETRY_NOT_ACKNOWLEDGED',
        );
    });

    it('refuses with no connection, and with two', async () => {
        await prisma.integrationConnection.update({ where: { id: seeded[T2].connectionId }, data: { isEnabled: false } });
        expect(await reasonOf(setAgent365Telemetry(ctxFor(T2), { enabled: true, acknowledged: true }))).toBe(
            'AGENT365_TELEMETRY_NO_CONNECTION',
        );
        await prisma.integrationConnection.update({ where: { id: seeded[T2].connectionId }, data: { isEnabled: true } });
        const second = await prisma.integrationConnection.create({
            data: { tenantId: T2, provider: 'microsoft-agent-365', name: 'Second', isEnabled: true, configJson: {} },
        });
        expect(await reasonOf(setAgent365Telemetry(ctxFor(T2), { enabled: true, acknowledged: true }))).toBe(
            'AGENT365_TELEMETRY_AMBIGUOUS_CONNECTION',
        );
        await prisma.integrationConnection.delete({ where: { id: second.id } });
    });

    it('records the acknowledging owner and audits the change', async () => {
        const { setting } = await setAgent365Telemetry(ctxFor(T1), { enabled: true, acknowledged: true });
        expect(setting.enabled).toBe(true);
        const row = await prisma.tenantSecuritySettings.findUniqueOrThrow({ where: { tenantId: T1 } });
        expect(row.agent365TelemetryAcknowledgedByUserId).toBe(seeded[T1].ownerUserId);
        expect(row.agent365TelemetryAcknowledgedAt).not.toBeNull();
        const audit = await prisma.auditLog.findFirst({ where: { tenantId: T1, action: 'AGENT365_TELEMETRY_CHANGED' } });
        expect(audit).not.toBeNull();
        // The other tenant is untouched.
        expect((await getAgent365TelemetrySetting(ctxFor(T2))).enabled).toBe(false);
    });

    it('the database refuses an enabled switch that names nobody', async () => {
        await expect(
            prisma.tenantSecuritySettings.upsert({
                where: { tenantId: T2 },
                create: { tenantId: T2, agent365TelemetryEnabled: true },
                update: { agent365TelemetryEnabled: true },
            }),
        ).rejects.toThrow(/TenantSecuritySettings_agent365_telemetry_acknowledged/);
    });
});

describe('the settle trigger queues a run', () => {
    it('when a registered agent run ends, once', async () => {
        const run = await runFor(T1, seeded[T1].agentId);
        expect(await exportsOf(run.id)).toHaveLength(0);
        await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'COMPLETED' } });
        const queued = await exportsOf(run.id);
        expect(queued).toMatchObject([
            { tenantId: T1, registeredAgentId: seeded[T1].agentId, identityId: seeded[T1].identityId, status: 'PENDING', attempts: 0 },
        ]);
        // A second terminal write queues nothing more.
        await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'FAILED' } });
        expect(await exportsOf(run.id)).toHaveLength(1);
    });

    it('when a run is inserted already ended', async () => {
        const run = await runFor(T1, seeded[T1].agentId, 'FAILED');
        expect(await exportsOf(run.id)).toHaveLength(1);
    });

    it('not for an agent with no Agent 365 identity, nor a run with no agent', async () => {
        for (const agentId of [seeded[T1].otherAgentId, null]) {
            const run = await runFor(T1, agentId, 'COMPLETED');
            expect(await exportsOf(run.id)).toHaveLength(0);
        }
    });

    it('not for an identity that is not ACTIVE', async () => {
        await prisma.agentEntraIdentity.update({ where: { id: seeded[T1].identityId }, data: { state: 'DISABLED', disabledAt: new Date() } });
        const run = await runFor(T1, seeded[T1].agentId, 'COMPLETED');
        expect(await exportsOf(run.id)).toHaveLength(0);
        await prisma.agentEntraIdentity.update({ where: { id: seeded[T1].identityId }, data: { state: 'ACTIVE', disabledAt: null } });
    });

    it('not while the workspace has not opted in', async () => {
        const run = await runFor(T2, seeded[T2].agentId, 'COMPLETED');
        expect(await exportsOf(run.id)).toHaveLength(0);
    });

    it('is invisible to another tenant', async () => {
        expect((await getAgent365TelemetrySetting(ctxFor(T1))).pendingExports).toBeGreaterThan(0);
        expect((await getAgent365TelemetrySetting(ctxFor(T2))).pendingExports).toBe(0);
    });
});

describe('turning it off', () => {
    it('cancels what waits, in the same change, and queues nothing after', async () => {
        const pending = await prisma.agent365TelemetryExport.count({ where: { tenantId: T1, status: 'PENDING' } });
        expect(pending).toBeGreaterThan(0);
        const result = await setAgent365Telemetry(ctxFor(T1), { enabled: false });
        expect(result.cancelledExports).toBe(pending);
        expect(result.setting).toMatchObject({ enabled: false, pendingExports: 0 });
        const cancelled = await prisma.agent365TelemetryExport.findMany({ where: { tenantId: T1 } });
        expect(cancelled.every((r) => r.status === 'CANCELLED' && r.outcomeReason === 'TELEMETRY_DISABLED' && r.settledAt)).toBe(true);
        const run = await runFor(T1, seeded[T1].agentId, 'COMPLETED');
        expect(await exportsOf(run.id)).toHaveLength(0);
    });

    it('is always allowed, even with no connection left', async () => {
        await setAgent365Telemetry(ctxFor(T1), { enabled: true, acknowledged: true });
        await prisma.integrationConnection.update({ where: { id: seeded[T1].connectionId }, data: { isEnabled: false } });
        const { setting } = await setAgent365Telemetry(ctxFor(T1), { enabled: false });
        expect(setting).toMatchObject({ enabled: false, connection: 'NONE' });
    });
});
