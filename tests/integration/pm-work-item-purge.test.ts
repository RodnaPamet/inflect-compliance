/**
 * The PM module's nightly jobs (Islestone module A2d): the purge of items and
 * projects deleted past the window, the sort-key rebalance, and the Platform
 * fan-out that enqueues both once a day for every workspace holding PM.
 *
 * The workspace A holds PM (the release flag names it and its organization
 * holds the grant); B is in the same organization but not named by the flag,
 * so it holds nothing and the fan-out never enqueues for it.
 *
 * An answered item that came from intake is purged three ways (A10c1): on its
 * own, with its project, and with its workspace.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

const enqueued: Array<{ name: string; payload: unknown; jobId?: string; delay?: number }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async (name: string, payload: unknown, opts?: { jobId?: string; delay?: number }) => {
        enqueued.push({ name, payload, jobId: opts?.jobId, delay: opts?.delay });
        return { id: opts?.jobId ?? name };
    }),
}));

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject, deleteProject, restoreProject } from '@/app-layer/usecases/pm/project';
import { addQuestionType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { acceptIntakeRequest, sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { createWorkItem, deleteWorkItem, listWorkItems, restoreWorkItem } from '@/app-layer/usecases/pm/work-item';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { getWorkItemReview, respondToReviewStep, sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { SORT_KEY_REBALANCE_LENGTH } from '@/app-layer/domain/pm/fractional-index';
import { runPmSortKeyRebalance, runPmWorkItemPurge } from '@/lib/modules/pm/jobs';
import { delayUntilLocalTime, runModuleMaintenanceDispatch } from '@/app-layer/jobs/module-maintenance-dispatch';
import { env } from '@/env';
import { DAILY_BUCKET_MS, dispatchJobId } from '@/app-layer/jobs/fan-out';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-pg-a-${SUITE}`;
const B = `pm-pg-b-${SUITE}`;
/** These hold PM too, and are emptied by the workspace purge at the end. */
const C = `pm-pg-c-${SUITE}`;
const D = `pm-pg-d-${SUITE}`;
const WORKSPACES = [A, B, C, D];
const ORG = `pm-pg-org-${SUITE}`;
let ownerId = '';
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const DAY = 86_400_000;

function owner(tenantId = A) {
    const moduleRoles = { PM: 'OWNER' };
    return makeRequestContext('OWNER', {
        tenantId,
        tenantSlug: tenantId,
        userId: ownerId,
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
    });
}

/** Move a deletion back past the window, as time passing would. */
async function ageDeletion(where: { id: { in: string[] } }, days: number) {
    await prisma.workItem.updateMany({ where: { tenantId: A, ...where }, data: { deletedAt: new Date(Date.now() - days * DAY) } });
}

describeFn('the PM nightly jobs', () => {
    let teamId = '';
    let typeId = '';
    let questionTypeId = '';

    /** A question somebody sent through intake: accepted into `projectId`, answered by a comment, the comment marked. */
    const answeredRequest = async (projectId: string, title: string, ctx = owner(), typeId = questionTypeId) => {
        await setProjectIntake(ctx, projectId, { enabled: true });
        const fields = [{ id: 'f1', kind: 'SHORT_TEXT', label: 'Area', required: true }];
        const form = await createIntakeForm(ctx, { projectId, name: `Ask ${title}`, definition: { fields } });
        const request = await sendIntakeRequest(ctx, form.id, { title, body: 'When is it due?', answers: { f1: 'Checkout' } });
        const accepted = await acceptIntakeRequest(ctx, request.id, { typeId, dueDate: '2027-02-01', waitingOnUserId: ownerId }, request.version);
        const itemId = accepted.workItemId!;
        const reply = await addComment(ctx, itemId, { body: 'Friday, end of day' });
        await markWorkItemAnswer(ctx, itemId, { commentId: reply.id });
        return { itemId, requestId: request.id, commentId: reply.id };
    };

    /** A review sent and returned: one ended round, and the round planned after it. */
    const returnedReview = async (ctx: ReturnType<typeof owner>, id: string, recipientListIds: string[] = []) => {
        await setWorkItemReviewSteps(ctx, id, { steps: [{ name: 'Check', mode: 'ALL', memberIds: [ownerId], recipientListIds, dueInWorkingDays: 2 }] });
        await sendWorkItemReview(ctx, id);
        const step = (await getWorkItemReview(ctx, id)).rounds[0]!.steps[0]!;
        await respondToReviewStep(ctx, id, step.id, { outcome: 'RETURNED', text: 'Not yet' });
    };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${C},${D}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of WORKSPACES) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const email = `pm-pg-owner-${SUITE}@example.com`;
        ownerId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        for (const tenantId of [A, C, D]) await prisma.tenantMembership.create({ data: { tenantId, userId: ownerId, role: 'OWNER' } });
        const team = await createTeam(owner(), { name: 'Core' });
        teamId = team.id;
        typeId = (await listWorkItemTypes(owner()))[0].id;
        questionTypeId = (await addQuestionType(owner())).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, WORKSPACES);
        await prisma.tenant.updateMany({ where: { id: { in: WORKSPACES } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: WORKSPACES } }, data: { assigneeId: null } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: { in: WORKSPACES } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: WORKSPACES } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: WORKSPACES } } });
        await prisma.tenant.deleteMany({ where: { id: { in: WORKSPACES } } });
        await deleteAuditRowsForUsers(prisma, WORKSPACES.map((t) => `sys_${t}`));
        await prisma.user.deleteMany({ where: { id: { in: WORKSPACES.map((t) => `sys_${t}`) } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, [ownerId]);
        await prisma.user.deleteMany({ where: { id: ownerId } });
        await prisma.$disconnect();
    });

    it('the purge removes items deleted past the window with what hangs off them, and keeps the rest', async () => {
        const ctx = owner();
        const projectId = (await createProject(ctx, { teamId, name: 'Purge', keyPrefix: 'PUR' })).id;
        const parent = await createWorkItem(ctx, { projectId, typeId, title: 'Old parent' });
        const child = await createWorkItem(ctx, { projectId, typeId, title: 'Old child', parentId: parent.id });
        const recent = await createWorkItem(ctx, { projectId, typeId, title: 'Recently deleted' });
        const live = await createWorkItem(ctx, { projectId, typeId, title: 'Live' });
        await addComment(ctx, parent.id, { body: 'A comment the purge takes' });
        await addWorkItemRelation(ctx, live.id, { type: 'RELATES', toId: parent.id });
        // A returned review and the round planned after it (A13a): an ended record goes with its item too.
        await returnedReview(ctx, parent.id);
        await returnedReview(ctx, live.id);
        await deleteWorkItem(ctx, parent.id);
        await deleteWorkItem(ctx, recent.id);
        await ageDeletion({ id: { in: [parent.id, child.id] } }, WORK_ITEM_PURGE_DAYS + 1);
        await ageDeletion({ id: { in: [recent.id] } }, WORK_ITEM_PURGE_DAYS - 1);

        const outcome = await runPmWorkItemPurge({ tenantId: A });

        expect(outcome).toEqual({ items: 2, projects: 0, tombstones: 0 });
        const left = await prisma.workItem.findMany({ where: { tenantId: A, projectId }, select: { id: true } });
        expect(left.map((r) => r.id).sort()).toEqual([recent.id, live.id].sort());
        expect(await prisma.pmComment.count({ where: { tenantId: A, workItemId: parent.id } })).toBe(0);
        for (const [id, rows] of [[parent.id, 0], [live.id, 2]] as const) {
            expect(await prisma.workItemReviewRound.count({ where: { tenantId: A, workItemId: id } })).toBe(rows);
            expect(await prisma.workItemReviewStep.count({ where: { tenantId: A, workItemId: id } })).toBe(rows);
            expect(await prisma.workItemReviewer.count({ where: { tenantId: A, workItemId: id } })).toBe(rows);
        }
        expect(await prisma.workItemRelation.count({ where: { tenantId: A, OR: [{ fromId: parent.id }, { toId: parent.id }] } })).toBe(0);
        const audit = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'WORK_ITEM_PURGED' }, orderBy: { createdAt: 'desc' } });
        expect(audit?.detailsJson).toMatchObject({ category: 'data_lifecycle', operation: 'purged', recordCount: 2, graceDays: WORK_ITEM_PURGE_DAYS });
        // Nothing left past the window: a second run deletes nothing and writes no entry.
        const before = await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_PURGED' } });
        expect(await runPmWorkItemPurge({ tenantId: A })).toEqual({ items: 0, projects: 0, tombstones: 0 });
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_PURGED' } })).toBe(before);
    });

    it('the purge takes an answered item that came from intake, its marked comment with it, and leaves the request', async () => {
        const projectId = (await createProject(owner(), { teamId, name: 'Asked', keyPrefix: 'ASK' })).id;
        const gone = await answeredRequest(projectId, 'Answered and deleted');
        const kept = await answeredRequest(projectId, 'Answered and live');
        await deleteWorkItem(owner(), gone.itemId);
        await ageDeletion({ id: { in: [gone.itemId] } }, WORK_ITEM_PURGE_DAYS + 1);

        expect(await runPmWorkItemPurge({ tenantId: A })).toEqual({ items: 1, projects: 0, tombstones: 0 });

        expect(await prisma.workItem.count({ where: { tenantId: A, id: gone.itemId } })).toBe(0);
        expect(await prisma.pmComment.count({ where: { tenantId: A, workItemId: gone.itemId } })).toBe(0);
        // The request has its own window (`pm-intake-purge`): kept, still naming the item it became.
        expect(await prisma.intakeRequest.findUniqueOrThrow({ where: { id: gone.requestId }, select: { status: true, workItemId: true } })).toEqual({ status: 'ACCEPTED', workItemId: gone.itemId });
        expect(await prisma.workItem.findUniqueOrThrow({ where: { id: kept.itemId }, select: { answerCommentId: true } })).toEqual({ answerCommentId: kept.commentId });
    });

    it('the purge removes a project deleted past the window with all its items, live ones included', async () => {
        const ctx = owner();
        const projectId = (await createProject(ctx, { teamId, name: 'Gone', keyPrefix: 'GON' })).id;
        const items = [];
        for (let i = 0; i < 2; i++) items.push(await createWorkItem(ctx, { projectId, typeId, title: `Item ${i}` }));
        await addComment(ctx, items[0]!.id, { body: 'Goes with the project' });
        const asked = await answeredRequest(projectId, 'Answered in the project');
        await deleteProject(ctx, projectId);
        const kept = (await createProject(ctx, { teamId, name: 'Kept deleted', keyPrefix: 'KEP' })).id;
        await deleteProject(ctx, kept);
        await prisma.project.updateMany({ where: { tenantId: A, id: projectId }, data: { deletedAt: new Date(Date.now() - (WORK_ITEM_PURGE_DAYS + 1) * DAY) } });

        const outcome = await runPmWorkItemPurge({ tenantId: A });

        expect(outcome).toEqual({ items: 3, projects: 1, tombstones: 0 });
        expect(await prisma.project.count({ where: { tenantId: A, id: projectId } })).toBe(0);
        expect(await prisma.workItem.count({ where: { tenantId: A, projectId } })).toBe(0);
        // The project's requests and forms go with it.
        expect(await prisma.pmComment.count({ where: { id: asked.commentId } })).toBe(0);
        expect(await prisma.intakeRequest.count({ where: { tenantId: A, projectId } })).toBe(0);
        expect(await prisma.project.count({ where: { tenantId: A, id: kept } })).toBe(1);
    });

    it('an item restored after the purge read it and before it locked it is kept, and the rest still go', async () => {
        const ctx = owner();
        const projectId = (await createProject(ctx, { teamId, name: 'Raced', keyPrefix: 'RAC' })).id;
        const restored = await createWorkItem(ctx, { projectId, typeId, title: 'Restored in time' });
        const child = await createWorkItem(ctx, { projectId, typeId, title: 'With its sub-item', parentId: restored.id });
        const gone = await createWorkItem(ctx, { projectId, typeId, title: 'Not restored' });
        await addComment(ctx, restored.id, { body: 'Kept with the item' });
        await deleteWorkItem(ctx, restored.id);
        await deleteWorkItem(ctx, gone.id);
        await ageDeletion({ id: { in: [restored.id, child.id, gone.id] } }, WORK_ITEM_PURGE_DAYS + 1);

        const lock = WorkItemRepository.lockPurgeBatch.bind(WorkItemRepository);
        const spy = jest.spyOn(WorkItemRepository, 'lockPurgeBatch').mockImplementationOnce(async (...args) => {
            await restoreWorkItem(ctx, restored.id);
            return lock(...args);
        });
        try {
            expect(await runPmWorkItemPurge({ tenantId: A })).toEqual({ items: 1, projects: 0, tombstones: 0 });
        } finally {
            spy.mockRestore();
        }

        const left = await prisma.workItem.findMany({ where: { tenantId: A, projectId }, select: { id: true, deletedAt: true, parentId: true } });
        expect(left.map((r) => r.id).sort()).toEqual([restored.id, child.id].sort());
        expect(left.every((r) => r.deletedAt === null)).toBe(true);
        expect(left.find((r) => r.id === child.id)?.parentId).toBe(restored.id);
        expect(await prisma.pmComment.count({ where: { tenantId: A, workItemId: restored.id } })).toBe(1);
    });

    it('a project restored after the purge read it keeps its items', async () => {
        const ctx = owner();
        const projectId = (await createProject(ctx, { teamId, name: 'Raced project', keyPrefix: 'RAP' })).id;
        for (let i = 0; i < 2; i++) await createWorkItem(ctx, { projectId, typeId, title: `Item ${i}` });
        await deleteProject(ctx, projectId);
        await prisma.project.updateMany({ where: { tenantId: A, id: projectId }, data: { deletedAt: new Date(Date.now() - (WORK_ITEM_PURGE_DAYS + 1) * DAY) } });

        const read = WorkItemRepository.purgeableProjectIds.bind(WorkItemRepository);
        const spy = jest.spyOn(WorkItemRepository, 'purgeableProjectIds').mockImplementationOnce(async (...args) => {
            const ids = await read(...args);
            // One that is due comes back no more (f5): the restore that is under way began before its last moment.
            await expect(restoreProject(ctx, projectId)).rejects.toMatchObject({ status: 404 });
            await prisma.project.updateMany({ where: { tenantId: A, id: projectId }, data: { deletedAt: new Date() } });
            await restoreProject(ctx, projectId);
            return ids;
        });
        try {
            expect(await runPmWorkItemPurge({ tenantId: A })).toEqual({ items: 0, projects: 0, tombstones: 0 });
        } finally {
            spy.mockRestore();
        }

        expect(await prisma.project.findFirst({ where: { tenantId: A, id: projectId }, select: { deletedAt: true } })).toEqual({ deletedAt: null });
        expect(await prisma.workItem.count({ where: { tenantId: A, projectId } })).toBe(2);
    });

    it('the rebalance rewrites long keys in their order, deleted rows included, and leaves short ones alone', async () => {
        const ctx = owner();
        const projectId = (await createProject(ctx, { teamId, name: 'Order', keyPrefix: 'ORD' })).id;
        const ids: string[] = [];
        for (let i = 0; i < 6; i++) ids.push((await createWorkItem(ctx, { projectId, typeId, title: `Row ${i}` })).id);
        await deleteWorkItem(ctx, ids[2]!);
        // Long keys that keep the creation order, as many placements between neighbours would leave.
        for (const [i, id] of ids.entries()) {
            await prisma.workItem.update({ where: { id }, data: { sortKey: `a${'V'.repeat(SORT_KEY_REBALANCE_LENGTH)}${i}` } });
        }
        const versions = await prisma.workItem.findMany({ where: { id: { in: ids } }, select: { id: true, version: true } });
        const shortProject = (await createProject(ctx, { teamId, name: 'Short', keyPrefix: 'SHO' })).id;
        const short = await createWorkItem(ctx, { projectId: shortProject, typeId, title: 'Untouched' });

        const outcome = await runPmSortKeyRebalance({ tenantId: A });

        expect(outcome).toEqual({ projects: 1, items: 6 });
        const rows = await prisma.workItem.findMany({ where: { id: { in: ids } }, select: { id: true, sortKey: true, version: true } });
        expect(rows.every((r) => r.sortKey.length <= SORT_KEY_REBALANCE_LENGTH)).toBe(true);
        expect([...rows].sort((x, y) => (x.sortKey < y.sortKey ? -1 : x.sortKey > y.sortKey ? 1 : 0)).map((r) => r.id)).toEqual(ids);
        // A rewrite of the order changes what no view shows, so no version moves.
        expect(rows.map((r) => [r.id, r.version]).sort()).toEqual(versions.map((r) => [r.id, r.version]).sort());
        expect((await prisma.workItem.findUnique({ where: { id: short.id }, select: { sortKey: true } }))!.sortKey).toBe(short.sortKey);
        const live = await listWorkItems(ctx, { projectId });
        expect(live.items.map((i) => i.id)).toEqual(ids.filter((_, i) => i !== 2));
        expect(await runPmSortKeyRebalance({ tenantId: A })).toEqual({ projects: 0, items: 0 });
    });

    it('the fan-out enqueues each nightly job once a day for a workspace holding PM, never for one that does not', async () => {
        enqueued.length = 0;
        const now = new Date('2026-12-18T03:25:00Z');
        await runModuleMaintenanceDispatch(now);
        const mine = enqueued.filter((e) => [A, B].includes((e.payload as { tenantId: string }).tenantId));
        expect(mine.map((e) => e.name).sort()).toEqual(['pm-api-idempotency-purge', 'pm-attachment-purge', 'pm-automation-date-sweep', 'pm-automation-purge', 'pm-comment-email-purge', 'pm-cycle-rollover', 'pm-goal-purge', 'pm-import-source-expiry', 'pm-import-staged-purge', 'pm-intake-purge', 'pm-intake-snooze-wake', 'pm-knowledge-upkeep', 'pm-notification-digest', 'pm-notification-purge', 'pm-page-purge', 'pm-page-sortkey-rebalance', 'pm-page-version-compaction', 'pm-search-index-rebuild', 'pm-timesheet-reminder', 'pm-webhook-purge', 'pm-work-item-due', 'pm-work-item-purge', 'pm-work-item-recurrence', 'pm-work-item-sortkey-rebalance']);
        expect(mine.every((e) => (e.payload as { tenantId: string }).tenantId === A)).toBe(true);
        expect(mine.map((e) => e.jobId).sort()).toEqual([
            dispatchJobId('pm-work-item-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-cycle-rollover', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-work-item-recurrence', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-intake-snooze-wake', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-intake-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-work-item-sortkey-rebalance', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-work-item-due', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-notification-digest', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-notification-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-page-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-page-sortkey-rebalance', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-page-version-compaction', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-search-index-rebuild', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-goal-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-timesheet-reminder', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-attachment-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-automation-date-sweep', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-automation-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-api-idempotency-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-webhook-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-import-staged-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-import-source-expiry', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-comment-email-purge', A, DAILY_BUCKET_MS, now.getTime()),
            dispatchJobId('pm-knowledge-upkeep', A, DAILY_BUCKET_MS, now.getTime()),
        ].sort());
        // The rules on a date wait for 00:20 in NOTIFICATIONS_TZ, the due reminder for 08:00, the digest for 08:10 and the timesheet reminder for 09:20; the rest run with the pass.
        expect(mine.filter((e) => e.delay !== undefined).map((e) => [e.name, e.delay]).sort()).toEqual([
            ['pm-automation-date-sweep', delayUntilLocalTime('00:20', now, env.NOTIFICATIONS_TZ)],
            ['pm-notification-digest', delayUntilLocalTime('08:10', now, env.NOTIFICATIONS_TZ)],
            ['pm-timesheet-reminder', delayUntilLocalTime('09:20', now, env.NOTIFICATIONS_TZ)],
            ['pm-work-item-due', delayUntilLocalTime('08:00', now, env.NOTIFICATIONS_TZ)],
        ]);
        // Later the same day the ids repeat, so the queue keeps one of each.
        enqueued.length = 0;
        await runModuleMaintenanceDispatch(new Date('2026-12-18T22:00:00Z'));
        const again = enqueued.filter((e) => (e.payload as { tenantId: string }).tenantId === A).map((e) => e.jobId).sort();
        expect(again).toEqual(mine.map((e) => e.jobId).sort());
    });

    it('the purge of a deleted workspace takes an answered item and its marked comment, which name each other, and the request it came from', async () => {
        const ctx = owner(C);
        const team = await createTeam(ctx, { name: 'Core' });
        const projectId = (await createProject(ctx, { teamId: team.id, name: 'Asked', keyPrefix: 'ASK' })).id;
        const asked = await answeredRequest(projectId, 'Answered', ctx, (await addQuestionType(ctx)).id);
        expect(await prisma.workItem.findUniqueOrThrow({ where: { id: asked.itemId }, select: { answerCommentId: true } })).toEqual({ answerCommentId: asked.commentId });
        await prisma.tenant.update({ where: { id: C }, data: { deletedAt: new Date() } });

        await purgeSoftDeletedTenants({ tenantId: C });

        const where = { where: { tenantId: C } };
        expect(await prisma.workItem.count(where)).toBe(0);
        expect(await prisma.pmComment.count(where)).toBe(0);
        expect(await prisma.intakeRequest.count(where)).toBe(0);
        expect(await prisma.intakeForm.count(where)).toBe(0);
        expect(await prisma.tenantMembership.count(where)).toBe(0);
    });

    // An ended review is never rewritten, and a direct delete of it is refused; the purge of a deleted
    // workspace deletes table by table, so it is let through by the workspace's state (`purging_deleted_workspace`).
    it('the purge of a deleted workspace takes its ended reviews; the same delete in a live one is refused', async () => {
        const ctx = owner(D);
        const team = await createTeam(ctx, { name: 'Core' });
        const projectId = (await createProject(ctx, { teamId: team.id, name: 'Reviewed', keyPrefix: 'REV' })).id;
        const typeId = (await listWorkItemTypes(ctx))[0].id;
        const item = await createWorkItem(ctx, { projectId, typeId, title: 'Read me' });
        // Each of its steps names a list too (A13e): those rows are as fixed as the step.
        await returnedReview(ctx, item.id, [(await createRecipientList(ctx, null, { name: 'Reviewers', userIds: [ownerId] })).id]);
        const where = { where: { tenantId: D } };
        await expect(prisma.workItemReviewStepList.deleteMany(where)).rejects.toThrow(/REVIEW_STEP_FROZEN/);
        expect(await prisma.workItemReviewStepList.count(where)).toBe(2);
        await expect(prisma.workItemReviewer.deleteMany(where)).rejects.toThrow(/REVIEWER_NEVER_DELETED/);
        await expect(prisma.workItemReviewRound.deleteMany(where)).rejects.toThrow(/REVIEW/);
        expect(await prisma.workItemReviewer.count(where)).toBe(2);
        await prisma.tenant.update({ where: { id: D }, data: { deletedAt: new Date() } });

        await purgeSoftDeletedTenants({ tenantId: D });

        expect(await prisma.workItemReviewer.count(where)).toBe(0);
        expect(await prisma.workItemReviewStepList.count(where)).toBe(0);
        expect(await prisma.workItemReviewStep.count(where)).toBe(0);
        expect(await prisma.workItemReviewRound.count(where)).toBe(0);
        expect(await prisma.workItem.count(where)).toBe(0);
    });
});
