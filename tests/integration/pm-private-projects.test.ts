/**
 * A private project, read by those who are not in it (Islestone module 8.4b;
 * Islestone's roadmap 8.4, same licensor), against a real database, as `app_user`.
 *
 * The canary (`pm-project-canary.test.ts`) holds that no read says a word or an id of
 * it. What is here is what a missing word does not show: the constructs of the
 * migration, who is in a project through a purge and a removal, that a rule, a webhook
 * and a schedule of the whole workspace do not hear it while its own do, that what
 * somebody may not see is counted and put back where it stood, and the act that
 * finishes the bells of whoever loses a project.
 *
 * Who is in a project is written here as rows, since these reads must hold whatever
 * wrote them; the acts that do are `pm-project-access.test.ts`'s (8.4d).
 */
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@prisma/client';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { fromEpochDay, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { UNSEEN_PROJECT } from '@/app-layer/domain/pm/unseen-projects';
import { openProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import { getAutomationExecution, dryRunAutomationRule, runAutomationRuleByHand } from '@/app-layer/usecases/pm/automation-execution';
import { handleAutomationEvent } from '@/app-layer/usecases/pm/automation-engine';
import { getAutomationRule, updateAutomationRule } from '@/app-layer/usecases/pm/automation-rule';
import { fireDateRules } from '@/app-layer/usecases/pm/automation-schedule';
import { finishBellsOfProject } from '@/app-layer/usecases/pm/bell-projects';
import { getBillableRates, removeBillableRate } from '@/app-layer/usecases/pm/billable-rate';
import { createDashboard, getDashboard, setDashboardWidgets } from '@/app-layer/usecases/pm/dashboard';
import { readPmExportPage } from '@/app-layer/usecases/pm/owner-export';
import { createSavedView, getSavedView, updateSavedView } from '@/app-layer/usecases/pm/saved-view';
import { getStatusReport } from '@/app-layer/usecases/pm/status-report';
import { updateTeam } from '@/app-layer/usecases/pm/team';
import { getRunningTimer, getTimeWeek } from '@/app-layer/usecases/pm/time-entry';
import { approveTimesheet, getTimesheet } from '@/app-layer/usecases/pm/timesheet';
import { getWebhookDelivery, listWebhookDeliveries, listWebhooks, sendDeliveryAgain } from '@/app-layer/usecases/pm/webhook';
import { queueWebhookDeliveriesForEvent, type WebhookSourceEvent } from '@/app-layer/usecases/pm/webhook-delivery';
import { deliveriesOutside } from '@/app-layer/usecases/pm/webhook-sight';
import { createWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { getWorkItemActivity } from '@/app-layer/usecases/pm/work-item-collab';
import { createWorkflowState, deleteWorkflowState } from '@/app-layer/usecases/pm/workflow-state';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { purgeWorkspaceWorkItems, WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { listWorkImports } from '@/app-layer/usecases/pm/work-import';
import { getWorkload, getWorkloadCell } from '@/app-layer/usecases/pm/workload';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { env } from '@/env';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { encryptField, hashForLookup } from '@/lib/security/encryption';

import { prismaTestClient } from '../helpers/db';
import { PmCanaryWorld } from '../helpers/pm-canary-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const DAY = 86_400_000;

/** Why a call was refused: its reason, or its status. */
const refusal = (p: Promise<unknown>) => p.then(() => 'done', (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? e.status ?? e.message);

describeFn('a private project, and who is not in it', () => {
    const w = new PmCanaryWorld(prisma);
    let system: RequestContext;
    /** The Monday two weeks on, whatever today is, and what is planned in its week. */
    const week = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - ((new Date().getUTCDay() + 6) % 7) + 14)).toISOString().slice(0, 10);

    /** An item of either project, with a value for the field both ask of every item. */
    const item = async (of: 'open' | 'marked', over: Record<string, unknown> = {}): Promise<string> =>
        (await createWorkItem(w.as('owner'), { projectId: w[of].projectId!, typeId: w.typeId, title: `${of} item`, customFields: { [w[of].fieldId!]: 'given' }, ...over } as never)).id;
    const put = (projectId: string, userId: string) => prisma.projectMember.create({ data: { tenantId: w.tenantId, projectId, userId, addedById: w.users.owner } });
    const takeOut = (projectId: string, userId: string) => prisma.projectMember.deleteMany({ where: { projectId, userId } });
    const sealed = (value: unknown) => encryptField(JSON.stringify(value));
    const rule = (over: Partial<Prisma.PmAutomationRuleUncheckedCreateInput> = {}) =>
        prisma.pmAutomationRule.create({
            data: {
                tenantId: w.tenantId, name: `Rule ${randomUUID().slice(0, 6)}`, status: 'ENABLED', triggerEvent: 'WORK_ITEM_CREATED', actionType: 'ADD_COMMENT', actionConfigJson: sealed({ body: 'Seen' }),
                createdByUserId: w.users.owner, updatedByUserId: w.users.owner, ...over,
            },
        });
    const webhook = (projectId: string | null, eventNames: string[]) =>
        prisma.webhook.create({
            data: { tenantId: w.tenantId, projectId, name: `Hook ${randomUUID().slice(0, 6)}`, urlEncrypted: encryptField('https://hooks.example.com/x'), urlHost: 'hooks.example.com', signingSecretEncrypted: encryptField('made-up'), eventNames, createdByUserId: w.users.owner, updatedByUserId: w.users.owner } as never,
        });
    const created = (id: string, projectId: string, data: Record<string, unknown> = {}): WebhookSourceEvent => ({
        event: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: id, projectId, stableKey: randomUUID(), actorUserId: w.users.owner, actorType: 'USER', data: { projectId, ...data }, occurredAt: new Date(),
    });

    beforeAll(async () => {
        await w.build();
        await updateTeam(w.as('owner'), w.teamId, { estimateUnit: 'HOURS' });
        for (const [of, estimateMinutes] of [['open', 120], ['marked', 90]] as const) await item(of, { assigneeId: w.users.member, startDate: week, dueDate: week, estimateMinutes });
        await w.makePrivate();
        system = await buildTenantSystemJobContext({ tenantId: w.tenantId, tenantSlug: w.tenantId, job: 'pm-private-projects-test', discriminator: 'x' });
    });
    afterAll(async () => {
        await w.end();
        await prisma.$disconnect();
    });

    describe('the migration', () => {
        it('makes no project private, and asks an index of the private ones alone', async () => {
            const [column] = await prisma.$queryRaw<Array<{ def: string; nullable: string }>>`
                SELECT column_default::text AS def, is_nullable::text AS nullable FROM information_schema.columns WHERE table_schema = 'pm' AND table_name = 'Project' AND column_name = 'isPrivate'`;
            expect(column).toEqual({ def: 'false', nullable: 'NO' });
            const [index] = await prisma.$queryRaw<Array<{ def: string }>>`SELECT indexdef::text AS def FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'Project_private'`;
            expect(index!.def).toMatch(/\("tenantId", id\) WHERE "isPrivate"$/);
        });

        it('is asked through that index, so that a workspace with none pays for one read of nothing', async () => {
            const owner = w.as('owner');
            const scans = await runInPmReadContext(owner, async (db) => {
                // The table is a page long here, which a scan of it would answer as well, and
                // so would a bitmap of any other index that begins with the workspace: which
                // of them costs least depends on what other suites left in the table. Between
                // plain reads of an index this one always wins, because its rows are private
                // already and need no look at `isPrivate`.
                await db.$executeRaw`SET LOCAL enable_seqscan = off`;
                await db.$executeRaw`SET LOCAL enable_bitmapscan = off`;
                const used = async () => Number((await db.$queryRaw<Array<{ n: bigint }>>`SELECT pg_stat_get_xact_numscans('pm."Project_private"'::regclass) AS n`)[0]!.n);
                const before = await used();
                await ProjectAccessRepository.accessOf(db, w.tenantId, []);
                return (await used()) - before;
            });
            expect(scans).toBeGreaterThan(0);
        });

        it('lets a row of people be put in and taken out, and never changed', async () => {
            const [may] = await prisma.$queryRaw<Array<Record<string, boolean>>>`
                SELECT has_table_privilege('app_user', 'pm."ProjectMember"', 'SELECT') AS "read", has_table_privilege('app_user', 'pm."ProjectMember"', 'INSERT') AS "put",
                       has_table_privilege('app_user', 'pm."ProjectMember"', 'DELETE') AS "take", has_table_privilege('app_user', 'pm."ProjectMember"', 'UPDATE') AS "change",
                       has_table_privilege('app_user', 'pm."ProjectMember"', 'TRUNCATE') AS "empty"`;
            expect(may).toEqual({ read: true, put: true, take: true, change: false, empty: false });
        });

        it('shows its rows to their own workspace, with the module, and to no other', async () => {
            const where = { projectId: w.marked.projectId! };
            const seen = (ctx: RequestContext) => runInPmContext(ctx, (db) => db.projectMember.count({ where }));
            const owner = w.as('owner');
            expect(await seen(owner)).toBe(1);
            expect(await seen({ ...owner, heldModules: [] })).toBe(0);
            expect(await seen({ ...owner, tenantId: 'another', tenantSlug: 'another' })).toBe(0);
            await expect(runInPmContext({ ...owner, tenantId: 'another', tenantSlug: 'another' }, (db) => db.projectMember.create({ data: { tenantId: w.tenantId, ...where, userId: w.users.admin, addedById: w.users.owner } }))).rejects.toThrow(/row-level security/);
        });

        it('holds members of the workspace alone', async () => {
            await expect(put(w.marked.projectId!, 'nobody')).rejects.toThrow(/ProjectMember_tenantId_userId_fkey|Foreign key/);
        });
    });

    describe('who is in it', () => {
        const access = (who: readonly string[], among?: readonly string[]) => runInPmReadContext(w.as('owner'), (db) => ProjectAccessRepository.accessOf(db, w.tenantId, who, among));

        it('answers the private projects, who of those asked about is in each, and every project', async () => {
            const { insider, member } = w.users;
            const all = await access([insider, member]);
            expect(all.privateIds).toEqual([w.marked.projectId]);
            expect([...all.peopleIn].map(([id, people]) => [id, [...people]])).toEqual([[w.marked.projectId, [insider]]]);
            expect(all.allIds).toEqual([w.open.projectId!, w.marked.projectId!].sort());
        });

        it('answers of the projects asked about alone', async () => {
            const { insider } = w.users;
            expect(await access([insider], [w.open.projectId!])).toEqual({ privateIds: [], peopleIn: new Map(), allIds: [] });
            const one = await access([insider], [w.marked.projectId!]);
            expect([one.privateIds, one.allIds]).toEqual([[w.marked.projectId], [w.marked.projectId]]);
        });

        it('gives everybody but an Owner and those in it the other projects, and everybody everything once it is open', async () => {
            const sight = (who: 'owner' | 'admin' | 'member' | 'insider') => runInPmReadContext(w.as(who), (db) => visibleProjects(w.as(who), db));
            expect((await sight('owner')).kind).toBe('ALL');
            // In every private project there is: nothing to leave out, so every query stays the one it was.
            expect((await sight('insider')).kind).toBe('ALL');
            for (const who of ['admin', 'member'] as const) expect(await sight(who)).toEqual({ kind: 'GRANTED', projectIds: [w.open.projectId] });
            await prisma.project.update({ where: { id: w.marked.projectId! }, data: { isPrivate: false } });
            expect((await sight('member')).kind).toBe('ALL');
            await prisma.project.update({ where: { id: w.marked.projectId! }, data: { isPrivate: true } });
        });

        it('stays with what a purge leaves of a project, so that its name reaches nobody new', async () => {
            const { id } = await prisma.project.create({ data: { tenantId: w.tenantId, teamId: w.teamId, name: 'Closed long ago', keyPrefix: 'LONGAGO', isPrivate: true, deletedAt: new Date(Date.now() - (WORK_ITEM_PURGE_DAYS + 1) * DAY) } });
            await put(id, w.users.insider);
            expect(await purgeWorkspaceWorkItems(system)).toMatchObject({ projects: 1 });
            // Nothing names it, so it goes whole; one that hours name leaves its row.
            expect(await prisma.project.count({ where: { id } })).toBe(0);
            expect(await prisma.projectMember.count({ where: { projectId: id } })).toBe(0);

            const kept = await prisma.project.create({ data: { tenantId: w.tenantId, teamId: w.teamId, name: 'Closed with hours', keyPrefix: 'WITHHOURS', isPrivate: true, deletedAt: new Date(Date.now() - (WORK_ITEM_PURGE_DAYS + 1) * DAY) } });
            await put(kept.id, w.users.insider);
            await prisma.timeEntry.create({ data: { tenantId: w.tenantId, userId: w.users.insider, projectId: kept.id, createdByUserId: w.users.insider, workDate: new Date('2026-01-05T00:00:00.000Z'), minutes: 60, source: 'MANUAL', billable: false } });
            await purgeWorkspaceWorkItems(system);
            expect(await prisma.project.findUniqueOrThrow({ where: { id: kept.id }, select: { isPrivate: true, purgedAt: true, people: { select: { userId: true } } } })).toEqual({ isPrivate: true, purgedAt: expect.any(Date), people: [{ userId: w.users.insider }] });
            await prisma.timeEntry.deleteMany({ where: { projectId: kept.id } });
            await prisma.project.delete({ where: { id: kept.id } });
        });

        it('ends with somebody\'s membership, in every project, and the log says of how many', async () => {
            const email = `leaver-${w.tenantId}@example.com`;
            const leaver = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'The leaver' } })).id;
            const membership = await prisma.tenantMembership.create({ data: { tenantId: w.tenantId, userId: leaver, role: 'EDITOR' } });
            for (const id of [w.open.projectId!, w.marked.projectId!]) await put(id, leaver);
            await removeTenantMember(w.as('owner'), { membershipId: membership.id });
            expect(await prisma.projectMember.count({ where: { userId: leaver } })).toBe(0);
            const [entry] = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action: 'PROJECT_MEMBERS_REMOVED_ON_MEMBER_REMOVAL' } });
            expect(entry).toMatchObject({ entityId: membership.id, metadataJson: { targetUserId: leaver, projectCount: 2 } });
        });

        it('is part of the Owners\' export', async () => {
            const owner = w.as('owner');
            const { rows } = await runInPmReadContext(owner, (db) => readPmExportPage(db, { tenantId: w.tenantId, userId: owner.userId }, 'projects', null, 200));
            expect(rows.find((r) => r.id === w.marked.projectId)).toMatchObject({ isPrivate: true, people: [{ userId: w.users.insider }] });
            expect(rows.find((r) => r.id === w.open.projectId)).toMatchObject({ isPrivate: false });
        });
    });

    describe('what the whole workspace hears', () => {
        const runs = (ruleId: string) => prisma.pmAutomationExecution.count({ where: { tenantId: w.tenantId, ruleId } });
        const handle = async (entityId: string) => handleAutomationEvent(w.tenantId, (await prisma.automationEvent.findFirstOrThrow({ where: { tenantId: w.tenantId, entityId, event: 'WORK_ITEM_CREATED' } })).id);

        it('a rule of the workspace runs on no event of it, and the project\'s own does', async () => {
            const [whole, own, others] = [await rule(), await rule({ projectId: w.marked.projectId! }), await rule({ projectId: w.open.projectId! })];
            await handle(await item('marked'));
            expect([await runs(whole.id), await runs(own.id), await runs(others.id)]).toEqual([0, 1, 0]);
            await handle(await item('open'));
            expect([await runs(whole.id), await runs(own.id), await runs(others.id)]).toEqual([1, 1, 1]);
        });

        it('a rule that runs on an earlier item skips one that has moved there since', async () => {
            const id = await item('open');
            await moveWorkItemToProject(w.as('owner'), id, { projectId: w.marked.projectId!, confirmWhoSees: true });
            const whole = await rule();
            await handle(id);
            expect(await prisma.pmAutomationExecution.findMany({ where: { ruleId: whole.id }, select: { status: true, failureReason: true } })).toEqual([{ status: 'SKIPPED', failureReason: 'OUT_OF_SCOPE' }]);
        });

        it('"Run now" and "Test" say so, and find nothing for somebody who does not see the item', async () => {
            const [whole, own] = [await rule(), await rule({ projectId: w.marked.projectId! })];
            const workItemId = w.marked.workItemId!;
            const [owner, admin] = [w.as('owner'), w.as('admin')];
            expect(await refusal(runAutomationRuleByHand(owner, whole.id, { workItemId }))).toBe('OUT_OF_SCOPE');
            expect(await dryRunAutomationRule(owner, whole.id, { workItemId })).toMatchObject({ outOfScope: true, wouldAct: false, reason: 'OUT_OF_SCOPE' });
            expect(await dryRunAutomationRule(owner, own.id, { workItemId })).toMatchObject({ outOfScope: false, wouldAct: true });
            expect(await refusal(runAutomationRuleByHand(admin, whole.id, { workItemId }))).toBe(404);
            expect(await refusal(runAutomationRuleByHand(admin, own.id, { workItemId }))).toBe(404);
        });

        it('a date rule of the workspace leaves its items out, and the project\'s own takes them', async () => {
            await prisma.pmAutomationRule.updateMany({ where: { tenantId: w.tenantId }, data: { status: 'DISABLED' } });
            const today = new Date(fromEpochDay(todayIn(env.NOTIFICATIONS_TZ, new Date())));
            const due = { open: await item('open'), marked: await item('marked') };
            await prisma.workItem.updateMany({ where: { id: { in: Object.values(due) } }, data: { dueDate: today, startDate: null } });
            const onTheDay = { triggerEvent: 'WORK_ITEM_DUE', scheduleConfigJson: { kind: 'DATE', offsetDays: 0 } };
            const [whole, own] = [await rule(onTheDay as never), await rule({ ...onTheDay, projectId: w.marked.projectId! } as never)];
            await fireDateRules(system);
            const fired = await prisma.automationEvent.findMany({ where: { tenantId: w.tenantId, event: 'WORK_ITEM_DUE' }, select: { targetRuleId: true, entityId: true, projectId: true } });
            const heard = (ruleId: string) => fired.filter((e) => e.targetRuleId === ruleId);
            for (const [ruleId, of] of [[whole.id, 'open'], [own.id, 'marked']] as const) {
                expect([of, ...new Set(heard(ruleId).map((e) => e.projectId))]).toEqual([of, w[of].projectId]);
                expect(heard(ruleId).map((e) => e.entityId)).toContain(due[of]);
            }
        });

        it('a webhook of the workspace hears nothing of it, and the project\'s own does', async () => {
            const [whole, own] = [await webhook(null, ['WORK_ITEM_CREATED']), await webhook(w.marked.projectId!, ['WORK_ITEM_CREATED'])];
            const heard = (webhookId: string) => prisma.webhookDelivery.count({ where: { webhookId } });
            await queueWebhookDeliveriesForEvent(system, created(w.marked.workItemId!, w.marked.projectId!));
            expect([await heard(whole.id), await heard(own.id)]).toEqual([0, 1]);
            await queueWebhookDeliveriesForEvent(system, created(w.open.workItemId!, w.open.projectId!));
            expect([await heard(whole.id), await heard(own.id)]).toEqual([1, 1]);
        });

        it('an item that came out of it is told of without saying where from', async () => {
            const [whole, onMove] = [await webhook(null, ['WORK_ITEM_MOVED']), await rule({ triggerEvent: 'WORK_ITEM_MOVED' })];
            const id = await item('marked');
            await moveWorkItemToProject(w.as('owner'), id, { projectId: w.open.projectId!, confirmWhoSees: true });
            const event = await prisma.automationEvent.findFirstOrThrow({ where: { tenantId: w.tenantId, entityId: id, event: 'WORK_ITEM_MOVED' } });
            await handleAutomationEvent(w.tenantId, event.id);
            const delivery = await prisma.webhookDelivery.findFirstOrThrow({ where: { webhookId: whole.id }, select: { id: true } });
            const sent = (await getWebhookDelivery(w.as('owner'), delivery.id)).payload as { data: Record<string, unknown> };
            // Not even to an Owner: it is what left the workspace.
            expect(sent.data).toMatchObject({ fromProjectId: UNSEEN_PROJECT, toProjectId: w.open.projectId });
            const run = await prisma.pmAutomationExecution.findFirstOrThrow({ where: { ruleId: onMove.id }, select: { id: true } });
            const from = async (who: 'admin' | 'insider') => ((await getAutomationExecution(w.as(who), run.id)).payload as { data: Record<string, unknown> }).data.fromProjectId;
            expect(await from('admin')).toBe(UNSEEN_PROJECT);
            await put(w.marked.projectId!, w.users.admin);
            expect(await from('admin')).toBe(w.marked.projectId);
            await takeOut(w.marked.projectId!, w.users.admin);
        });

        it('an item that came out of it says that a rule was at work on it, and not what the project calls the rule', async () => {
            const [id, its] = [await item('marked'), await rule({ projectId: w.marked.projectId, name: 'Tender deadline' })];
            await updateWorkItem({ ...w.as('owner'), pmVia: { via: 'automation', ruleId: its.id, executionId: 'execution' } } as never, id, { title: 'Girder' } as never, 1);
            await moveWorkItemToProject(w.as('owner'), id, { projectId: w.open.projectId!, confirmWhoSees: true });
            const behind = async (who: 'admin' | 'insider') => (await getWorkItemActivity(w.as(who), id)).items.flatMap((e) => ('automation' in e && e.automation ? [[e.automation.name, e.automation.linkable]] : []));
            expect((await behind('insider')).map(([name]) => name)).toEqual(['Tender deadline']);
            expect(await behind('admin')).toEqual([[null, false]]);
        });
    });

    describe('what was said while it was open', () => {
        it('a delivery about it says so and no more, and is not sent again', async () => {
            const hook = await webhook(null, ['WORK_ITEM_CREATED']);
            await prisma.project.update({ where: { id: w.marked.projectId! }, data: { isPrivate: false } });
            for (const of of ['open', 'marked'] as const) await queueWebhookDeliveriesForEvent(system, created(w[of].workItemId!, w[of].projectId!));
            await prisma.project.update({ where: { id: w.marked.projectId! }, data: { isPrivate: true } });
            await prisma.webhookDelivery.updateMany({ where: { webhookId: hook.id }, data: { status: 'FAILED', finishedAt: new Date(), nextAttemptAt: null } });
            const rows = await runInPmReadContext(w.as('owner'), (db) => db.webhookDelivery.findMany({ where: { webhookId: hook.id }, select: { id: true, payloadJson: true, entityId: true } }));
            const about = rows.find((r) => r.entityId === w.marked.workItemId)!;
            const admin = w.as('admin');
            const outside = (who: RequestContext) => runInPmReadContext(who, async (db) => [...(await deliveriesOutside(db, who, await visibleProjects(who, db), rows))]);
            expect([await outside(admin), await outside(w.as('owner'))]).toEqual([[about.id], []]);

            const { items: deliveries } = await listWebhookDeliveries(admin, hook.id, {} as never);
            expect(deliveries.map((d) => [d.id === about.id, d.unseen, d.entityId === null])).toEqual(expect.arrayContaining([[true, true, true], [false, false, false]]));
            expect((await getWebhookDelivery(admin, about.id)).payload).toBeNull();
            expect(JSON.stringify((await getWebhookDelivery(w.as('owner'), about.id)).payload)).toContain(w.marked.workItemId);
            for (const who of ['admin', 'owner'] as const) expect([who, await refusal(sendDeliveryAgain(w.as(who), about.id))]).toEqual([who, 'PROJECT_PRIVATE']);
        });

        it('a filed report keeps what it was filed with, and tells each reader what they may see', async () => {
            const id = w.shared.blockedReportId!;
            const row = () => prisma.statusReport.findUniqueOrThrow({ where: { id }, select: { factsJson: true, contentHash: true } });
            const before = await row();
            const [owner, admin] = [await getStatusReport(w.as('owner'), id), await getStatusReport(w.as('admin'), id)];
            const blockers = (r: typeof owner) => r.facts.blocked!.items.map((i) => [i.blockers.length, i.hiddenBlockers]);
            expect(blockers(owner)).toContainEqual([1, 0]);
            expect(blockers(admin)).toContainEqual([0, 1]);
            expect(admin.facts.blocked!.total).toBe(owner.facts.blocked!.total);
            expect(await row()).toEqual(before);
        });
    });

    describe('a setting that names it', () => {
        const names = (config: unknown) => JSON.stringify(config).includes(w.marked.projectId!);
        const stored = async (read: Promise<{ configJson: unknown } | null>) => (await read)!.configJson;

        it('a shared view reads as naming a project that is not there, and keeps it through a save', async () => {
            const [admin, owner] = [w.as('admin'), w.as('owner')];
            await put(w.marked.projectId!, admin.userId);
            const { id } = await createSavedView(admin, { name: 'Mine', visibility: 'SHARED', projectId: null, layout: 'LIST', config: { filters: { projectId: [w.open.projectId!, w.marked.projectId!] }, sort: 'manual', laneBy: 'none' } } as never);
            await takeOut(w.marked.projectId!, admin.userId);
            const seen = await getSavedView(admin, id);
            expect([names(seen), JSON.stringify(seen).includes(UNSEEN_PROJECT), names(await getSavedView(owner, id))]).toEqual([false, true, true]);
            await updateSavedView(admin, id, { config: seen.config } as never);
            const after = await stored(prisma.savedView.findUnique({ where: { id }, select: { configJson: true } }));
            expect([names(after), JSON.stringify(after).includes(UNSEEN_PROJECT)]).toEqual([true, false]);
        });

        it('a dashboard the same, for whoever made it and has left the project since', async () => {
            const admin = w.as('admin');
            await put(w.marked.projectId!, admin.userId);
            const { id, version } = await createDashboard(admin, { name: 'Mine', visibility: 'SHARED' });
            const config = { scope: { filters: { projectId: [w.open.projectId!, w.marked.projectId!] } }, window: { kind: 'weeks', weeks: 4 } };
            await setDashboardWidgets(admin, id, [{ type: 'COUNTS', title: null, position: { x: 0, y: 0 }, size: { w: 4, h: 4 }, config }] as never, version);
            await takeOut(w.marked.projectId!, admin.userId);
            expect(names(await getDashboard(w.as('owner'), id))).toBe(true);
            const seen = await getDashboard(admin, id);
            expect([names(seen), JSON.stringify(seen).includes(UNSEEN_PROJECT)]).toEqual([false, true]);
            await setDashboardWidgets(admin, id, seen.widgets.map(({ shape, ...widget }) => ({ ...widget, config: shape!.config })) as never, seen.version);
            const after = await prisma.dashboardWidget.findMany({ where: { dashboardId: id }, select: { configJson: true } });
            expect([names(after), JSON.stringify(after).includes(UNSEEN_PROJECT)]).toEqual([true, false]);
        });

        it('a rule the same, and its condition is kept through a save of something else', async () => {
            const { id, version } = await rule({ status: 'DISABLED', conditionJson: { projectId: [w.open.projectId!, w.marked.projectId!] } });
            const admin = w.as('admin');
            const seen = await getAutomationRule(admin, id);
            expect([names(seen), JSON.stringify(seen).includes(UNSEEN_PROJECT)]).toEqual([false, true]);
            await updateAutomationRule(admin, id, { name: 'Renamed', conditions: seen.conditions } as never, version);
            const { name, conditionJson } = await prisma.pmAutomationRule.findUniqueOrThrow({ where: { id } });
            expect([name, names(conditionJson), JSON.stringify(conditionJson).includes(UNSEEN_PROJECT)]).toEqual(['Renamed', true, false]);
        });

        it('a project\'s rate is listed to those who see it, and removed by them', async () => {
            const { rates } = await getBillableRates(w.as('owner'));
            const [ofMarked, ofOpen] = [w.marked, w.open].map((p) => rates.find((r) => r.projectId === p.projectId)!);
            const listed = (await getBillableRates(w.as('admin'))).rates.map((r) => r.id);
            expect([listed.includes(ofMarked!.id), listed.includes(ofOpen!.id)]).toEqual([false, true]);
            expect(await refusal(removeBillableRate(w.as('admin'), ofMarked!.id))).toBe(404);
        });
    });

    describe('hours', () => {
        const HIDDEN = { workItemId: null, projectId: null, description: null };

        it('a week adds up, and says nothing of what was on it: to who approves it, and to who worked it', async () => {
            const monday = w.monday().toISOString().slice(0, 10);
            const [admin, member] = [w.as('admin'), w.as('member')];
            const sheet = await getTimesheet(admin, w.shared.timesheetId!);
            const own = await getTimeWeek(member, { week: monday });
            for (const { entries, dayTotals } of [sheet, own]) {
                expect(entries).toHaveLength(2);
                expect(entries).toContainEqual(expect.objectContaining({ ...HIDDEN, minutes: 30, billable: true, item: { kind: 'hidden' } }));
                expect(entries).toContainEqual(expect.objectContaining({ projectId: w.open.projectId, item: expect.objectContaining({ kind: 'visible' }) }));
                expect(dayTotals.reduce((sum, d) => sum + d.minutes, 0)).toBe(60);
            }
            expect(await getRunningTimer(member)).toMatchObject({ timer: { entry: HIDDEN, item: { kind: 'hidden' } } });
            expect((await getTimesheet(w.as('owner'), w.shared.timesheetId!)).entries.every((e) => e.item.kind === 'visible')).toBe(true);
            expect(await approveTimesheet(admin, w.shared.timesheetId!)).toMatchObject({ status: 'APPROVED' });
        });

        it('the workload counts work it may not name, as one line', async () => {
            const cell = (who: 'admin' | 'owner') => getWorkloadCell(w.as(who), { userId: w.users.member, week });
            const [admin, owner] = [await cell('admin'), await cell('owner')];
            expect([admin.allocatedMinutes, admin.otherProjectsMinutes, admin.items.map((i) => i.minutes)]).toEqual([210, 90, [120]]);
            expect([owner.allocatedMinutes, owner.otherProjectsMinutes, owner.items.map((i) => i.minutes).sort((a, b) => a - b)]).toEqual([210, 0, [90, 120]]);
            const row = async (query: Record<string, unknown>) => (await getWorkload(w.as('admin'), { from: week, weeks: 1, ...query } as never)).people.find((p) => p.userId === w.users.member)!;
            expect((await row({})).allocated).toEqual([210]);
            expect((await row({ projectId: w.open.projectId })).share).toEqual([120]);
        });
    });

    describe('those who lose it', () => {
        it('have every bell that speaks of it finished, once, and keep the others', async () => {
            const { member, insider } = w.users;
            const kept = { tenantId: w.tenantId, userId: member, archivedAt: null };
            const named = await prisma.notification.findMany({ where: kept });
            expect(named.length).toBeGreaterThan(4);
            const finished = await finishBellsOfProject(system, w.marked.projectId!, [member]);
            expect(finished).toBeGreaterThan(2);
            const left = await prisma.notification.findMany({ where: kept });
            expect(left).toHaveLength(named.length - finished);
            // What is left says nothing of the project, and the open one's are all there.
            expect(JSON.stringify(left).toLowerCase()).not.toContain('zqxcanary');
            const plain = (rows: ReadonlyArray<{ title: string; linkUrl: string | null }>) => rows.filter((r) => JSON.stringify(r).toLowerCase().includes('qzvplain')).length;
            expect(plain(left)).toBe(plain(named));
            expect(await finishBellsOfProject(system, w.marked.projectId!, [member])).toBe(0);
            expect(await prisma.notification.count({ where: { tenantId: w.tenantId, userId: insider, archivedAt: { not: null } } })).toBe(0);
        });
    });

    it('a state is not deleted under a review it holds there, and says so without the item\'s key or its id', async () => {
        const [owner, admin] = [w.as('owner'), w.as('admin')];
        const type = await prisma.workItemType.create({ data: { tenantId: w.tenantId, name: 'Reviewed', reviewRequiredForDone: true, sortKey: 'zz' } as never });
        const [from, done] = [await createWorkflowState(owner, w.teamId, { name: 'Checking', category: 'STARTED' }), await prisma.workflowState.findFirstOrThrow({ where: { teamId: w.teamId, category: 'DONE', archivedAt: null } })];
        const hold = async (of: 'open' | 'marked') => {
            const id = await item(of, { typeId: type.id, stateId: from.id });
            await setWorkItemReviewSteps(owner, id, { steps: [{ name: 'Site manager', mode: 'ALL', dueInWorkingDays: 2, memberIds: [w.users.insider], recipientListIds: [] }] });
            return prisma.workItem.findUniqueOrThrow({ where: { id }, include: { project: { select: { keyPrefix: true } } } });
        };
        const [seen, unseen] = [await hold('open'), await hold('marked')];
        const said = async (who: RequestContext) => {
            const refused = await deleteWorkflowState(who, w.teamId, from.id, { moveToStateId: done.id }).then(() => null, (e: { message: string; details: unknown }) => e);
            const text = JSON.stringify([refused!.message, refused!.details]);
            return { seen: text.includes(`${seen.project.keyPrefix}-${seen.number}`), unseen: text.includes(unseen.project.keyPrefix) || text.includes(unseen.id), reason: text.includes('REVIEW_INCOMPLETE') };
        };
        expect(await said(owner)).toEqual({ seen: true, unseen: true, reason: true });
        expect(await said(admin)).toEqual({ seen: true, unseen: false, reason: true });
        // With only what they may not see there, it is refused all the same.
        await prisma.workItem.update({ where: { id: seen.id }, data: { stateId: done.id, stateCategory: 'DONE' } });
        expect(await said(admin)).toEqual({ seen: false, unseen: false, reason: true });
    });

    it('an Admin who is in it has its webhooks and imports again', async () => {
        const admin = w.as('admin');
        const seen = async () => [(await listWebhooks(admin)).webhooks.some((h) => h.id === w.marked.webhookId), (await listWorkImports(admin)).some((i) => i.id === w.marked.importId)];
        expect(await seen()).toEqual([false, false]);
        await put(w.marked.projectId!, admin.userId);
        expect(await seen()).toEqual([true, true]);
        await takeOut(w.marked.projectId!, admin.userId);
        expect((await runInPmReadContext(admin, (db: PrismaTx) => openProjects(db, w.tenantId))).kind).toBe('GRANTED');
    });
});
