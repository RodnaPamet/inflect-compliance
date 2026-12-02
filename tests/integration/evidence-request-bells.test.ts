/**
 * #6040 (auditor step 11a) — the evidence request bell, against a real
 * database (owner decisions 2026-12-01 and 2026-12-02):
 *
 *   • a draft rings nobody;
 *   • opening rings the people asked, with or without the email;
 *   • a submission rings the requesters; a return rings the people asked;
 *   • an acceptance rings both sides, never the person accepting;
 *   • the same step taken again rings again; a retry of one act does not;
 *   • someone added to an open request hears of it, and only they do;
 *   • a member no longer ACTIVE is not rung;
 *   • a bell that fails never undoes the step;
 *   • the daily scan reminds both sides of an open request on a window, once
 *     a day, and skips submitted requests and deleted audits;
 *   • no row carries the description.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    createEvidenceRequest,
    notifyEvidenceRequestStep,
    openEvidenceRequests,
    transitionEvidenceRequest,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import * as bells from '@/app-layer/notifications/evidence-request';
import { processEvidenceRequestDueNotifications } from '@/app-layer/jobs/evidence-request-due-notification';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'evreq-bell-a';
const EMAIL = '@evreq-bell.test';

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';

async function clear() {
    await prisma.notification.deleteMany({ where: { tenantId: A } });
    await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
    await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: A } });
    await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: A } });
    await prisma.audit.deleteMany({ where: { tenantId: A } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
    await deleteAuditRowsForTenants(prisma, [A]);
    await prisma.tenant.deleteMany({ where: { id: A } });
    await prisma.user.deleteMany({ where: { email: { endsWith: EMAIL } } });
}

async function person(key: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: user.id, role } });
    people[key] = user.id;
    ctx[key] = makeRequestContext(role, { tenantId: A, tenantSlug: A, userId: user.id });
}

/** The bells written for one request since `since`, as `kind → sorted recipients`. */
async function rung(requestId: string, since: Date) {
    const rows = await prisma.notification.findMany({
        where: { tenantId: A, type: 'EVIDENCE_REQUEST_UPDATE', linkUrl: `/t/${A}/audits/requests/${requestId}`, createdAt: { gte: since } },
        select: { userId: true, title: true, message: true },
    });
    const byTitle: Record<string, string[]> = {};
    for (const r of rows) (byTitle[r.title] ??= []).push(r.userId);
    for (const k of Object.keys(byTitle)) byTitle[k].sort();
    return { byTitle, rows };
}

const ids = (...keys: string[]) => keys.map((k) => people[k]).sort();

beforeAll(async () => {
    await clear();
    await prisma.tenant.create({ data: { id: A, name: A, slug: A } });
    await person('auditor', Role.AUDITOR);
    await person('auditor2', Role.AUDITOR);
    await person('client', Role.EDITOR);
    await person('client2', Role.EDITOR);
    await person('leaver', Role.EDITOR);
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'Q1 audit', status: 'IN_PROGRESS' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('the step bells', () => {
    it('rings each side as its sentence reads, never the actor, and never for a draft', async () => {
        const t0 = new Date(Date.now() - 1000);
        const draft = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Leaver list',
            description: 'SECRET DESCRIPTION',
            requesterIds: [people.auditor2],
            requesteeIds: [people.client],
        });
        expect((await rung(draft.id, t0)).rows).toHaveLength(0);

        // Opened without the email: the bell still rings the people asked only.
        await openEvidenceRequests(ctx.auditor, { requestIds: [draft.id], notifyByEmail: false });
        let r = await rung(draft.id, t0);
        expect(r.byTitle).toEqual({ 'Evidence requested': ids('client') });
        expect(r.rows[0].message).toBe('R-1 "Leaver list" was opened for you.');

        await transitionEvidenceRequest(ctx.client, draft.id, { transition: 'SUBMIT', responseNote: 'Attached' });
        r = await rung(draft.id, t0);
        expect(r.byTitle['Evidence submitted']).toEqual(ids('auditor', 'auditor2'));

        await transitionEvidenceRequest(ctx.auditor, draft.id, { transition: 'RETURN', reason: 'Missing the sign-off' });
        r = await rung(draft.id, t0);
        expect(r.byTitle['Evidence request returned']).toEqual(ids('client'));

        // The same step taken again rings again: a second submission is a new act.
        await transitionEvidenceRequest(ctx.client, draft.id, { transition: 'SUBMIT', responseNote: 'Now signed' });
        r = await rung(draft.id, t0);
        expect(r.byTitle['Evidence submitted']).toEqual(ids('auditor', 'auditor', 'auditor2', 'auditor2'));

        await transitionEvidenceRequest(ctx.auditor2, draft.id, { transition: 'ACCEPT' });
        r = await rung(draft.id, t0);
        expect(r.byTitle['Evidence accepted']).toEqual(ids('auditor', 'client'));

        // Nothing encrypted is ever on a row.
        expect(r.rows.some((row) => /SECRET|sign-off|Attached|signed/.test(row.message))).toBe(false);
    }, 60_000);

    it('a retry of one act rings nobody twice', async () => {
        const t0 = new Date(Date.now() - 1000);
        const req = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Joiner list',
            requesteeIds: [people.client],
            open: true,
        });
        await notifyEvidenceRequestStep(ctx.auditor, [req.id], 'EVIDENCE_REQUEST_OPENED');
        expect((await rung(req.id, t0)).byTitle).toEqual({ 'Evidence requested': ids('client') });
    }, 60_000);

    it('someone added to an open request hears of it, and nobody else does', async () => {
        const req = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Backup logs',
            requesteeIds: [people.client],
            open: true,
        });
        const t1 = new Date();
        await updateEvidenceRequest(ctx.auditor, req.id, { requesteeIds: [people.client, people.client2] });
        expect((await rung(req.id, t1)).byTitle).toEqual({ 'Evidence requested': ids('client2') });

        // Editing a field tells nobody.
        const t2 = new Date();
        await updateEvidenceRequest(ctx.auditor, req.id, { title: 'Backup logs Q4' });
        expect((await rung(req.id, t2)).rows).toHaveLength(0);
    }, 60_000);

    it('a member no longer ACTIVE is not rung', async () => {
        const req = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Firewall rules',
            requesteeIds: [people.client, people.leaver],
            open: true,
        });
        await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: people.leaver }, data: { status: 'DEACTIVATED' } });
        try {
            const t1 = new Date();
            await transitionEvidenceRequest(ctx.auditor, req.id, { transition: 'CANCEL' });
            expect((await rung(req.id, t1)).byTitle).toEqual({ 'Evidence request cancelled': ids('client') });
        } finally {
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: people.leaver }, data: { status: 'ACTIVE' } });
        }
    }, 60_000);

    it('a bell that fails never undoes the step', async () => {
        const req = await createEvidenceRequest(ctx.auditor, { auditId, title: 'Asset register', requesteeIds: [people.client], open: true });
        const spy = jest.spyOn(bells, 'createEvidenceRequestNotifications').mockRejectedValue(new Error('bell down'));
        try {
            const view = await transitionEvidenceRequest(ctx.client, req.id, { transition: 'SUBMIT', responseNote: 'Here' });
            expect(view.status).toBe('SUBMITTED');
        } finally {
            spy.mockRestore();
        }
        const stored = await prisma.auditEvidenceRequest.findUnique({ where: { id: req.id }, select: { status: true } });
        expect(stored?.status).toBe('SUBMITTED');
    }, 60_000);
});

describe('the daily due reminders', () => {
    it('reminds both sides on a window, once a day, and skips submitted requests and deleted audits', async () => {
        const now = new Date('2026-12-10T08:05:00Z');
        const tomorrow = '2026-12-11';
        const open = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Due tomorrow',
            dueDate: tomorrow,
            requesterIds: [people.auditor2],
            requesteeIds: [people.client],
            open: true,
        });
        const submitted = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Already sent',
            dueDate: tomorrow,
            requesteeIds: [people.client],
            open: true,
        });
        await transitionEvidenceRequest(ctx.client, submitted.id, { transition: 'SUBMIT', responseNote: 'Done' });
        const gone = await prisma.audit.create({ data: { tenantId: A, title: 'Deleted audit', status: 'IN_PROGRESS' } });
        const orphan = await createEvidenceRequest(ctx.auditor, {
            auditId: gone.id,
            title: 'In a deleted audit',
            dueDate: tomorrow,
            requesteeIds: [people.client],
            open: true,
        });
        await prisma.audit.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

        const t0 = new Date(Date.now() - 1000);
        const first = await processEvidenceRequestDueNotifications(prisma, { tenantId: A, now });
        expect((await rung(open.id, t0)).byTitle['Evidence request due tomorrow']).toEqual(ids('auditor', 'auditor2', 'client'));
        expect((await rung(submitted.id, t0)).byTitle['Evidence request due tomorrow']).toBeUndefined();
        expect((await rung(orphan.id, t0)).byTitle['Evidence request due tomorrow']).toBeUndefined();
        expect(first.byWindow.day).toBe(3);

        const again = await processEvidenceRequestDueNotifications(prisma, { tenantId: A, now });
        expect(again.created).toBe(0);
        expect(again.skippedDuplicate).toBeGreaterThan(0);
    }, 60_000);
});
