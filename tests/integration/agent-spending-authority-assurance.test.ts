/**
 * WHAT INFLECT CAN SHOW SOMEBODY ELSE ABOUT AN AGENT'S SPENDING AUTHORITY
 * (Agent Pay 3.1 and 3.2), proved on rows.
 *
 * Two readers of the same records. The month's evidence, one artefact per agent
 * per control, and report 7 of the governance pack. Asserted against a real
 * database because each is a claim about a CHECK, a trigger, an audit row or a
 * row changed in place:
 *
 *   1. WHO GETS ONE. An agent that held an envelope in the month, on the target
 *      controls, whether or not anything happened; nobody else.
 *   2. WHAT IT SAYS. The declaration, the review, the suspension and the kill as
 *      the usecases recorded them, and none of the person, merchant, token or
 *      free text beside them.
 *   3. WHEN IT IS APPROVED. Only when a second person has reviewed what is in
 *      force and no search for undeclared payment fell short.
 *   4. A CLOSED MONTH keeps the envelope it had.
 *   5. RETIREMENT withdraws the open month and nothing else.
 *   6. THE REPORT'S ZERO. "No agent pays undeclared" is a number only when a
 *      scan looked.
 */
import { randomUUID } from 'crypto';
import { MembershipStatus, PrismaClient, Role, type Prisma } from '@prisma/client';

import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { buildSpendingAuthorityReport } from '@/app-layer/usecases/agent-governance-reports';
import { engageKillSwitch } from '@/app-layer/usecases/agent-kill-switch';
import { retireRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import {
    declareAgentSpendingAuthority,
    narrowAgentSpendingAuthority,
    reviewAgentSpendingAuthority,
    withdrawAgentSpendingAuthority,
} from '@/app-layer/usecases/agent-spending-authority';
import {
    emitAgenticEvidence,
    reconcileClosedSpendingAuthorityPeriods,
} from '@/app-layer/usecases/agentic-evidence-emission';
import {
    ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT as KIND,
    ASI_LIBRARY_URN,
    monthlyPeriod,
} from '@/lib/agentic/evidence-artefact';
import { HARNESS_FINDING_SOURCE_KIND, spendingUndeclaredRefOf } from '@/lib/agentic/harness-findings';
import { HARNESS_CONTRACT_V3, HARNESS_CONTRACT_V7 } from '@/lib/agentic/harness-contract-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const T1 = 'spend-assure-one';
const T2 = 'spend-assure-two';
const TENANTS = [T1, T2];
const FW = 'TEST-SPEND-ASSURE-ASI';
const CODES = ['ASI02', 'ASI03', 'ASI04'] as const;
/** The two of `CODES` this kind targets. ASI04 is installed to prove it lands on neither side. */
const TARGETED = ['ASI02', 'ASI03'] as const;

type Person = 'owner' | 'declarer' | 'reviewer' | 'agentOwner' | 'consenter';
const PEOPLE: Person[] = ['owner', 'declarer', 'reviewer', 'agentOwner', 'consenter'];

/** Strings a reader of the evidence or the report must never meet. */
const TOKEN_REFERENCE = 'REF-NEVER-PRINTED';
const TOKEN_REQUESTOR = 'Platform Never Printed';
const MERCHANT = 'never-printed.example.com';
const KILL_REASON = 'reason a person typed, never printed';
const FINDING_TEXT = 'finding text, never printed';
const AGENT_NAME = 'Name never printed in evidence';

const users: Record<string, Record<Person, string>> = {};
const controls: Record<string, Record<string, string>> = {};
let seq = 0;

const OPEN = () => monthlyPeriod(new Date());
const CLOSED = () => monthlyPeriod(new Date(OPEN().start.getTime() - 1));
const DAY = 86_400_000;
const inClosedMonth = (day: number) => new Date(CLOSED().start.getTime() + day * DAY);

const ctxAs = (who: Person, tenantId = T1): RequestContext =>
    makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: users[tenantId][who] });
const emailOf = (tenantId: string, who: Person) => `${who}@${tenantId}.test`;

async function makeAgent(tenantId = T1, name = AGENT_NAME) {
    seq += 1;
    const sys = await prisma.aiSystem.create({
        data: { tenantId, name: `assure host ${seq}`, ownerUserId: users[tenantId].agentOwner, riskTier: 'MINIMAL' },
    });
    return prisma.registeredAgent.create({
        data: {
            tenantId,
            aiSystemId: sys.id,
            name: `${name} ${seq}`,
            autonomyLevel: 1,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: users[tenantId].agentOwner,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
            // Registered before the months these tests ask about.
            createdAt: new Date(CLOSED().start.getTime() - DAY),
        },
    });
}

const EXPIRES_AT = new Date(Date.now() + 90 * DAY).toISOString();
const envelopeInput = (tenantId: string) => ({
    rail: 'AGENT_PAY_TOKEN' as const,
    perTransactionLimitMinor: 5_000,
    periodBudgetMinor: 50_000,
    budgetPeriod: 'MONTH' as const,
    currency: 'EUR',
    merchantDomains: [MERCHANT],
    merchantCategoryCodes: ['4511'],
    expiresAt: EXPIRES_AT,
    consentedByUserId: users[tenantId].consenter,
    tokenRequestor: TOKEN_REQUESTOR,
    tokenReference: TOKEN_REFERENCE,
});

async function declare(agentId: string, tenantId = T1) {
    const { authority } = await declareAgentSpendingAuthority(ctxAs('declarer', tenantId), agentId, envelopeInput(tenantId));
    return authority;
}
async function declareAndReview(agentId: string, tenantId = T1) {
    const authority = await declare(agentId, tenantId);
    await reviewAgentSpendingAuthority(ctxAs('reviewer', tenantId), agentId, 'AGENT_PAY_TOKEN', {
        declaredAt: authority.declaredAt,
    });
    return authority;
}

/**
 * Moves what the usecases just wrote about one agent's envelope into the month
 * that ended. The envelope's triggers and the audit trail's refuse such a write
 * from any product path, so it goes round them, as the audit clean-up does.
 */
async function backdate(agentId: string, at: Date) {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(
            `UPDATE "AuditLog" SET "createdAt" = $1::timestamp
              WHERE "entity" = 'AgentSpendingAuthority'
                AND "entityId" IN (SELECT "id" FROM "AgentSpendingAuthority" WHERE "agentId" = $2)`,
            at, agentId,
        );
        await tx.$executeRawUnsafe(
            `UPDATE "AgentSpendingAuthority"
                SET "createdAt" = $1::timestamp, "declaredAt" = $1::timestamp, "updatedAt" = $1::timestamp,
                    "reviewedAt" = CASE WHEN "reviewedAt" IS NULL THEN NULL ELSE $1::timestamp END
              WHERE "agentId" = $2`,
            at, agentId,
        );
        // The finding a declaration on an ACTIVE agent raises and its review closes.
        await tx.$executeRawUnsafe(
            `UPDATE "Finding" SET "createdAt" = $1::timestamp, "updatedAt" = $1::timestamp WHERE "sourceRef" LIKE $2`,
            at, `${agentId}:%`,
        );
    });
}

/** A scanner with a trusted key, and the scan it sent, if any. */
async function scanner(
    scan: { contract: string | null; complete?: boolean; kind?: string; asOf?: Date } | null,
    tenantId = T1,
) {
    const agent = await makeAgent(tenantId, 'scanner');
    const key = await prisma.agentHarnessScannerKey.create({
        data: {
            tenantId,
            agentId: agent.id,
            publicKey: `pub-${agent.id}`,
            keyFingerprint: `fp-${agent.id}`,
            createdByUserId: users[tenantId].owner,
            // Trusted since before the scan it sent.
            ...(scan?.asOf ? { createdAt: new Date(scan.asOf.getTime() - DAY) } : {}),
        },
    });
    if (scan !== null) {
        const complete = scan.complete ?? true;
        const sources: Prisma.InputJsonValue = [
            { kind: scan.kind ?? 'code', status: complete ? 'COMPLETE' : 'TRUNCATED', rows: 3, ...(complete ? {} : { reason: 'PAGE_LIMIT' }) },
        ];
        await prisma.agentHarnessScan.create({
            data: {
                tenantId,
                scanRef: randomUUID(),
                scannerAgentId: agent.id,
                scannerKeyId: key.id,
                scannerVersion: '0.0.0',
                scannerManifestHash: 'sha256:0',
                contract: scan.contract,
                asOf: scan.asOf ?? new Date(Date.now() - 60_000),
                reportDigest: `sha256:${agent.id}`,
                signature: 'sig',
                complete,
                sourcesJson: sources,
                agentCount: 3,
            },
        });
    }
    return agent;
}

const undeclaredFinding = (agentId: string, tenantId = T1) =>
    prisma.finding.create({
        data: {
            tenantId,
            severity: 'HIGH',
            type: 'OBSERVATION',
            title: FINDING_TEXT,
            description: FINDING_TEXT,
            sourceKind: HARNESS_FINDING_SOURCE_KIND,
            sourceRef: spendingUndeclaredRefOf(agentId),
        },
    });

const rowsOf = (tenantId = T1) =>
    prisma.agenticEvidenceArtefact.findMany({
        where: { tenantId, kind: KIND },
        orderBy: [{ periodStart: 'asc' }, { agentId: 'asc' }, { controlId: 'asc' }],
        select: {
            id: true, agentId: true, controlId: true, periodStart: true, recordCount: true,
            sourceDigest: true, status: true, withdrawnReason: true,
            evidence: { select: { id: true, title: true, content: true, status: true, isArchived: true } },
        },
    });
const emit = (asOf = new Date(), tenantId = T1) => emitAgenticEvidence(ctxAs('owner', tenantId), { asOf });

async function clearRecords(): Promise<void> {
    const t = { tenantId: { in: TENANTS } };
    await prisma.notification.deleteMany({ where: t });
    await prisma.notificationOutbox.deleteMany({ where: t });
    await prisma.task.deleteMany({ where: t });
    await prisma.agenticEvidenceArtefact.deleteMany({ where: t });
    await prisma.evidenceControlLink.deleteMany({ where: t });
    await prisma.evidence.deleteMany({ where: t });
    await prisma.finding.deleteMany({ where: t });
    await prisma.agentHarnessScan.deleteMany({ where: t });
    await prisma.agentHarnessScannerKey.deleteMany({ where: t });
    await prisma.agentKillSwitch.deleteMany({ where: t });
    await prisma.agentSpendingAuthority.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
}

async function clearOwnRows(): Promise<void> {
    await clearRecords();
    await prisma.controlRequirementLink.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.control.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.frameworkRequirement.deleteMany({ where: { framework: { key: FW } } });
    await prisma.framework.deleteMany({ where: { key: FW } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({
        where: {
            OR: [
                { emailHash: { in: TENANTS.flatMap((tn) => PEOPLE.map((p) => hashForLookup(emailOf(tn, p)))) } },
                { id: { in: TENANTS.map((tn) => `sys_${tn}`) } },
            ],
        },
    });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

beforeAll(async () => {
    await resetDatabase(prisma);
    await clearOwnRows();
    const framework = await prisma.framework.create({
        data: { key: FW, name: 'OWASP Agentic AI Top 10', version: '1.0', kind: 'INDUSTRY_STANDARD', sourceUrn: ASI_LIBRARY_URN },
    });
    const requirementIds: Record<string, string> = {};
    for (const code of CODES) {
        requirementIds[code] = (
            await prisma.frameworkRequirement.create({ data: { frameworkId: framework.id, code, title: code } })
        ).id;
    }
    for (const tenantId of TENANTS) {
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
        users[tenantId] = {} as Record<Person, string>;
        controls[tenantId] = {};
        for (const who of PEOPLE) {
            const email = emailOf(tenantId, who);
            const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
            users[tenantId][who] = user.id;
            await prisma.tenantMembership.create({
                data: { tenantId, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE },
            });
        }
        for (const code of CODES) {
            const control = await prisma.control.create({
                data: { tenantId, code: `SA-${code}`, name: `Control for ${code}`, status: 'IMPLEMENTED' },
            });
            await prisma.controlRequirementLink.create({
                data: { tenantId, controlId: control.id, requirementId: requirementIds[code] },
            });
            controls[tenantId][code] = control.id;
        }
    }
});

afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

beforeEach(clearRecords);

// ─── 1. Who gets one ─────────────────────────────────────────────────────────

describe('an agent gets a month of spending evidence only if it held an envelope in it', () => {
    it('writes one row per target control for the agent with an envelope, and none for the agent without', async () => {
        const paying = await makeAgent();
        await makeAgent();
        await declareAndReview(paying.id);

        await emit();

        const rows = await rowsOf();
        expect(rows.map((r) => r.agentId)).toEqual([paying.id, paying.id]);
        expect(new Set(rows.map((r) => r.controlId))).toEqual(new Set(TARGETED.map((c) => controls[T1][c])));
        for (const r of rows) {
            expect(r.recordCount).toBe(1);
            expect(r.status).toBe('CURRENT');
        }
    });

    it('still covers the month an envelope was withdrawn in, and not one after it', async () => {
        const agent = await makeAgent();
        await declareAndReview(agent.id);
        await withdrawAgentSpendingAuthority(ctxAs('declarer'), agent.id, 'AGENT_PAY_TOKEN');

        await emit();
        const rows = await rowsOf();
        expect(rows).toHaveLength(2);
        expect(rows[0].evidence.content).toContain('in force: 0');
        expect(rows[0].evidence.content).toContain('withdrawn in the period: 1');

        // The next month: nobody holds an envelope any more, so nothing new is written.
        await emit(new Date(OPEN().end.getTime() + DAY));
        expect(await rowsOf()).toHaveLength(2);
    });

    it('never counts another workspace\'s envelopes', async () => {
        const mine = await makeAgent(T1);
        const theirs = await makeAgent(T2);
        await declareAndReview(mine.id, T1);
        await declareAndReview(theirs.id, T2);

        await emit(new Date(), T1);

        expect((await rowsOf(T1)).every((r) => r.agentId === mine.id)).toBe(true);
        expect(await rowsOf(T2)).toEqual([]);
    });
});

// ─── 2. What it says ─────────────────────────────────────────────────────────

describe('the artefact states the month\'s records and none of the text beside them', () => {
    it('lists the declaration, the narrowing, the review, the finding and the kill, from what the usecases wrote', async () => {
        const agent = await makeAgent();
        await declareAndReview(agent.id);
        await narrowAgentSpendingAuthority(ctxAs('declarer'), agent.id, {
            ...envelopeInput(T1),
            perTransactionLimitMinor: 4_000,
        });
        await engageKillSwitch(ctxAs('owner'), { agentId: agent.id, reason: KILL_REASON });
        await undeclaredFinding(agent.id);

        await emit();

        const [row] = await rowsOf();
        const { content, title } = row.evidence;
        expect(content).toContain('Limits: 4000 per transaction and 50000 per month, in minor units of EUR');
        expect(content).toContain('1 merchant hosts and 1 merchant category codes');
        for (const act of ['declared', 'reviewed by a second person', 'narrowed', 'suspension requested when the agent was stopped']) {
            expect(content).toContain(`Z · Mastercard Agent Pay token · ${act} (audit entry `);
        }
        // Declaring on an agent in service raises a finding and its review closes it.
        expect(content).toMatch(/declared or widened while the agent was active · HIGH · CLOSED/);
        expect(content).toMatch(/no reviewed declaration · HIGH · OPEN/);
        expect(content).toContain('Kill events that reached this agent in the period: 1');
        expect(content).toMatch(/this agent was stopped · in force/);

        const people = Object.values(users[T1]);
        for (const never of [TOKEN_REFERENCE, TOKEN_REQUESTOR, MERCHANT, KILL_REASON, FINDING_TEXT, AGENT_NAME, '@', ...people]) {
            expect(`${title}\n${content}`).not.toContain(never);
        }
    });

    it('writes nothing more on a second pass when no record moved', async () => {
        const agent = await makeAgent();
        await declareAndReview(agent.id);
        await emit();
        const before = await rowsOf();
        await emit();
        expect(await rowsOf()).toEqual(before);
    });
});

// ─── 3. When it is approved ──────────────────────────────────────────────────

describe('a month is APPROVED only when the review happened and the search for undeclared payment did not fall short', () => {
    const statuses = async () => [...new Set((await rowsOf()).map((r) => r.evidence.status))];

    it('waits for review while nobody else has reviewed the envelope, and rises once somebody has', async () => {
        const agent = await makeAgent();
        const authority = await declare(agent.id);
        await emit();
        expect(await statuses()).toEqual(['NEEDS_REVIEW']);
        expect((await rowsOf())[0].evidence.title).toContain(' — INCOMPLETE — ');

        await reviewAgentSpendingAuthority(ctxAs('reviewer'), agent.id, 'AGENT_PAY_TOKEN', { declaredAt: authority.declaredAt });
        await emit();
        expect(await statuses()).toEqual(['APPROVED']);
    });

    it('is not held back when no scanner was ever set up, and says the search was not assessed', async () => {
        const agent = await makeAgent();
        await declareAndReview(agent.id);
        await emit();
        expect(await statuses()).toEqual(['APPROVED']);
        expect((await rowsOf())[0].evidence.content).toContain('Search for undeclared payment: NOT ASSESSED');
    });

    it('is put back to NEEDS_REVIEW, with an audit row, when a later scan falls short', async () => {
        const agent = await makeAgent();
        await declareAndReview(agent.id);
        await scanner({ contract: HARNESS_CONTRACT_V7 });
        await emit();
        expect(await statuses()).toEqual(['APPROVED']);
        expect((await rowsOf())[0].evidence.content).toContain('Search for undeclared payment: COMPLETE');

        await scanner({ contract: HARNESS_CONTRACT_V7, complete: false });
        await emit();
        expect(await statuses()).toEqual(['NEEDS_REVIEW']);
        const evidenceIds = (await rowsOf()).map((r) => r.evidence.id);
        expect(
            await prisma.auditLog.count({ where: { tenantId: T1, entityId: { in: evidenceIds }, action: 'STATUS_CHANGE' } }),
        ).toBe(evidenceIds.length);
    });

    it('never raises an artefact a person rejected', async () => {
        const agent = await makeAgent();
        const authority = await declare(agent.id);
        await emit();
        await prisma.evidence.updateMany({ where: { tenantId: T1 }, data: { status: 'REJECTED' } });
        await reviewAgentSpendingAuthority(ctxAs('reviewer'), agent.id, 'AGENT_PAY_TOKEN', { declaredAt: authority.declaredAt });
        await emit();
        expect(await statuses()).toEqual(['REJECTED']);
    });
});

// ─── 4. A closed month ───────────────────────────────────────────────────────

describe('a month that has ended keeps the envelope it had', () => {
    it('is not rewritten with a limit declared after it ended', async () => {
        const agent = await makeAgent();
        await declareAndReview(agent.id);
        await backdate(agent.id, inClosedMonth(5));
        await emit(CLOSED().start);
        const before = await rowsOf();
        expect(before).toHaveLength(2);
        expect(before[0].evidence.content).toContain('Limits: 5000 per transaction');
        expect(before[0].evidence.content).toMatch(/· declared \(audit entry /);

        // Narrowed today: this month's record, and not the one that ended.
        await narrowAgentSpendingAuthority(ctxAs('declarer'), agent.id, {
            ...envelopeInput(T1),
            perTransactionLimitMinor: 1_000,
        });
        const report = await reconcileClosedSpendingAuthorityPeriods(ctxAs('owner'));
        expect(report.periodLabels).toContain(CLOSED().label);
        expect(await rowsOf()).toEqual(before);

        await emit();
        const open = (await rowsOf()).filter((r) => r.periodStart.getTime() === OPEN().start.getTime());
        expect(open[0].evidence.content).toContain('Limits: 1000 per transaction');
    });

    it('is written by the closed-month pass when the month\'s own last pass missed it', async () => {
        const agent = await makeAgent();
        await declareAndReview(agent.id);
        await backdate(agent.id, inClosedMonth(20));

        await reconcileClosedSpendingAuthorityPeriods(ctxAs('owner'));

        const rows = await rowsOf();
        expect(rows).toHaveLength(2);
        expect(rows.every((r) => r.periodStart.getTime() === CLOSED().start.getTime())).toBe(true);
    });
});

describe('a scan that arrives late', () => {
    it('is read into the older month it describes, whose approval then stands down', async () => {
        const older = monthlyPeriod(new Date(CLOSED().start.getTime() - 1));
        const agent = await makeAgent();
        await declareAndReview(agent.id);
        await backdate(agent.id, new Date(older.start.getTime() + 5 * DAY));
        await emit(older.start);
        const monthOf = async () => (await rowsOf()).filter((r) => r.periodStart.getTime() === older.start.getTime());
        expect((await monthOf()).map((r) => r.evidence.status)).toEqual(['APPROVED', 'APPROVED']);

        // Nothing arrived for it, so the closed-month pass leaves it alone.
        const quiet = await reconcileClosedSpendingAuthorityPeriods(ctxAs('owner'));
        expect(quiet.periodLabels).toEqual([CLOSED().label]);

        await scanner({ contract: HARNESS_CONTRACT_V7, complete: false, asOf: new Date(older.start.getTime() + 9 * DAY) });
        const late = await reconcileClosedSpendingAuthorityPeriods(ctxAs('owner'));
        expect(late.periodLabels).toEqual([CLOSED().label, older.label]);
        const after = await monthOf();
        expect(after.map((r) => r.evidence.status)).toEqual(['NEEDS_REVIEW', 'NEEDS_REVIEW']);
        expect(after[0].evidence.content).toContain('Search for undeclared payment: INCOMPLETE');
    });
});

// ─── 5. Retirement, and what the database holds ──────────────────────────────

describe('a retired agent has no current month of spending evidence', () => {
    it('withdraws the open month with a notice about the kind, keeps the closed one, and never writes it again', async () => {
        const agent = await makeAgent();
        const other = await makeAgent();
        await declareAndReview(agent.id);
        await declareAndReview(other.id);
        await backdate(agent.id, inClosedMonth(5));
        await emit(CLOSED().start);
        await emit();
        const before = await rowsOf();
        const open = OPEN().start.getTime();
        const isMineOpen = (r: { agentId: string | null; periodStart: Date }) =>
            r.agentId === agent.id && r.periodStart.getTime() === open;
        expect(before.filter(isMineOpen)).toHaveLength(2);
        expect(before.filter((r) => !isMineOpen(r))).toHaveLength(4);

        await retireRegisteredAgent(ctxAs('owner'), agent.id);
        const check = async () => {
            const after = await rowsOf();
            expect(after.filter((r) => !isMineOpen(r))).toEqual(before.filter((r) => !isMineOpen(r)));
            for (const r of after.filter(isMineOpen)) {
                expect(r.status).toBe('WITHDRAWN');
                expect(r.withdrawnReason).toBe('AGENT_RETIRED');
                expect(r.evidence.isArchived).toBe(true);
                expect(r.evidence.content).toMatch(/^WITHDRAWN \S+ — AGENT_RETIRED\n/);
            }
            expect(after).toHaveLength(before.length);
        };
        await check();

        // Neither the daily pass nor the closed-month pass writes for it again.
        await emit();
        await reconcileClosedSpendingAuthorityPeriods(ctxAs('owner'));
        await check();
    });

    it('is held below the usecase: the kind needs an agent, an unknown kind is refused, and so is a retired agent\'s row', async () => {
        const agent = await makeAgent();
        const insert = async (kind: string, agentId: string | null) => {
            const evidence = await prisma.evidence.create({
                data: { tenantId: T1, type: 'TEXT', title: 'shape probe', content: 'x', status: 'DRAFT' },
            });
            return prisma.$executeRawUnsafe(
                `INSERT INTO "AgenticEvidenceArtefact"
                   ("id", "tenantId", "controlId", "kind", "agentId", "periodStart", "periodEnd", "evidenceId", "sourceDigest", "status", "updatedAt")
                 VALUES ($1, $2, $3, $4, $5, '2020-01-01T00:00:00Z', '2020-02-01T00:00:00Z', $6, 'probe', 'CURRENT', now())`,
                randomUUID(), T1, controls[T1].ASI03, kind, agentId, evidence.id,
            );
        };
        await expect(insert(KIND, null)).rejects.toThrow(/AgenticEvidenceArtefact_agent_scope/);
        await expect(insert('AGENT_SPENDING_AUTHORITY', null)).rejects.toThrow(/AgenticEvidenceArtefact_kind_known/);
        await expect(insert(KIND, agent.id)).resolves.toBe(1);
        await prisma.agenticEvidenceArtefact.deleteMany({ where: { tenantId: T1 } });
        await prisma.registeredAgent.update({ where: { id: agent.id }, data: { status: 'RETIRED' } });
        await expect(insert(KIND, agent.id)).rejects.toThrow(/AGENT_RETIRED:/);
    });
});

// ─── 6. Report 7 ─────────────────────────────────────────────────────────────

describe('report 7: agents with spending authority', () => {
    const report = (tenantId = T1) => buildSpendingAuthorityReport(ctxAs('owner', tenantId));
    const UNDECLARED = 'spending.agents_paying_undeclared';

    it('lists each envelope by rail with its review and open findings, and leaves a withdrawn one out', async () => {
        const reviewed = await makeAgent();
        const waiting = await makeAgent();
        const withdrawn = await makeAgent();
        await declareAndReview(reviewed.id);
        await declareAgentSpendingAuthority(ctxAs('declarer'), waiting.id, { ...envelopeInput(T1), rail: 'AP4M' });
        await declareAndReview(withdrawn.id);
        await withdrawAgentSpendingAuthority(ctxAs('declarer'), withdrawn.id, 'AGENT_PAY_TOKEN');
        await declareAndReview((await makeAgent(T2)).id, T2);

        const r = await report();
        expect(r.metrics['inventory.agents_with_spending_authority']).toMatchObject({ state: 'MEASURED', value: 2 });
        expect(r.metrics['inventory.agents_with_unreviewed_spending_authority']).toMatchObject({ state: 'MEASURED', value: 1 });
        expect(r.metrics['spending.agents_on_agent_pay_token']).toMatchObject({ state: 'MEASURED', value: 1 });
        expect(r.metrics['spending.agents_on_ap4m']).toMatchObject({ state: 'MEASURED', value: 1 });
        expect(r.metrics['spending.agents_on_other_rail']).toMatchObject({ state: 'MEASURED', value: 0 });
        // Declared while in service and not yet reviewed, so its finding is open.
        expect(r.metrics['spending.agents_widened_while_active']).toMatchObject({ state: 'MEASURED', value: 1 });

        expect(r.body.envelopes.map((e) => [e.agentId, e.rail, e.status, e.unreviewed, e.openFindings])).toEqual([
            [reviewed.id, 'AGENT_PAY_TOKEN', 'REVIEWED', false, 0],
            [waiting.id, 'AP4M', 'DECLARED', true, 1],
        ]);
        expect(r.body.envelopes[0].reviewedAt).toBeInstanceOf(Date);
        expect(r.body.findings.map((f) => [f.agentId, f.about])).toEqual([[waiting.id, 'DECLARED_OR_WIDENED_WHILE_ACTIVE']]);

        const text = JSON.stringify(r);
        for (const never of [TOKEN_REFERENCE, TOKEN_REQUESTOR, MERCHANT, ...Object.values(users[T1])]) {
            expect(text).not.toContain(never);
        }
    });

    it('does not call "none pays undeclared" a zero until a scan has looked in full', async () => {
        await makeAgent();
        expect((await report()).metrics[UNDECLARED]).toMatchObject({
            state: 'NOT_ASSESSED', value: null, basis: 'NO_PAYMENT_DISCOVERY_SCAN',
        });

        const looking = await scanner({ contract: HARNESS_CONTRACT_V7 });
        const looked = await report();
        expect(looked.body.discovery).toEqual({ state: 'COMPLETE', reasons: [] });
        expect(looked.metrics[UNDECLARED]).toMatchObject({ state: 'MEASURED', value: 0 });

        // A second trusted scanner that sent nothing may be the one that reads
        // the agents that pay, so the zero stops being a number again.
        const silent = await scanner(null);
        const short = await report();
        expect(short.metrics[UNDECLARED]).toMatchObject({
            state: 'NOT_ASSESSED', value: null, basis: 'PAYMENT_DISCOVERY_INCOMPLETE',
        });
        expect(short.body.discovery.reasons).toEqual([{ code: 'SCANNER_SILENT', scannerAgentId: silent.id }]);
        expect(looking.id).not.toBe(silent.id);
    });

    it.each([
        ['a report whose contract does not look for payment clients', { contract: HARNESS_CONTRACT_V3 }],
        ['a scan stored before the contract was kept', { contract: null }],
        ['a scan that did not read its sources in full', { contract: HARNESS_CONTRACT_V7, complete: false }],
        ['a scan older than the window', { contract: HARNESS_CONTRACT_V7, asOf: new Date(Date.now() - 200 * DAY) }],
    ])('does not rest a zero on %s', async (_what, scan) => {
        await scanner(scan);
        expect((await report()).metrics[UNDECLARED]).toMatchObject({
            state: 'NOT_ASSESSED', basis: 'PAYMENT_DISCOVERY_INCOMPLETE',
        });
    });

    it('counts an open finding of undeclared payment whatever the scans say, and not a closed one', async () => {
        const agent = await makeAgent();
        const finding = await undeclaredFinding(agent.id);
        const r = await report();
        expect(r.metrics[UNDECLARED]).toMatchObject({ state: 'MEASURED', value: 1 });
        expect(r.body.findings).toEqual([
            expect.objectContaining({ id: finding.id, agentId: agent.id, about: 'PAYS_WITHOUT_DECLARATION', rail: null }),
        ]);
        expect(JSON.stringify(r)).not.toContain(FINDING_TEXT);

        await prisma.finding.update({ where: { id: finding.id }, data: { status: 'CLOSED' } });
        expect((await report()).metrics[UNDECLARED]).toMatchObject({ state: 'NOT_ASSESSED' });
    });

    it('has no population to count over in a workspace with no agent', async () => {
        const r = await report(T2);
        expect(r.metrics['inventory.agents_with_spending_authority']).toMatchObject({
            state: 'NO_POPULATION', basis: 'NO_AGENTS_REGISTERED',
        });
        expect(r.body.envelopes).toEqual([]);
    });
});
