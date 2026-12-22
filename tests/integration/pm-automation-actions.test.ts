/**
 * What a rule may also do (Islestone module A36b; its 5.1d's actions, same
 * licensor), against a real database:
 *
 *   - "Add review step": one step after those the item's review has, once a rule
 *     and round, also when somebody removed it; never on a closed item; what
 *     migration `20270201130000_pm_automation_review_steps` declares that Prisma
 *     cannot (the grants, the isolation);
 *   - "Call webhook": one delivery an execution on the webhook engine, with what
 *     the event says and the item's names; a webhook Off, on hold or gone, and
 *     one of another project;
 *   - who may save them: `pm_integrations.manage` to point a rule at a webhook,
 *     and never one of another project or workspace.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { RequestContext } from '@/app-layer/types';
import { createAutomationRule, updateAutomationRule } from '@/app-layer/usecases/pm/automation-rule';
import { handleAutomationEvent } from '@/app-layer/usecases/pm/automation-engine';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWebhook } from '@/app-layer/usecases/pm/webhook';
import { createWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { appendWorkItemReviewStep, getWorkItemReview, sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import type { CreateAutomationRuleInput } from '@/app-layer/schemas/pm/automation.schemas';
import { runInTenantContext } from '@/lib/db-context';
import type { AppError } from '@/lib/errors/types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { runPmAutomationEventDispatch } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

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
const [A, B] = [`pm-aa-a-${SUITE}`, `pm-aa-b-${SUITE}`];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const refusal = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: AppError) => `${e.status} ${(e.details as { reason?: string } | undefined)?.reason ?? e.code}`,
    );

describeFn('what an automation rule may also do', () => {
    const users: Record<string, string> = {};
    let orgId = '';
    let typeId = '';
    let projectId = '';
    let otherProjectId = '';
    const states: Record<string, string> = {};

    const as = (key = 'owner', role = 'OWNER', tenantId = A, heldModules: GrantedModuleId[] = ['PM']): RequestContext => {
        const moduleRoles = { PM: role };
        return makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: users[key], heldModules, moduleRoles, appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never) });
    };
    const step = (over: Record<string, unknown> = {}) => ({ name: 'Safety', mode: 'ALL' as const, dueInWorkingDays: 3, memberIds: [users.reviewer!], recipientListIds: [], ...over });
    const rule = (over: Partial<CreateAutomationRuleInput> = {}, ctx = as()) =>
        createAutomationRule(ctx, { name: `Rule ${randomUUID().slice(0, 6)}`, triggerEvent: 'WORK_ITEM_CREATED', status: 'ENABLED', actionType: 'ADD_REVIEW_STEP', actionConfig: step(), ...over });
    const calls = (webhookId: string, over: Partial<CreateAutomationRuleInput> = {}, ctx = as()) => rule({ actionType: 'WEBHOOK', actionConfig: { webhookId }, ...over }, ctx);
    const hook = async (project: string | null = null) => (await createWebhook(as(), { name: `Hook ${randomUUID().slice(0, 6)}`, url: 'https://hooks.example.com/x', eventNames: ['COMMENT_ADDED'], projectId: project })).webhook;
    const item = (over: Record<string, unknown> = {}) => createWorkItem(as(), { projectId, typeId, title: 'Fix the gate', ...over });
    const runs = async (ruleId: string) => (await prisma.pmAutomationExecution.findMany({ where: { tenantId: A, ruleId }, orderBy: { createdAt: 'asc' } })).map((e) => [e.status, e.failureReason]);
    const steps = async (id: string) => (await getWorkItemReview(as(), id)).rounds.flatMap((r) => r.steps.map((s) => [r.number, s.position, s.name, s.status]));
    const deliveries = () => prisma.webhookDelivery.findMany({ where: { tenantId: A }, orderBy: { createdAt: 'asc' } });
    async function drain(): Promise<void> {
        for (let job = mockQueue.shift(); job; job = mockQueue.shift()) if (job.name === 'pm-automation-event-dispatch') await runPmAutomationEventDispatch(job.data as never);
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        const org = `pm-aa-org-${SUITE}`;
        orgId = (await prisma.organization.create({ data: { name: org, slug: org } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        for (const key of ['owner', 'reviewer']) {
            const email = `pm-aa-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            for (const t of [A, B]) {
                await prisma.tenantMembership.create({ data: { tenantId: t, userId: users[key]!, role: 'OWNER' } });
                await prisma.tenantModuleRole.create({ data: { tenantId: t, userId: users[key]!, module: 'PM', role: 'OWNER' } });
            }
        }
        const teamId = (await createTeam(as(), { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(as()))[0]!.id;
        projectId = (await createProject(as(), { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
        otherProjectId = (await createProject(as(), { teamId, name: 'Runbooks', keyPrefix: 'RUN' })).id;
        for (const s of await listWorkflowStates(as(), teamId)) states[s.category] ??= s.id;
    });

    beforeEach(async () => {
        mockQueue.length = 0;
        const mine = { tenantId: { in: [A, B] } };
        await prisma.webhook.deleteMany({ where: mine });
        await prisma.pmAutomationRule.deleteMany({ where: mine });
        await prisma.automationEvent.deleteMany({ where: mine });
        await prisma.tenantAutomationUsage.deleteMany({ where: mine });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const tenants = { tenantId: { in: [A, B] } };
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: tenants });
        await prisma.notificationOutbox.deleteMany({ where: tenants });
        await prisma.tenantMembership.deleteMany({ where: tenants });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('"Add review step"', () => {
        it('plans a first round when the item has none, and says in the trail that the rule did', async () => {
            const r = await rule();
            const made = await item();
            await drain();
            expect(await steps(made.id)).toEqual([[1, 1, 'Safety', 'PENDING']]);
            expect(await runs(r.id)).toEqual([['SUCCEEDED', null]]);
            const [entry] = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'WORK_ITEM_REVIEW_STEPS_CHANGED', entityId: made.id } });
            expect(entry).toMatchObject({ actorType: 'JOB', metadataJson: expect.objectContaining({ via: 'automation', ruleId: r.id, appended: true }) });
        });

        it('adds after the steps of an open round, which stays as it is, and the added step waits', async () => {
            const made = await item();
            await setWorkItemReviewSteps(as(), made.id, { steps: [step({ name: 'First' })] });
            await rule({ triggerEvent: 'REVIEW_ROUND_SENT' });
            await sendWorkItemReview(as(), made.id);
            await drain();
            expect(await steps(made.id)).toEqual([
                [1, 1, 'First', 'OPEN'],
                [1, 2, 'Safety', 'PENDING'],
            ]);
        });

        it('once a rule and round, though somebody took the step away; another rule adds its own', async () => {
            const r = await rule({ triggerEvent: 'WORK_ITEM_UPDATED' });
            const made = await item();
            const once = { alreadyAdded: async () => false, record: async () => undefined };
            await appendWorkItemReviewStep(as(), made.id, step({ name: 'By hand' }), once);
            await updateWorkItem(as(), made.id, { priority: 'HIGH' });
            await drain();
            expect((await steps(made.id)).map((s) => s[2])).toEqual(['By hand', 'Safety']);
            const { version } = (await getWorkItemReview(as(), made.id)).rounds[0]!;
            await setWorkItemReviewSteps(as(), made.id, { steps: [step({ name: 'By hand' })] }, version);
            await rule({ triggerEvent: 'WORK_ITEM_UPDATED', actionConfig: step({ name: 'Second' }) });
            await updateWorkItem(as(), made.id, { priority: 'LOW' });
            await drain();
            expect((await steps(made.id)).map((s) => s[2])).toEqual(['By hand', 'Second']);
            expect(await runs(r.id)).toEqual([
                ['SUCCEEDED', null],
                ['SKIPPED', 'STEP_ALREADY_ADDED'],
            ]);
        });

        it('none on a closed item, and a round holds no more than its most', async () => {
            const r = await rule();
            const made = await item({ stateId: states.DONE });
            await drain();
            expect([await steps(made.id), await runs(r.id)]).toEqual([[], [['SKIPPED', 'ITEM_CLOSED']]]);
            const full = await item();
            await prisma.automationEvent.deleteMany({ where: { tenantId: A } });
            await setWorkItemReviewSteps(as(), full.id, { steps: Array.from({ length: 20 }, (_, i) => step({ name: `Step ${i}` })) }).catch(() => undefined);
            const held = (await steps(full.id)).length;
            const once = { alreadyAdded: async () => false, record: async () => undefined };
            const adding = [];
            for (let i = held; i <= 20; i++) adding.push(await refusal(appendWorkItemReviewStep(as(), full.id, step({ name: `More ${i}` }), once)));
            expect(adding.at(-1)).toBe('400 TOO_MANY_STEPS');
        });

        it('what it added is the workspace’s own, and a request never changes or deletes it', async () => {
            await rule();
            const made = await item();
            await drain();
            const count = (ctx: RequestContext) => runInTenantContext(ctx, (db) => db.automationReviewStepAddition.count());
            expect([await count(as()), await count(as('owner', 'OWNER', B)), await count(as('owner', 'OWNER', A, []))]).toEqual([1, 0, 0]);
            const said = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => /permission denied for|violates row-level security/.exec(e.message.trim().split('\n').at(-1) ?? '')?.[0] ?? e.message);
            const row = await prisma.automationReviewStepAddition.findFirstOrThrow({ where: { tenantId: A, workItemId: made.id } });
            expect(await said(runInTenantContext(as(), (db) => db.automationReviewStepAddition.deleteMany({ where: { id: row.id } })))).toBe('permission denied for');
            expect(await said(runInTenantContext(as(), (db) => db.automationReviewStepAddition.updateMany({ where: { id: row.id }, data: { createdAt: new Date() } })))).toBe('permission denied for');
            const { tenantId, ruleId, roundId, workItemId } = row;
            expect(await said(runInTenantContext(as('owner', 'OWNER', B), (db) => db.automationReviewStepAddition.create({ data: { tenantId, ruleId, roundId: `${roundId}x`, workItemId } })))).toBe('violates row-level security');
        });
    });

    describe('"Call webhook"', () => {
        it('queues one delivery an execution, with what the event says and the item’s names, as Automation', async () => {
            const to = await hook();
            const r = await calls(to.id);
            const made = await item();
            const [{ data }] = mockQueue.filter((j) => j.name === 'pm-automation-event-dispatch') as [{ data: Record<string, string> }];
            await handleAutomationEvent(A, data.eventId!);
            await handleAutomationEvent(A, data.eventId!);
            const [sent, ...more] = await deliveries();
            const [run] = await prisma.pmAutomationExecution.findMany({ where: { tenantId: A, ruleId: r.id } });
            expect(more).toEqual([]);
            expect(sent).toMatchObject({ webhookId: to.id, cause: 'AUTOMATION', eventName: 'WORK_ITEM_CREATED', entityId: made.id, executionId: run!.id, status: 'PENDING' });
            expect(run!.outcomeJson).toEqual({ webhookId: to.id, deliveryId: sent!.id });
            const { payloadJson } = await runInTenantContext(as(), (db) => db.webhookDelivery.findUniqueOrThrow({ where: { id: sent!.id } }));
            expect(JSON.parse(payloadJson)).toMatchObject({ type: 'work_item.created', actor: { kind: 'automation' }, data: { workItem: { title: 'Fix the gate' } } });
            expect(JSON.stringify(run)).not.toContain('Fix the gate');
            expect(mockQueue.some((j) => j.name === 'pm-webhook-deliver' || j.data.deliveryId === sent!.id)).toBe(true);
        });

        it.each<[string, Record<string, unknown>, string]>([
            ['Off', { status: 'DISABLED' }, 'WEBHOOK_OFF'],
            ['on hold', { heldAt: new Date(), holdReason: 'REPEATED_FAILURES' }, 'WEBHOOK_HELD'],
            ['deleted since', { deletedAt: new Date() }, 'SETTING_GONE'],
        ])('a webhook %s fails the execution and nothing is queued', async (_name, data, code) => {
            const to = await hook();
            const r = await calls(to.id);
            await prisma.webhook.update({ where: { id: to.id }, data });
            await item();
            await drain();
            expect([await runs(r.id), (await deliveries()).length]).toEqual([[['FAILED', code]], 0]);
            expect((await prisma.pmAutomationRule.findUniqueOrThrow({ where: { id: r.id } })).heldAt !== null).toBe(code === 'SETTING_GONE');
        });

        it('a project’s webhook moved elsewhere since hears nothing of this one', async () => {
            const to = await hook(projectId);
            const r = await calls(to.id, { projectId });
            await prisma.webhook.update({ where: { id: to.id }, data: { projectId: otherProjectId } });
            await item();
            await drain();
            expect([await runs(r.id), (await deliveries()).length]).toEqual([[['FAILED', 'WEBHOOK_OUT_OF_SCOPE']], 0]);
        });
    });

    describe('who may save them', () => {
        it('a webhook is the workspace’s or the rule’s own project’s, and live', async () => {
            const [everywhere, here, elsewhere, gone] = [await hook(), await hook(projectId), await hook(otherProjectId), await hook()];
            await prisma.webhook.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
            const tried = [await refusal(calls(everywhere.id, { projectId })), await refusal(calls(here.id, { projectId })), await refusal(calls(elsewhere.id, { projectId })), await refusal(calls(here.id)), await refusal(calls(gone.id)), await refusal(calls('missing'))];
            expect(tried).toEqual(['written', 'written', '400 OUT_OF_SCOPE', '400 OUT_OF_SCOPE', '404 NOT_FOUND', '404 NOT_FOUND']);
        });

        it('only somebody who manages webhooks points a rule at one; the rule itself never holds that key', async () => {
            const to = await hook();
            const without = as();
            const perms = without.appPermissions as unknown as Record<string, Record<string, boolean>>;
            const ctx = { ...without, appPermissions: { ...perms, pm_integrations: { ...perms.pm_integrations, manage: false } } } as unknown as RequestContext;
            expect(await refusal(calls(to.id, {}, ctx))).toMatch(/^403 /);
            const r = await calls(to.id);
            expect(await refusal(updateAutomationRule(ctx, r.id, { name: 'Renamed' }, r.version))).toMatch(/^403 /);
        });

        it('a step asks somebody, and its people once', async () => {
            expect(await refusal(rule({ actionConfig: step({ memberIds: [] }) }))).toBe('400 ACTION_CONFIG_INVALID');
            const r = await rule({ actionConfig: step({ memberIds: [users.reviewer!, users.reviewer!] }) });
            expect(r.actionConfig).toEqual(step());
        });
    });
});
