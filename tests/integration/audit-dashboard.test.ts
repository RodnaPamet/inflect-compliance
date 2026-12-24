/**
 * Infleqt Audit 4a (#6242) against a real database: every figure of the audit
 * dashboard for one client, asserted against rows seeded for it (owner
 * decisions 81-84).
 *
 *   - the default audit is the newest planned or in-progress one, not the
 *     newest audit overall; the URL may name any audit of the workspace, and
 *     an audit of another workspace is not found;
 *   - requests by status count only the chosen audit's, with the ones never
 *     sent (a draft, or a draft that was cancelled) only for somebody doing
 *     fieldwork, as the request list shows them;
 *   - overdue is open or returned and due before today; a submitted request
 *     past its date waits for the auditor and is not overdue;
 *   - "due soon" is open or returned, due today to 30 days ahead, soonest
 *     first, at most ten listed with the full count beside them;
 *   - findings are the chosen audit's open ones by severity, a deleted one
 *     never, with the closed counted apart;
 *   - a workspace with no audit has no figures at all, never zeros.
 */
import { PrismaClient, Role, type AuditEvidenceRequestStatus, type AuditStatus } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getAuditDashboard, UPCOMING_LIST_CAP } from '@/app-layer/usecases/audit-dashboard';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'audit-dash-it-a';
const B = 'audit-dash-it-b';
const EMPTY = 'audit-dash-it-empty';
const TENANTS = [A, B, EMPTY];
const EMAIL = '@audit-dash-it.test';
const KEYS = ['auditor', 'reader', 'client', 'other'];
const NOW = new Date('2026-06-15T10:00:00Z');

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
const audits: Record<string, string> = {};
let number = 0;

async function clear() {
    for (const t of TENANTS) {
        await prisma.finding.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    await prisma.tenantMembership.create({
        data: { tenantId, userId: u.id, role, ...(role === Role.CLIENT ? { clientLevel: 'MANAGER' } : {}) },
    });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: u.id,
        ...(role === Role.CLIENT ? { client: { level: 'MANAGER' } } : {}),
    });
}

async function audit(key: string, tenantId: string, status: AuditStatus, createdAt: string) {
    audits[key] = (
        await prisma.audit.create({ data: { tenantId, title: key, status, createdAt: new Date(createdAt) } })
    ).id;
}

async function request(auditKey: string, status: AuditEvidenceRequestStatus, due: string | null, tenantId = A, wasSent = false) {
    number += 1;
    const by = people[tenantId === A ? 'auditor' : 'other'];
    const at = new Date('2026-05-01T00:00:00Z');
    // Each status carries the stamps its CHECK constraints ask for.
    return prisma.auditEvidenceRequest.create({
        data: {
            tenantId,
            auditId: audits[auditKey],
            number,
            title: `R${number} ${status} ${due ?? 'no-due'}`,
            status,
            dueDate: due ? new Date(`${due}T00:00:00Z`) : null,
            createdByUserId: by,
            ...(wasSent || (status !== 'DRAFT' && status !== 'CANCELLED') ? { openedAt: at, openedByUserId: by } : {}),
            ...(status === 'SUBMITTED' || status === 'ACCEPTED' ? { submittedAt: at, submittedByUserId: people.client } : {}),
            ...(status === 'RETURNED' ? { returnReason: 'More, please.' } : {}),
            ...(status === 'ACCEPTED' ? { decidedAt: at, decidedByUserId: by } : {}),
            ...(status === 'CANCELLED' ? { cancelledAt: at, cancelledByUserId: by } : {}),
        },
    });
}

async function finding(auditKey: string | null, severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL', status: 'OPEN' | 'IN_PROGRESS' | 'CLOSED', deleted = false) {
    await prisma.finding.create({
        data: {
            tenantId: A,
            auditId: auditKey ? audits[auditKey] : null,
            severity,
            type: 'NONCONFORMITY',
            title: `${severity} ${status}`,
            description: 'seeded',
            status,
            ...(deleted ? { deletedAt: new Date() } : {}),
        },
    });
}

beforeAll(async () => {
    await clear();
    for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t } });
    await member('auditor', A, Role.AUDITOR);
    await member('reader', A, Role.READER);
    await member('client', A, Role.CLIENT);
    await member('other', B, Role.AUDITOR);
    ctx.empty = makeRequestContext('AUDITOR', { tenantId: EMPTY, tenantSlug: EMPTY, userId: people.auditor });

    // The newest audit is completed; the default is the newest LIVE one.
    await audit('fy24', A, 'COMPLETED', '2024-01-10T00:00:00Z');
    await audit('fy25', A, 'IN_PROGRESS', '2025-01-10T00:00:00Z');
    await audit('fy26', A, 'COMPLETED', '2026-01-10T00:00:00Z');
    await audit('foreign', B, 'IN_PROGRESS', '2026-02-01T00:00:00Z');

    // fy25, the default audit.
    await request('fy25', 'DRAFT', '2026-06-01');
    await request('fy25', 'OPEN', '2026-06-10'); // overdue
    await request('fy25', 'RETURNED', '2026-06-14'); // overdue
    await request('fy25', 'OPEN', '2026-06-15'); // due today: soon, not overdue
    await request('fy25', 'OPEN', '2026-07-15'); // day 30: soon
    await request('fy25', 'OPEN', '2026-07-16'); // day 31: neither
    await request('fy25', 'OPEN', null);
    await request('fy25', 'SUBMITTED', '2026-06-01'); // past due, waits for the auditor
    await request('fy25', 'SUBMITTED', null);
    await request('fy25', 'ACCEPTED', '2026-06-01');
    await request('fy25', 'CANCELLED', '2026-06-20'); // cancelled while a draft: never sent
    await request('fy25', 'CANCELLED', '2026-06-20', A, true); // sent, then cancelled
    // Another audit, and another workspace: counted by neither.
    await request('fy26', 'OPEN', '2026-06-01');
    await request('foreign', 'OPEN', '2026-06-01', B);
    // fy24 carries more due-soon requests than the list shows.
    for (let i = 0; i < UPCOMING_LIST_CAP + 2; i++) {
        await request('fy24', 'OPEN', `2026-06-${String(16 + i).padStart(2, '0')}`);
    }

    await finding('fy25', 'CRITICAL', 'OPEN');
    await finding('fy25', 'HIGH', 'OPEN');
    await finding('fy25', 'HIGH', 'IN_PROGRESS');
    await finding('fy25', 'MEDIUM', 'OPEN');
    await finding('fy25', 'LOW', 'CLOSED');
    await finding('fy25', 'HIGH', 'OPEN', true); // deleted
    await finding('fy26', 'CRITICAL', 'OPEN');
    await finding(null, 'CRITICAL', 'OPEN'); // not on any audit
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('the audit shown', () => {
    it('is the newest planned or in-progress audit, with every audit offered newest first', async () => {
        const d = await getAuditDashboard(ctx.auditor, { now: NOW });
        expect(d.audit?.id).toBe(audits.fy25);
        expect(d.audits.map((a) => a.title)).toEqual(['fy26', 'fy25', 'fy24']);
        expect(d.auditsTruncated).toBe(false);
    });

    it('is the one the URL names, and an audit of another workspace is not found', async () => {
        expect((await getAuditDashboard(ctx.auditor, { auditId: audits.fy26, now: NOW })).audit?.id).toBe(audits.fy26);
        await expect(getAuditDashboard(ctx.auditor, { auditId: audits.foreign, now: NOW })).rejects.toMatchObject({ status: 404 });
        await expect(getAuditDashboard(ctx.auditor, { auditId: 'no-such-audit', now: NOW })).rejects.toMatchObject({ status: 404 });
    });
});

describe('the figures, for somebody doing fieldwork', () => {
    it('counts the audit’s requests by status, drafts included', async () => {
        const r = (await getAuditDashboard(ctx.auditor, { now: NOW })).requests!;
        expect(r.byStatus).toEqual({ DRAFT: 1, OPEN: 5, SUBMITTED: 2, RETURNED: 1, ACCEPTED: 1, CANCELLED: 2 });
        expect(r.total).toBe(12);
    });

    it('calls open and returned requests past their date overdue, and a submitted one waiting for review', async () => {
        const r = (await getAuditDashboard(ctx.auditor, { now: NOW })).requests!;
        expect(r.overdue).toBe(2);
        expect(r.awaitingReview).toBe(2);
    });

    it('lists what is due from today to 30 days ahead, soonest first', async () => {
        const { upcoming } = (await getAuditDashboard(ctx.auditor, { now: NOW })).requests!;
        expect(upcoming.days).toBe(30);
        expect(upcoming.count).toBe(2);
        expect(upcoming.items.map((i) => i.dueDate.slice(0, 10))).toEqual(['2026-06-15', '2026-07-15']);
    });

    it('lists at most ten due soon, and counts them all', async () => {
        const { upcoming } = (await getAuditDashboard(ctx.auditor, { auditId: audits.fy24, now: NOW })).requests!;
        expect(upcoming.count).toBe(UPCOMING_LIST_CAP + 2);
        expect(upcoming.items).toHaveLength(UPCOMING_LIST_CAP);
        expect(upcoming.items[0].dueDate.slice(0, 10)).toBe('2026-06-16');
    });

    it('counts the audit’s open findings by severity, never a deleted one, with the closed apart', async () => {
        const f = (await getAuditDashboard(ctx.auditor, { now: NOW })).findings!;
        expect(f.open).toEqual({ CRITICAL: 1, HIGH: 2, MEDIUM: 1, LOW: 0 });
        expect(f.openTotal).toBe(4);
        expect(f.closed).toBe(1);
    });
});

describe('the figures, for an audit reader who does no fieldwork', () => {
    it('leave out what was never sent, drafts and cancelled drafts, as the request list does', async () => {
        const r = (await getAuditDashboard(ctx.reader, { now: NOW })).requests!;
        expect(r.byStatus.DRAFT).toBeNull();
        expect(r.byStatus.CANCELLED).toBe(1);
        expect(r.total).toBe(10);
    });
});

describe('what has no figures', () => {
    it('a workspace with no audit has none, never zeros', async () => {
        const d = await getAuditDashboard(ctx.empty, { now: NOW });
        expect(d).toEqual({ audits: [], auditsTruncated: false, audit: null, requests: null, findings: null });
    });

    it('a Client is refused the firm’s dashboard', async () => {
        await expect(getAuditDashboard(ctx.client, { now: NOW })).rejects.toMatchObject({ status: 403 });
    });
});
