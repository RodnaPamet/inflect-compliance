/**
 * Infleqt Audit 4b (#6243) against a real database: the firm dashboard across
 * clients (owner decisions 85-88).
 *
 *   - whose clients: the Clients list's rule. A partner reads every client, a
 *     staff auditor only the clients they are assigned to;
 *   - which audit: each client's current one, the newest planned or in
 *     progress; a client with only completed audits has no open audit and
 *     counts in no total;
 *   - which figures: overdue, waiting for review, due in the next 30 days,
 *     open requests and open findings, read as the client's own dashboard
 *     reads them, drafts left out;
 *   - a client the caller holds no membership of says so, never zeros, and a
 *     firm total over no counted client is null;
 *   - an organization outside the audit edition is refused.
 */
import { PrismaClient, type AuditEvidenceRequestStatus, type AuditStatus } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { getOrgServerContext } from '@/lib/server/org-context.server';
import { createTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { assignStaffToClient } from '@/app-layer/usecases/firm-client-team';
import { getFirmDashboard } from '@/app-layer/usecases/firm-dashboard';
import type { OrgContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const FIRM = `fd-firm-${SUITE}`;
const COMP = `fd-comp-${SUITE}`;
const U = {
    partner: `fd-p-${SUITE}`,
    manager: `fd-m-${SUITE}`,
    staff: `fd-s-${SUITE}`,
    client: `fd-c-${SUITE}`,
    compOwner: `fd-co-${SUITE}`,
};
const NOW = new Date('2026-06-15T10:00:00Z');
const orgIds: Record<string, string> = {};
const clients: Record<string, string> = {};
const audits: Record<string, string> = {};
const createdTenants: string[] = [];
let number = 0;

async function orgCtx(orgSlug: string, userId: string): Promise<OrgContext> {
    const server = await getOrgServerContext({ orgSlug, userId, ssoTenantId: null, mfa: {} });
    return {
        requestId: `req-${SUITE}`,
        userId,
        organizationId: server.organization.id,
        orgSlug: server.organization.slug,
        orgRole: server.role,
        permissions: server.permissions,
        edition: server.edition,
    };
}

async function open(orgSlug: string, creator: string, name: string) {
    const ctx = await orgCtx(orgSlug, creator);
    const { tenant } = await createTenantUnderOrg(ctx, { name, slug: `fd-${name.toLowerCase()}-${SUITE}` });
    clients[name] = tenant.id;
    createdTenants.push(tenant.id);
}

async function audit(key: string, client: string, status: AuditStatus, createdAt: string) {
    audits[key] = (
        await prisma.audit.create({
            data: { tenantId: clients[client], title: key, status, createdAt: new Date(createdAt) },
        })
    ).id;
}

async function request(auditKey: string, client: string, status: AuditEvidenceRequestStatus, due: string | null) {
    number += 1;
    const by = U.partner;
    const at = new Date('2026-05-01T00:00:00Z');
    await prisma.auditEvidenceRequest.create({
        data: {
            tenantId: clients[client],
            auditId: audits[auditKey],
            number,
            title: `R${number} ${status}`,
            status,
            dueDate: due ? new Date(`${due}T00:00:00Z`) : null,
            createdByUserId: by,
            ...(status !== 'DRAFT' && status !== 'CANCELLED' ? { openedAt: at, openedByUserId: by } : {}),
            ...(status === 'SUBMITTED' || status === 'ACCEPTED' ? { submittedAt: at, submittedByUserId: U.client } : {}),
            ...(status === 'RETURNED' ? { returnReason: 'More, please.' } : {}),
            ...(status === 'ACCEPTED' ? { decidedAt: at, decidedByUserId: by } : {}),
        },
    });
}

async function finding(auditKey: string, client: string, severity: 'LOW' | 'HIGH' | 'CRITICAL', status: 'OPEN' | 'CLOSED') {
    await prisma.finding.create({
        data: {
            tenantId: clients[client],
            auditId: audits[auditKey],
            severity,
            type: 'NONCONFORMITY',
            title: `${severity} ${status}`,
            description: 'seeded',
            status,
        },
    });
}

beforeAll(async () => {
    orgIds.firm = (await prisma.organization.create({ data: { name: FIRM, slug: FIRM, productEdition: 'AUDIT' } })).id;
    orgIds.comp = (await prisma.organization.create({ data: { name: COMP, slug: COMP } })).id;
    for (const id of Object.values(U)) {
        await prisma.user.create({ data: { id, email: `${id}@example.test`, emailHash: `h-${id}`, name: id } });
    }
    await prisma.orgMembership.createMany({
        data: [
            { organizationId: orgIds.firm, userId: U.partner, role: 'ORG_OWNER' },
            { organizationId: orgIds.firm, userId: U.manager, role: 'ORG_ADMIN' },
            { organizationId: orgIds.firm, userId: U.staff, role: 'ORG_READER' },
            { organizationId: orgIds.comp, userId: U.compOwner, role: 'ORG_OWNER' },
        ],
    });
    // Alpha: an audit with something overdue. Bravo: more overdue, so it leads.
    // Charlie: only a completed audit. Delta: the manager is no member of it.
    for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await open(FIRM, U.partner, name);
    await assignStaffToClient(await orgCtx(FIRM, U.partner), clients.Alpha, U.staff);
    await prisma.tenantMembership.deleteMany({ where: { tenantId: clients.Delta, userId: U.manager } });
    for (const name of ['Alpha', 'Bravo']) {
        await prisma.tenantMembership.create({
            data: { tenantId: clients[name], userId: U.client, role: 'CLIENT', clientLevel: 'MANAGER' },
        });
    }

    // Alpha: the in-progress audit is current; the completed one is newer and ignored.
    await audit('alpha-live', 'Alpha', 'IN_PROGRESS', '2026-01-01T00:00:00Z');
    await audit('alpha-done', 'Alpha', 'COMPLETED', '2026-03-01T00:00:00Z');
    await request('alpha-live', 'Alpha', 'DRAFT', '2026-06-01'); // never counted at firm level
    await request('alpha-live', 'Alpha', 'OPEN', '2026-06-10'); // overdue
    await request('alpha-live', 'Alpha', 'OPEN', '2026-06-20'); // due soon
    await request('alpha-live', 'Alpha', 'RETURNED', '2026-07-20'); // open, neither
    await request('alpha-live', 'Alpha', 'SUBMITTED', '2026-06-01'); // waits for review
    await request('alpha-live', 'Alpha', 'ACCEPTED', '2026-06-01');
    await request('alpha-done', 'Alpha', 'OPEN', '2026-06-01'); // another audit: not counted
    await finding('alpha-live', 'Alpha', 'CRITICAL', 'OPEN');
    await finding('alpha-live', 'Alpha', 'LOW', 'OPEN');
    await finding('alpha-live', 'Alpha', 'HIGH', 'CLOSED');
    await finding('alpha-done', 'Alpha', 'HIGH', 'OPEN'); // another audit: not counted

    await audit('bravo-live', 'Bravo', 'PLANNED', '2026-02-01T00:00:00Z');
    await request('bravo-live', 'Bravo', 'OPEN', '2026-06-01');
    await request('bravo-live', 'Bravo', 'RETURNED', '2026-06-14');
    await request('bravo-live', 'Bravo', 'OPEN', '2026-07-15'); // day 30: due soon
    await finding('bravo-live', 'Bravo', 'HIGH', 'OPEN');

    await audit('charlie-done', 'Charlie', 'COMPLETED', '2026-01-01T00:00:00Z');
    await request('charlie-done', 'Charlie', 'OPEN', '2026-06-01');

    await audit('delta-live', 'Delta', 'IN_PROGRESS', '2026-01-01T00:00:00Z');
    await request('delta-live', 'Delta', 'OPEN', '2026-06-01');
});

afterAll(async () => {
    await prisma.finding.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await prisma.audit.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await deleteAuditRowsForTenants(prisma, createdTenants);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, createdTenants);
    });
    await prisma.tenantOnboarding.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenants } } });
    await prisma.orgDashboardWidget.deleteMany({ where: { organizationId: { in: Object.values(orgIds) } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, Object.values(U));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(U) } } });
    await prisma.$disconnect();
});

const zeroFindings = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };

describe('the firm dashboard', () => {
    it('gives a partner every client, each with its current audit’s figures, most overdue first', async () => {
        const data = await getFirmDashboard(await orgCtx(FIRM, U.partner), { now: NOW });
        expect(data.truncated).toBe(false);
        expect(data.days).toBe(30);
        expect(data.clients.map((c) => c.name)).toEqual(['Bravo', 'Alpha', 'Delta', 'Charlie']);

        const byName = Object.fromEntries(data.clients.map((c) => [c.name, c]));
        expect(byName.Alpha).toMatchObject({
            audit: { id: audits['alpha-live'], status: 'IN_PROGRESS' },
            gap: null,
            figures: {
                overdue: 1,
                awaitingReview: 1,
                upcoming: 1,
                openRequests: 3,
                openFindings: { ...zeroFindings, CRITICAL: 1, LOW: 1 },
            },
        });
        expect(byName.Bravo).toMatchObject({
            audit: { id: audits['bravo-live'], status: 'PLANNED' },
            figures: { overdue: 2, awaitingReview: 0, upcoming: 1, openRequests: 3, openFindings: { ...zeroFindings, HIGH: 1 } },
        });
        expect(byName.Delta.figures).toMatchObject({ overdue: 1, openRequests: 1 });
        expect(byName.Charlie).toMatchObject({ audit: null, figures: null, gap: 'NO_OPEN_AUDIT' });

        expect(data.totals).toEqual({
            clientsCounted: 3,
            overdue: 4,
            awaitingReview: 1,
            upcoming: 2,
            criticalFindings: 1,
            highFindings: 1,
        });
    });

    it('gives a staff auditor only the clients they are assigned to', async () => {
        const data = await getFirmDashboard(await orgCtx(FIRM, U.staff), { now: NOW });
        expect(data.clients.map((c) => c.tenantId)).toEqual([clients.Alpha]);
        expect(data.totals).toMatchObject({ clientsCounted: 1, overdue: 1, awaitingReview: 1, upcoming: 1 });
    });

    it('says a manager is no member of a client rather than counting it as zero', async () => {
        const data = await getFirmDashboard(await orgCtx(FIRM, U.manager), { now: NOW });
        const delta = data.clients.find((c) => c.tenantId === clients.Delta)!;
        expect(delta).toMatchObject({ audit: null, figures: null, gap: 'NOT_A_MEMBER' });
        expect(data.clients.at(-1)!.figures).toBeNull();
        expect(data.totals).toMatchObject({ clientsCounted: 2, overdue: 3 });
    });

    it('has no firm total when no client is counted', async () => {
        // The staff auditor's one client loses its live audit for a moment.
        await prisma.audit.update({ where: { id: audits['alpha-live'] }, data: { status: 'COMPLETED' } });
        try {
            const data = await getFirmDashboard(await orgCtx(FIRM, U.staff), { now: NOW });
            expect(data.clients).toHaveLength(1);
            expect(data.clients[0].gap).toBe('NO_OPEN_AUDIT');
            expect(data.totals).toBeNull();
        } finally {
            await prisma.audit.update({ where: { id: audits['alpha-live'] }, data: { status: 'IN_PROGRESS' } });
        }
    });

    it('refuses an organization outside the audit edition', async () => {
        await expect(getFirmDashboard(await orgCtx(COMP, U.compOwner), { now: NOW })).rejects.toMatchObject({
            status: 403,
        });
    });
});
