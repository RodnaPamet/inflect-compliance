/**
 * The morning's review reminders (Islestone module A13c), against a real
 * database, as `app_user`: the second half of the `pm-work-item-due` job.
 *
 *   - whoever is still asked in an open step due today, on the next working
 *     day (over a weekend and a holiday) or before today, each window once,
 *     however many mornings pass;
 *   - "today" and "the next working day" on the item's team's calendar, in its
 *     zone, else on the workspace's default in `NOTIFICATIONS_TZ`;
 *   - never a planned step, a reviewer who answered or was withdrawn, a
 *     deactivated member, one who no longer sees the projects, a deleted item
 *     or an archived project;
 *   - pages: every reviewer once; one switch mutes it; the job runs it.
 *
 * Islestone's `tests/integration/reviews.test.ts` (its due reminders) and its
 * job's `reviewDueWindow`, same licensor.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

// Skipped validation leaves the zone unset, so the suite names one: Sofia is ahead of UTC all year.
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env');
    return { ...actual, env: new Proxy(actual.env, { get: (target, key) => (key === 'NOTIFICATIONS_TZ' ? 'Europe/Sofia' : Reflect.get(target, key)) }) };
});

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { remindWorkspaceDueReviews } from '@/app-layer/usecases/pm/work-item-due';
import { getWorkItemReview, removeReviewStepReviewer, respondToReviewStep, sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { addTeamHolidays, setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { runPmWorkItemDue } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-review-due-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** Monday 10 March 2031, 10:00 in Sofia. */
const MONDAY = new Date('2031-03-10T08:00:00Z');
const mornings = (days: number) => new Date(MONDAY.getTime() + days * 86_400_000);
const march = (day: number) => new Date(Date.UTC(2031, 2, day));

describeFn('the PM review reminders', () => {
    let owner: RequestContext;
    let max: RequestContext;
    let rae: RequestContext;
    let teamId = '';
    let projectId = '';
    let typeId = '';

    /** Move an open step's due day. The database freezes it once a step opens, so the test steps round the trigger. */
    const dueOnDay = (stepId: string, dueOn: Date) =>
        prisma.$transaction([prisma.$executeRaw`SET LOCAL session_replication_role = 'replica'`, prisma.workItemReviewStep.update({ where: { id: stepId }, data: { dueOn } })]);
    /** An item whose first step is open and due on `dueOn`. */
    async function inReview(title: string, dueOn: Date, { project = projectId, reviewers = [max.userId, rae.userId], send = true } = {}) {
        const item = await createWorkItem(owner, { projectId: project, typeId, title });
        const step = (name: string) => ({ name, mode: 'ALL' as const, dueInWorkingDays: 1, memberIds: reviewers, recipientListIds: [] });
        const planned = await setWorkItemReviewSteps(owner, item.id, { steps: [step('Peer'), step('Legal')] });
        if (send) await sendWorkItemReview(owner, item.id, planned.rounds[0]!.version);
        const first = (await getWorkItemReview(owner, item.id)).rounds[0]!.steps[0]!;
        if (send) await dueOnDay(first.id, dueOn);
        return { id: item.id, key: item.key, step: first };
    }
    const system = () => buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-due' });
    const run = async (now: Date, pageSize?: number) => remindWorkspaceDueReviews(await system(), now, pageSize);
    /** Every review reminder, as `who: message`, in a stable order; then none is left to read, though each stays rung. */
    const reminded = async () => {
        const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
        const rows = await prisma.notification.findMany({ where: { tenantId: A, type: 'PM_WORK_ITEM_REVIEW_DUE', read: false }, select: { userId: true, title: true, message: true } });
        await prisma.notification.updateMany({ where: { tenantId: A }, data: { read: true } });
        expect(rows.every((r) => r.title === 'Review due')).toBe(true);
        return rows.map((r) => `${name.get(r.userId)}: ${r.message}`).sort();
    };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const mk = async (key: string, role: Role, pmRole: string) => {
            const email = `pm-review-due-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users[key]!, module: 'PM', role: pmRole } });
            const moduleRoles = { PM: pmRole };
            return makeRequestContext(role, {
                tenantId: A,
                tenantSlug: A,
                userId: users[key],
                heldModules: ['PM'],
                moduleRoles,
                appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
            });
        };
        owner = await mk('Olive', 'OWNER', 'OWNER');
        max = await mk('Max', 'EDITOR', 'MEMBER');
        rae = await mk('Rae', 'EDITOR', 'MEMBER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        projectId = (await createProject(owner, { teamId, name: 'Support', keyPrefix: 'SUP' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
    });

    afterEach(async () => {
        // The next case's morning reads its own items only.
        for (const { id } of await prisma.workItem.findMany({ where: { tenantId: A, deletedAt: null }, select: { id: true } })) await deleteWorkItem(owner, id);
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: A } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { assigneeId: null, waitingOnUserId: null } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('reminds on the due day, the working day before and once when overdue, and on no other day', async () => {
        const one = { reviewers: [max.userId] };
        const late = await inReview('Late', march(7), one);
        const today = await inReview('Today', march(10), one);
        const next = await inReview('Next', march(11), one);
        await inReview('Wednesday', march(12), one);
        expect(await run(MONDAY)).toEqual({ reviewers: 3, reminders: 3 });
        expect(await reminded()).toEqual([
            `Max: Your review of ${late.key} "Late", step "Peer", is overdue.`,
            `Max: Your review of ${today.key} "Today", step "Peer", is due today.`,
            `Max: Your review of ${next.key} "Next", step "Peer", is due on the next working day.`,
        ]);
        const row = await prisma.notification.findFirst({ where: { tenantId: A, type: 'PM_WORK_ITEM_REVIEW_DUE', message: { contains: '"Today"' } } });
        expect(row).toMatchObject({ sourceModule: 'PM', linkUrl: `/t/${A}/pm/work-items/${today.key}` });
        // The same morning again writes nothing; a month of mornings later, each step is overdue once.
        expect(await run(MONDAY)).toEqual({ reviewers: 3, reminders: 0 });
        expect(await run(mornings(30))).toEqual({ reviewers: 4, reminders: 3 });
        expect(await run(mornings(31))).toEqual({ reviewers: 4, reminders: 0 });
    });

    it('the next working day is Monday’s on a Friday, and nothing is due sooner on the weekend', async () => {
        const item = await inReview('Over the weekend', march(17), { reviewers: [max.userId] });
        expect((await run(mornings(3))).reminders).toBe(0);
        expect((await run(mornings(4))).reminders).toBe(1);
        expect(await reminded()).toEqual([`Max: Your review of ${item.key} "Over the weekend", step "Peer", is due on the next working day.`]);
        expect((await run(mornings(5))).reminders).toBe(0);
        expect((await run(mornings(7))).reminders).toBe(1);
        expect(await reminded()).toEqual([`Max: Your review of ${item.key} "Over the weekend", step "Peer", is due today.`]);
    });

    it('counts the days on the item’s team’s calendar, in its zone', async () => {
        const west = (await createTeam(owner, { name: 'West' })).id;
        await setTeamWorkingCalendar(owner, west, { timeZone: 'America/Los_Angeles', workingWeekdays: [1, 2, 3, 4, 5] });
        await addTeamHolidays(owner, west, { holidays: [{ day: '2031-03-11', name: 'Away' }] });
        const project = (await createProject(owner, { teamId: west, name: 'West', keyPrefix: 'WES' })).id;
        const only = { reviewers: [max.userId] };
        const wednesday = await inReview('West', march(12), { ...only, project });
        const here = await inReview('Here', march(12), only);
        // 23:30 in UTC on Monday: Monday afternoon in the west, whose Tuesday is a holiday, and Tuesday in Sofia.
        expect(await run(new Date('2031-03-10T23:30:00Z'))).toEqual({ reviewers: 2, reminders: 2 });
        expect(await reminded()).toEqual([
            `Max: Your review of ${here.key} "Here", step "Peer", is due on the next working day.`,
            `Max: Your review of ${wednesday.key} "West", step "Peer", is due on the next working day.`,
        ]);
        // Monday morning: Wednesday is the west's next working day, and two away in Sofia's week.
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        expect(await run(new Date('2031-03-10T10:00:00Z'))).toEqual({ reviewers: 2, reminders: 1 });
        expect(await reminded()).toEqual([`Max: Your review of ${wednesday.key} "West", step "Peer", is due on the next working day.`]);
    });

    it('never someone no longer asked, a planned step, a deleted item or an archived project', async () => {
        const answered = await inReview('Answered', march(10));
        await respondToReviewStep(max, answered.id, answered.step.id, { outcome: 'SIGNED_OFF' });
        const removed = await inReview('Removed', march(10));
        await removeReviewStepReviewer(owner, removed.id, removed.step.id, max.userId);
        await inReview('Planned', march(10), { send: false });
        await deleteWorkItem(owner, (await inReview('Deleted', march(10))).id);
        const shelved = (await createProject(owner, { teamId, name: 'Shelved', keyPrefix: 'SHE' })).id;
        await inReview('Shelved', march(10), { project: shelved });
        await setProjectArchived(owner, shelved, true);
        expect(await run(MONDAY)).toEqual({ reviewers: 2, reminders: 2 });
        expect(await reminded()).toEqual([
            `Rae: Your review of ${answered.key} "Answered", step "Peer", is due today.`,
            `Rae: Your review of ${removed.key} "Removed", step "Peer", is due today.`,
        ]);
        await setProjectArchived(owner, shelved, false);
    });

    it('never a deactivated member, nor one who no longer sees the projects', async () => {
        const item = await inReview('People', march(10), { reviewers: [owner.userId, max.userId, rae.userId] });
        const membership = { tenantId_userId: { tenantId: A, userId: max.userId } };
        const role = { tenantId_userId_module: { tenantId: A, userId: rae.userId, module: 'PM' as const } };
        await prisma.tenantMembership.update({ where: membership, data: { status: 'DEACTIVATED' } });
        await prisma.tenantModuleRole.update({ where: role, data: { role: 'GUEST' } });
        try {
            expect(await run(MONDAY)).toEqual({ reviewers: 3, reminders: 1 });
            expect(await reminded()).toEqual([`Olive: Your review of ${item.key} "People", step "Peer", is due today.`]);
        } finally {
            await prisma.tenantMembership.update({ where: membership, data: { status: 'ACTIVE' } });
            await prisma.tenantModuleRole.update({ where: role, data: { role: 'MEMBER' } });
        }
    });

    it('reads every reviewer once across its pages, and one switch mutes it', async () => {
        for (const title of ['One', 'Two', 'Three']) await inReview(title, march(10));
        await prisma.tenantNotificationSettings.create({ data: { tenantId: A, defaultFromName: 'x', defaultFromEmail: 'x@example.com', mutedInAppTypes: ['PM_WORK_ITEM_REVIEW_DUE'] } });
        expect(await run(MONDAY, 2)).toEqual({ reviewers: 6, reminders: 0 });
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: A } });
        expect(await run(MONDAY, 2)).toEqual({ reviewers: 6, reminders: 6 });
        expect(await reminded()).toHaveLength(6);
    });

    it('runs with the module’s due job, for the real day', async () => {
        await inReview('Real', new Date('2026-01-05T00:00:00Z'), { reviewers: [max.userId] });
        expect(await runPmWorkItemDue({ tenantId: A })).toEqual({ items: 0, reminders: 0, reviewers: 1, reviewReminders: 1 });
    });
});
