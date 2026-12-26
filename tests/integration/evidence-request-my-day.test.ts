/**
 * Infleqt Audit 4Ud (#6447) against a real database: My Day for an auditor
 * and for a Client (owner decisions 112-115).
 *
 *   - "today" is the person's own day: the clock reads Friday 18 December
 *     2026 23:30 UTC, which is Saturday the 19th in Sofia (the default zone)
 *     and still Friday for an auditor who keeps UTC;
 *   - overdue, due today and the next seven days are with the client (open
 *     or returned), each with the working days from today;
 *   - an auditor's requests are those they ask or are asked, and the ones
 *     they ask that wait for a decision come apart; a Client's are those
 *     asked of them, through the Client scope;
 *   - completed audits, drafts and other people's requests never count.
 */
import { PrismaClient, Role, type AuditEvidenceRequestStatus, type AuditStatus } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getClientMyDay, getMyDay, type MyDayGroup } from '@/app-layer/usecases/evidence-request-my-day';
import { getTaskReminderPreferences, setTaskReminderPreferences } from '@/app-layer/usecases/task-reminders';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const T = 'my-day-it';
const ORG = 'my-day-it-org';
const EMAIL = '@my-day-it.test';
const KEYS = ['auditor', 'auditor2', 'manager', 'contributor'];
const NOW = new Date('2026-12-18T23:30:00Z');

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
const audits: Record<string, string> = {};
const ids: Record<string, string> = {};
let number = 0;

async function clear() {
    await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: T } });
    await prisma.audit.deleteMany({ where: { tenantId: T } });
    await prisma.userNotificationPreference.deleteMany({ where: { tenantId: T } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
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
    audits[key] = (await prisma.audit.create({ data: { tenantId: T, title: `Audit ${key}`, status } })).id;
}

async function request(
    key: string,
    auditKey: string,
    status: AuditEvidenceRequestStatus,
    due: string | null,
    askedBy: string[],
    askedOf: string[],
) {
    number += 1;
    const by = people[askedBy[0]];
    const at = new Date('2026-12-01T00:00:00Z');
    const row = await prisma.auditEvidenceRequest.create({
        data: {
            tenantId: T,
            auditId: audits[auditKey],
            number,
            title: key,
            status,
            dueDate: due ? new Date(`${due}T00:00:00Z`) : null,
            createdByUserId: by,
            ...(status !== 'DRAFT' ? { openedAt: at, openedByUserId: by } : {}),
            ...(status === 'SUBMITTED' ? { submittedAt: at, submittedByUserId: people.contributor } : {}),
            ...(status === 'RETURNED' ? { returnReason: 'More, please.' } : {}),
        },
    });
    await prisma.auditEvidenceRequestRequester.createMany({
        data: askedBy.map((k) => ({ tenantId: T, requestId: row.id, userId: people[k] })),
    });
    await prisma.auditEvidenceRequestRequestee.createMany({
        data: askedOf.map((k) => ({ tenantId: T, requestId: row.id, userId: people[k] })),
    });
    ids[key] = row.id;
}

const titles = (g: MyDayGroup | null) => (g?.items ?? []).map((i) => i.title);
const daysOf = (g: MyDayGroup | null) => Object.fromEntries((g?.items ?? []).map((i) => [i.title, i.workingDays]));

beforeAll(async () => {
    await clear();
    // An audit firm's client workspace: My Day is the audit edition's (decision 168).
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: T, name: T, slug: T, organizationId: ORG } });
    await member('auditor', Role.AUDITOR);
    await member('auditor2', Role.AUDITOR);
    await member('manager', Role.CLIENT, 'MANAGER');
    await member('contributor', Role.CLIENT, 'CONTRIBUTOR');
    // The first auditor keeps UTC; everybody else is on the default, Sofia.
    await prisma.userNotificationPreference.create({ data: { tenantId: T, userId: people.auditor, timeZone: 'UTC' } });

    await audit('live', 'IN_PROGRESS');
    await audit('done', 'COMPLETED');

    await request('due-17', 'live', 'OPEN', '2026-12-17', ['auditor'], ['contributor']);
    await request('due-18', 'live', 'RETURNED', '2026-12-18', ['auditor'], ['contributor']);
    await request('due-19', 'live', 'OPEN', '2026-12-19', ['auditor'], ['contributor']);
    await request('due-26', 'live', 'OPEN', '2026-12-26', ['auditor'], ['contributor']);
    await request('due-28', 'live', 'OPEN', '2026-12-28', ['auditor'], ['contributor']);
    await request('no-due', 'live', 'OPEN', null, ['auditor'], ['contributor']);
    await request('submitted', 'live', 'SUBMITTED', '2026-12-21', ['auditor'], ['contributor']);
    await request('draft', 'live', 'DRAFT', '2026-12-17', ['auditor'], ['contributor']);
    await request('other-auditor', 'live', 'OPEN', '2026-12-17', ['auditor2'], ['manager']);
    await request('completed-audit', 'done', 'OPEN', '2026-12-17', ['auditor'], ['contributor', 'manager']);
});

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('an auditor in UTC (today Friday 18 December)', () => {
    it('reads their own day in their own zone', async () => {
        const day = await getMyDay(ctx.auditor, { now: NOW });
        expect(day).toMatchObject({ today: '2026-12-18', timeZone: 'UTC', horizonDays: 7 });
    });

    it('groups their requests with the client by due day, with working days from today', async () => {
        const day = await getMyDay(ctx.auditor, { now: NOW });
        expect(titles(day.overdue)).toEqual(['due-17']);
        expect(daysOf(day.overdue)).toEqual({ 'due-17': -1 });
        expect(titles(day.dueToday)).toEqual(['due-18']);
        expect(daysOf(day.dueToday)).toEqual({ 'due-18': 0 });
        // 19th is a Saturday (0 working days); 26th is past the 25th, the seventh day.
        expect(titles(day.upcoming)).toEqual(['due-19']);
        expect(daysOf(day.upcoming)).toEqual({ 'due-19': 0 });
    });

    it('puts the submitted requests they asked apart, waiting for their decision', async () => {
        const day = await getMyDay(ctx.auditor, { now: NOW });
        expect(titles(day.toDecide)).toEqual(['submitted']);
        expect(day.toDecide?.count).toBe(1);
        expect(daysOf(day.toDecide)).toEqual({ submitted: 1 });
    });

    it('never counts drafts, other auditors’ requests or a completed audit', async () => {
        const day = await getMyDay(ctx.auditor, { now: NOW });
        const all = [day.overdue, day.dueToday, day.upcoming, day.toDecide].flatMap(titles);
        expect(all).not.toContain('draft');
        expect(all).not.toContain('other-auditor');
        expect(all).not.toContain('completed-audit');
        expect(all).not.toContain('no-due');
    });

    it('is a different list for another auditor', async () => {
        const day = await getMyDay(ctx.auditor2, { now: NOW });
        expect(day.today).toBe('2026-12-19');
        expect(titles(day.overdue)).toEqual(['other-auditor']);
        expect(day.toDecide?.count).toBe(0);
    });
});

describe('a Client in Sofia (today Saturday 19 December)', () => {
    it('reads the requests asked of them, in their own day', async () => {
        const day = await getClientMyDay(ctx.contributor, { now: NOW });
        expect(day).toMatchObject({ today: '2026-12-19', timeZone: 'Europe/Sofia', toDecide: null });
        expect(titles(day.overdue)).toEqual(['due-17', 'due-18']);
        // 17th: Friday the 18th lies between. 18th: only the Saturday, so no working day.
        expect(daysOf(day.overdue)).toEqual({ 'due-17': -1, 'due-18': 0 });
        expect(titles(day.dueToday)).toEqual(['due-19']);
        // The 26th is the seventh day; 24-26 December are holidays, so 3 working days.
        expect(titles(day.upcoming)).toEqual(['due-26']);
        expect(daysOf(day.upcoming)).toEqual({ 'due-26': 3 });
    });

    it('shows a manager only what is asked of them, not the company', async () => {
        const day = await getClientMyDay(ctx.manager, { now: NOW });
        expect(titles(day.overdue)).toEqual(['other-auditor']);
        expect(day.dueToday.count + day.upcoming.count).toBe(0);
    });

    it('is refused to anybody who is not a Client, and the auditor read to a Client', async () => {
        await expect(getClientMyDay(ctx.auditor, { now: NOW })).rejects.toThrow();
        await expect(getMyDay(ctx.contributor, { now: NOW })).rejects.toThrow();
    });
});

describe('the zone My day counts by', () => {
    it('is the person’s to change in an audit firm, which holds no module and gets no task reminder', async () => {
        const before = await getTaskReminderPreferences(ctx.auditor2);
        expect(before).toMatchObject({ available: true, remindersApply: false, timeZone: 'Europe/Sofia' });
        // Saturday the 19th in Sofia, still Friday the 18th in Lisbon.
        expect((await getMyDay(ctx.auditor2, { now: NOW })).today).toBe('2026-12-19');
        await setTaskReminderPreferences(ctx.auditor2, { timeZone: 'Europe/Lisbon', quietHours: null }, NOW);
        expect(await getMyDay(ctx.auditor2, { now: NOW })).toMatchObject({ today: '2026-12-18', timeZone: 'Europe/Lisbon' });
    });

    it('is offered to nobody in Inflect Compliance without a module’s tasks', async () => {
        await prisma.organization.update({ where: { id: ORG }, data: { productEdition: 'COMPLIANCE' } });
        try {
            expect((await getTaskReminderPreferences(ctx.auditor2)).available).toBe(false);
        } finally {
            await prisma.organization.update({ where: { id: ORG }, data: { productEdition: 'AUDIT' } });
        }
    });
});
