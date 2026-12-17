/**
 * Infleqt Audit 4c (#6244) against a real database: every figure of a
 * Client's dashboard, asserted against rows seeded for it (owner decisions
 * 89-92).
 *
 *   - a manager sees the company's requests by default and their own with
 *     the "asked of me" view; a contributor only ever their own;
 *   - only planned and in-progress audits count; a completed audit's requests
 *     and the firm's drafts and cancelled ones never do;
 *   - waiting is open or returned, overdue those past their due day, due soon
 *     those due today to 30 days ahead; returned and due soon are listed,
 *     soonest first, ten at most, with the full count;
 *   - with nothing asked in an open audit there are no figures, never zeros;
 *   - no Client authority reads nothing.
 */
import { PrismaClient, Role, type AuditEvidenceRequestStatus, type AuditStatus } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { CLIENT_DASHBOARD_LIST_CAP, getClientDashboard } from '@/app-layer/usecases/client-dashboard';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const T = 'client-dash-it';
const EMAIL = '@client-dash-it.test';
const KEYS = ['auditor', 'manager', 'contributor', 'colleague'];
const NOW = new Date('2026-06-15T10:00:00Z');

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
const audits: Record<string, string> = {};
let number = 0;

async function clear() {
    await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: T } });
    await prisma.audit.deleteMany({ where: { tenantId: T } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, role: Role, level?: 'MANAGER' | 'CONTRIBUTOR') {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId: T, userId: u.id, role, ...(level ? { clientLevel: level } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId: T,
        tenantSlug: T,
        userId: u.id,
        ...(level ? { client: { level } } : {}),
    });
}

async function audit(key: string, status: AuditStatus) {
    audits[key] = (await prisma.audit.create({ data: { tenantId: T, title: key, status } })).id;
}

async function request(auditKey: string, status: AuditEvidenceRequestStatus, due: string | null, askedOf: string[]) {
    number += 1;
    const by = people.auditor;
    const at = new Date('2026-05-01T00:00:00Z');
    const row = await prisma.auditEvidenceRequest.create({
        data: {
            tenantId: T,
            auditId: audits[auditKey],
            number,
            title: `R${number} ${status} ${due ?? 'no-due'}`,
            status,
            dueDate: due ? new Date(`${due}T00:00:00Z`) : null,
            createdByUserId: by,
            ...(status !== 'DRAFT' && status !== 'CANCELLED' ? { openedAt: at, openedByUserId: by } : {}),
            ...(status === 'SUBMITTED' || status === 'ACCEPTED' ? { submittedAt: at, submittedByUserId: people.manager } : {}),
            ...(status === 'RETURNED' ? { returnReason: 'More, please.' } : {}),
            ...(status === 'ACCEPTED' ? { decidedAt: at, decidedByUserId: by } : {}),
            ...(status === 'CANCELLED' ? { cancelledAt: at, cancelledByUserId: by } : {}),
        },
    });
    await prisma.auditEvidenceRequestRequestee.createMany({
        data: askedOf.map((k) => ({ tenantId: T, requestId: row.id, userId: people[k] })),
    });
    return row;
}

beforeAll(async () => {
    await clear();
    await prisma.tenant.create({ data: { id: T, name: T, slug: T } });
    await member('auditor', Role.AUDITOR);
    await member('manager', Role.CLIENT, 'MANAGER');
    await member('contributor', Role.CLIENT, 'CONTRIBUTOR');
    await member('colleague', Role.CLIENT, 'CONTRIBUTOR');

    await audit('live', 'IN_PROGRESS');
    await audit('planned', 'PLANNED');
    await audit('done', 'COMPLETED');

    // The live audit.
    await request('live', 'OPEN', '2026-06-10', ['contributor']); // overdue
    await request('live', 'RETURNED', '2026-06-14', ['manager']); // overdue, returned
    await request('live', 'OPEN', '2026-06-15', ['contributor', 'manager']); // due today: soon
    await request('live', 'OPEN', '2026-07-15', ['colleague']); // day 30: soon
    await request('live', 'OPEN', '2026-07-16', ['contributor']); // day 31: neither
    await request('live', 'RETURNED', null, ['contributor']); // returned, no due date
    await request('live', 'SUBMITTED', '2026-06-01', ['contributor']); // with the auditor, not overdue
    await request('live', 'ACCEPTED', '2026-06-01', ['manager']);
    await request('live', 'DRAFT', '2026-06-01', ['contributor']); // never a client's
    await request('live', 'CANCELLED', '2026-06-01', ['contributor']); // never a client's
    // The planned audit counts too.
    await request('planned', 'OPEN', '2026-06-20', ['colleague']); // soon
    // A completed audit's requests never count.
    await request('done', 'OPEN', '2026-06-01', ['contributor', 'manager']);
    await request('done', 'RETURNED', '2026-06-01', ['contributor', 'manager']);
});

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const labels = (items: { title: string }[]) => items.map((i) => i.title);

describe('a Client’s dashboard', () => {
    it('gives a manager the company’s requests in open audits by default', async () => {
        const d = await getClientDashboard(ctx.manager, { now: NOW });
        expect(d).toMatchObject({ view: 'COMPANY', canChooseView: true });
        expect(d.figures).toMatchObject({ waiting: 7, overdue: 2, withAuditor: 1, accepted: 1 });
        expect(labels(d.figures!.returned.items)).toEqual(['R2 RETURNED 2026-06-14', 'R6 RETURNED no-due']);
        expect(d.figures!.returned.count).toBe(2);
        expect(d.figures!.upcoming).toMatchObject({ count: 3, days: 30 });
        expect(labels(d.figures!.upcoming.items)).toEqual([
            'R3 OPEN 2026-06-15',
            'R11 OPEN 2026-06-20',
            'R4 OPEN 2026-07-15',
        ]);
        expect(d.figures!.returned.items[0]).toMatchObject({ label: 'R-2', auditTitle: 'live', overdue: true });
        expect(d.figures!.returned.items[1].overdue).toBe(false);
    });

    it('gives a manager only what is asked of them with the "asked of me" view', async () => {
        const d = await getClientDashboard(ctx.manager, { view: 'MINE', now: NOW });
        expect(d.view).toBe('MINE');
        expect(d.figures).toMatchObject({ waiting: 2, overdue: 1, withAuditor: 0, accepted: 1 });
        expect(labels(d.figures!.returned.items)).toEqual(['R2 RETURNED 2026-06-14']);
        expect(labels(d.figures!.upcoming.items)).toEqual(['R3 OPEN 2026-06-15']);
    });

    it('gives a contributor only their own, whatever view is asked for', async () => {
        const d = await getClientDashboard(ctx.contributor, { view: 'COMPANY', now: NOW });
        expect(d).toMatchObject({ view: 'MINE', canChooseView: false });
        expect(d.figures).toMatchObject({ waiting: 4, overdue: 1, withAuditor: 1, accepted: 0 });
        expect(labels(d.figures!.returned.items)).toEqual(['R6 RETURNED no-due']);
        expect(labels(d.figures!.upcoming.items)).toEqual(['R3 OPEN 2026-06-15']);
    });

    it('lists ten at most, soonest first, and counts them all', async () => {
        const extra = [];
        for (let i = 0; i < CLIENT_DASHBOARD_LIST_CAP + 2; i += 1) {
            const day = String(16 + i).padStart(2, '0');
            extra.push((await request('live', 'OPEN', `2026-06-${day}`, ['colleague'])).id);
        }
        try {
            const d = await getClientDashboard(ctx.manager, { now: NOW });
            expect(d.figures!.upcoming.count).toBe(3 + CLIENT_DASHBOARD_LIST_CAP + 2);
            expect(d.figures!.upcoming.items).toHaveLength(CLIENT_DASHBOARD_LIST_CAP);
            const due = d.figures!.upcoming.items.map((i) => i.dueDate!);
            expect([...due].sort()).toEqual(due);
        } finally {
            await prisma.auditEvidenceRequest.deleteMany({ where: { id: { in: extra } } });
        }
    });

    it('has no figures when nothing is asked in an open audit', async () => {
        await member('newcomer', Role.CLIENT, 'CONTRIBUTOR');
        try {
            const d = await getClientDashboard(ctx.newcomer, { now: NOW });
            expect(d).toEqual({ view: 'MINE', canChooseView: false, figures: null });
        } finally {
            await prisma.tenantMembership.deleteMany({ where: { tenantId: T, userId: people.newcomer } });
            await prisma.user.deleteMany({ where: { id: people.newcomer } });
        }
    });

    it('reads nothing without a Client authority', async () => {
        await expect(getClientDashboard(ctx.auditor, { now: NOW })).rejects.toMatchObject({ status: 404 });
    });
});
