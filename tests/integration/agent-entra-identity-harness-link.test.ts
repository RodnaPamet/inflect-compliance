/**
 * Microsoft Agent 365 Step 4 (owner decision 2026-12-13): a harness scan that
 * reports the Entra agent identity Inflect created for a register row links it
 * to that row, through the real ingest, against a real database.
 *
 *   1. A COMPLETE SCAN links the principal and closes its SHADOW_AGENT finding,
 *      with no claim in the report and no intake.
 *   2. AN INCOMPLETE SCAN links it but holds the finding.
 *   3. A REPORT NAMING ANOTHER LIVE ROW WINS, and the identity's agent records it.
 *   4. THE INTAKE NAMING ANOTHER ROW: neither links, and it is audited.
 *   5. A RETIRED AGENT, AND A DELETED IDENTITY, LINK NOTHING.
 *   6. TWO TENANTS: tenant B's identity for the same object id links nothing in A.
 *
 * Identity rows are inserted directly: the one writer reaches Microsoft Graph,
 * and what is under test is the ingest's reading of them.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import {
    LISTED_AGENT_OBJECT_ID,
    PACKAGE_ONLY_AGENT_ID,
    createFakeScanner,
    validReportBody,
    validV6ReportBody,
    type FakeScanner,
} from '../helpers/agent-harness-fake-scanner';
import { createRegisteredAgent, retireRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import { ingestHarnessReport } from '@/app-layer/usecases/agent-harness-scans';
import { addHarnessScannerKey } from '@/app-layer/usecases/agent-harness-scanner-keys';
import { registerShadowAgent } from '@/app-layer/usecases/agent-registration-intake';
import type { HarnessReportAgentV2, HarnessReportBodyV2 } from '@/lib/agentic/harness-contract';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const T1 = 'entra-id-link-one';
const T2 = 'entra-id-link-two';
const ALL_TENANTS = [T1, T2];

/** The principals T1's scans report. Each case gets its own object id. */
const CASES = ['complete', 'incomplete', 'reported', 'intake', 'retired', 'deleted', 'foreign'] as const;
type Case = (typeof CASES)[number];
const OID: Record<Case, string> = {
    complete: '11111111-1111-4111-8111-111111111111',
    incomplete: '22222222-2222-4222-8222-222222222222',
    reported: '33333333-3333-4333-8333-333333333333',
    intake: '44444444-4444-4444-8444-444444444444',
    retired: '55555555-5555-4555-8555-555555555555',
    deleted: '66666666-6666-4666-8666-666666666666',
    foreign: '77777777-7777-4777-8777-777777777777',
};
/** The scanner reports upper case; the identity row stores lower case. */
const discoveredIdOf = (c: Case) => `entra:sp:${OID[c].toUpperCase()}`;

interface Seeded {
    owner: string;
    scannerAgentId: string;
    targetAgentId: string;
    scanner: FakeScanner;
}
const seeded: Record<string, Seeded> = {};
let scanSeq = 0;

const emailOf = (tenantId: string) => `owner@${tenantId}.test`;
const ctxFor = (tenantId: string): RequestContext =>
    makeRequestContext(Role.OWNER, { tenantId, tenantSlug: tenantId, userId: seeded[tenantId].owner });

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: ALL_TENANTS } };
    await prisma.agentEntraIdentity.deleteMany({ where: t });
    await prisma.agentServicePrincipalConfirmation.deleteMany({ where: t });
    await prisma.agentHarnessScanItem.deleteMany({ where: t });
    await prisma.agentHarnessScan.deleteMany({ where: t });
    await prisma.discoveredAgent.deleteMany({ where: t });
    await prisma.agentHarnessScannerKey.deleteMany({ where: t });
    await prisma.finding.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystemRequirementLink.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, ALL_TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
    });
    await prisma.user.deleteMany({ where: { emailHash: { in: ALL_TENANTS.map((t) => hashForLookup(emailOf(t))) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: ALL_TENANTS } } });
}

async function seedTenant(tenantId: string): Promise<void> {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
    const user = await prisma.user.create({ data: { email: emailOf(tenantId), emailHash: hashForLookup(emailOf(tenantId)) } });
    await prisma.tenantMembership.create({
        data: { tenantId, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE },
    });
    seeded[tenantId] = { owner: user.id } as Seeded;
}

async function registerAgent(tenantId: string, name: string) {
    const s = seeded[tenantId];
    return createRegisteredAgent(ctxFor(tenantId), {
        aiSystemId: (await prisma.aiSystem.create({ data: { tenantId, name: `Host of ${name}`, ownerUserId: s.owner } })).id,
        name,
        autonomyLevel: 2,
        dataAccessScope: 'READ_TENANT_DATA',
        reversibility: 'COMPENSABLE',
        provenance: 'FIRST_PARTY',
        ownerUserId: s.owner,
    });
}

/** An identity row as the one writer leaves it, ACTIVE unless `state` says otherwise. */
async function identityFor(tenantId: string, agentId: string, oid: string, state: 'ACTIVE' | 'DELETED' = 'ACTIVE') {
    await prisma.agentEntraIdentity.create({
        data: {
            tenantId,
            registeredAgentId: agentId,
            connectionId: 'conn-a365',
            state,
            entraTenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            blueprintAppId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            entraObjectId: oid,
            entraAppId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            registeredByUserId: seeded[tenantId].owner,
            registeredAt: new Date(),
            ...(state === 'DELETED' ? { deletedByUserId: seeded[tenantId].owner, deletedAt: new Date() } : {}),
        },
    });
}

function bodyFor(claims: Partial<Record<Case, string>> = {}, opts: { incomplete?: boolean } = {}): HarnessReportBodyV2 {
    const s = seeded[T1];
    const body = validReportBody();
    body.scan.id = `scan_${T1}_${++scanSeq}`;
    body.scan.scanner.agentId = s.scannerAgentId;
    body.agents[0].registeredAgentId = s.targetAgentId;
    const template: HarnessReportAgentV2 = body.agents[1];
    body.agents = [
        body.agents[0],
        ...CASES.map((c) => ({ ...template, discoveredId: discoveredIdOf(c), registeredAgentId: claims[c] ?? null })),
    ];
    body.findings = [];
    if (opts.incomplete) {
        body.population.sources = body.population.sources.map((src) =>
            src.kind === 'mcp' ? { kind: 'mcp', status: 'INCOMPLETE', reason: 'BYTE_CAP', rows: 1 } : src,
        );
    }
    return body;
}

const scan = (claims: Partial<Record<Case, string>> = {}, opts: { incomplete?: boolean } = {}) =>
    ingestHarnessReport(ctxFor(T1), seeded[T1].scanner.serialise(bodyFor(claims, opts)));

const da = (c: Case) =>
    prisma.discoveredAgent.findFirstOrThrow({ where: { tenantId: T1, discoveredId: discoveredIdOf(c) } });
const shadowFinding = (c: Case) =>
    prisma.finding.findFirstOrThrow({ where: { tenantId: T1, sourceRef: `SHADOW_AGENT:${discoveredIdOf(c)}` } });

const agentFor: Partial<Record<Case, string>> = {};

beforeAll(async () => {
    await clearOwnRows();
    await seedTenant(T1);
    await seedTenant(T2);
    const s = seeded[T1];
    const scannerAgent = await registerAgent(T1, 'Harness scanner');
    const targetAgent = await registerAgent(T1, 'Reporting agent');
    const scanner = createFakeScanner();
    await addHarnessScannerKey(ctxFor(T1), { agentId: scannerAgent.id, publicKey: scanner.publicKeyHex });
    Object.assign(s, { scannerAgentId: scannerAgent.id, targetAgentId: targetAgent.id, scanner });

    // A first scan with no identity rows: every principal is a shadow agent.
    await scan();
});

afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

describe('before any identity exists', () => {
    it('every reported principal is an unlinked shadow agent', async () => {
        for (const c of CASES) {
            expect((await da(c)).registeredAgentId).toBeNull();
            expect((await shadowFinding(c)).status).toBe('OPEN');
        }
    });
});

describe('Inflect\'s own Entra identity links its principal', () => {
    it('a complete scan with no claim links the agent and closes SHADOW_AGENT', async () => {
        const agent = await registerAgent(T1, 'Agent with identity');
        agentFor.complete = agent.id;
        await identityFor(T1, agent.id, OID.complete);

        const result = await scan();
        expect(result.complete).toBe(true);
        expect((await da('complete')).registeredAgentId).toBe(agent.id);
        expect((await shadowFinding('complete')).status).toBe('CLOSED');
    });

    it('an incomplete scan links the agent but holds the finding; the next complete scan closes it', async () => {
        const agent = await registerAgent(T1, 'Agent seen partly');
        await identityFor(T1, agent.id, OID.incomplete);

        const partial = await scan({}, { incomplete: true });
        expect(partial.complete).toBe(false);
        expect((await da('incomplete')).registeredAgentId).toBe(agent.id);
        expect((await shadowFinding('incomplete')).status).toBe('OPEN');

        await scan();
        expect((await shadowFinding('incomplete')).status).toBe('CLOSED');
    });
});

describe('disagreements', () => {
    it('a report naming another live row wins, and the identity\'s agent records it', async () => {
        const agent = await registerAgent(T1, 'Agent overridden');
        await identityFor(T1, agent.id, OID.reported);

        const result = await scan({ reported: seeded[T1].targetAgentId });
        expect((await da('reported')).registeredAgentId).toBe(seeded[T1].targetAgentId);

        const rows = await prisma.auditLog.findMany({
            where: { tenantId: T1, action: 'AGENT_ENTRA_IDENTITY_LINK_CONFLICT', entityId: agent.id },
            select: { detailsJson: true },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].detailsJson).toMatchObject({
            operation: 'entra_identity_link_overridden',
            after: {
                discoveredId: discoveredIdOf('reported'),
                identityRegisteredAgentId: agent.id,
                otherRegisteredAgentId: seeded[T1].targetAgentId,
                scanRef: result.scanRef,
            },
        });
        // The intake-link audit is not written for an identity's claim.
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AGENT_INTAKE_LINK_CONFLICT' } })).toBe(0);
    });

    it('the intake naming another row: neither links, the finding stays open, and it is audited', async () => {
        const finding = await shadowFinding('intake');
        const registered = await registerShadowAgent(ctxFor(T1), {
            findingId: finding.id,
            ownerUserId: seeded[T1].owner,
            confirmOwner: true,
            name: 'Registered from the scan',
            autonomyLevel: 3,
            dataAccessScope: 'WRITE_TENANT_DATA',
            reversibility: 'COMPENSABLE',
            provenance: 'FIRST_PARTY',
            deploymentRole: 'DEPLOYER',
        });
        const agent = await registerAgent(T1, 'Agent with a disputed identity');
        await identityFor(T1, agent.id, OID.intake);

        const result = await scan();
        expect(result.complete).toBe(true);
        expect((await da('intake')).registeredAgentId).toBeNull();
        expect((await shadowFinding('intake')).status).toBe('OPEN');

        const row = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: T1, action: 'AGENT_ENTRA_IDENTITY_LINK_CONFLICT', entityId: agent.id },
            orderBy: { createdAt: 'desc' },
            select: { detailsJson: true },
        });
        expect(row.detailsJson).toMatchObject({
            operation: 'entra_identity_intake_disagree',
            after: { identityRegisteredAgentId: agent.id, otherRegisteredAgentId: registered.agentId },
        });
    });
});

describe('what links nothing', () => {
    it('a retired agent\'s identity links nothing', async () => {
        const agent = await registerAgent(T1, 'Agent to retire');
        await identityFor(T1, agent.id, OID.retired);
        await retireRegisteredAgent(ctxFor(T1), agent.id);
        // Retirement disables the identity only once Graph confirms; with no
        // connection here the row is still ACTIVE, which is the case to hold.
        await prisma.agentEntraIdentity.updateMany({ where: { tenantId: T1, registeredAgentId: agent.id }, data: { state: 'ACTIVE' } });

        await scan();
        expect((await da('retired')).registeredAgentId).toBeNull();
        expect((await shadowFinding('retired')).status).toBe('OPEN');
    });

    it('a DELETED identity links nothing', async () => {
        const agent = await registerAgent(T1, 'Agent whose identity was removed');
        await identityFor(T1, agent.id, OID.deleted, 'DELETED');

        await scan();
        expect((await da('deleted')).registeredAgentId).toBeNull();
        expect((await shadowFinding('deleted')).status).toBe('OPEN');
    });

    it('tenant B\'s identity for the same object id links nothing in tenant A', async () => {
        const foreign = await registerAgent(T2, 'Tenant B agent');
        await identityFor(T2, foreign.id, OID.foreign);

        await scan();
        expect((await da('foreign')).registeredAgentId).toBeNull();
        expect((await shadowFinding('foreign')).status).toBe('OPEN');
    });
});

describe('a later scan keeps the link', () => {
    it('the identity-linked principal stays linked and its finding closed', async () => {
        await scan();
        expect((await da('complete')).registeredAgentId).toBe(agentFor.complete);
        expect((await shadowFinding('complete')).status).toBe('CLOSED');
    });
});

describe('a /6 report: Microsoft-side agents read in through agent365 and entra-agent-id (scanent 0.29.0, #6339)', () => {
    const LISTED_ID = `entra:sp:${LISTED_AGENT_OBJECT_ID}`;

    function v6Body() {
        const s = seeded[T1];
        const body = validV6ReportBody();
        body.scan.id = `scan_${T1}_${++scanSeq}`;
        body.scan.scanner.agentId = s.scannerAgentId;
        body.agents[0].registeredAgentId = s.targetAgentId;
        body.findings = [];
        return body;
    }

    it('is accepted with both new sources stored; an agent the directory lists is a shadow agent until Inflect\'s own identity links it', async () => {
        const body = v6Body();
        const first = await ingestHarnessReport(ctxFor(T1), seeded[T1].scanner.serialise(body));
        expect(first.complete).toBe(true);
        const stored = await prisma.agentHarnessScan.findFirstOrThrow({ where: { tenantId: T1, scanRef: body.scan.id } });
        const kinds = (stored.sourcesJson as Array<{ kind: string }>).map((src) => src.kind);
        expect(kinds).toEqual(expect.arrayContaining(['agent365', 'entra-agent-id']));

        const listed = await prisma.discoveredAgent.findFirstOrThrow({ where: { tenantId: T1, discoveredId: LISTED_ID } });
        expect(listed.registeredAgentId).toBeNull();
        for (const id of [LISTED_ID, PACKAGE_ONLY_AGENT_ID]) {
            const shadow = await prisma.finding.findFirstOrThrow({ where: { tenantId: T1, sourceRef: `SHADOW_AGENT:${id}` } });
            expect({ id, status: shadow.status }).toEqual({ id, status: 'OPEN' });
            // LISTED_AS_AN_AGENT: no UNREGISTERED_IDENTITY for a principal the directory lists as an agent.
            const unregistered = await prisma.finding.findFirst({ where: { tenantId: T1, sourceRef: `UNREGISTERED_IDENTITY:${id}` } });
            expect({ id, unregistered }).toEqual({ id, unregistered: null });
        }

        // Inflect created this identity (Step 2): the next complete scan links it and closes SHADOW_AGENT.
        const agent = await registerAgent(T1, 'Agent listed in Agent 365');
        await identityFor(T1, agent.id, LISTED_AGENT_OBJECT_ID);
        await ingestHarnessReport(ctxFor(T1), seeded[T1].scanner.serialise(v6Body()));
        expect((await prisma.discoveredAgent.findFirstOrThrow({ where: { tenantId: T1, discoveredId: LISTED_ID } })).registeredAgentId).toBe(agent.id);
        expect((await prisma.finding.findFirstOrThrow({ where: { tenantId: T1, sourceRef: `SHADOW_AGENT:${LISTED_ID}` } })).status).toBe('CLOSED');
        // The package with no identity has nothing to link it, so its finding stays open.
        expect((await prisma.finding.findFirstOrThrow({ where: { tenantId: T1, sourceRef: `SHADOW_AGENT:${PACKAGE_ONLY_AGENT_ID}` } })).status).toBe('OPEN');
    });
});
