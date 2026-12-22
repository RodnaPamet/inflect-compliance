/**
 * Infleqt Audit 4Uj (#6453) against a real database: a release date. A drafted
 * request reaches the client on that day by itself (owner decisions 136-142).
 *
 *   - only somebody who could open a draft now may schedule it, for tomorrow or
 *     later, within a year (137, 140); anybody who may edit it may take it off;
 *   - the form, the request page and a bulk act on the list all set it, one
 *     audit at a time, all or none (141);
 *   - only a draft carries a date, and a request that leaves draft loses it,
 *     in the database, whoever writes it;
 *   - the release job opens it on the day AS the person who scheduled it (136),
 *     with the email chosen when it was scheduled (139), one act per audit and
 *     scheduler, so each person asked gets one email;
 *   - a release that cannot be done clears the date, records the day and why,
 *     and rings the requesters and the scheduler (138), a scheduler who is
 *     still a member but may no longer open it included; one draft that fails
 *     holds back nobody else's, and the others still go out in one email; a
 *     draft a person re-dated meanwhile is left alone;
 *   - copying forward never copies a date (142), and the client never sees a
 *     scheduled draft.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { addDays, dayAsDate } from '@/lib/audit-evidence-requests/release';
import {
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    getEvidenceRequest,
    openEvidenceRequests,
    releaseToday,
    setEvidenceRequestRelease,
    transitionEvidenceRequest,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { listClientEvidenceRequests } from '@/app-layer/usecases/client-evidence-requests';
import { processEvidenceRequestReleases } from '@/app-layer/jobs/evidence-request-release';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const ORG = 'req-release-firm';
const A = 'req-release-a';
const EMAIL = '@req-release-it.test';
const KEYS = ['lead', 'senior', 'reader', 'alice', 'bob'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let otherAuditId = '';
let nextAuditId = '';

const tomorrow = () => addDays(releaseToday(), 1);
/** Run the release job at 09:00 UTC on `day`. */
const runOn = (day: string) =>
    processEvidenceRequestReleases(prisma, { tenantId: A, tz: 'UTC', now: new Date(dayAsDate(day).getTime() + 9 * 3600_000) });

async function clear() {
    await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
    await prisma.notification.deleteMany({ where: { tenantId: A } });
    await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: A } });
    await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: A } });
    await prisma.audit.deleteMany({ where: { tenantId: A } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
    await prisma.tenantCustomRole.deleteMany({ where: { tenantId: A } });
    await deleteAuditRowsForTenants(prisma, [A]);
    await prisma.tenant.deleteMany({ where: { id: A } });
    await prisma.user.deleteMany({ where: { id: `sys_${A}` } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, role: Role, clientLevel?: 'MANAGER' | 'CONTRIBUTOR') {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: u.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId: A,
        tenantSlug: A,
        userId: u.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

async function draft(title: string, over: Partial<Parameters<typeof createEvidenceRequest>[1]> = {}) {
    return createEvidenceRequest(ctx.lead, {
        auditId,
        title,
        requesterIds: [people.senior],
        requesteeIds: [people.bob],
        ...over,
    });
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await member('lead', Role.AUDITOR);
    await member('senior', Role.AUDITOR);
    await member('reader', Role.READER);
    await member('alice', Role.CLIENT, 'MANAGER');
    await member('bob', Role.CLIENT, 'CONTRIBUTOR');
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    otherAuditId = (await prisma.audit.create({ data: { tenantId: A, title: 'Interim', status: 'IN_PROGRESS' } })).id;
    nextAuditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2027 audit', status: 'PLANNED' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('scheduling (decisions 137, 140, 141)', () => {
    it('the form gives a new draft a release date, and the read carries it', async () => {
        const day = tomorrow();
        const r = await draft('Bank confirmations', { release: { on: day, notifyByEmail: true } });
        expect(r.status).toBe('DRAFT');
        expect(r.release).toMatchObject({ on: day, notifyByEmail: true, scheduledBy: { id: people.lead, name: 'lead' } });
        const row = await prisma.auditLog.findFirst({
            where: { tenantId: A, entityId: r.id, action: 'EVIDENCE_REQUEST_RELEASE_SCHEDULED' },
            select: { detailsJson: true },
        });
        expect(row?.detailsJson).toMatchObject({ releaseOn: day });
    });

    it('refuses today, an impossible day and more than a year ahead', async () => {
        const r = await draft('Stock count');
        for (const [on, reason] of [
            [releaseToday(), 'RELEASE_DATE_NOT_FUTURE'],
            ['2027-02-30', 'RELEASE_DATE_INVALID'],
            [addDays(releaseToday(), 400), 'RELEASE_DATE_TOO_FAR'],
        ] as const) {
            await expect(
                setEvidenceRequestRelease(ctx.lead, { requestIds: [r.id], release: { on, notifyByEmail: false } }),
            ).rejects.toMatchObject({ status: 400, details: { reason } });
        }
    });

    it('refuses a request opened now with a release date', async () => {
        await expect(
            draft('Both', { open: true, release: { on: tomorrow(), notifyByEmail: false } }),
        ).rejects.toMatchObject({ details: { reason: 'RELEASE_WITH_OPEN' } });
    });

    it('only somebody who could open it now: a requester, with somebody asked who may answer', async () => {
        const r = await draft('Payroll', { requesteeIds: [] });
        // Nobody asked: it could not be opened now, so it cannot be scheduled.
        await expect(
            setEvidenceRequestRelease(ctx.lead, { requestIds: [r.id], release: { on: tomorrow(), notifyByEmail: false } }),
        ).rejects.toMatchObject({ details: { reason: 'NO_REQUESTEE' } });
        await updateEvidenceRequest(ctx.lead, r.id, { requesteeIds: [people.bob] });
        // Somebody who reads the audit but is not a requester cannot.
        await expect(
            setEvidenceRequestRelease(ctx.reader, { requestIds: [r.id], release: { on: tomorrow(), notifyByEmail: false } }),
        ).rejects.toMatchObject({ status: 404 });
        const done = await setEvidenceRequestRelease(ctx.senior, {
            requestIds: [r.id],
            release: { on: tomorrow(), notifyByEmail: false },
        });
        expect(done.requests[0].release).toMatchObject({ scheduledBy: { id: people.senior } });
    });

    it('only a draft: an open request is refused', async () => {
        const r = await draft('Already out');
        await openEvidenceRequests(ctx.lead, { requestIds: [r.id], notifyByEmail: false });
        await expect(
            setEvidenceRequestRelease(ctx.lead, { requestIds: [r.id], release: { on: tomorrow(), notifyByEmail: false } }),
        ).rejects.toMatchObject({ details: { reason: 'WRONG_STATUS' } });
    });

    it('bulk: drafts of one audit, all or none', async () => {
        const a = await draft('Leases');
        const b = await draft('Debtors', { requesteeIds: [] });
        await expect(
            setEvidenceRequestRelease(ctx.lead, { requestIds: [a.id, b.id], release: { on: tomorrow(), notifyByEmail: true } }),
        ).rejects.toMatchObject({ details: { reason: 'NO_REQUESTEE' } });
        expect((await getEvidenceRequest(ctx.lead, a.id)).release).toBeNull();

        const other = await createEvidenceRequest(ctx.lead, { auditId: otherAuditId, title: 'Interim', requesteeIds: [people.bob] });
        await expect(
            setEvidenceRequestRelease(ctx.lead, { requestIds: [a.id, other.id], release: { on: tomorrow(), notifyByEmail: true } }),
        ).rejects.toMatchObject({ details: { reason: 'MIXED_AUDITS' } });
    });

    it('the edit sets, moves and takes it off; clearing is audited', async () => {
        const r = await draft('Fixed assets');
        const day = addDays(releaseToday(), 5);
        expect((await updateEvidenceRequest(ctx.lead, r.id, { release: { on: day, notifyByEmail: false } })).release?.on).toBe(day);
        expect((await updateEvidenceRequest(ctx.lead, r.id, { title: 'Fixed assets register' })).release?.on).toBe(day);
        expect((await updateEvidenceRequest(ctx.lead, r.id, { release: null })).release).toBeNull();
        expect(
            await prisma.auditLog.count({ where: { tenantId: A, entityId: r.id, action: 'EVIDENCE_REQUEST_RELEASE_CLEARED' } }),
        ).toBe(1);
    });
});

describe('only a draft carries a date, held by the database', () => {
    it('opening by hand or cancelling takes the date off', async () => {
        const opened = await draft('Opened by hand', { release: { on: tomorrow(), notifyByEmail: false } });
        await openEvidenceRequests(ctx.lead, { requestIds: [opened.id], notifyByEmail: false });
        expect((await getEvidenceRequest(ctx.lead, opened.id)).release).toBeNull();

        const cancelled = await draft('Cancelled', { release: { on: tomorrow(), notifyByEmail: false } });
        await transitionEvidenceRequest(ctx.lead, cancelled.id, { transition: 'CANCEL' });
        const row = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: cancelled.id } });
        expect(row.releaseOn).toBeNull();
        expect(row.releaseScheduledByUserId).toBeNull();
    });

    it('refuses half a schedule', async () => {
        const r = await draft('Half');
        await expect(
            prisma.auditEvidenceRequest.update({ where: { id: r.id }, data: { releaseOn: dayAsDate(tomorrow()) } }),
        ).rejects.toThrow(/AuditEvidenceRequest_release_whole/);
    });
});

describe('the release job (decisions 136, 138, 139)', () => {
    it('opens a due draft as its scheduler, with the chosen email, and the client then sees it', async () => {
        const day = tomorrow();
        const a = await draft('Revenue cut-off', { release: { on: day, notifyByEmail: true } });
        const b = await draft('Related parties', { release: { on: day, notifyByEmail: true } });
        const quiet = await draft('Quiet', { release: { on: day, notifyByEmail: false } });
        const later = await draft('Later', { release: { on: addDays(day, 3), notifyByEmail: true } });
        expect((await listClientEvidenceRequests(ctx.bob, {})).requests.map((r) => r.id)).not.toContain(a.id);

        const result = await runOn(day);
        expect(result.released).toBeGreaterThanOrEqual(3);
        for (const id of [a.id, b.id, quiet.id]) {
            const row = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id } });
            expect(row.status).toBe('OPEN');
            expect(row.openedByUserId).toBe(people.lead);
            expect(row.releaseOn).toBeNull();
        }
        expect((await getEvidenceRequest(ctx.lead, later.id)).status).toBe('DRAFT');

        // One act for the emailed pair: Bob gets one email naming both, none for the quiet one.
        const emails = await prisma.notificationOutbox.findMany({
            where: { tenantId: A, type: 'EVIDENCE_REQUESTS_OPENED' },
            select: { bodyText: true },
        });
        expect(emails).toHaveLength(1);
        expect(emails[0].bodyText).toContain('Revenue cut-off');
        expect(emails[0].bodyText).toContain('Related parties');
        expect(emails[0].bodyText).not.toContain('Quiet');

        const log = await prisma.auditLog.findFirst({
            where: { tenantId: A, entityId: a.id, action: 'EVIDENCE_REQUEST_OPENED' },
            select: { userId: true, detailsJson: true },
        });
        expect(log?.userId).toBe(people.lead);
        expect(log?.detailsJson).toMatchObject({ released: true, releaseOn: day });
        expect((await listClientEvidenceRequests(ctx.bob, {})).requests.map((r) => r.id)).toContain(a.id);

        // A second run that day finds nothing left to release.
        expect((await runOn(day)).released).toBe(0);
    });

    it('a release that cannot be done clears the date, says why, rings the owners, and holds back nobody else', async () => {
        const day = tomorrow();
        const fine = await draft('Fine', { release: { on: day, notifyByEmail: false } });
        const doomed = await draft('Doomed', { release: { on: day, notifyByEmail: false } });
        // Bob stops being somebody who may answer before the day comes.
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: people.bob } },
            data: { status: 'DEACTIVATED' },
        });
        await prisma.auditEvidenceRequestRequestee.deleteMany({ where: { tenantId: A, requestId: fine.id } });
        await prisma.auditEvidenceRequestRequestee.create({ data: { tenantId: A, requestId: fine.id, userId: people.alice } });

        const result = await runOn(day);
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: people.bob } },
            data: { status: 'ACTIVE' },
        });
        expect(result.byFailure.PEOPLE_NOT_ELIGIBLE).toBeGreaterThanOrEqual(1);
        expect((await getEvidenceRequest(ctx.lead, fine.id)).status).toBe('OPEN');
        const failed = await getEvidenceRequest(ctx.lead, doomed.id);
        expect(failed.status).toBe('DRAFT');
        expect(failed.release).toBeNull();
        expect(failed.releaseFailure).toEqual({ on: day, reason: 'PEOPLE_NOT_ELIGIBLE' });

        const bells = await prisma.notification.findMany({
            where: { tenantId: A, linkUrl: { contains: doomed.id }, title: 'Evidence request not released' },
            select: { userId: true },
        });
        expect(bells.map((b) => b.userId).sort()).toEqual([people.lead, people.senior].sort());
        expect(
            await prisma.auditLog.count({ where: { tenantId: A, entityId: doomed.id, action: 'EVIDENCE_REQUEST_RELEASE_FAILED' } }),
        ).toBe(1);

        // A new date clears the record of the failure.
        const again = await setEvidenceRequestRelease(ctx.lead, {
            requestIds: [doomed.id],
            release: { on: addDays(day, 2), notifyByEmail: false },
        });
        expect(again.requests[0].releaseFailure).toBeNull();
    });

    it('a scheduler who has left: nothing is opened, the reason says so', async () => {
        const day = tomorrow();
        const r = await createEvidenceRequest(ctx.senior, {
            auditId,
            title: 'Left behind',
            requesterIds: [people.lead],
            requesteeIds: [people.bob],
            release: { on: day, notifyByEmail: false },
        });
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: people.senior } },
            data: { status: 'DEACTIVATED' },
        });
        await runOn(day);
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: people.senior } },
            data: { status: 'ACTIVE' },
        });
        const view = await getEvidenceRequest(ctx.lead, r.id);
        expect(view.status).toBe('DRAFT');
        expect(view.releaseFailure).toEqual({ on: day, reason: 'SCHEDULER_NOT_ACTIVE' });
    });

    it('a scheduler no longer a requester on it may not open it', async () => {
        const day = tomorrow();
        const r = await draft('Moved off', { release: { on: day, notifyByEmail: false } });
        await prisma.auditEvidenceRequestRequester.deleteMany({ where: { tenantId: A, requestId: r.id, userId: people.lead } });
        await runOn(day);
        expect((await getEvidenceRequest(ctx.senior, r.id)).releaseFailure).toEqual({ on: day, reason: 'SCHEDULER_MAY_NOT_OPEN' });
    });

    it.each(['no longer does fieldwork', 'may no longer read audits'])(
        'a scheduler who is still a member but %s: the date is cleared, the reason says so and the owners hear',
        async (lost) => {
            const day = tomorrow();
            const r = await createEvidenceRequest(ctx.senior, {
                auditId,
                title: `Demoted: ${lost}`,
                requesterIds: [people.lead],
                requesteeIds: [people.bob],
                release: { on: day, notifyByEmail: false },
            });
            const senior = { tenantId_userId: { tenantId: A, userId: people.senior } };
            if (lost === 'no longer does fieldwork') {
                await prisma.tenantMembership.update({ where: senior, data: { role: Role.READER } });
            } else {
                const blind = await prisma.tenantCustomRole.create({
                    data: { tenantId: A, name: 'No audits', baseRole: Role.AUDITOR, permissionsJson: { audits: { view: false } } },
                });
                await prisma.tenantMembership.update({ where: senior, data: { customRoleId: blind.id } });
            }
            const result = await runOn(day);
            await prisma.tenantMembership.update({ where: senior, data: { role: Role.AUDITOR, customRoleId: null } });

            expect(result.byFailure).toEqual({ SCHEDULER_MAY_NOT_OPEN: 1 });
            expect(result.left).toBe(0);
            const view = await getEvidenceRequest(ctx.lead, r.id);
            expect(view.status).toBe('DRAFT');
            expect(view.release).toBeNull();
            expect(view.releaseFailure).toEqual({ on: day, reason: 'SCHEDULER_MAY_NOT_OPEN' });
            const bells = await prisma.notification.findMany({
                where: { tenantId: A, linkUrl: { contains: r.id }, title: 'Evidence request not released' },
                select: { userId: true },
            });
            expect(bells.map((b) => b.userId).sort()).toEqual([people.lead, people.senior].sort());
            // Not retried: the next hour finds nothing due.
            expect((await runOn(day)).scanned).toBe(0);
        },
    );

    it('one draft that cannot go out leaves the others in one email', async () => {
        const day = tomorrow();
        const release = { on: day, notifyByEmail: true };
        const first = await draft('Loan agreements', { release });
        const unfit = await draft('Board minutes', { requesteeIds: [people.bob, people.alice], release });
        const second = await draft('Insurance policies', { release });
        const alice = { tenantId_userId: { tenantId: A, userId: people.alice } };
        await prisma.tenantMembership.update({ where: alice, data: { status: 'DEACTIVATED' } });
        const result = await runOn(day);
        await prisma.tenantMembership.update({ where: alice, data: { status: 'ACTIVE' } });

        expect(result).toMatchObject({ released: 2, failed: 1, left: 0 });
        expect((await getEvidenceRequest(ctx.lead, first.id)).status).toBe('OPEN');
        expect((await getEvidenceRequest(ctx.lead, second.id)).status).toBe('OPEN');
        expect((await getEvidenceRequest(ctx.lead, unfit.id)).releaseFailure?.reason).toBe('PEOPLE_NOT_ELIGIBLE');

        // Bob is asked for both that opened: one email, not one for each.
        const emails = await prisma.notificationOutbox.findMany({
            where: {
                tenantId: A,
                type: 'EVIDENCE_REQUESTS_OPENED',
                OR: [{ bodyText: { contains: 'Loan agreements' } }, { bodyText: { contains: 'Insurance policies' } }],
            },
            select: { bodyText: true },
        });
        expect(emails).toHaveLength(1);
        expect(emails[0].bodyText).toContain('Loan agreements');
        expect(emails[0].bodyText).toContain('Insurance policies');
        expect(emails[0].bodyText).not.toContain('Board minutes');
    });
});

describe('copying forward (decision 142)', () => {
    it('never copies a release date', async () => {
        const source = await draft('Year on year', { release: { on: tomorrow(), notifyByEmail: true } });
        const copy = await copyEvidenceRequestsForward(ctx.lead, {
            fromAuditId: auditId,
            toAuditId: nextAuditId,
            requestIds: [source.id],
            copyTemplates: false,
        });
        expect((await getEvidenceRequest(ctx.lead, copy.createdIds[0])).release).toBeNull();
    });
});
