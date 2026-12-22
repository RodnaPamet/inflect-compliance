/**
 * Infleqt Audit 4H (#6245; owner decisions 93-96): the three dashboards at
 * volume, against a real database.
 *
 * A firm of 20 clients, each with a current audit of 200 requests, and one
 * of them with 1,000 (decision 93). For each dashboard:
 *
 *   - every figure equals the count derived from the seeded rows, by the
 *     dashboard's own rules (overdue, due within 30 days, waiting for review,
 *     returned, open findings), drafts and completed audits left out;
 *   - the read makes the SAME number of database statements at volume as it
 *     made over a handful of rows: no statement per request, per row or per
 *     status (decision 94);
 *   - the read finishes inside a generous time ceiling at volume, which a
 *     missing index or a per-row read would break.
 */
import { PrismaClient, type AuditEvidenceRequestStatus } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { observeQueries } from '@/lib/prisma';
import { getOrgServerContext } from '@/lib/server/org-context.server';
import { createTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { getAuditDashboard } from '@/app-layer/usecases/audit-dashboard';
import { getFirmDashboard } from '@/app-layer/usecases/firm-dashboard';
import { getClientDashboard } from '@/app-layer/usecases/client-dashboard';
import type { OrgContext, RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

const SUITE = randomUUID().slice(0, 8);
const FIRM = `vol-firm-${SUITE}`;
const U = { partner: `vol-p-${SUITE}`, manager: `vol-cm-${SUITE}`, colleague: `vol-cc-${SUITE}` };
const NOW = new Date('2026-06-15T10:00:00Z');
const TODAY = Date.UTC(2026, 5, 15);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Decision 93: twenty clients, two hundred requests each, and one with a thousand. */
const CLIENTS = 20;
const PER_CLIENT = 200;
const BIG = 1_000;
/** A handful seeded first, so the statement counts are measured before the volume arrives. */
const FEW = 3;
/** Generous on purpose: it catches a missing index or a per-row read, not a slow runner. */
const CEILING_MS = 3_000;

const STATUSES: AuditEvidenceRequestStatus[] = ['DRAFT', 'OPEN', 'OPEN', 'RETURNED', 'SUBMITTED', 'ACCEPTED', 'CANCELLED'];

interface Seeded {
    status: AuditEvidenceRequestStatus;
    due: number | null;
    askedOfManager: boolean;
}

let orgId = '';
const tenants: { id: string; slug: string; auditId: string; rows: Seeded[]; next: number }[] = [];
const findings: { severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'; open: boolean }[] = [];

function shapeOf(i: number): Seeded {
    return {
        status: STATUSES[i % STATUSES.length],
        // Due from 30 days ago to 59 days ahead, every eleventh with no date.
        due: i % 11 === 0 ? null : TODAY + ((i % 90) - 30) * DAY_MS,
        askedOfManager: i % 2 === 0,
    };
}

async function seedRequests(t: (typeof tenants)[number], count: number) {
    const at = new Date('2026-05-01T00:00:00Z');
    const rows = [];
    const requestees = [];
    for (let k = 0; k < count; k += 1) {
        const i = t.next;
        t.next += 1;
        const s = shapeOf(i);
        const id = `vol-${SUITE}-${t.id.slice(-6)}-${i}`;
        rows.push({
            id,
            tenantId: t.id,
            auditId: t.auditId,
            number: i + 1,
            title: `Request ${i + 1}`,
            status: s.status,
            dueDate: s.due === null ? null : new Date(s.due),
            createdByUserId: U.partner,
            ...(s.status !== 'DRAFT' && s.status !== 'CANCELLED' ? { openedAt: at, openedByUserId: U.partner } : {}),
            ...(s.status === 'SUBMITTED' || s.status === 'ACCEPTED' ? { submittedAt: at, submittedByUserId: U.manager } : {}),
            ...(s.status === 'RETURNED' ? { returnReason: 'More, please.' } : {}),
            ...(s.status === 'ACCEPTED' ? { decidedAt: at, decidedByUserId: U.partner } : {}),
            ...(s.status === 'CANCELLED' ? { cancelledAt: at, cancelledByUserId: U.partner } : {}),
        });
        requestees.push({ tenantId: t.id, requestId: id, userId: s.askedOfManager ? U.manager : U.colleague });
        t.rows.push(s);
    }
    await prisma.auditEvidenceRequest.createMany({ data: rows });
    await prisma.auditEvidenceRequestRequestee.createMany({ data: requestees });
}

async function seedFindings(t: (typeof tenants)[number], count: number) {
    const severities = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
    const data = [];
    for (let k = 0; k < count; k += 1) {
        const i = findings.length;
        const f = { severity: severities[i % 4], open: i % 3 !== 0 };
        findings.push(f);
        data.push({
            tenantId: t.id,
            auditId: t.auditId,
            severity: f.severity,
            type: 'NONCONFORMITY' as const,
            title: `Finding ${i}`,
            description: 'seeded',
            status: f.open ? ('OPEN' as const) : ('CLOSED' as const),
        });
    }
    await prisma.finding.createMany({ data });
}

/** The dashboards' own rules, applied to what was seeded. */
function expected(rows: Seeded[], include: (s: Seeded) => boolean = () => true) {
    const seen = rows.filter((s) => s.status !== 'DRAFT' && s.status !== 'CANCELLED' && include(s));
    const waiting = seen.filter((s) => s.status === 'OPEN' || s.status === 'RETURNED');
    return {
        waiting: waiting.length,
        overdue: waiting.filter((s) => s.due !== null && s.due < TODAY).length,
        upcoming: waiting.filter((s) => s.due !== null && s.due >= TODAY && s.due < TODAY + 31 * DAY_MS).length,
        submitted: seen.filter((s) => s.status === 'SUBMITTED').length,
        accepted: seen.filter((s) => s.status === 'ACCEPTED').length,
        returned: seen.filter((s) => s.status === 'RETURNED').length,
        open: seen.filter((s) => s.status === 'OPEN').length,
    };
}

/** Runs a read, counting every statement it sends and how long it takes. */
async function measure<T>(read: () => Promise<T>): Promise<{ result: T; statements: number; ms: number }> {
    let statements = 0;
    const stop = observeQueries(() => {
        statements += 1;
    });
    const started = Date.now();
    try {
        const result = await read();
        return { result, statements, ms: Date.now() - started };
    } finally {
        stop();
    }
}

async function orgCtx(): Promise<OrgContext> {
    const server = await getOrgServerContext({ orgSlug: FIRM, userId: U.partner, ssoTenantId: null, mfa: {} });
    return {
        requestId: `req-${SUITE}`,
        userId: U.partner,
        organizationId: server.organization.id,
        orgSlug: server.organization.slug,
        orgRole: server.role,
        permissions: server.permissions,
        edition: server.edition,
    };
}

const auditorCtx = (t: (typeof tenants)[number]): RequestContext =>
    makeRequestContext('AUDITOR', { tenantId: t.id, tenantSlug: t.slug, userId: U.partner });
const clientCtx = (t: (typeof tenants)[number]): RequestContext =>
    makeRequestContext('CLIENT', { tenantId: t.id, tenantSlug: t.slug, userId: U.manager, client: { level: 'MANAGER' } });

const before: Record<'audit' | 'clientCompany' | 'clientMine' | 'firm', number> = {
    audit: 0,
    clientCompany: 0,
    clientMine: 0,
    firm: 0,
};

beforeAll(async () => {
    orgId = (await prisma.organization.create({ data: { name: FIRM, slug: FIRM, productEdition: 'AUDIT' } })).id;
    for (const id of Object.values(U)) {
        await prisma.user.create({ data: { id, email: `${id}@example.test`, emailHash: `h-${id}`, name: id } });
    }
    await prisma.orgMembership.create({ data: { organizationId: orgId, userId: U.partner, role: 'ORG_OWNER' } });
    const ctx = await orgCtx();
    for (let c = 0; c < CLIENTS; c += 1) {
        const slug = `vol-${c}-${SUITE}`;
        const { tenant } = await createTenantUnderOrg(ctx, { name: `Client ${String(c).padStart(2, '0')}`, slug });
        const auditId = (
            await prisma.audit.create({ data: { tenantId: tenant.id, title: `FY2025 ${c}`, status: 'IN_PROGRESS' } })
        ).id;
        await prisma.tenantMembership.createMany({
            data: [
                { tenantId: tenant.id, userId: U.manager, role: 'CLIENT', clientLevel: 'MANAGER' },
                { tenantId: tenant.id, userId: U.colleague, role: 'CLIENT', clientLevel: 'CONTRIBUTOR' },
            ],
        });
        tenants.push({ id: tenant.id, slug, auditId, rows: [], next: 0 });
    }
    // A handful first, and the statement counts of each read over them. Each
    // read runs once first: the first read of a workspace also loads what is
    // cached for it after, which is not what is being counted.
    for (const t of tenants) await seedRequests(t, FEW);
    await seedFindings(tenants[0], 2);
    await getAuditDashboard(auditorCtx(tenants[0]), { now: NOW });
    await getClientDashboard(clientCtx(tenants[0]), { now: NOW });
    await getFirmDashboard(await orgCtx(), { now: NOW });
    before.audit = (await measure(() => getAuditDashboard(auditorCtx(tenants[0]), { now: NOW }))).statements;
    before.clientCompany = (await measure(() => getClientDashboard(clientCtx(tenants[0]), { now: NOW }))).statements;
    before.clientMine = (
        await measure(() => getClientDashboard(clientCtx(tenants[0]), { view: 'MINE', now: NOW }))
    ).statements;
    const firmCtx = await orgCtx();
    before.firm = (await measure(() => getFirmDashboard(firmCtx, { now: NOW }))).statements;

    // Then the volume: a thousand on the first client, two hundred on each other.
    await seedRequests(tenants[0], BIG - FEW);
    for (const t of tenants.slice(1)) await seedRequests(t, PER_CLIENT - FEW);
    await seedFindings(tenants[0], 98);
});

afterAll(async () => {
    const ids = tenants.map((t) => t.id);
    await prisma.finding.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.audit.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: { in: ids } } });
    await deleteAuditRowsForTenants(prisma, ids);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, ids);
    });
    await prisma.tenantOnboarding.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
    await prisma.orgDashboardWidget.deleteMany({ where: { organizationId: orgId } });
    await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await deleteAuditRowsForUsers(prisma, Object.values(U));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(U) } } });
    await prisma.$disconnect();
});

describe('the dashboards at volume', () => {
    it('seeded what decision 93 asks', async () => {
        expect(tenants).toHaveLength(CLIENTS);
        expect(await prisma.auditEvidenceRequest.count({ where: { tenantId: tenants[0].id } })).toBe(BIG);
        expect(await prisma.auditEvidenceRequest.count({ where: { tenantId: tenants[1].id } })).toBe(PER_CLIENT);
    });

    it('the audit dashboard: every figure, the same statements, inside the ceiling', async () => {
        const { result, statements, ms } = await measure(() => getAuditDashboard(auditorCtx(tenants[0]), { now: NOW }));
        const e = expected(tenants[0].rows);
        const r = result.requests!;
        expect(r.byStatus.OPEN).toBe(e.open);
        expect(r.byStatus.RETURNED).toBe(e.returned);
        expect(r.byStatus.SUBMITTED).toBe(e.submitted);
        expect(r.byStatus.ACCEPTED).toBe(e.accepted);
        expect(r.overdue).toBe(e.overdue);
        expect(r.awaitingReview).toBe(e.submitted);
        expect(r.upcoming.count).toBe(e.upcoming);
        expect(r.upcoming.items).toHaveLength(10);
        const open = findings.filter((f) => f.open);
        expect(result.findings!.openTotal).toBe(open.length);
        expect(result.findings!.open.CRITICAL).toBe(open.filter((f) => f.severity === 'CRITICAL').length);
        expect(result.findings!.closed).toBe(findings.length - open.length);
        expect(statements).toBe(before.audit);
        expect(ms).toBeLessThan(CEILING_MS);
    });

    it('the client dashboard, company and own: every figure, the same statements, inside the ceiling', async () => {
        const company = await measure(() => getClientDashboard(clientCtx(tenants[0]), { now: NOW }));
        const all = expected(tenants[0].rows);
        expect(company.result.figures).toMatchObject({
            waiting: all.waiting,
            overdue: all.overdue,
            withAuditor: all.submitted,
            accepted: all.accepted,
            returned: { count: all.returned },
            upcoming: { count: all.upcoming },
        });
        expect(company.result.figures!.returned.items).toHaveLength(10);
        expect(company.statements).toBe(before.clientCompany);
        expect(company.ms).toBeLessThan(CEILING_MS);

        const mine = await measure(() => getClientDashboard(clientCtx(tenants[0]), { view: 'MINE', now: NOW }));
        const own = expected(tenants[0].rows, (s) => s.askedOfManager);
        expect(mine.result.figures).toMatchObject({
            waiting: own.waiting,
            overdue: own.overdue,
            withAuditor: own.submitted,
            accepted: own.accepted,
            returned: { count: own.returned },
            upcoming: { count: own.upcoming },
        });
        expect(mine.statements).toBe(before.clientMine);
        expect(mine.ms).toBeLessThan(CEILING_MS);
    });

    it('the firm dashboard: every client, every total, the same statements, inside the ceiling', async () => {
        const ctx = await orgCtx();
        const { result, statements, ms } = await measure(() => getFirmDashboard(ctx, { now: NOW }));
        expect(result.clients).toHaveLength(CLIENTS);
        for (const t of tenants) {
            const row = result.clients.find((c) => c.tenantId === t.id)!;
            const e = expected(t.rows);
            expect([t.slug, row.figures]).toEqual([
                t.slug,
                expect.objectContaining({
                    overdue: e.overdue,
                    awaitingReview: e.submitted,
                    upcoming: e.upcoming,
                    openRequests: e.waiting,
                }),
            ]);
        }
        const sum = (pick: (e: ReturnType<typeof expected>) => number) =>
            tenants.reduce((n, t) => n + pick(expected(t.rows)), 0);
        const open = findings.filter((f) => f.open);
        expect(result.totals).toEqual({
            clientsCounted: CLIENTS,
            overdue: sum((e) => e.overdue),
            awaitingReview: sum((e) => e.submitted),
            upcoming: sum((e) => e.upcoming),
            criticalFindings: open.filter((f) => f.severity === 'CRITICAL').length,
            highFindings: open.filter((f) => f.severity === 'HIGH').length,
        });
        // The first client, with the thousand, leads: it is the most overdue.
        expect(result.clients[0].tenantId).toBe(tenants[0].id);
        expect(statements).toBe(before.firm);
        expect(ms).toBeLessThan(CEILING_MS);
    });
});
