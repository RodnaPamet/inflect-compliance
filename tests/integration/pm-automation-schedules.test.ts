/**
 * Automation rules on a date and on a schedule (Islestone module A36a), against
 * a real database:
 *
 *   - what migration `20270201110000_pm_automation_schedules` declares that
 *     Prisma cannot: the CHECKs;
 *   - the save: which trigger takes which schedule, the 50 recurring rules On,
 *     and when a rule's next time is kept, worked out again or cleared;
 *   - the date sweep: once for one rule, entity and date, yesterday's made up,
 *     what is closed, archived or filtered left out, and fires past an hour's
 *     share waiting for the next;
 *   - the recurring sweep: once for one time, the latest missed within a day,
 *     and a rule moves on exactly when its fire is recorded;
 *   - an event of either runs its own rule alone, while it is still On, and no
 *     webhook hears it.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { epochDayToDate, fromEpochDay, todayIn, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import type { CreateAutomationRuleInput } from '@/app-layer/schemas/pm/automation.schemas';
import type { RequestContext } from '@/app-layer/types';
import { sweepWorkspaceAutomation } from '@/app-layer/usecases/pm/automation-maintenance';
import { archiveAutomationRule, createAutomationRule, updateAutomationRule } from '@/app-layer/usecases/pm/automation-rule';
import { fireDateRules, fireRecurringRules } from '@/app-layer/usecases/pm/automation-schedule';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { env } from '@/env';
import type { AppError } from '@/lib/errors/types';
import { runPmAutomationDateSweep, runPmAutomationEventDispatch } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { RECURRING_RULES_MAX, type RecurringSchedule } from '@/lib/pm/automation/schedule';
import { encryptField, hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const mockQueue: Array<{ name: string; data: Record<string, string>; delay?: number }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async (name: string, data: Record<string, string>, opts: { delay?: number } = {}) => {
        mockQueue.push({ name, data, ...(opts.delay === undefined ? {} : { delay: opts.delay }) });
        return { id: String(mockQueue.length) };
    },
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-as-a-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const refusal = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: AppError) => `${e.status} ${(e.details as { reason?: string } | undefined)?.reason ?? e.code}`,
    );
const dbRefusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => /constraint: "?(\w+)|violates check constraint \\?"(\w+)/.exec(e.message)?.slice(1).find(Boolean) ?? e.message);

describeFn('automation rules on a date and on a schedule', () => {
    let userId = '';
    let orgId = '';
    let teamId = '';
    let typeId = '';
    let projectId = '';
    let otherProjectId = '';
    let doneId = '';
    let sys: RequestContext;
    const today = todayIn(env.NOTIFICATIONS_TZ, new Date());
    const dayFrom = (days: number) => fromEpochDay(today + days);

    const me = () => {
        const moduleRoles = { PM: 'OWNER' };
        return makeRequestContext('OWNER', { tenantId: A, tenantSlug: A, userId, heldModules: ['PM'], moduleRoles, appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never) });
    };
    const daily = (time = '09:00'): RecurringSchedule => ({ kind: 'RECURRING', frequency: 'DAILY', time });
    const onDate = (offsetDays: number) => ({ kind: 'DATE' as const, offsetDays });
    const urgent = { actionType: 'SET_FIELD' as const, actionConfig: { field: 'priority', priority: 'URGENT' } };
    const tellMe = () => ({ actionType: 'NOTIFY' as const, actionConfig: { words: 'It is time', userIds: [userId], recipientListIds: [], roles: [] } });
    const dueRule = (over: Partial<CreateAutomationRuleInput> = {}) => createAutomationRule(me(), { name: 'Due', triggerEvent: 'WORK_ITEM_DUE', scheduleConfig: onDate(0), status: 'ENABLED', ...urgent, ...over });
    const everyDay = (over: Partial<CreateAutomationRuleInput> = {}, now?: Date) =>
        createAutomationRule(me(), { name: 'Every day', triggerEvent: 'RULE_SCHEDULE_FIRED', scheduleConfig: daily(), status: 'ENABLED', ...tellMe(), ...over }, now);
    const item = (over: Record<string, unknown> = {}) => createWorkItem(me(), { projectId, typeId, title: 'Fix the gate', ...over });
    const ruleNow = (id: string) => prisma.pmAutomationRule.findUniqueOrThrow({ where: { id } });
    const waiting = () => prisma.automationEvent.findMany({ where: { tenantId: A }, orderBy: [{ createdAt: 'asc' }, { stableKey: 'asc' }] });
    const runs = (ruleId: string) => prisma.pmAutomationExecution.findMany({ where: { tenantId: A, ruleId }, orderBy: { createdAt: 'asc' } });
    async function drain(): Promise<void> {
        for (let job = mockQueue.shift(); job; job = mockQueue.shift()) if (job.name === 'pm-automation-event-dispatch') await runPmAutomationEventDispatch(job.data as never);
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        const org = `pm-as-org-${SUITE}`;
        orgId = (await prisma.organization.create({ data: { name: org, slug: org } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const email = `pm-as-owner-${SUITE}@example.com`;
        userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId, role: 'OWNER' } });
        await prisma.tenantModuleRole.create({ data: { tenantId: A, userId, module: 'PM', role: 'OWNER' } });
        teamId = (await createTeam(me(), { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(me()))[0]!.id;
        projectId = (await createProject(me(), { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
        otherProjectId = (await createProject(me(), { teamId, name: 'Runbooks', keyPrefix: 'RUN' })).id;
        doneId = (await listWorkflowStates(me(), teamId)).find((s) => s.category === 'DONE')!.id;
        sys = await buildTenantSystemJobContext({ tenantId: A, job: 'test' });
    });

    beforeEach(async () => {
        const mine = { tenantId: A };
        await prisma.pmAutomationRule.deleteMany({ where: mine });
        await prisma.automationEvent.deleteMany({ where: mine });
        await prisma.tenantAutomationUsage.deleteMany({ where: mine });
        await prisma.tenantAutomationSettings.deleteMany({ where: mine });
        await prisma.workItem.updateMany({ where: mine, data: { dueDate: null } });
        await prisma.milestone.deleteMany({ where: mine });
        await prisma.cycle.deleteMany({ where: mine });
        await prisma.notification.deleteMany({ where: mine });
        mockQueue.length = 0;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, [userId]);
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    it('the database keeps a schedule to its triggers, a next time to a recurring rule that is On, and an event to its rule', async () => {
        const base = { tenantId: A, name: 'r', actionType: 'SET_FIELD' as const, actionConfigJson: encryptField('{}'), createdByUserId: userId, updatedByUserId: userId };
        const rule = (over: Partial<Prisma.PmAutomationRuleUncheckedCreateInput>) => dbRefusal(prisma.pmAutomationRule.create({ data: { ...base, triggerEvent: 'WORK_ITEM_CREATED', ...over } }));
        const event = (over: Partial<Prisma.AutomationEventUncheckedCreateInput>) =>
            dbRefusal(prisma.automationEvent.create({ data: { tenantId: A, event: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: 'w', stableKey: 's', actorType: 'JOB', dataJson: {}, ...over } }));
        const at = new Date();
        expect([
            await rule({ triggerEvent: 'WORK_ITEM_DUE' }),
            await rule({ scheduleConfigJson: onDate(0) }),
            await rule({ triggerEvent: 'WORK_ITEM_DUE', scheduleConfigJson: [] }),
            await rule({ triggerEvent: 'WORK_ITEM_DUE', scheduleConfigJson: onDate(0), status: 'ENABLED', nextFireAt: at }),
            await rule({ triggerEvent: 'RULE_SCHEDULE_FIRED', scheduleConfigJson: daily(), status: 'DISABLED', nextFireAt: at }),
            await event({ event: 'WORK_ITEM_DUE' }),
            await event({ targetRuleId: 'r' }),
        ]).toEqual([
            'PmAutomationRule_schedule_iff_trigger',
            'PmAutomationRule_schedule_iff_trigger',
            'PmAutomationRule_schedule_object',
            'PmAutomationRule_next_fire_recurring_only',
            'PmAutomationRule_next_fire_recurring_only',
            'AutomationEvent_scheduled_names_rule',
            'AutomationEvent_scheduled_names_rule',
        ]);
    });

    describe('the save', () => {
        it('asks a date or recurring trigger for its own kind of schedule, and no other trigger for one', async () => {
            expect(await refusal(dueRule({ scheduleConfig: null }))).toBe('400 SCHEDULE_REQUIRED');
            expect(await refusal(dueRule({ scheduleConfig: daily() }))).toBe('400 SCHEDULE_INVALID');
            expect(await refusal(everyDay({ scheduleConfig: onDate(1) }))).toBe('400 SCHEDULE_INVALID');
            expect(await refusal(dueRule({ triggerEvent: 'WORK_ITEM_CREATED' }))).toBe('400 SCHEDULE_NOT_ALLOWED');
            expect(await refusal(dueRule({ triggerEvent: 'CYCLE_STARTED', projectId, ...tellMe() }))).toBe('400 TRIGGER_WORKSPACE_ONLY');
            expect(await refusal(everyDay({ ...urgent }))).toBe('400 ACTION_NEEDS_ITEM');
        });

        it("keeps a recurring rule's next time while nothing it depends on changes, and clears it when the rule stops", async () => {
            const noon = new Date('2027-01-15T12:00:00Z');
            const made = await everyDay({}, noon);
            expect(made).toMatchObject({ scheduleConfig: daily(), nextFireAt: expect.stringContaining('2027-01-16') });
            const later = new Date(noon.getTime() + 5 * DAY);
            const renamed = await updateAutomationRule(me(), made.id, { name: 'Each day' }, made.version, later);
            expect(renamed.nextFireAt).toBe(made.nextFireAt);
            const moved = await updateAutomationRule(me(), made.id, { scheduleConfig: daily('10:15') }, renamed.version, later);
            expect(moved.nextFireAt).toContain('2027-01-21');
            const off = await updateAutomationRule(me(), made.id, { status: 'DISABLED' }, moved.version, later);
            expect(off).toMatchObject({ nextFireAt: null, scheduleConfig: daily('10:15') });
            const on = await updateAutomationRule(me(), made.id, { status: 'ENABLED' }, off.version, later);
            expect(on.nextFireAt).toBe(moved.nextFireAt);
            // Another trigger leaves the schedule behind.
            const changed = await updateAutomationRule(me(), made.id, { triggerEvent: 'WORK_ITEM_CREATED' }, on.version, later);
            expect(changed).toMatchObject({ scheduleConfig: null, nextFireAt: null });
            const back = await updateAutomationRule(me(), made.id, { triggerEvent: 'RULE_SCHEDULE_FIRED', scheduleConfig: daily() }, changed.version, later);
            await archiveAutomationRule(me(), made.id, back.version);
            expect(await ruleNow(made.id)).toMatchObject({ status: 'ARCHIVED', nextFireAt: null });
        });

        it('refuses one recurring rule On more than the most, however it comes to be On', async () => {
            const stored = { tenantId: A, name: 'r', triggerEvent: 'RULE_SCHEDULE_FIRED', scheduleConfigJson: daily(), actionType: 'NOTIFY' as const, actionConfigJson: encryptField('{}'), createdByUserId: userId, updatedByUserId: userId };
            await prisma.pmAutomationRule.createMany({ data: Array.from({ length: RECURRING_RULES_MAX - 1 }, () => ({ ...stored, status: 'ENABLED' as const })) });
            const last = await everyDay();
            expect(await refusal(everyDay())).toBe('409 RECURRING_LIMIT');
            const draft = await everyDay({ status: 'DRAFT' });
            expect(await refusal(updateAutomationRule(me(), draft.id, { status: 'ENABLED' }, draft.version))).toBe('409 RECURRING_LIMIT');
            // One that is On already may still be changed.
            expect(await refusal(updateAutomationRule(me(), last.id, { name: 'Still' }, last.version))).toBe('written');
        });
    });

    describe('a rule on a date', () => {
        it('runs once for an item and its date, makes up yesterday, and leaves out what is closed, archived or another project’s', async () => {
            const rule = await dueRule({ projectId });
            const [due, missed, closed] = [await item({ dueDate: dayFrom(0) }), await item({ dueDate: dayFrom(-1) }), await item({ dueDate: dayFrom(0) })];
            await setWorkItemState(me(), closed.id, { stateId: doneId }, closed.version);
            await item({ dueDate: dayFrom(1) });
            await item({ dueDate: dayFrom(-2) });
            await item({ dueDate: dayFrom(0), projectId: otherProjectId });
            mockQueue.length = 0;

            expect(await runPmAutomationDateSweep({ tenantId: A })).toEqual({ rules: 1, fired: 2, failed: 0 });
            expect((await waiting()).map((e) => [e.event, e.targetRuleId, e.dueAt, e.actorType])).toEqual(Array.from({ length: 2 }, () => ['WORK_ITEM_DUE', rule.id, null, 'JOB']));
            await drain();
            const done = await runs(rule.id);
            expect(done.map((r) => [r.entityId, r.status, r.triggeredBy]).sort()).toEqual([[due.id, 'SUCCEEDED', 'SCHEDULE'], [missed.id, 'SUCCEEDED', 'SCHEDULE']].sort());
            expect(done.find((r) => r.entityId === due.id)!.payloadJson).toMatchObject({ data: { date: dayFrom(0), offsetDays: 0, fireDay: dayFrom(0), projectId } });
            // The same night again, and the next one's catch-up, find nothing new.
            expect(await fireDateRules(sys)).toMatchObject({ fired: 0 });
            // A date that moves fires again on its new day.
            await prisma.workItem.update({ where: { id: missed.id }, data: { dueDate: epochDayToDate(toEpochDay(dayFrom(0))) } });
            expect(await fireDateRules(sys)).toMatchObject({ fired: 1 });
            await prisma.automationEvent.deleteMany({ where: { tenantId: A } });

            await setProjectArchived(me(), projectId, true);
            await prisma.pmAutomationExecution.deleteMany({ where: { tenantId: A } });
            expect(await fireDateRules(sys)).toMatchObject({ rules: 1, fired: 0 });
            await setProjectArchived(me(), projectId, false);
        });

        it('counts its days from the date: a milestone three days before, a cycle the day after it starts', async () => {
            const milestone = await dueRule({ triggerEvent: 'MILESTONE_DUE', scheduleConfig: onDate(-3), ...tellMe() });
            const cycle = await dueRule({ triggerEvent: 'CYCLE_STARTED', scheduleConfig: onDate(1), ...tellMe() });
            const dated = (days: number) => epochDayToDate(today + days);
            const beta = await prisma.milestone.create({ data: { tenantId: A, projectId, name: 'Beta', dueDate: dated(3), sortKey: 'a' } });
            await prisma.milestone.create({ data: { tenantId: A, projectId, name: 'Launch', dueDate: dated(4), sortKey: 'b' } });
            const sprint = await prisma.cycle.create({ data: { tenantId: A, teamId, number: 1, name: 'One', startsOn: dated(-1), endsOn: dated(12) } });
            expect(await fireDateRules(sys)).toEqual({ rules: 2, fired: 2, failed: 0 });
            await drain();
            expect((await runs(milestone.id)).map((r) => [r.entityType, r.entityId, r.status])).toEqual([['Milestone', beta.id, 'SUCCEEDED']]);
            expect((await runs(cycle.id)).map((r) => [r.entityType, r.entityId, r.status])).toEqual([['Cycle', sprint.id, 'SUCCEEDED']]);
        });

        it("takes no more than its share of an hour's limit, and what its filter refuses takes none", async () => {
            // Four fifths of five is four.
            await prisma.tenantAutomationSettings.create({ data: { tenantId: A, workspaceHourlyLimit: 100, ruleHourlyLimit: 5 } });
            const rule = await dueRule({ triggerFilter: { logic: 'AND', conditions: [{ field: 'projectId', operator: 'eq', value: projectId }] } });
            for (let n = 0; n < 5; n++) await item({ dueDate: dayFrom(0) });
            await item({ dueDate: dayFrom(0), projectId: otherProjectId });
            mockQueue.length = 0;
            const now = new Date();
            expect(await fireDateRules(sys, now)).toMatchObject({ fired: 5 });
            const times = (await waiting()).map((e) => e.dueAt?.getTime() ?? null);
            expect(times.filter((t) => t !== null)).toEqual([now.getTime() + HOUR]);
            const delays = mockQueue.map((j) => j.delay ?? 0).sort((a, b) => a - b);
            expect(delays.slice(0, 4)).toEqual([0, 0, 0, 0]);
            expect(Math.abs(delays[4]! - HOUR)).toBeLessThan(MINUTE);
            // The quarter-hour sweep leaves the one that waits for its hour alone.
            await prisma.automationEvent.deleteMany({ where: { tenantId: A, dueAt: null } });
            expect(await sweepWorkspaceAutomation(sys, new Date(now.getTime() + 30 * MINUTE))).toMatchObject({ queued: 0 });
            expect(await sweepWorkspaceAutomation(sys, new Date(now.getTime() + HOUR + 3 * MINUTE))).toMatchObject({ queued: 1 });
            expect(await runs(rule.id)).toEqual([]);
        });

        it('one rule that cannot be fired holds up no other', async () => {
            const broken = await dueRule({ priority: 5 });
            const fine = await dueRule();
            await item({ dueDate: dayFrom(0) });
            mockQueue.length = 0;
            await prisma.pmAutomationRule.update({ where: { id: broken.id }, data: { triggerFilterJson: { logic: 'AND', conditions: [null] } } });
            expect(await fireDateRules(sys)).toEqual({ rules: 2, fired: 1, failed: 1 });
            expect((await waiting()).map((e) => e.targetRuleId)).toEqual([fine.id]);
        });
    });

    describe('a recurring rule', () => {
        const nine = new Date('2027-01-15T09:00:00Z');
        const start = new Date(nine.getTime() - HOUR);
        /** A rule on every day at nine by the clock in UTC, whatever the deployment's zone. */
        const atNine = async (over: Partial<CreateAutomationRuleInput> = {}) => {
            const made = await everyDay(over, start);
            await prisma.pmAutomationRule.update({ where: { id: made.id }, data: { nextFireAt: nine } });
            return made;
        };

        beforeAll(async () => {
            await prisma.workingCalendar.deleteMany({ where: { tenantId: A } });
            await prisma.workingCalendar.create({ data: { tenantId: A, teamId: null, name: 'Workspace', timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5] } });
        });

        it('fires once for its time, however many sweeps come, and moves on to its next', async () => {
            const rule = await atNine();
            expect(await fireRecurringRules(sys, new Date(nine.getTime() - 5 * MINUTE))).toEqual({ recurringFired: 0, recurringSkipped: 0, recurringFailed: 0 });
            const both = await Promise.all([fireRecurringRules(sys, nine), fireRecurringRules(sys, nine)]);
            expect(both.map((r) => r.recurringFired).sort()).toEqual([0, 1]);
            expect((await ruleNow(rule.id)).nextFireAt).toEqual(new Date(nine.getTime() + DAY));
            expect((await ruleNow(rule.id)).version).toBe(rule.version);
            await drain();
            const [run, ...more] = await runs(rule.id);
            expect(more).toEqual([]);
            expect(run).toMatchObject({ status: 'SUCCEEDED', triggeredBy: 'RECURRING', entityType: 'PmAutomationRule', entityId: rule.id, idempotencyKey: `${rule.id}:${nine.toISOString()}`, payloadJson: { at: nine.toISOString(), data: { scheduledFor: nine.toISOString() } } });
            expect(await prisma.notification.count({ where: { tenantId: A, userId } })).toBe(1);
        });

        it('makes up the latest time it missed, not the others, and none older than a day', async () => {
            const rule = await atNine();
            expect(await fireRecurringRules(sys, new Date(nine.getTime() + 3 * DAY + HOUR))).toMatchObject({ recurringFired: 1 });
            expect((await waiting()).map((e) => e.stableKey)).toEqual([new Date(nine.getTime() + 3 * DAY).toISOString()]);
            expect((await ruleNow(rule.id)).nextFireAt).toEqual(new Date(nine.getTime() + 4 * DAY));
            await prisma.automationEvent.deleteMany({ where: { tenantId: A } });

            // A Friday's, first looked for on the Monday after.
            const weekly = await everyDay({ scheduleConfig: { kind: 'RECURRING', frequency: 'WEEKLY', time: '09:00', weekdays: [5] } }, start);
            await prisma.pmAutomationRule.updateMany({ where: { id: rule.id }, data: { status: 'DISABLED', nextFireAt: null } });
            expect(await fireRecurringRules(sys, new Date(nine.getTime() + 3 * DAY))).toEqual({ recurringFired: 0, recurringSkipped: 1, recurringFailed: 0 });
            expect((await ruleNow(weekly.id)).nextFireAt).toEqual(new Date(nine.getTime() + 7 * DAY));
        });

        it('on hold waits, and one turned off after its fire was recorded does not run', async () => {
            const held = await atNine();
            await prisma.pmAutomationRule.update({ where: { id: held.id }, data: { heldAt: nine, holdReason: 'REPEATED_FAILURES' } });
            expect(await fireRecurringRules(sys, nine)).toMatchObject({ recurringFired: 0, recurringSkipped: 0 });
            const rule = await atNine();
            await fireRecurringRules(sys, nine);
            await updateAutomationRule(me(), rule.id, { status: 'DISABLED' }, rule.version);
            await drain();
            expect(await waiting()).toEqual([]);
            expect(await runs(rule.id)).toEqual([]);
        });

        it('keeps its time when its fire cannot be written, and the next sweep fires it', async () => {
            const rule = await atNine();
            const { AutomationEventRepository } = await import('@/app-layer/repositories/pm/AutomationEventRepository');
            const spy = jest.spyOn(AutomationEventRepository, 'insertHeard').mockRejectedValueOnce(new Error('no outbox'));
            expect(await fireRecurringRules(sys, nine)).toEqual({ recurringFired: 0, recurringSkipped: 0, recurringFailed: 1 });
            spy.mockRestore();
            expect((await ruleNow(rule.id)).nextFireAt).toEqual(nine);
            expect(await fireRecurringRules(sys, nine)).toMatchObject({ recurringFired: 1 });
        });
    });

    it('what a rule’s own date made runs that rule alone, and no webhook hears it', async () => {
        const [mine, other] = [await dueRule(), await dueRule({ scheduleConfig: onDate(-7) })];
        await prisma.webhook.create({ data: { tenantId: A, name: 'All', urlEncrypted: encryptField('https://hooks.example.com/x'), urlHost: 'hooks.example.com', signingSecretEncrypted: encryptField('whsec_x'), eventNames: ['WORK_ITEM_DUE'], createdByUserId: userId, updatedByUserId: userId } });
        await item({ dueDate: dayFrom(0) });
        await prisma.automationEvent.deleteMany({ where: { tenantId: A } });
        mockQueue.length = 0;
        await fireDateRules(sys);
        await drain();
        expect([(await runs(mine.id)).length, (await runs(other.id)).length]).toEqual([1, 0]);
        expect(await prisma.webhookDelivery.count({ where: { tenantId: A } })).toBe(0);
    });
});
