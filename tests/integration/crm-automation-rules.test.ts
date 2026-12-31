/**
 * P11.3a — CRM'S IDLE-DEAL RULE (Inflect Business), against the real database
 * with row-level security live.
 *
 * The rules this part carries: a sales manager (a person holding
 * `crm.team_manage`) previews and keeps an idle-deal rule as numbered
 * revisions on the platform's one automation backbone (`AutomationRule`,
 * tagged `sourceModule = CRM`); the sweep, acting as the rule's author, emits
 * one `CRM_DEAL_IDLE` event per deal due a follow-up; the one event dispatcher
 * claims it and hands it to CRM's action, which decides again and creates ONE
 * internal task on the shared engine per idle period, however many workers
 * or sweeps race for it; the cooldown and the daily limit hold; an event from
 * a superseded revision, for a paused rule or at the brake, creates nothing; an author who
 * loses the standing stops the rule; another workspace sees and fires nothing
 * of this one's, and a workspace that loses CRM mid-run stops; the legacy
 * product never lists, edits or subscribes to a CRM rule; and the database
 * keeps revisions, runs and firings as written and a CRM rule's trigger,
 * action and author frozen.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { withSeatsFor } from '../helpers/module-seats';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { getAutomationBus, resetAutomationBus, toDispatchPayload, type AutomationDomainEvent } from '@/app-layer/automation';
import { runAutomationEventDispatch } from '@/app-layer/jobs/automation-event-dispatch';
import type { AutomationEventDispatchPayload } from '@/app-layer/jobs/types';
import { createAutomationRule, listAutomationRules } from '@/app-layer/usecases/automation-rules';
import { createCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import {
    createCrmAutomationRule,
    getCrmAutomationRule,
    listCrmAutomationRules,
    previewCrmAutomationRule,
    reviseCrmAutomationRule,
    setCrmAutomationRuleStatus,
} from '@/app-layer/usecases/crm/automation-rules';
import { applyCrmIdleDealFiring } from '@/app-layer/usecases/crm/automation-firings';
import { sweepCrmAutomationRules } from '@/app-layer/usecases/crm/automation-sweep';
import { idleDealTaskKey } from '@/lib/crm/automation-rules';

let mockAutomationActive = true;
jest.mock('@/lib/crm/automation-brake', () => ({
    get CRM_AUTOMATION_ACTIVE() {
        return mockAutomationActive;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqar-a-${SUITE}`;
const ORG_B = `cqar-b-${SUITE}`;
const ORG_C = `cqar-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqar-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqar-t2-${SUITE}`;
/** Another organization's workspace holding CRM, until its grant is withdrawn. */
const T3 = `cqar-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const DAY = 86_400_000;

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    owner2: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

const fixture = {
    accountId: '',
    privateDealId: '',
    ruleId: '',
    foreignRuleId: '',
    foreignAccountId: '',
};

/** Every event the bus was handed since the last call, as the queue would carry it. */
const captured: AutomationDomainEvent[] = [];
function takeEvents(): AutomationEventDispatchPayload[] {
    return captured.splice(0).map(toDispatchPayload);
}

/** A deal, last changed `days` ago: the start of an idle period. */
async function idleDeal(ctx: RequestContext, accountId: string, title: string, days = 8): Promise<string> {
    const { deal } = await createCrmDeal(ctx, { accountId, title, amount: '1000' });
    await setLastChanged(deal.id, days);
    return deal.id;
}

async function setLastChanged(dealId: string, days: number): Promise<Date> {
    const at = new Date(Date.now() - Math.round(days * DAY));
    await prisma.$executeRaw`UPDATE "CrmDeal" SET "updatedAt" = ${at} WHERE "id" = ${dealId}`;
    return at;
}

function firingsOf(ruleId: string, dealId?: string) {
    return prisma.crmAutomationFiring.findMany({
        where: { automationRuleId: ruleId, ...(dealId ? { dealId } : {}) },
        orderBy: { createdAt: 'asc' },
    });
}

function eventDeal(p: AutomationEventDispatchPayload): string {
    return String(p.event.data.dealId);
}

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(
    tenantId: string,
    heldModules: string,
    fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', $1, true)`, heldModules);
        return fn(tx);
    });
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    getAutomationBus().setDispatcher(async (e) => {
        captured.push(e);
    });
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqar-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQAR ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
    const seller = await ctxOf(T1, user.seller);
    fixture.accountId = (await createCrmAccount(seller, { name: 'Пример Трейд ООД' })).id;
    // A private account's deal is its owner's alone: the manager's rule never sees it.
    const privateAccount = await createCrmAccount(seller, { name: 'Частен Клиент ЕООД' });
    await updateCrmAccount(seller, privateAccount.id, { version: privateAccount.version, visibility: 'PRIVATE' });
    fixture.privateDealId = await idleDeal(seller, privateAccount.id, 'Private fit-out');

    const foreign = await ctxOf(T3, user.owner3);
    fixture.foreignAccountId = (await createCrmAccount(foreign, { name: 'Друга Фирма АД' })).id;
});

afterAll(async () => {
    resetAutomationBus();
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmAutomationFiring.deleteMany(inTenants);
    await prisma.crmAutomationRun.deleteMany(inTenants);
    await prisma.crmAutomationRuleRevision.deleteMany(inTenants);
    await prisma.automationExecution.deleteMany(inTenants);
    await prisma.automationRule.deleteMany(inTenants);
    await prisma.taskReminder.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.taskKeySequence.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.notification.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(user) } } });
});

describe('the idle-deal rule', () => {
    it('is a sales manager’s, previewed before it is made, and kept as numbered revisions', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const older = await idleDeal(seller, fixture.accountId, 'Kitchen', 9);
        const newer = await idleDeal(seller, fixture.accountId, 'Office', 8);
        const { deal: fresh } = await createCrmDeal(seller, { accountId: fixture.accountId, title: 'Fresh lead', amount: '500' });

        await expect(createCrmAutomationRule(seller, { label: 'Idle deals', taskTitle: 'Call' })).rejects.toThrow(
            'You do not have permission to do this in CRM.',
        );
        await expect(
            createCrmAutomationRule({ ...manager, apiKeyId: 'key-1' }, { label: 'Idle deals', taskTitle: 'Call' }),
        ).rejects.toThrow('CRM rules are managed by a person, not a key.');

        // A preview writes nothing: two idle deals the manager sees, oldest first; the
        // limit holds the second; the fresh deal and the private one are not the rule's.
        const preview = await previewCrmAutomationRule(manager, { config: { dailyLimit: 1 } });
        expect(preview.ruleId).toBeNull();
        expect(preview.candidates.map((c) => [c.dealId, c.decision])).toEqual([
            [older, 'FIRE'],
            [newer, 'LIMIT_REACHED'],
        ]);
        expect(preview.counts).toEqual({ FIRE: 1, ALREADY_FIRED: 0, COOLDOWN: 0, LIMIT_REACHED: 1 });
        const seen = preview.candidates.map((c) => c.dealId);
        expect(seen).not.toContain(fresh.id);
        expect(seen).not.toContain(fixture.privateDealId);
        expect(await prisma.automationRule.count({ where: { tenantId: T1 } })).toBe(0);

        const rule = await createCrmAutomationRule(manager, { label: 'Idle deals', taskTitle: 'Call the customer', enabled: true });
        fixture.ruleId = rule.id;
        expect(rule).toMatchObject({ label: 'Idle deals', status: 'ENABLED', authorUserId: user.manager });
        expect(rule.current).toMatchObject({ revision: 1, config: { idleDays: 7, cooldownDays: 7, dailyLimit: 50, taskTitle: 'Call the customer' } });
        expect(rule.authorMayFire).toBe(true);
        const stored = await prisma.automationRule.findUniqueOrThrow({ where: { id: rule.id } });
        expect(stored).toMatchObject({ sourceModule: 'CRM', triggerEvent: 'CRM_DEAL_IDLE', name: 'CRM: Idle deals', nextRuleId: null });

        await expect(createCrmAutomationRule(manager, { label: 'Idle deals', taskTitle: 'Again' })).rejects.toThrow(
            'Another automation rule already has that name.',
        );
        await expect(createCrmAutomationRule(manager, { label: 'Too eager', taskTitle: 'Call', idleDays: 0 })).rejects.toThrow(
            'That number is outside what the rule allows.',
        );

        // The same values again change nothing; a stale revision is refused.
        const same = await reviseCrmAutomationRule(manager, rule.id, { expectedRevision: 1, taskTitle: 'Call the customer' });
        expect(same.changed).toBe(false);
        expect(same.rule.current.revision).toBe(1);
        await expect(reviseCrmAutomationRule(manager, rule.id, { expectedRevision: 2, idleDays: 8 })).rejects.toThrow(
            'This rule was changed by someone else. Reload it and try again.',
        );
        const listed = await listCrmAutomationRules(manager);
        expect(listed.rules.map((r) => r.id)).toEqual([rule.id]);
    });

    it('creates one follow-up per idle period, however many sweeps and workers race for it', async () => {
        const now = Date.now();
        // Two sweeps before anything is dispatched: each emits both idle deals.
        const first = await sweepCrmAutomationRules(T1, new Date(now));
        const second = await sweepCrmAutomationRules(T1, new Date(now + 1));
        expect(first.rules).toEqual([expect.objectContaining({ ruleId: fixture.ruleId, outcome: 'SWEPT', eventsEmitted: 2 })]);
        expect(second.rules[0]).toMatchObject({ outcome: 'SWEPT', eventsEmitted: 2 });
        const events = takeEvents();
        expect(events).toHaveLength(4);
        expect(new Set(events.map((e) => e.event.stableKey)).size).toBe(4);

        // Four workers at once: the dispatcher claims four executions, CRM's
        // action makes two follow-ups.
        const results = await Promise.all(events.map((e) => runAutomationEventDispatch(e)));
        expect(results.map((r) => r.executionsCreated)).toEqual([1, 1, 1, 1]);
        expect(results.every((r) => r.executionsFailed === 0)).toBe(true);
        const dealIds = [...new Set(events.map(eventDeal))];
        expect(dealIds).toHaveLength(2);
        for (const dealId of dealIds) {
            const firings = await firingsOf(fixture.ruleId, dealId);
            expect(firings).toHaveLength(1);
            const task = await prisma.task.findUniqueOrThrow({ where: { id: firings[0].createdTaskId } });
            expect(task).toMatchObject({
                tenantId: T1,
                sourceModule: 'CRM',
                title: 'Call the customer',
                assigneeUserId: user.seller,
                createKey: `crm:${idleDealTaskKey(fixture.ruleId, dealId, firings[0].idleSince)}`,
            });
        }
        const executions = await prisma.automationExecution.findMany({ where: { tenantId: T1, ruleId: fixture.ruleId } });
        expect(executions).toHaveLength(4);
        expect(executions.every((e) => e.status === 'SUCCEEDED')).toBe(true);
        const summaries = executions.map((e) => (e.outcomeJson as { summary: string }).summary).sort();
        expect(summaries).toEqual([
            'CRM follow-up created',
            'CRM follow-up created',
            'CRM rule skipped: ALREADY_FIRED',
            'CRM rule skipped: ALREADY_FIRED',
        ]);
        expect(await prisma.task.count({ where: { tenantId: T1, createKey: { startsWith: 'crm:auto-' } } })).toBe(2);

        // The next sweep finds both periods followed up and emits nothing.
        const third = await sweepCrmAutomationRules(T1, new Date(now + 2));
        expect(third.rules[0]).toMatchObject({ outcome: 'SWEPT', dealsConsidered: 2, eventsEmitted: 0 });
        expect(takeEvents()).toHaveLength(0);

        const manager = await ctxOf(T1, user.manager);
        const detail = await getCrmAutomationRule(manager, fixture.ruleId);
        expect(detail.firings).toHaveLength(2);
        expect(detail.runs.map((r) => r.eventsEmitted)).toEqual([0, 2, 2]);
        expect(detail.executionCount).toBe(4);
    });

    it('holds a deal that went idle again within the cooldown', async () => {
        const [firing] = await prisma.crmAutomationFiring.findMany({ where: { automationRuleId: fixture.ruleId }, take: 1 });
        // The deal changed after its follow-up and has been idle eight days since: a new period.
        await setLastChanged(firing.dealId, 8 - 1 / 24);
        const manager = await ctxOf(T1, user.manager);
        const preview = await previewCrmAutomationRule(manager, { ruleId: fixture.ruleId });
        expect(preview.candidates.find((c) => c.dealId === firing.dealId)?.decision).toBe('COOLDOWN');
        const swept = await sweepCrmAutomationRules(T1);
        expect(swept.rules[0]).toMatchObject({ eventsEmitted: 0 });
        expect(takeEvents()).toHaveLength(0);
    });

    it('ignores an event from a revision the manager has since changed, and fires the new one', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const dealId = await idleDeal(seller, fixture.accountId, 'Warehouse racks');
        await sweepCrmAutomationRules(T1);
        const stale = takeEvents();
        expect(stale.map(eventDeal)).toEqual([dealId]);
        expect(stale[0].event.data.revision).toBe(1);

        const revised = await reviseCrmAutomationRule(manager, fixture.ruleId, {
            expectedRevision: 1,
            taskTitle: 'Ring them',
            cooldownDays: 0,
        });
        expect(revised.changed).toBe(true);
        expect(revised.rule.current).toMatchObject({ revision: 2, config: { taskTitle: 'Ring them', cooldownDays: 0 } });

        // Replayed after the change: claimed, and nothing created.
        const replay = await runAutomationEventDispatch(stale[0]);
        expect(replay.executionsCreated).toBe(1);
        const skipped = await prisma.automationExecution.findFirstOrThrow({
            where: { tenantId: T1, ruleId: fixture.ruleId, idempotencyKey: { contains: dealId } },
        });
        expect((skipped.outcomeJson as { skipped?: string }).skipped).toBe('REVISION_SUPERSEDED');
        expect(await firingsOf(fixture.ruleId, dealId)).toHaveLength(0);

        // The next sweep emits under revision 2: this deal, and the deal whose
        // new period the cooldown no longer holds.
        await sweepCrmAutomationRules(T1);
        const fresh = takeEvents();
        expect(fresh.every((e) => e.event.data.revision === 2)).toBe(true);
        expect(fresh.map(eventDeal)).toContain(dealId);
        expect(fresh).toHaveLength(2);
        // The seller has no seat today, so nobody is given the follow-up yet (#6939).
        await withSeatsFor(prisma, T1, 'CRM', [user.manager], async () => {
            for (const e of fresh) await runAutomationEventDispatch(e);
        });
        const [firing] = await firingsOf(fixture.ruleId, dealId);
        expect(firing.revisionId).toBe(revised.rule.current.id);
        const task = await prisma.task.findUniqueOrThrow({ where: { id: firing.createdTaskId } });
        expect(task).toMatchObject({ title: 'Ring them', assigneeUserId: null });
        // The deal followed up twice was followed up once per period.
        const again = fresh.map(eventDeal).find((d) => d !== dealId)!;
        const periods = await firingsOf(fixture.ruleId, again);
        expect(periods).toHaveLength(2);
        expect(new Set(periods.map((p) => p.idleSince.getTime())).size).toBe(2);
    });

    it('stops when paused: the sweep skips it and a queued event creates nothing', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const dealId = await idleDeal(seller, fixture.accountId, 'Showroom');
        await sweepCrmAutomationRules(T1);
        const queued = takeEvents();
        expect(queued.map(eventDeal)).toEqual([dealId]);

        const paused = await setCrmAutomationRuleStatus(manager, fixture.ruleId, 'PAUSED');
        expect(paused.changed).toBe(true);
        expect(paused.rule.status).toBe('PAUSED');
        expect((await setCrmAutomationRuleStatus(manager, fixture.ruleId, 'PAUSED')).changed).toBe(false);

        const dispatched = await runAutomationEventDispatch(queued[0]);
        expect(dispatched.rulesConsidered).toBe(0);
        expect((await sweepCrmAutomationRules(T1)).rules).toEqual([]);
        // Handed straight to CRM's action, it finds the rule paused.
        const stored = await prisma.automationRule.findUniqueOrThrow({ where: { id: fixture.ruleId } });
        const direct = await applyCrmIdleDealFiring(stored, { ...queued[0].event, tenantId: T1 });
        expect(direct).toMatchObject({ ok: true, summary: 'CRM rule skipped: PAUSED' });
        expect(await firingsOf(fixture.ruleId, dealId)).toHaveLength(0);

        await setCrmAutomationRuleStatus(manager, fixture.ruleId, 'ENABLED');
        await sweepCrmAutomationRules(T1);
        for (const e of takeEvents()) await runAutomationEventDispatch(e);
        expect(await firingsOf(fixture.ruleId, dealId)).toHaveLength(1);
    });

    it('stops every rule at the brake: runs record BRAKE and a queued event creates nothing', async () => {
        const seller = await ctxOf(T1, user.seller);
        const dealId = await idleDeal(seller, fixture.accountId, 'Waiting room');
        await sweepCrmAutomationRules(T1);
        const queued = takeEvents();
        expect(queued.map(eventDeal)).toEqual([dealId]);
        mockAutomationActive = false;
        try {
            const swept = await sweepCrmAutomationRules(T1);
            expect(swept.rules.map((r) => r.ruleId)).toContain(fixture.ruleId);
            expect(swept.rules.every((r) => r.outcome === 'BRAKE' && r.eventsEmitted === 0)).toBe(true);
            expect(takeEvents()).toHaveLength(0);
            // An event queued before the brake reaches CRM's action, which creates nothing.
            await runAutomationEventDispatch(queued[0]);
            expect(await firingsOf(fixture.ruleId, dealId)).toHaveLength(0);
            const stored = await prisma.automationRule.findUniqueOrThrow({ where: { id: fixture.ruleId } });
            expect(await applyCrmIdleDealFiring(stored, { ...queued[0].event, tenantId: T1 })).toMatchObject({ ok: true, summary: 'CRM rule skipped: BRAKE' });
            // Reading the rule is never braked; its latest run says why it did nothing.
            const detail = await getCrmAutomationRule(await ctxOf(T1, user.manager), fixture.ruleId);
            expect(detail.runs[0]).toMatchObject({ outcome: 'BRAKE', eventsEmitted: 0 });
        } finally {
            mockAutomationActive = true;
        }
        await sweepCrmAutomationRules(T1);
        for (const e of takeEvents()) await runAutomationEventDispatch(e);
        expect(await firingsOf(fixture.ruleId, dealId)).toHaveLength(1);
    });

    it('acts as its author, and stops when the author loses the standing', async () => {
        const seller = await ctxOf(T1, user.seller);
        const dealId = await idleDeal(seller, fixture.accountId, 'Reception desk');
        await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.manager }, data: { role: Role.READER } });
        try {
            const swept = await sweepCrmAutomationRules(T1);
            expect(swept.rules[0]).toMatchObject({ outcome: 'AUTHOR_NOT_AUTHORISED', eventsEmitted: 0 });
            expect(takeEvents()).toHaveLength(0);
            const owner = await ctxOf(T1, user.owner);
            const detail = await getCrmAutomationRule(owner, fixture.ruleId);
            expect(detail.authorMayFire).toBe(false);
            expect(detail.runs[0].outcome).toBe('AUTHOR_NOT_AUTHORISED');
        } finally {
            await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.manager }, data: { role: Role.ADMIN } });
        }
        expect(await firingsOf(fixture.ruleId, dealId)).toHaveLength(0);
        // With the standing back, the deal still idle is followed up once.
        await sweepCrmAutomationRules(T1);
        const resumed = takeEvents();
        expect(resumed.map(eventDeal)).toEqual([dealId]);
        for (const e of resumed) await runAutomationEventDispatch(e);
        expect(await firingsOf(fixture.ruleId, dealId)).toHaveLength(1);
    });
});

describe('two workspaces', () => {
    it('keep their rules apart, and a workspace that loses CRM stops mid-run', async () => {
        const seller = await ctxOf(T1, user.seller);
        const foreign = await ctxOf(T3, user.owner3);
        const ours = await idleDeal(seller, fixture.accountId, 'Meeting room');
        const theirs = await idleDeal(foreign, fixture.foreignAccountId, 'Their deal');
        const foreignRule = await createCrmAutomationRule(foreign, { label: 'Idle deals', taskTitle: 'Their follow-up', enabled: true });
        fixture.foreignRuleId = foreignRule.id;

        await expect(getCrmAutomationRule(foreign, fixture.ruleId)).rejects.toThrow('Rule not found.');
        expect((await listCrmAutomationRules(foreign)).rules.map((r) => r.id)).toEqual([foreignRule.id]);
        await expect(listCrmAutomationRules(await ctxOf(T2, user.owner2))).rejects.toThrow();
        await expect(previewCrmAutomationRule(foreign, { ruleId: fixture.ruleId })).rejects.toThrow('Rule not found.');

        await sweepCrmAutomationRules(T1);
        await sweepCrmAutomationRules(T3);
        const events = takeEvents();
        const inT1 = events.filter((e) => e.tenantId === T1);
        const inT3 = events.filter((e) => e.tenantId === T3);
        expect(inT1.map(eventDeal)).toEqual([ours]);
        expect(inT3.map(eventDeal)).toEqual([theirs]);

        // An event in the other workspace naming this workspace's rule fires nothing.
        const crossed: AutomationEventDispatchPayload = {
            ...inT3[0],
            event: { ...inT3[0].event, stableKey: `crossed-${SUITE}`, data: { ...inT3[0].event.data, automationRuleId: fixture.ruleId } },
        };
        expect((await runAutomationEventDispatch(crossed)).rulesConsidered).toBe(0);

        // The other organization's grant is withdrawn between the sweep and the dispatch.
        await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: orgId[ORG_C] } });
        const [mine, revoked] = await Promise.all([runAutomationEventDispatch(inT1[0]), runAutomationEventDispatch(inT3[0])]);
        expect(mine.executionsFailed).toBe(0);
        expect(revoked.executionsFailed).toBe(1);
        expect(await firingsOf(fixture.ruleId, ours)).toHaveLength(1);
        expect(await firingsOf(foreignRule.id)).toHaveLength(0);
        expect(await prisma.task.count({ where: { tenantId: T3 } })).toBe(0);
        const failed = await prisma.automationExecution.findFirstOrThrow({ where: { tenantId: T3, ruleId: foreignRule.id } });
        expect(failed.status).toBe('FAILED');
        expect(failed.errorMessage).toMatch(/^MODULE_NOT_HELD/);
        expect((await sweepCrmAutomationRules(T3)).rules).toEqual([]);
    });
});

describe('the legacy product', () => {
    it('never lists, edits or subscribes to a CRM rule', async () => {
        const owner = await ctxOf(T1, user.owner);
        const legacy = await listAutomationRules(owner);
        expect(legacy.map((r) => r.id)).not.toContain(fixture.ruleId);
        await expect(
            createAutomationRule(owner, {
                name: `Mine ${SUITE}`,
                triggerEvent: 'CRM_DEAL_IDLE',
                actionType: 'WEBHOOK',
                actionConfig: { url: 'https://example.test/hook', method: 'POST' },
            } as Parameters<typeof createAutomationRule>[1]),
        ).rejects.toThrow(/MODULE_EVENT_OWN_RULES/);
    });
});

describe('the database', () => {
    it('keeps revisions, runs and firings as written, and a CRM rule’s trigger, action and author', async () => {
        const [firing] = await firingsOf(fixture.ruleId);
        await expect(
            asAppUser(T1, 'CRM', (tx) => tx.$executeRaw`UPDATE "CrmAutomationFiring" SET "executionId" = NULL WHERE "id" = ${firing.id}`),
        ).rejects.toThrow();
        await expect(
            asAppUser(T1, 'CRM', (tx) => tx.$executeRaw`DELETE FROM "CrmAutomationRuleRevision" WHERE "automationRuleId" = ${fixture.ruleId}`),
        ).rejects.toThrow();
        await expect(prisma.$executeRaw`UPDATE "CrmAutomationRun" SET "eventsEmitted" = 0 WHERE "automationRuleId" = ${fixture.ruleId}`).rejects.toThrow(
            /CRM_WRITTEN_ONCE/,
        );
        await expect(prisma.$executeRaw`UPDATE "AutomationRule" SET "triggerEvent" = 'RISK_CREATED' WHERE "id" = ${fixture.ruleId}`).rejects.toThrow(
            /AUTOMATION_MODULE_RULE_CONFIG_FROZEN/,
        );
        await expect(prisma.$executeRaw`UPDATE "AutomationRule" SET "sourceModule" = NULL WHERE "id" = ${fixture.ruleId}`).rejects.toThrow(
            /AUTOMATION_RULE_SOURCE_MODULE_FROZEN/,
        );
        await expect(
            prisma.$executeRaw`UPDATE "AutomationRule" SET "nextRuleId" = ${fixture.foreignRuleId} WHERE "id" = ${fixture.ruleId}`,
        ).rejects.toThrow();
        const latest = await prisma.crmAutomationRuleRevision.findFirstOrThrow({
            where: { automationRuleId: fixture.ruleId },
            orderBy: { revision: 'desc' },
        });
        await expect(
            prisma.crmAutomationRuleRevision.create({
                data: { ...latest, id: undefined, revision: latest.revision + 2, createdAt: undefined },
            }),
        ).rejects.toThrow(/CRM_AUTOMATION_REVISION_ORDER/);
        // A transaction that does not bind CRM sees no CRM rule, and no execution of one.
        const hidden = await asAppUser(T1, '', async (tx) => ({
            rules: await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "AutomationRule" WHERE "sourceModule" = 'CRM'`,
            executions: await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "AutomationExecution" WHERE "ruleId" = ${fixture.ruleId}`,
        }));
        expect(Number(hidden.rules[0].n)).toBe(0);
        expect(Number(hidden.executions[0].n)).toBe(0);
        const shown = await asAppUser(T1, 'CRM', (tx) =>
            tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "AutomationRule" WHERE "sourceModule" = 'CRM'`,
        );
        expect(Number(shown[0].n)).toBe(1);
    });
});
