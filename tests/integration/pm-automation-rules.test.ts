/**
 * Automation rules as people make, change, try and read them (Islestone module
 * A35d), against a real database:
 *
 *   - who may: Members read, Owners and Admins write, a key never does, and a
 *     rule asks its maker for every key it will act with;
 *   - what a rule must be: its trigger, filter, conditions, action, project and
 *     chain, checked again on every change;
 *   - versions, turning on (off hold), archiving, the audit trail;
 *   - the hourly limits;
 *   - "Run again", "Run now", "Test" and a cancel, through the engine;
 *   - the ledger's pages and the figures;
 *   - an item's Activity naming the rule that wrote in it, and what the pages
 *     read on the server: what each role is offered, and a 404 without the read
 *     key (A35e).
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { getAutomationAnalytics } from '@/app-layer/usecases/pm/automation-analytics';
import { cancelAutomationExecution, dryRunAutomationRule, getAutomationExecution, listAutomationExecutions, runAutomationRuleByHand } from '@/app-layer/usecases/pm/automation-execution';
import { archiveAutomationRule, createAutomationRule, getAutomationRule, getAutomationSettings, listAutomationRules, setAutomationSettings, updateAutomationRule } from '@/app-layer/usecases/pm/automation-rule';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, getWorkItemActivity } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import type { CreateAutomationRuleInput } from '@/app-layer/schemas/pm/automation.schemas';
import type { AppError } from '@/lib/errors/types';
import { runPmAutomationEventDispatch, runPmAutomationExecutionRun } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { automationPageContext, automationSubpageContext } from '@/lib/pm/server/automation-pages.server';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

// The page readers resolve their context from the session; here a test names it.
let mockCtx: unknown;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
jest.mock('next/navigation', () => ({
    ...jest.requireActual('next/navigation'),
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
    },
}));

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
const A = `pm-ar-a-${SUITE}`;
const B = `pm-ar-b-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const DAY = 86_400_000;

type PmRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
function as(role: PmRole = 'OWNER', tenantId = A, over: Record<string, unknown> = {}) {
    const moduleRoles = { PM: role };
    return makeRequestContext('OWNER', {
        tenantId,
        tenantSlug: tenantId,
        userId: users.owner,
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
        ...over,
    });
}
/** `status reason` of a refusal, or `written`. */
const refusal = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: AppError) => `${e.status} ${(e.details as { reason?: string } | undefined)?.reason ?? e.code}`,
    );

describeFn('automation rules', () => {
    let typeId = '';
    let projectId = '';
    let otherProjectId = '';

    const urgent = { actionType: 'SET_FIELD' as const, actionConfig: { field: 'priority', priority: 'URGENT' } };
    const input = (over: Partial<CreateAutomationRuleInput> = {}): CreateAutomationRuleInput => ({ name: 'Make it urgent', triggerEvent: 'WORK_ITEM_CREATED', ...urgent, ...over });
    const make = (over: Partial<CreateAutomationRuleInput> = {}) => createAutomationRule(as(), input(over));
    const item = (over: Record<string, unknown> = {}) => createWorkItem(as(), { projectId, typeId, title: 'Fix the gate', ...over });
    const priorityOf = async (id: string) => (await prisma.workItem.findUniqueOrThrow({ where: { id } })).priority;
    const audited = async (entityId: string) => (await prisma.auditLog.findMany({ where: { tenantId: A, entityId, action: { startsWith: 'AUTOMATION_' } }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);

    async function drain(): Promise<void> {
        for (let job = mockQueue.shift(); job; job = mockQueue.shift()) {
            if (job.name === 'pm-automation-event-dispatch') await runPmAutomationEventDispatch(job.data as never);
            if (job.name === 'pm-automation-execution-run') await runPmAutomationExecutionRun(job.data as never);
        }
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        const org = `pm-ar-org-${SUITE}`;
        orgId = (await prisma.organization.create({ data: { name: org, slug: org } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const email = `pm-ar-owner-${SUITE}@example.com`;
        users.owner = (await prisma.user.create({ data: { email, name: 'Owner', emailHash: hashForLookup(email) } })).id;
        for (const t of [A, B]) {
            await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
            await prisma.tenantMembership.create({ data: { tenantId: t, userId: users.owner, role: 'OWNER' } });
        }
        const teamId = (await createTeam(as(), { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(as()))[0]!.id;
        projectId = (await createProject(as(), { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
        otherProjectId = (await createProject(as(), { teamId, name: 'Other', keyPrefix: 'OTH' })).id;
    });

    beforeEach(async () => {
        mockQueue.length = 0;
        await prisma.pmAutomationRule.deleteMany({ where: { tenantId: A } });
        await prisma.automationEvent.deleteMany({ where: { tenantId: A } });
        await prisma.tenantAutomationUsage.deleteMany({ where: { tenantId: A } });
        await prisma.tenantAutomationSettings.deleteMany({ where: { tenantId: A } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('who may', () => {
        it('Members read them; Owners and Admins write them; a key, a Viewer and another workspace do not', async () => {
            const rule = await createAutomationRule(as('ADMIN'), input());
            expect((await listAutomationRules(as('MEMBER'))).rules.map((r) => r.id)).toEqual([rule.id]);
            expect(await getAutomationRule(as('MEMBER'), rule.id)).toEqual(rule);
            expect(await refusal(createAutomationRule(as('MEMBER'), input()))).toBe('403 PM_AUTOMATIONS_MANAGE_REQUIRED');
            expect(await refusal(updateAutomationRule(as('MEMBER'), rule.id, { status: 'ENABLED' }, 1))).toBe('403 PM_AUTOMATIONS_MANAGE_REQUIRED');
            expect(await refusal(listAutomationRules(as('VIEWER')))).toBe('403 PM_AUTOMATIONS_VIEW_REQUIRED');
            expect(await refusal(createAutomationRule(as('OWNER', A, { apiKeyId: 'key-1', apiKeyModuleLimits: { PM: { projectIds: null } } }), input()))).toBe('403 NOT_A_PERSON');
            expect((await listAutomationRules(as('OWNER', B))).rules).toEqual([]);
            expect(await refusal(getAutomationRule(as('OWNER', B), rule.id))).toBe('404 NOT_FOUND');
            expect(await refusal(updateAutomationRule(as('OWNER', B), rule.id, { status: 'ENABLED' }, 1))).toBe('404 NOT_FOUND');
        });

        it("a rule asks its maker for each key it acts or reads with, on a change too, and the refusal is audited", async () => {
            const without = (domain: string, action: string) => {
                const ctx = as();
                const keys = ctx.appPermissions as unknown as Record<string, Record<string, boolean>>;
                return { ...ctx, appPermissions: { ...keys, [domain]: { ...keys[domain], [action]: false } } as never };
            };
            const cannotAssign = without('pm_work_items', 'assign');
            const assign = { actionType: 'ASSIGN' as const, actionConfig: { assignee: { kind: 'creator' } } };
            expect(await refusal(createAutomationRule(cannotAssign, input(assign)))).toBe('403 ACTION_KEY_MISSING');
            expect(await refusal(createAutomationRule(without('pm_goals', 'view'), input({ conditions: { goalId: ['g'] } })))).toBe('403 ACTION_KEY_MISSING');
            const made = await make(assign);
            // Turning on another person's rule is a save like any other.
            expect(await refusal(updateAutomationRule(cannotAssign, made.id, { status: 'ENABLED' }, 1))).toBe('403 ACTION_KEY_MISSING');
            const denied = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'AUTHZ_DENIED', entity: 'PmAutomationRule', entityId: made.id } });
            expect(denied?.detailsJson).toMatchObject({ reason: 'ACTION_KEY_MISSING' });
            // Stopping it lends nobody a key.
            expect((await updateAutomationRule(cannotAssign, (await make({ ...assign, status: 'ENABLED' })).id, { status: 'DISABLED' }, 1)).status).toBe('DISABLED');
            expect((await getAutomationRule(as(), made.id)).status).toBe('DRAFT');
        });
    });

    describe('what a rule is', () => {
        it('its settings are answered whole, encrypted at rest, sanitised, and never audited', async () => {
            const rule = await make({ name: '<b>Say it</b>', description: 'Why', actionType: 'ADD_COMMENT', actionConfig: { body: 'Look at <i>{key}</i>' }, conditions: { priority: ['HIGH'], labelId: [] }, triggerFilter: { logic: 'AND', conditions: [{ field: 'priority', operator: 'eq', value: 'HIGH' }] } });
            expect(rule).toMatchObject({ name: 'Say it', status: 'DRAFT', held: null, version: 1, actionConfig: { body: 'Look at {key}' }, conditions: { priority: ['HIGH'] }, projectId: null });
            const [raw] = await prisma.$queryRaw<Array<{ stored: string }>>`SELECT "actionConfigJson" AS "stored" FROM pm."PmAutomationRule" WHERE "id" = ${rule.id}`;
            expect(raw!.stored).not.toContain('Look at');
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: rule.id } });
            expect(entries.map((e) => e.action).sort()).toEqual(['AUTOMATION_RULE_CREATED', 'CREATE']);
            expect(JSON.stringify(entries)).not.toContain('Look at');
        });

        it.each<[string, Partial<CreateAutomationRuleInput>, string]>([
            ['an unknown trigger', { triggerEvent: 'NOPE' }, '400 TRIGGER_UNKNOWN'],
            ['a trigger of a later area', { triggerEvent: 'PULL_REQUEST_MERGED' }, '400 TRIGGER_RESERVED'],
            ['a filter on a field the event lacks', { triggerFilter: { logic: 'OR', conditions: [{ logic: 'AND', conditions: [{ field: 'title', operator: 'eq', value: 'x' }] }] } }, '400 FILTER_FIELD_UNKNOWN'],
            ['settings of another action', { actionType: 'ASSIGN' }, '400 ACTION_CONFIG_INVALID'],
            ['words that are nothing once cleaned', { actionType: 'ADD_COMMENT', actionConfig: { body: '<b></b>' } }, '400 ACTION_CONFIG_INVALID'],
            ['conditions without an item', { triggerEvent: 'PAGE_CREATED', actionType: 'NOTIFY', actionConfig: { words: 'x', userIds: ['u'] }, conditions: { priority: ['HIGH'] } }, '400 CONDITIONS_NEED_ITEM'],
            ['an action on an item without one', { triggerEvent: 'PAGE_CREATED' }, '400 ACTION_NEEDS_ITEM'],
            ["an item's people without one", { triggerEvent: 'PAGE_CREATED', actionType: 'NOTIFY', actionConfig: { words: 'x', roles: ['CREATOR'] } }, '400 ACTION_NEEDS_ITEM'],
            ['a project that is not there', { projectId: 'gone' }, '404 NOT_FOUND'],
            ['a rule to follow that is not there', { nextRuleId: 'gone' }, '404 NOT_FOUND'],
        ])('refuses %s', async (_what, over, expected) => {
            expect(await refusal(make(over))).toBe(expected);
            expect(await prisma.pmAutomationRule.count({ where: { tenantId: A } })).toBe(0);
        });

        it("a project's rule stays in its project, and an archived project takes none", async () => {
            const create = (project: string) => ({ actionType: 'CREATE_WORK_ITEM' as const, actionConfig: { projectId: project, typeId, title: 'Check {key}' } });
            expect(await refusal(make({ projectId, ...create(otherProjectId) }))).toBe('400 OUT_OF_SCOPE');
            expect(await refusal(make({ projectId, triggerEvent: 'CYCLE_COMPLETED', actionType: 'NOTIFY', actionConfig: { words: 'x', userIds: ['u'] } }))).toBe('400 TRIGGER_WORKSPACE_ONLY');
            const own = await make({ projectId, ...create(projectId) });
            const other = await make({ projectId: otherProjectId });
            expect(await refusal(make({ projectId, nextRuleId: other.id }))).toBe('400 OUT_OF_SCOPE');
            expect(await refusal(make({ elseRuleId: own.id }))).toBe('400 OUT_OF_SCOPE');
            await setProjectArchived(as(), otherProjectId, true);
            try {
                expect(await refusal(make({ projectId: otherProjectId }))).toBe('409 PROJECT_ARCHIVED');
                expect(await refusal(updateAutomationRule(as(), other.id, { status: 'ENABLED' }, 1))).toBe('409 PROJECT_ARCHIVED');
                expect(await refusal(archiveAutomationRule(as(), other.id, 1))).toBe('written');
            } finally {
                await setProjectArchived(as(), otherProjectId, false);
            }
        });

        it('no chain leads back to its rule, two people saving at once included', async () => {
            const [a, b, c] = [await make({ name: 'a' }), await make({ name: 'b' }), await make({ name: 'c' })];
            await updateAutomationRule(as(), a.id, { nextRuleId: b.id }, 1);
            await updateAutomationRule(as(), b.id, { elseRuleId: c.id }, 1);
            expect(await refusal(updateAutomationRule(as(), c.id, { nextRuleId: a.id }, 1))).toBe('409 RULE_WOULD_CYCLE');
            expect(await refusal(updateAutomationRule(as(), a.id, { elseRuleId: a.id }, 2))).toBe('409 RULE_WOULD_CYCLE');
            const [d, e] = [await make({ name: 'd' }), await make({ name: 'e' })];
            const both = await Promise.all([refusal(updateAutomationRule(as(), d.id, { nextRuleId: e.id }, 1)), refusal(updateAutomationRule(as(), e.id, { nextRuleId: d.id }, 1))]);
            expect(both.sort()).toEqual(['409 RULE_WOULD_CYCLE', 'written']);
        });
    });

    describe('changing one', () => {
        it('names the version read, keeps what it does not name, and answers the rule that is there on a conflict', async () => {
            const rule = await make({ description: 'Why', priority: 5 });
            expect(await refusal(updateAutomationRule(as(), rule.id, { name: 'x' }, undefined))).toBe('428 PRECONDITION_REQUIRED');
            const changed = await updateAutomationRule(as(), rule.id, { name: 'Now', timeoutMinutes: 5 }, 1);
            expect(changed).toMatchObject({ name: 'Now', timeoutMinutes: 5, description: 'Why', priority: 5, version: 2, actionConfig: rule.actionConfig, updatedByUserId: users.owner });
            const lost = await updateAutomationRule(as(), rule.id, { name: 'Late' }, 1).catch((e: AppError) => e);
            expect(lost).toMatchObject({ status: 409, details: { reason: 'VERSION_CONFLICT', version: 2, rule: { name: 'Now' } } });
            expect(await audited(rule.id)).toEqual(['AUTOMATION_RULE_CREATED', 'AUTOMATION_RULE_UPDATED']);
        });

        it('turned on it runs, turned off it does not, and turning a held one on takes it off hold', async () => {
            const rule = await make();
            const before = await item();
            await updateAutomationRule(as(), rule.id, { status: 'ENABLED' }, 1);
            const during = await item();
            await drain();
            await updateAutomationRule(as(), rule.id, { status: 'DISABLED' }, 2);
            const after = await item();
            await drain();
            expect([await priorityOf(before.id), await priorityOf(during.id), await priorityOf(after.id)]).toEqual(['NONE', 'URGENT', 'NONE']);

            await prisma.pmAutomationRule.update({ where: { id: rule.id }, data: { status: 'ENABLED', heldAt: new Date(), holdReason: 'REPEATED_FAILURES', consecutiveFailures: 10 } });
            expect((await listAutomationRules(as(), { held: 'true' })).rules.map((r) => r.held?.reason)).toEqual(['REPEATED_FAILURES']);
            // Another change leaves the hold.
            expect((await updateAutomationRule(as(), rule.id, { name: 'Still held' }, 3)).held).not.toBeNull();
            expect(await updateAutomationRule(as(), rule.id, { status: 'ENABLED' }, 4)).toMatchObject({ held: null, consecutiveFailures: 0, version: 5 });
            expect((await audited(rule.id)).filter((a) => a.includes('TURNED'))).toEqual(['AUTOMATION_RULE_TURNED_ON', 'AUTOMATION_RULE_TURNED_OFF', 'AUTOMATION_RULE_TURNED_ON']);
        });

        it('turning one on checks all of it again: something it needs may have gone since', async () => {
            const next = await make({ name: 'Next' });
            const rule = await make({ nextRuleId: next.id });
            await archiveAutomationRule(as(), next.id, 1);
            expect(await refusal(updateAutomationRule(as(), rule.id, { status: 'ENABLED' }, 1))).toBe('404 NOT_FOUND');
            expect((await updateAutomationRule(as(), rule.id, { status: 'ENABLED', nextRuleId: null }, 1)).status).toBe('ENABLED');
        });

        it('one that is on can be stopped whatever it has lost since', async () => {
            const next = await make({ name: 'Next' });
            const rule = await make({ nextRuleId: next.id, status: 'ENABLED' });
            await archiveAutomationRule(as(), next.id, 1);
            expect(await refusal(updateAutomationRule(as(), rule.id, { status: 'DISABLED', name: 'Stopped' }, 1))).toBe('404 NOT_FOUND');
            expect(await updateAutomationRule(as(), rule.id, { status: 'DISABLED' }, 1)).toMatchObject({ status: 'DISABLED', nextRuleId: next.id, actionType: rule.actionType, actionConfig: rule.actionConfig });
        });

        it('archived, it runs no more, changes no more, leaves the list and keeps its executions', async () => {
            const rule = await make({ status: 'ENABLED' });
            await item();
            await drain();
            await archiveAutomationRule(as(), rule.id, 1);
            const late = await item();
            await drain();
            expect(await priorityOf(late.id)).toBe('NONE');
            expect((await listAutomationRules(as())).rules).toEqual([]);
            expect((await listAutomationRules(as(), { status: 'ARCHIVED' })).rules.map((r) => r.id)).toEqual([rule.id]);
            expect(await refusal(updateAutomationRule(as(), rule.id, { status: 'ENABLED' }, 2))).toBe('409 RULE_ARCHIVED');
            expect((await listAutomationExecutions(as(), { ruleId: rule.id })).items).toHaveLength(1);
        });
    });

    it('the hourly limits: the defaults, lowered under a version, and never a rule above its workspace', async () => {
        expect(await getAutomationSettings(as('MEMBER'))).toEqual({ workspaceHourlyLimit: 5_000, ruleHourlyLimit: 500, maxWorkspaceHourlyLimit: 5_000, maxRuleHourlyLimit: 500, version: 0 });
        expect(await refusal(setAutomationSettings(as('MEMBER'), { workspaceHourlyLimit: 10, ruleHourlyLimit: 1 }, undefined))).toBe('403 PM_AUTOMATIONS_MANAGE_REQUIRED');
        expect(await refusal(setAutomationSettings(as(), { workspaceHourlyLimit: 10, ruleHourlyLimit: 11 }, undefined))).toBe('400 LIMITS_INVALID');
        expect(await setAutomationSettings(as(), { workspaceHourlyLimit: 10, ruleHourlyLimit: 1 }, undefined)).toMatchObject({ workspaceHourlyLimit: 10, ruleHourlyLimit: 1, version: 1 });
        expect(await refusal(setAutomationSettings(as(), { workspaceHourlyLimit: 9, ruleHourlyLimit: 1 }, undefined))).toBe('428 PRECONDITION_REQUIRED');
        expect(await refusal(setAutomationSettings(as(), { workspaceHourlyLimit: 9, ruleHourlyLimit: 1 }, 5))).toBe('409 VERSION_CONFLICT');
        expect((await setAutomationSettings(as(), { workspaceHourlyLimit: 20, ruleHourlyLimit: 1 }, 1)).version).toBe(2);

        await make({ status: 'ENABLED' });
        await item();
        await item();
        await drain();
        expect((await listAutomationExecutions(as())).items.map((e) => e.failureReason).sort()).toEqual(['LIMIT_REACHED', null]);
    });

    describe('a run by hand', () => {
        it('"Run now" on an item sets the filter aside, keeps the conditions, and names the person', async () => {
            const rule = await make({ status: 'ENABLED', projectId, triggerFilter: { logic: 'AND', conditions: [{ field: 'priority', operator: 'eq', value: 'LOW' }] }, conditions: { priority: ['NONE'] } });
            const one = await item();
            await drain();
            expect(await priorityOf(one.id)).toBe('NONE');
            const { executionId } = await runAutomationRuleByHand(as(), rule.id, { workItemId: one.id });
            expect(await getAutomationExecution(as('MEMBER'), executionId)).toMatchObject({ status: 'PENDING', triggeredBy: 'MANUAL', triggeredByUserId: users.owner, ruleName: rule.name, entityId: one.id });
            await drain();
            expect(await getAutomationExecution(as(), executionId)).toMatchObject({ status: 'SUCCEEDED', depth: 0, rootExecutionId: null });
            expect(await priorityOf(one.id)).toBe('URGENT');
            // It no longer meets the conditions, and the job run again does nothing.
            const again = await runAutomationRuleByHand(as(), rule.id, { workItemId: one.id });
            const job = { ...mockQueue[0]! };
            await drain();
            mockQueue.push(job);
            await drain();
            expect(await getAutomationExecution(as(), again.executionId)).toMatchObject({ status: 'SKIPPED', failureReason: 'CONDITIONS_NOT_MET' });
            expect(await audited(rule.id)).toEqual(['AUTOMATION_RULE_CREATED', 'AUTOMATION_RULE_RETRIGGERED', 'AUTOMATION_RULE_RETRIGGERED']);
        });

        it('"Run again" repeats an earlier event for this rule alone, while it still hears it', async () => {
            const rule = await make({ status: 'ENABLED' });
            const bystander = await make({ name: 'Bystander', status: 'ENABLED' });
            const one = await item();
            await drain();
            await prisma.workItem.update({ where: { id: one.id }, data: { priority: 'LOW' } });
            const [first] = (await listAutomationExecutions(as(), { ruleId: rule.id })).items;
            await runAutomationRuleByHand(as(), rule.id, { executionId: first!.id });
            await drain();
            expect(await priorityOf(one.id)).toBe('URGENT');
            expect((await listAutomationExecutions(as(), { ruleId: rule.id })).items.map((e) => e.triggeredBy)).toEqual(['MANUAL', 'EVENT']);
            expect((await listAutomationExecutions(as(), { ruleId: bystander.id })).items).toHaveLength(1);
            expect(await refusal(runAutomationRuleByHand(as(), bystander.id, { executionId: first!.id }))).toBe('404 NOT_FOUND');
            await updateAutomationRule(as(), rule.id, { triggerEvent: 'WORK_ITEM_ASSIGNED' }, 1);
            expect(await refusal(runAutomationRuleByHand(as(), rule.id, { executionId: first!.id }))).toBe('409 EVENT_NOT_HEARD');
        });

        it('is refused of a rule that is off, on an item of another project, without an item trigger, and to a Member', async () => {
            const off = await make();
            const one = await item();
            expect(await refusal(runAutomationRuleByHand(as(), off.id, { workItemId: one.id }))).toBe('409 RULE_NOT_ON');
            const elsewhere = await make({ status: 'ENABLED', projectId: otherProjectId });
            expect(await refusal(runAutomationRuleByHand(as(), elsewhere.id, { workItemId: one.id }))).toBe('400 OUT_OF_SCOPE');
            expect(await refusal(runAutomationRuleByHand(as(), elsewhere.id, { workItemId: 'gone' }))).toBe('404 NOT_FOUND');
            const comments = await make({ status: 'ENABLED', triggerEvent: 'COMMENT_ADDED' });
            expect(await refusal(runAutomationRuleByHand(as(), comments.id, { workItemId: one.id }))).toBe('400 RUN_NOW_NEEDS_ITEM_TRIGGER');
            expect(await refusal(runAutomationRuleByHand(as('MEMBER'), elsewhere.id, { workItemId: one.id }))).toBe('403 PM_AUTOMATIONS_MANAGE_REQUIRED');
        });

        it('turned off before its job comes, it does nothing and says so', async () => {
            const rule = await make({ status: 'ENABLED' });
            const one = await item();
            mockQueue.length = 0;
            const { executionId } = await runAutomationRuleByHand(as(), rule.id, { workItemId: one.id });
            await updateAutomationRule(as(), rule.id, { status: 'DISABLED' }, 1);
            await drain();
            expect(await getAutomationExecution(as(), executionId)).toMatchObject({ status: 'SKIPPED', failureReason: 'RULE_NOT_ON' });
            expect(await priorityOf(one.id)).toBe('NONE');
        });
    });

    it('hands the pages what each role is offered and the names a rule needs, and a viewer a 404', async () => {
        const page = (role: PmRole) => {
            mockCtx = as(role);
            return automationPageContext(A);
        };
        const owner = await page('OWNER');
        expect(owner.affordances).toMatchObject({ manage: true, heldKeys: expect.arrayContaining(['pm_work_items.edit', 'pm_work_items.assign', 'pm_goals.view']) });
        expect(owner.work?.config.projects.map((p) => p.keyPrefix)).toEqual(expect.arrayContaining(['WEB']));
        const member = await page('MEMBER');
        expect(member.affordances.manage).toBe(false);
        mockCtx = as('MEMBER');
        await expect(automationSubpageContext(A)).resolves.toEqual(member.affordances);
        await expect(page('VIEWER')).rejects.toThrow('NEXT_NOT_FOUND');
        await expect(automationSubpageContext(A)).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it("an item's Activity names the rule behind a change and a comment, linked for a reader of rules, by its name after it is archived", async () => {
        const urgentRule = await make({ status: 'ENABLED' });
        const says = await make({ name: 'Say hello', status: 'ENABLED', actionType: 'ADD_COMMENT', actionConfig: { body: 'Hello' } });
        const one = await item();
        await drain();
        await addComment(as(), one.id, { body: 'By hand' });
        await archiveAutomationRule(as(), says.id, 1);
        const entries = async (role?: PmRole) => (await getWorkItemActivity(as(role), one.id)).items;
        const shown = (await entries()).map((e) => [e.kind, e.automation ?? null]);
        expect(shown).toHaveLength(4);
        expect(shown).toEqual(
            expect.arrayContaining([
                ['change', null],
                ['change', { ruleId: urgentRule.id, name: 'Make it urgent', linkable: true }],
                ['comment', { ruleId: says.id, name: 'Say hello', linkable: true }],
                ['comment', null],
            ]),
        );
        expect((await entries('VIEWER')).flatMap((e) => (e.automation ? [e.automation.linkable] : []))).toEqual([false, false]);
        expect((await entries()).filter((e) => 'metadataJson' in e)).toEqual([]);
    });

    it('a cancel ends what has not ended, once: the action of one cancelled before its job never runs', async () => {
        const rule = await make({ status: 'ENABLED' });
        const one = await item();
        mockQueue.length = 0;
        const { executionId } = await runAutomationRuleByHand(as(), rule.id, { workItemId: one.id });
        expect(await refusal(cancelAutomationExecution(as('MEMBER'), executionId))).toBe('403 PM_AUTOMATIONS_MANAGE_REQUIRED');
        expect(await cancelAutomationExecution(as(), executionId)).toMatchObject({ status: 'CANCELLED', failureReason: 'CANCELLED_BY_PERSON' });
        await drain();
        expect(await priorityOf(one.id)).toBe('NONE');
        expect(await refusal(cancelAutomationExecution(as(), executionId))).toBe('409 EXECUTION_FINISHED');
        expect(await audited(executionId)).toEqual(['AUTOMATION_EXECUTION_CANCELLED']);
        expect(await refusal(cancelAutomationExecution(as('OWNER', B), executionId))).toBe('404 NOT_FOUND');
    });

    it('"Test" says what a rule would do and writes nothing', async () => {
        const rule = await make({ projectId, conditions: { priority: ['HIGH'] }, triggerFilter: { logic: 'AND', conditions: [{ field: 'priority', operator: 'eq', value: 'HIGH' }] } });
        const [high, low, other] = [await item({ priority: 'HIGH' }), await item({ priority: 'LOW' }), await item({ projectId: otherProjectId })];
        const test = async (workItemId?: string) => {
            const { reason, wouldAct, conditions, trigger, item: tested } = await dryRunAutomationRule(as('MEMBER'), rule.id, workItemId ? { workItemId } : {});
            return { reason, wouldAct, met: conditions?.met ?? null, matches: trigger.matches, item: tested?.id ?? null };
        };
        expect(await test(high.id)).toEqual({ reason: 'OFF', wouldAct: false, met: true, matches: null, item: high.id });
        await updateAutomationRule(as(), rule.id, { status: 'ENABLED' }, 1);
        expect(await test()).toEqual({ reason: 'ITEM_NOT_FOUND', wouldAct: false, met: null, matches: null, item: null });
        expect(await test(high.id)).toEqual({ reason: null, wouldAct: true, met: true, matches: null, item: high.id });
        expect(await test(low.id)).toMatchObject({ reason: 'CONDITIONS_NOT_MET', met: false });
        expect(await test(other.id)).toMatchObject({ reason: 'OUT_OF_SCOPE', met: null });
        expect(await prisma.pmAutomationExecution.count({ where: { tenantId: A } })).toBe(0);

        // With an execution to go by, its event is the sample.
        await runAutomationRuleByHand(as(), rule.id, { workItemId: high.id });
        await drain();
        await prisma.workItem.update({ where: { id: high.id }, data: { priority: 'HIGH' } });
        expect(await test()).toEqual({ reason: 'FILTER_NOT_MATCHED', wouldAct: false, met: true, matches: false, item: high.id });
        expect(await refusal(dryRunAutomationRule(as(), rule.id, { workItemId: 'gone' }))).toBe('404 NOT_FOUND');
        expect(await refusal(dryRunAutomationRule(as('VIEWER'), rule.id))).toBe('403 PM_AUTOMATIONS_VIEW_REQUIRED');
    });

    it('the ledger pages by its cursor and by rule, status and cascade; the figures count it', async () => {
        const quiet = await make({ name: 'Quiet' });
        const rule = await make({ name: 'Busy' });
        const at = new Date(Date.now() - DAY);
        const row = (over: Partial<Prisma.PmAutomationExecutionUncheckedCreateInput>): Prisma.PmAutomationExecutionUncheckedCreateInput => ({
            tenantId: A,
            ruleId: rule.id,
            ruleVersion: 1,
            triggerEvent: 'WORK_ITEM_CREATED',
            entityType: 'WorkItem',
            entityId: 'item',
            idempotencyKey: randomUUID(),
            triggeredBy: 'EVENT',
            payloadJson: {},
            status: 'SUCCEEDED',
            createdAt: at,
            startedAt: at,
            finishedAt: new Date(at.getTime() + 200),
            ...over,
        });
        const root = await prisma.pmAutomationExecution.create({ data: row({}) });
        await prisma.pmAutomationExecution.create({ data: row({ ruleId: quiet.id, triggeredBy: 'NEXT_RULE', depth: 1, rootExecutionId: root.id, sourceExecutionId: root.id, status: 'FAILED', failureReason: 'CONFLICT', finishedAt: new Date(at.getTime() + 900) }) });
        await prisma.pmAutomationExecution.create({ data: row({ status: 'SKIPPED', failureReason: 'CONDITIONS_NOT_MET' }) });
        await prisma.pmAutomationExecution.create({ data: row({ createdAt: new Date(Date.now() - 20 * DAY) }) });

        const seen: string[] = [];
        for (let cursor: string | undefined, pages = 0; pages < 5; pages++) {
            const page = await listAutomationExecutions(as('MEMBER'), { limit: 1, ...(cursor ? { cursor } : {}) });
            seen.push(...page.items.map((e) => e.id));
            if (!page.pageInfo.nextCursor) break;
            cursor = page.pageInfo.nextCursor;
        }
        expect(new Set(seen).size).toBe(4);
        expect((await listAutomationExecutions(as(), { rootExecutionId: root.id })).items).toHaveLength(2);
        expect((await listAutomationExecutions(as(), { status: 'FAILED' })).items.map((e) => e.ruleName)).toEqual(['Quiet']);
        // A status pages as the whole log filtered by it, rows made at one instant included (A41d).
        const more = await prisma.pmAutomationExecution.createManyAndReturn({ data: [
                row({ status: 'FAILED', failureReason: 'CONFLICT' }),
                row({ status: 'FAILED', failureReason: 'CONFLICT' }),
                row({ ruleId: quiet.id, status: 'CANCELLED', failureReason: 'CANCELLED_BY_PERSON' }),
            ],
            select: { id: true },
        });
        const all = (await listAutomationExecutions(as(), {})).items;
        const byStatus = async (query: { status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED' | 'CANCELLED' | 'TIMED_OUT'; ruleId?: string }) => {
            const ids: string[] = [];
            for (let cursor: string | undefined, pages = 0; pages < 9; pages++) {
                const page = await listAutomationExecutions(as('MEMBER'), { ...query, limit: 1, ...(cursor ? { cursor } : {}) });
                ids.push(...page.items.map((e) => e.id));
                if (!page.pageInfo.nextCursor) break;
                cursor = page.pageInfo.nextCursor;
            }
            return ids;
        };
        const idsOf = (status: string, ruleId?: string) => all.filter((e) => e.status === status && (!ruleId || e.ruleId === ruleId)).map((e) => e.id);
        expect(idsOf('FAILED')).toHaveLength(3);
        expect({
            succeeded: await byStatus({ status: 'SUCCEEDED' }),
            failed: await byStatus({ status: 'FAILED' }),
            busyFailed: await byStatus({ status: 'FAILED', ruleId: rule.id }),
            skipped: await byStatus({ status: 'SKIPPED' }),
            cancelled: await byStatus({ status: 'CANCELLED' }),
            timedOut: await byStatus({ status: 'TIMED_OUT' }),
        }).toEqual({
            succeeded: idsOf('SUCCEEDED'),
            failed: idsOf('FAILED'),
            busyFailed: idsOf('FAILED', rule.id),
            skipped: idsOf('SKIPPED'),
            cancelled: idsOf('CANCELLED'),
            timedOut: [],
        });
        expect((await listAutomationExecutions(as(), { status: 'FAILED', rootExecutionId: root.id })).items).toHaveLength(1);
        expect((await listAutomationExecutions(as('OWNER', B), { status: 'FAILED' })).items).toEqual([]);
        await prisma.pmAutomationExecution.deleteMany({ where: { id: { in: more.map((m) => m.id) } } });

        expect(await refusal(listAutomationExecutions(as(), { cursor: 'nonsense' }))).toBe('400 BAD_REQUEST');
        expect((await listAutomationExecutions(as('OWNER', B))).items).toEqual([]);

        expect(await getAutomationAnalytics(as('MEMBER'), 7)).toMatchObject({
            windowDays: 7,
            totalRules: 2,
            enabledRules: 0,
            heldRules: 0,
            totalExecutions: 3,
            finishedExecutions: 2,
            successRate: 50,
            failureRate: 50,
            truncated: false,
            topRules: [{ name: 'Busy', count: 2, failed: 0, successRate: 100 }, { name: 'Quiet', count: 1, failed: 1, successRate: 0 }],
            slowestRules: [{ name: 'Quiet', averageMs: 900 }, { name: 'Busy', averageMs: 200 }],
        });
        expect((await getAutomationAnalytics(as(), 30)).totalExecutions).toBe(4);
        expect(await refusal(getAutomationAnalytics(as('VIEWER'), 7))).toBe('403 PM_AUTOMATIONS_VIEW_REQUIRED');
    });
});
