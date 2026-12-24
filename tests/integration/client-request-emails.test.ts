/**
 * Infleqt Audit 3e part 2 (#6240) against a real database: the emails a
 * client user is sent, and the one they can switch off (owner decisions 73-76).
 *
 *   - a RETURN (and a REOPEN, which also leaves a request RETURNED) emails the
 *     Clients it is asked of, never the auditors; a later return is a new email;
 *   - the daily due scan emails the Clients asked of a request at each window,
 *     once per run-day, and never the auditors;
 *   - the Monday summary goes to each Client with something waiting for them,
 *     and to nobody else: not a manager who sees requests asked of others, not
 *     somebody who switched it off, not a workspace outside the audit edition;
 *     a re-run the same day sends nothing twice;
 *   - the switch is the caller's own, and nothing without a Client authority
 *     reads or writes it;
 *   - the firm's daily deadline digest goes to the auditor and never to a
 *     Client (4UH);
 *   - nobody is reminded of a request in a completed or cancelled audit, by the
 *     due scan, the Monday summary or the digest, in either product (4UH);
 *   - two tenants: a tenant-scoped run touches only its own tenant
 *     (`tests/guardrails/tenant-isolation-forward-lock.test.ts`).
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createEvidenceRequest, transitionEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { submitClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import { getClientWeeklySummary, setClientWeeklySummary } from '@/app-layer/usecases/client-weekly-summary';
import { processEvidenceRequestDueNotifications } from '@/app-layer/jobs/evidence-request-due-notification';
import { processClientRequestDigest } from '@/app-layer/jobs/client-request-digest';
import { runCalendarDeadlineMonitor } from '@/app-layer/jobs/calendar-deadlines';
import { dispatchDigest } from '@/app-layer/notifications/digest-dispatcher';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'client-mail-it-a';
const B = 'client-mail-it-b';
const C = 'client-mail-it-c';
const ORG = 'client-mail-it-org';
const EMAIL = '@client-mail-it.test';

const KEYS = ['auditor', 'client', 'manager', 'quiet', 'bAuditor', 'bClient', 'cAuditor', 'cAnswer'];
const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};

async function clear() {
    for (const t of [A, B, C]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B, C]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B, C] } } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    // The email column is encrypted at rest, so the users are found by their lookup hash.
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role, clientLevel?: ClientLevel) {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: u.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: u.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

async function openOne(tenantId: string, auditor: string, requestees: string[], title = 'Leaver list'): Promise<string> {
    const auditId = (await prisma.audit.create({ data: { tenantId, title: `${title} audit`, status: 'IN_PROGRESS' } })).id;
    const r = await createEvidenceRequest(ctx[auditor], {
        auditId,
        title,
        requesteeIds: requestees.map((k) => people[k]),
        open: true,
    });
    return r.id;
}

/** The emails of one type sent to one person in a tenant. */
async function mailTo(tenantId: string, key: string, type: string) {
    return prisma.notificationOutbox.findMany({
        where: { tenantId, type: type as never, toEmail: `${key}${EMAIL}` },
        select: { subject: true, bodyText: true },
        orderBy: { createdAt: 'asc' },
    });
}

const MONDAY = new Date('2027-01-04T08:10:00Z');

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C } });
    await member('auditor', A, Role.ADMIN);
    await member('client', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('manager', A, Role.CLIENT, 'MANAGER');
    await member('quiet', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('bAuditor', B, Role.ADMIN);
    await member('bClient', B, Role.CLIENT, 'CONTRIBUTOR');
    await member('cAuditor', C, Role.ADMIN);
    await member('cAnswer', C, Role.EDITOR);
}, 120_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('a returned request emails the client users asked', () => {
    it('emails each Client asked on a return, and no auditor', async () => {
        const id = await openOne(A, 'auditor', ['client'], 'Payroll list');
        await submitClientEvidenceRequest(ctx.client, id, { responseNote: 'Attached.' });
        await transitionEvidenceRequest(ctx.auditor, id, { transition: 'RETURN', reason: 'Need March too.' });

        const mail = await mailTo(A, 'client', 'EVIDENCE_REQUEST_RETURNED');
        expect(mail).toHaveLength(1);
        expect(mail[0].subject).toContain('returned for more');
        expect(mail[0].bodyText).toContain(`/t/${A}/client/requests/${id}`);
        expect(mail[0].bodyText).not.toContain('Need March too.');
        expect(await mailTo(A, 'auditor', 'EVIDENCE_REQUEST_RETURNED')).toEqual([]);
        expect(await mailTo(A, 'manager', 'EVIDENCE_REQUEST_RETURNED')).toEqual([]);
    });

    it('sends a new email for a later return, and for a reopen', async () => {
        const id = await openOne(A, 'auditor', ['client'], 'Bank letters');
        await submitClientEvidenceRequest(ctx.client, id, { responseNote: 'First go.' });
        await transitionEvidenceRequest(ctx.auditor, id, { transition: 'RETURN', reason: 'Unsigned.' });
        await submitClientEvidenceRequest(ctx.client, id, { responseNote: 'Signed now.' });
        await transitionEvidenceRequest(ctx.auditor, id, { transition: 'RETURN', reason: 'Wrong year.' });
        const forThis = (await mailTo(A, 'client', 'EVIDENCE_REQUEST_RETURNED')).filter((m) => m.bodyText.includes(id));
        expect(forThis).toHaveLength(2);

        // An accepted request reopened is RETURNED again: the client is asked for more.
        await submitClientEvidenceRequest(ctx.client, id, { responseNote: 'Right year.' });
        await transitionEvidenceRequest(ctx.auditor, id, { transition: 'ACCEPT' });
        await transitionEvidenceRequest(ctx.auditor, id, { transition: 'REOPEN', reason: 'Page missing.' });
        expect((await mailTo(A, 'client', 'EVIDENCE_REQUEST_RETURNED')).filter((m) => m.bodyText.includes(id))).toHaveLength(3);
    });

    it('leaves Inflect Compliance unchanged: nobody there is a Client, so nobody is emailed', async () => {
        const id = await openOne(C, 'cAuditor', ['cAnswer']);
        await transitionEvidenceRequest(ctx.cAnswer, id, { transition: 'SUBMIT', responseNote: 'Here.' });
        await transitionEvidenceRequest(ctx.cAuditor, id, { transition: 'RETURN', reason: 'More.' });
        expect(await prisma.notificationOutbox.count({ where: { tenantId: C, type: 'EVIDENCE_REQUEST_RETURNED' } })).toBe(0);
    });
});

describe('the due scan emails the client users asked', () => {
    it('emails a Client at a window once per run-day, and no auditor', async () => {
        const now = new Date('2027-01-05T08:05:00Z');
        const id = await openOne(A, 'auditor', ['client'], 'Fixed asset register');
        await prisma.auditEvidenceRequest.update({ where: { id }, data: { dueDate: new Date('2027-01-12T00:00:00Z') } });

        const first = await processEvidenceRequestDueNotifications(prisma, { tenantId: A, now, tz: 'UTC' });
        expect(first.emailed).toBe(1);
        const mail = (await mailTo(A, 'client', 'EVIDENCE_REQUEST_DUE')).filter((m) => m.bodyText.includes(id));
        expect(mail).toHaveLength(1);
        expect(mail[0].subject).toContain('due in one week');
        expect(await mailTo(A, 'auditor', 'EVIDENCE_REQUEST_DUE')).toEqual([]);

        const again = await processEvidenceRequestDueNotifications(prisma, { tenantId: A, now, tz: 'UTC' });
        expect(again.emailed).toBe(0);
    });
});

describe('the Monday summary', () => {
    beforeAll(async () => {
        // Waiting for `client` (from the tests above) and for `quiet`; nothing asked of `manager`.
        await openOne(A, 'auditor', ['quiet'], 'Board minutes');
        await setClientWeeklySummary(ctx.quiet, false);
        await openOne(B, 'bAuditor', ['bClient'], 'Lease contracts');
    });

    it('goes to a Client with something waiting, overdue first, and to nobody else', async () => {
        const overdueId = await openOne(A, 'auditor', ['client'], 'Insurance policies');
        await prisma.auditEvidenceRequest.update({ where: { id: overdueId }, data: { dueDate: new Date('2026-12-01T00:00:00Z') } });

        const r = await processClientRequestDigest(prisma, { tenantId: A, now: MONDAY, tz: 'UTC' });
        expect(r.sent).toBe(1);
        const [mail] = await mailTo(A, 'client', 'CLIENT_REQUEST_DIGEST');
        expect(mail.subject).toMatch(/requests waiting for you/);
        const lines = mail.bodyText.split('\n').filter((l) => l.includes(' · '));
        expect(lines[0]).toContain('Insurance policies');
        expect(lines[0]).toContain('overdue');
        expect(mail.bodyText).toContain(`/t/${A}/client`);

        expect(await mailTo(A, 'manager', 'CLIENT_REQUEST_DIGEST')).toEqual([]);
        expect(await mailTo(A, 'quiet', 'CLIENT_REQUEST_DIGEST')).toEqual([]);
        expect(await mailTo(A, 'auditor', 'CLIENT_REQUEST_DIGEST')).toEqual([]);
        // A run scoped to one tenant sends nothing in another.
        expect(await mailTo(B, 'bClient', 'CLIENT_REQUEST_DIGEST')).toEqual([]);
    });

    it('sends nothing twice on a re-run the same day', async () => {
        const r = await processClientRequestDigest(prisma, { tenantId: A, now: MONDAY, tz: 'UTC' });
        expect(r.sent).toBe(0);
        expect(await mailTo(A, 'client', 'CLIENT_REQUEST_DIGEST')).toHaveLength(1);
    });

    it('skips a workspace outside the audit edition', async () => {
        await prisma.tenant.update({ where: { id: B }, data: { organizationId: null } });
        try {
            const r = await processClientRequestDigest(prisma, { tenantId: B, now: MONDAY, tz: 'UTC' });
            expect(r).toMatchObject({ readers: 0, sent: 0 });
        } finally {
            await prisma.tenant.update({ where: { id: B }, data: { organizationId: ORG } });
        }
        const r = await processClientRequestDigest(prisma, { tenantId: B, now: MONDAY, tz: 'UTC' });
        expect(r.sent).toBe(1);
    });
});

describe("the firm's daily deadline digest", () => {
    it('tells the auditor of a request past its date, and never the Client asked', async () => {
        const now = new Date('2027-02-01T07:00:00Z');
        const id = await openOne(A, 'auditor', ['client'], 'Tax returns');
        await prisma.auditEvidenceRequest.update({ where: { id }, data: { dueDate: new Date('2027-01-22T00:00:00Z') } });

        const { items } = await runCalendarDeadlineMonitor({ tenantId: A, now });
        await dispatchDigest({ category: 'DEADLINE_DIGEST', items, now });

        const [mail] = await mailTo(A, 'auditor', 'DEADLINE_DIGEST');
        expect(mail.bodyText).toContain('Tax returns');
        expect(await mailTo(A, 'client', 'DEADLINE_DIGEST')).toEqual([]);
    });
});

describe('a completed or cancelled audit reminds nobody', () => {
    // The day itself, a Monday: every one of the three would speak of the request.
    const DUE = new Date('2027-03-15T00:00:00Z');
    const DAY = new Date('2027-03-15T08:10:00Z');

    /** Everything said about a request on its due day: bells, emails, and digest lines. */
    async function heardOf(tenantId: string, requestId: string, title: string) {
        await processEvidenceRequestDueNotifications(prisma, { tenantId, now: DAY, tz: 'UTC' });
        await processClientRequestDigest(prisma, { tenantId, now: DAY, tz: 'UTC' });
        const { items } = await runCalendarDeadlineMonitor({ tenantId, now: DAY });
        const mail = await prisma.notificationOutbox.findMany({
            where: { tenantId, bodyText: { contains: title } },
            select: { type: true },
        });
        return {
            // The dedupe key names the reminder; a step's bell carries its own.
            bells: await prisma.notification.count({ where: { tenantId, dedupeKey: { contains: `EVIDENCE_REQUEST_DUE:today:${requestId}` } } }),
            emails: mail.map((m) => m.type).sort(),
            digestItems: items.filter((i) => i.entityId === requestId).length,
        };
    }

    async function closeAuditOf(requestId: string, status: 'COMPLETED' | 'CANCELLED') {
        await prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { dueDate: DUE } });
        const { auditId } = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: requestId }, select: { auditId: true } });
        await prisma.audit.update({ where: { id: auditId }, data: { status } });
    }

    beforeEach(async () => {
        // One summary and one digest a day per person: each case starts its day clean.
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, C] } } });
    });

    it.each(['COMPLETED', 'CANCELLED'] as const)('%s, in an audit firm: no bell, no due email, no summary line, no digest', async (status) => {
        const live = await openOne(A, 'auditor', ['client'], `Live beside ${status}`);
        await prisma.auditEvidenceRequest.update({ where: { id: live }, data: { dueDate: DUE } });
        const closed = await openOne(A, 'auditor', ['client'], `Left open, ${status}`);
        await closeAuditOf(closed, status);

        // The same day, a request in a live audit is said by all three.
        expect(await heardOf(A, live, `Live beside ${status}`)).toEqual({
            bells: 2,
            emails: ['CLIENT_REQUEST_DIGEST', 'EVIDENCE_REQUEST_DUE'],
            digestItems: 2,
        });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        expect(await heardOf(A, closed, `Left open, ${status}`)).toEqual({ bells: 0, emails: [], digestItems: 0 });
    });

    it.each(['COMPLETED', 'CANCELLED'] as const)('%s, in Inflect Compliance: no bell and no digest either', async (status) => {
        const closed = await openOne(C, 'cAuditor', ['cAnswer'], `Compliance, ${status}`);
        await closeAuditOf(closed, status);
        expect(await heardOf(C, closed, `Compliance, ${status}`)).toEqual({ bells: 0, emails: [], digestItems: 0 });
    });
});

describe("a client user's summary switch", () => {
    it('is on by default, and only the caller turns their own off and on', async () => {
        expect(await getClientWeeklySummary(ctx.client)).toEqual({ on: true });
        expect(await getClientWeeklySummary(ctx.quiet)).toEqual({ on: false });
        await setClientWeeklySummary(ctx.quiet, true);
        expect(await getClientWeeklySummary(ctx.quiet)).toEqual({ on: true });
        expect(await getClientWeeklySummary(ctx.client)).toEqual({ on: true });
        const audit = await prisma.auditLog.findFirst({
            where: { tenantId: A, action: 'CLIENT_WEEKLY_SUMMARY_CHANGED', userId: people.quiet },
            select: { entity: true },
        });
        expect(audit?.entity).toBe('TenantMembership');
    });

    it('reads and writes nothing without a Client authority', async () => {
        await expect(getClientWeeklySummary(ctx.auditor)).rejects.toMatchObject({ status: 404 });
        await expect(setClientWeeklySummary(ctx.auditor, false)).rejects.toMatchObject({ status: 404 });
    });
});
