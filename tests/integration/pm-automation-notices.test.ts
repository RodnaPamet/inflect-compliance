/**
 * What automation rules tell people (Islestone module A35c), against a real
 * database:
 *
 *   - "Notify": the people and lists a rule names and the item's own people,
 *     each once, only while they may read what the event is about, by their own
 *     choice of bell and email; the bell says what it is about, so the Inbox
 *     asks for it again;
 *   - a rule put on hold, an hour's limit reached and a rule whose maker left
 *     reach those who manage rules, once each, in the bell alone;
 *   - the CHECKs on the members' choices for the four types.
 *
 * No rule can be made through the app yet, so each is a row here. The queue is an
 * array the tests drain through the module's own job bodies.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { bellSubject } from '@/app-layer/domain/pm/bell-key';
import { AUTOMATION_HOLD_AFTER_FAILURES } from '@/app-layer/usecases/pm/automation-engine';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { createPage } from '@/app-layer/usecases/pm/page';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { runPmAutomationEventDispatch } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { AutomationActionConfig, NotifyRole } from '@/lib/pm/automation/action-config';
import { encryptField, hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const mockQueue: Array<{ name: string; data: Record<string, string> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async (name: string, data: Record<string, string>) => {
        mockQueue.push({ name, data });
        return { id: String(mockQueue.length) };
    },
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = `pm-an-${SUITE}`;
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const PM_ROLES = { owner: 'OWNER', admin: 'ADMIN', mate: 'MEMBER', reader: 'VIEWER', guest: 'GUEST', leaver: 'OWNER' } as const;
type Person = keyof typeof PM_ROLES;

function as(key: Person) {
    const moduleRoles = { PM: PM_ROLES[key] };
    return makeRequestContext('OWNER', {
        tenantId: T,
        tenantSlug: T,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
    });
}

describeFn("what automation rules tell people", () => {
    let typeId = '';
    let projectId = '';

    const rule = (triggerEvent: string, action: AutomationActionConfig, over: Partial<Prisma.PmAutomationRuleUncheckedCreateInput> = {}) =>
        prisma.pmAutomationRule.create({
            data: {
                tenantId: T,
                name: 'Tell people',
                status: 'ENABLED',
                triggerEvent,
                actionType: action.actionType,
                actionConfigJson: encryptField(JSON.stringify(action.config)),
                createdByUserId: users.owner!,
                updatedByUserId: users.owner!,
                ...over,
            },
        });
    const tell = (words: string, to: { userIds?: string[]; recipientListIds?: string[]; roles?: NotifyRole[] }): AutomationActionConfig => ({ actionType: 'NOTIFY', config: { words, userIds: [], recipientListIds: [], roles: [], chatChannelIds: [], ...to } });
    const item = (over: Record<string, unknown> = {}) => createWorkItem(as('owner'), { projectId, typeId, title: 'Fix the gate', ...over });
    const nameOf = (id: string) => (Object.keys(users) as Person[]).find((k) => users[k] === id) ?? id;
    const bells = () => prisma.notification.findMany({ where: { tenantId: T, type: { in: ['PM_AUTOMATION_NOTICE', 'PM_AUTOMATION_RULE_HELD', 'PM_AUTOMATION_LIMIT_REACHED', 'PM_AUTOMATION_AUTHOR_LEFT'] } }, orderBy: { createdAt: 'asc' } });
    const rung = async () => (await bells()).map((b) => nameOf(b.userId)).sort();
    const executions = () => prisma.pmAutomationExecution.findMany({ where: { tenantId: T }, orderBy: { createdAt: 'asc' } });

    async function drain(): Promise<void> {
        for (let job = mockQueue.shift(); job; job = mockQueue.shift()) if (job.name === 'pm-automation-event-dispatch') await runPmAutomationEventDispatch(job.data as never);
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = T;
        const org = `pm-an-org-${SUITE}`;
        orgId = (await prisma.organization.create({ data: { name: org, slug: org } })).id;
        await prisma.tenant.create({ data: { id: T, name: T, slug: T, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of Object.entries(PM_ROLES)) {
            const email = `pm-an-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, name: key, emailHash: hashForLookup(email) } })).id;
            memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId: T, userId: users[key]!, role: key === 'owner' ? 'OWNER' : key === 'guest' ? 'PROJECT_GUEST' : 'EDITOR' } })).id;
            await prisma.tenantModuleRole.create({ data: { tenantId: T, userId: users[key]!, module: 'PM', role } });
        }
        const teamId = (await createTeam(as('owner'), { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(as('owner')))[0]!.id;
        projectId = (await createProject(as('owner'), { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
    });

    beforeEach(async () => {
        mockQueue.length = 0;
        await prisma.pmAutomationRule.deleteMany({ where: { tenantId: T } });
        await prisma.automationEvent.deleteMany({ where: { tenantId: T } });
        await prisma.tenantAutomationUsage.deleteMany({ where: { tenantId: T } });
        await prisma.tenantAutomationSettings.deleteMany({ where: { tenantId: T } });
        await prisma.notification.deleteMany({ where: { tenantId: T } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: T } });
        await prisma.pmNotificationPreference.deleteMany({ where: { tenantId: T } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const tenants = { tenantId: T };
        await deleteAuditRowsForTenants(prisma, [T]);
        await prisma.tenant.updateMany({ where: { id: T }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: tenants, data: { assigneeId: null, waitingOnUserId: null } });
        await prisma.notification.deleteMany({ where: tenants });
        await prisma.notificationOutbox.deleteMany({ where: tenants });
        await prisma.tenantMembership.deleteMany({ where: tenants });
        await prisma.tenant.deleteMany({ where: { id: T } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('"Notify"', () => {
        it("reaches the people, the lists and the item's own people once each, never one who may not read items, and says the rule's words", async () => {
            const list = await createRecipientList(as('owner'), null, { name: 'Legal', userIds: [users.reader!, users.mate!] });
            await rule('WORK_ITEM_CREATED', tell('{key} "{title}" is in {state}', { userIds: [users.admin!, users.guest!], recipientListIds: [list.id], roles: ['ASSIGNEE', 'WAITING_ON', 'WATCHERS', 'CREATOR'] }));
            const made = await item({ assigneeId: users.mate! });
            await drain();

            expect(await rung()).toEqual(['admin', 'mate', 'owner', 'reader']);
            const [bell] = await bells();
            const { number } = await prisma.workItem.findUniqueOrThrow({ where: { id: made.id } });
            expect(bell).toMatchObject({ title: 'Automation notice', sourceModule: 'PM', linkUrl: `/t/${T}/pm/work-items/WEB-${number}` });
            expect(bell!.message).toMatch(new RegExp(`^WEB-${number} "Fix the gate" is in .+ \\(rule "Tell people"\\)$`));
            expect(bellSubject(bell!)).toEqual({ about: 'workItem', id: made.id });
            const [run] = await executions();
            expect(run).toMatchObject({ status: 'SUCCEEDED', outcomeJson: { notified: 4, mailed: 0 } });
        });

        it("follows each person's choice: at once by email, the bell off, or the digest", async () => {
            await updateMyPmNotificationPreferences(as('mate'), [{ type: 'PM_AUTOMATION_NOTICE', inApp: true, email: 'IMMEDIATE' }]);
            await updateMyPmNotificationPreferences(as('admin'), [{ type: 'PM_AUTOMATION_NOTICE', inApp: false, email: 'OFF' }]);
            await rule('WORK_ITEM_CREATED', tell('Look at {key}', { userIds: [users.mate!, users.admin!, users.reader!] }));
            await item();
            await drain();
            expect(await rung()).toEqual(['mate', 'reader']);
            const mails = await prisma.notificationOutbox.findMany({ where: { tenantId: T, type: 'PM_AUTOMATION_NOTICE' } });
            expect(mails).toHaveLength(1);
            expect((await executions())[0]!.outcomeJson).toEqual({ notified: 2, mailed: 1 });
        });

        it('about a page opens the page; about an item that is gone it is the words alone, which stay in the Inbox', async () => {
            await rule('PAGE_CREATED', tell('A new page', { userIds: [users.mate!] }));
            await rule('WORK_ITEM_DELETED', tell('An item went {key}', { userIds: [users.mate!], roles: ['ASSIGNEE'] }));
            const page = await createPage(as('owner'), { title: 'Plan', projectId: null });
            const gone = await item({ assigneeId: users.reader! });
            await deleteWorkItem(as('owner'), gone.id);
            await drain();
            const told = await bells();
            expect(told.map((b) => [nameOf(b.userId), b.message, bellSubject(b)?.about, b.linkUrl])).toEqual([
                ['mate', 'A new page (rule "Tell people")', 'page', `/t/${T}/pm/pages/${page.id}`],
                ['mate', 'An item went (rule "Tell people")', 'ruleWords', null],
            ]);
            const shown = await listPmInbox(as('mate'), { view: 'all', limit: 20 });
            expect(shown.items.filter((i) => i.type === 'PM_AUTOMATION_NOTICE')).toHaveLength(2);
        });

        it('with nothing to say, or nobody to tell, does nothing', async () => {
            await rule('WORK_ITEM_DELETED', tell('{key}', { userIds: [users.mate!] }), { priority: 1 });
            await rule('WORK_ITEM_DELETED', tell('Gone', { userIds: [users.guest!] }));
            const gone = await item();
            await deleteWorkItem(as('owner'), gone.id);
            await drain();
            expect((await executions()).map((e) => [e.status, e.failureReason, e.outcomeJson])).toEqual([
                ['SKIPPED', 'NOTHING_TO_SAY', null],
                ['SUCCEEDED', null, { notified: 0, mailed: 0 }],
            ]);
            expect(await rung()).toEqual([]);
        });
    });

    describe('those who manage rules hear', () => {
        const refusedByUsecase: AutomationActionConfig = { actionType: 'SET_FIELD', config: { field: 'startDate', value: { date: '2027-05-02' } } };

        it('that a rule is on hold, once, and why, with a link to the rule', async () => {
            const failing = await rule('WORK_ITEM_CREATED', refusedByUsecase, { name: 'Start it', consecutiveFailures: AUTOMATION_HOLD_AFTER_FAILURES - 1 });
            await rule('WORK_ITEM_CREATED', { actionType: 'SET_FIELD', config: { field: 'state', stateId: 'gone' } }, { name: 'Move it' });
            await item({ dueDate: '2027-05-01' });
            await item({ dueDate: '2027-05-01' });
            await drain();
            const told = await bells();
            expect(told.map((b) => b.type)).toEqual(Array.from({ length: 6 }, () => 'PM_AUTOMATION_RULE_HELD'));
            expect([...new Set(told.map((b) => nameOf(b.userId)))].sort()).toEqual(['admin', 'leaver', 'owner']);
            expect([...new Set(told.map((b) => b.message))].sort()).toEqual(['The rule "Move it" is on hold: something it names is gone.', 'The rule "Start it" is on hold: it failed ten times in a row.']);
            expect(told.filter((b) => b.linkUrl === `/t/${T}/pm/automations?rule=${failing.id}`)).toHaveLength(3);
            expect((await listPmInbox(as('admin'), { view: 'all', limit: 20 })).items).toHaveLength(2);
        });

        it("that an hour's limit was reached, once an hour for each limit", async () => {
            const one = await rule('WORK_ITEM_CREATED', tell('One', { userIds: [users.reader!] }), { name: 'One', priority: 1 });
            await rule('WORK_ITEM_CREATED', tell('Two', { userIds: [users.reader!] }), { name: 'Two' });
            await prisma.tenantAutomationSettings.create({ data: { tenantId: T, workspaceHourlyLimit: 3, ruleHourlyLimit: 2 } });
            for (let i = 0; i < 4; i++) await item();
            await drain();
            const told = (await bells()).filter((b) => b.type === 'PM_AUTOMATION_LIMIT_REACHED');
            expect(told.map((b) => b.message).sort()).toEqual([
                ...Array.from({ length: 3 }, () => 'Automation rules reached the workspace limit for this hour. Until the next hour they do nothing.'),
                ...Array.from({ length: 3 }, () => 'The rule "One" reached its limit for this hour. Until the next hour it does nothing.'),
            ]);
            expect((await prisma.tenantAutomationUsage.findMany({ where: { tenantId: T, limitBellAt: { not: null } } })).map((u) => u.scope).sort()).toEqual([`rule:${one.id}`, 'workspace']);
        });

        it('that whoever made some rules left the workspace, after they did; the rules go on', async () => {
            for (const name of ['A', 'B', 'C', 'D', 'E']) await rule('WORK_ITEM_CREATED', refusedByUsecase, { name, createdByUserId: users.leaver! });
            await rule('WORK_ITEM_CREATED', refusedByUsecase, { name: 'Archived', createdByUserId: users.leaver!, status: 'ARCHIVED', deletedAt: new Date() });
            await removeTenantMember(as('owner'), { membershipId: memberships.leaver! });
            const told = await bells();
            expect(told.map((b) => [nameOf(b.userId), b.type]).sort()).toEqual([['admin', 'PM_AUTOMATION_AUTHOR_LEFT'], ['owner', 'PM_AUTOMATION_AUTHOR_LEFT']]);
            expect(told[0]).toMatchObject({ message: 'The person who made the rules "A", "B", "C" and 2 more left this workspace. The rules keep running.', linkUrl: `/t/${T}/pm/automations` });
            expect(await prisma.pmAutomationRule.count({ where: { tenantId: T, status: 'ENABLED', heldAt: null } })).toBe(5);
            // One who made none leaves quietly.
            await removeTenantMember(as('owner'), { membershipId: memberships.guest! });
            expect(await bells()).toHaveLength(2);
        });
    });

    it("the database keeps the bells about rules in the bell alone, and lets a rule's notice be mailed at once", async () => {
        const choose = (type: 'PM_AUTOMATION_NOTICE' | 'PM_AUTOMATION_RULE_HELD' | 'PM_AUTOMATION_LIMIT_REACHED' | 'PM_AUTOMATION_AUTHOR_LEFT', emailDelivery: 'IMMEDIATE' | 'DAILY') =>
            prisma.pmNotificationPreference.create({ data: { tenantId: T, userId: users.mate!, type, inApp: true, emailDelivery } }).then(() => 'written', (e: Error) => /PmNotificationPreference_\w+/.exec(e.message)?.[0]);
        expect(await choose('PM_AUTOMATION_NOTICE', 'IMMEDIATE')).toBe('written');
        expect(await choose('PM_AUTOMATION_RULE_HELD', 'DAILY')).toBe('PmNotificationPreference_in_app_only_types');
        expect(await choose('PM_AUTOMATION_LIMIT_REACHED', 'DAILY')).toBe('PmNotificationPreference_in_app_only_types');
        expect(await choose('PM_AUTOMATION_AUTHOR_LEFT', 'DAILY')).toBe('PmNotificationPreference_in_app_only_types');
    });
});
