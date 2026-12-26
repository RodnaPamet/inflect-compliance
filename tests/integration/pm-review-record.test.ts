/**
 * A work item's review rounds (Islestone module A13a), against a real
 * database, as `app_user`:
 *
 *   - the catalogue: one live round per item, one open step per round, the
 *     CHECKs, the freezing triggers, the grants, row-level security with the
 *     module policy;
 *   - steps not yet opened are edited under `pm_work_items.edit`, never naming
 *     the assignee or someone who cannot see the project, with `If-Match` on
 *     the round once there is one;
 *   - sending opens the first step, stores its due day in working days on the
 *     team's calendar and clears waiting on; setting waiting on by hand is
 *     refused while a round is open;
 *   - only the named reviewer responds, as a person, never the assignee,
 *     every refusal audited; a response may change while its step is open and
 *     is frozen after; one Return returns an "all" step at once; a returned
 *     round plans the next one, which waits to be sent; a completed round
 *     names the assignee as waited on;
 *   - skip and reviewer removal take standing; a step left with nobody stays
 *     open, flagged, never completed (zero is never complete);
 *   - every state path into a closed category, and every delete, withdraws an
 *     open round; member removal and an assignee change withdraw rows;
 *   - the bells, in words, and the watchers' one;
 *   - an ended round is never rewritten: a byte-for-byte snapshot after later
 *     rounds, and direct writes as `app_user` refused by the triggers (the
 *     key rotations' re-wrap and the purge excepted);
 *   - another workspace, and a workspace without PM, read and change nothing;
 *     the audit chain verifies.
 *
 * Islestone's `tests/integration/reviews.test.ts` (2.8a; its ADR 0009 and
 * owner decisions 148 to 165), same licensor, on the module's tables, keys
 * and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { epochDayToDate, todayIn, workingDaysAfter } from '@/app-layer/domain/pm/schedule/calendar';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, listWorkItems, restoreWorkItem, setWorkItemState, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { bulkAssignWorkItems, bulkDeleteWorkItems, bulkSetWorkItemState } from '@/app-layer/usecases/pm/work-item-bulk';
import { addComment, addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { moveWorkItemOnBoard } from '@/app-layer/usecases/pm/work-item-moves';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import {
    addReviewStepReviewer,
    getWorkItemReview,
    removeReviewStepReviewer,
    respondToReviewStep,
    sendWorkItemReview,
    setWorkItemReviewSteps,
    skipReviewStep,
    withdrawWorkItemReview,
} from '@/app-layer/usecases/pm/work-item-review';
import { eligibleReviewers } from '@/app-layer/usecases/pm/work-item-review-engine';
import { addQuestionType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createWorkflowState, deleteWorkflowState, listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { addWorkspaceHolidays, resolveWorkingCalendars, setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import type { RequestContext } from '@/app-layer/types';
import { verifyAuditChain } from '@/lib/audit';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-review-a-${SUITE}`;
const B = `pm-review-b-${SUITE}`;
const users: Record<string, string> = {};
const orgIds: string[] = [];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const TABLES = ['WorkItemReviewRound', 'WorkItemReviewStep', 'WorkItemReviewer'] as const;

type Step = { name: string; mode: 'ALL' | 'ANY'; dueInWorkingDays: number; memberIds?: string[] };

/** A context of `key` in `tenantId`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string, inflectRole: Role = 'EDITOR', tenantId = A, heldModules: GrantedModuleId[] = ['PM']): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

describeFn('review rounds on a work item', () => {
    let owner: RequestContext;
    let admin: RequestContext;
    let mia: RequestContext; // the assignee
    let max: RequestContext;
    let rae: RequestContext;
    let viewer: RequestContext;
    let guest: RequestContext;
    let outsider: RequestContext;
    let teamId = '';
    let projectId = '';
    let typeId = '';
    let doneStateId = '';
    let cancelledStateId = '';

    const steps = (s: Step[]) => ({ steps: s.map((x) => ({ memberIds: [], recipientListIds: [], ...x })) });
    const newItem = async (title: string, extra: Record<string, unknown> = {}) =>
        createWorkItem(owner, { projectId, typeId, title, assigneeId: mia.userId, ...extra } as Parameters<typeof createWorkItem>[1]);
    const audits = (entityId: string, action: string) => prisma.auditLog.count({ where: { tenantId: A, entityId, action } });
    /** Every review bell, as `who: message`, in a stable order; then none is left. */
    const rung = async () => {
        const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
        const where = { tenantId: A, OR: [{ type: { in: ['PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED', 'PM_WORK_ITEM_REVIEW_COMPLETED'] as never[] } }, { type: 'PM_WORK_ITEM_WATCH_UPDATE' as never }] };
        const rows = await prisma.notification.findMany({ where, select: { userId: true, message: true, sourceModule: true } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        expect(rows.every((r) => r.sourceModule === 'PM')).toBe(true);
        return rows.map((r) => `${name.get(r.userId)}: ${r.message}`).sort();
    };
    const live = async (id: string) => (await getWorkItemReview(owner, id)).rounds[0]!;
    const twoSteps = (): Step[] => [
        { name: 'Peer review', mode: 'ALL', dueInWorkingDays: 2, memberIds: [max.userId, viewer.userId] },
        { name: 'Legal', mode: 'ANY', dueInWorkingDays: 3, memberIds: [rae.userId, admin.userId] },
    ];
    const raw = (ctx: RequestContext, sql: (db: Parameters<Parameters<typeof runInPmContext>[1]>[0]) => Promise<unknown>) => runInPmContext(ctx, sql);

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        for (const id of [A, B]) {
            const org = await prisma.organization.create({ data: { name: `${id}-org`, slug: `${id}-org` } });
            orgIds.push(org.id);
            await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: org.id } });
            await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'PM' } });
        }
        const mk = async (key: string, tenantId: string, role: Role, pmRole: string, name: string | null = key) => {
            const email = `pm-review-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole } });
            return as(key, pmRole, role, tenantId);
        };
        owner = await mk('Olive', A, 'OWNER', 'OWNER');
        admin = await mk('Ada', A, 'EDITOR', 'ADMIN');
        mia = await mk('Mia', A, 'EDITOR', 'MEMBER');
        max = await mk('Max', A, 'EDITOR', 'MEMBER');
        rae = await mk('Rae', A, 'EDITOR', 'MEMBER');
        viewer = await mk('Vic', A, 'READER', 'VIEWER');
        guest = await mk('Gus', A, 'PROJECT_GUEST', 'GUEST');
        outsider = await mk('Bea', B, 'OWNER', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        projectId = (await createProject(owner, { teamId, name: 'Support', keyPrefix: 'SUP' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        const states = await listWorkflowStates(owner, teamId);
        doneStateId = states.find((s) => s.category === 'DONE')!.id;
        cancelledStateId = states.find((s) => s.category === 'CANCELLED')!.id;
    });

    beforeEach(() => prisma.notification.deleteMany({ where: { tenantId: A } }));

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const both = { in: [A, B] };
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: both }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: both }, data: { assigneeId: null, waitingOnUserId: null } });
        await prisma.notification.deleteMany({ where: { tenantId: both } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: both } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: both } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: both } });
        await prisma.tenant.deleteMany({ where: { id: both } });
        await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
        await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('what the migration declares', () => {
        it('one live round per item and one open step per round', async () => {
            const idx = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
                SELECT indexname::text, indexdef FROM pg_indexes WHERE schemaname = 'pm' AND indexname IN ('WorkItemReviewRound_one_live_per_item', 'WorkItemReviewStep_one_open_per_round') ORDER BY 1`;
            expect(idx).toHaveLength(2);
            expect(idx[0]!.indexdef).toMatch(/UNIQUE .*\("tenantId", "workItemId"\) WHERE .*PLANNED.*OPEN/);
            expect(idx[1]!.indexdef).toMatch(/UNIQUE .*"roundId"\) WHERE .*'OPEN'/);
        });

        it('the CHECKs, and the triggers that freeze what ended, their functions with a search path of their own', async () => {
            const checks = await prisma.$queryRaw<Array<{ conname: string }>>`
                SELECT conname::text FROM pg_constraint WHERE contype = 'c' AND conrelid IN ('pm."WorkItemReviewRound"'::regclass, 'pm."WorkItemReviewStep"'::regclass, 'pm."WorkItemReviewer"'::regclass) ORDER BY 1`;
            expect(checks.map((c) => c.conname)).toEqual([
                'WorkItemReviewRound_end_reason',
                'WorkItemReviewRound_ended',
                'WorkItemReviewRound_number_positive',
                'WorkItemReviewRound_started',
                'WorkItemReviewRound_version_positive',
                'WorkItemReviewStep_due_in_working_days',
                'WorkItemReviewStep_ended',
                'WorkItemReviewStep_name_length',
                'WorkItemReviewStep_opened',
                'WorkItemReviewStep_position_positive',
                'WorkItemReviewStep_skip',
                'WorkItemReviewer_response',
                'WorkItemReviewer_return_has_text',
                'WorkItemReviewer_text_with_response',
                'WorkItemReviewer_withdrawn',
            ]);
            const triggers = await prisma.$queryRaw<Array<{ tgname: string; schema: string; config: string[] | null }>>`
                SELECT t.tgname::text, n.nspname::text AS schema, p.proconfig::text[] AS config FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE NOT t.tgisinternal AND t.tgrelid IN ('pm."WorkItemReviewRound"'::regclass, 'pm."WorkItemReviewStep"'::regclass, 'pm."WorkItemReviewer"'::regclass) ORDER BY 1`;
            expect(triggers.map((t) => t.tgname)).toEqual(['work_item_review_round_frozen', 'work_item_review_step_frozen', 'work_item_reviewer_frozen']);
            for (const t of triggers) expect(t).toMatchObject({ schema: 'pm', config: ['search_path=pg_catalog, pg_temp'] });
        });

        it.each(TABLES)('%s: forced row-level security with the RESTRICTIVE module policy; app_user deletes only steps', async (table) => {
            const policies = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname::text, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = ${table}`;
            expect(policies.map((p) => p.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(policies.find((p) => p.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const [rls] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
                SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ('pm."' || ${table} || '"')::regclass`;
            expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
            const [may] = await prisma.$queryRaw<Array<{ write: boolean; del: boolean }>>`
                SELECT has_table_privilege('app_user', 'pm."' || ${table} || '"', 'SELECT, INSERT, UPDATE') AS write, has_table_privilege('app_user', 'pm."' || ${table} || '"', 'DELETE') AS del`;
            expect(may).toEqual({ write: true, del: table === 'WorkItemReviewStep' });
        });
    });

    describe('who may be asked (the engine)', () => {
        it('keeps the named order, each person once; drops the assignee, a guest, a stranger and whoever is excluded, with why', async () => {
            const named = [rae.userId, max.userId, rae.userId, mia.userId, guest.userId, outsider.userId, viewer.userId];
            const got = await runInPmContext(owner, (db) => eligibleReviewers(db, owner, { projectId, assigneeId: mia.userId }, { memberIds: named, listIds: [] }, [viewer.userId]));
            expect(got.userIds).toEqual([rae.userId, max.userId]);
            expect(got.dropped).toEqual([
                { userId: mia.userId, reason: 'BECAME_ASSIGNEE' },
                { userId: guest.userId, reason: 'NOT_ELIGIBLE' },
                { userId: outsider.userId, reason: 'NOT_ELIGIBLE' },
                { userId: viewer.userId, reason: 'NOT_ELIGIBLE' },
            ]);
            // With no assignee nobody is dropped as one.
            expect((await runInPmContext(owner, (db) => eligibleReviewers(db, owner, { projectId, assigneeId: null }, { memberIds: [mia.userId], listIds: [] }))).userIds).toEqual([mia.userId]);
        });
    });

    describe('editing the steps not yet opened', () => {
        it('plans a round, refuses the assignee, people who cannot see the project and stale versions', async () => {
            const item = await newItem('Edit me');
            await expect(setWorkItemReviewSteps(owner, item.id, steps([{ name: 'X', mode: 'ALL', dueInWorkingDays: 1, memberIds: [mia.userId] }]))).rejects.toMatchObject({
                status: 400,
                details: { reason: 'REVIEWER_IS_ASSIGNEE' },
            });
            await expect(setWorkItemReviewSteps(owner, item.id, steps([{ name: 'X', mode: 'ALL', dueInWorkingDays: 1, memberIds: [guest.userId] }]))).rejects.toMatchObject({
                status: 400,
                details: { reason: 'REVIEWER_NOT_ELIGIBLE' },
            });
            await expect(setWorkItemReviewSteps(owner, item.id, steps([{ name: 'X', mode: 'ALL', dueInWorkingDays: 1 }]))).rejects.toMatchObject({
                status: 400,
                details: { reason: 'STEP_HAS_NO_REVIEWERS' },
            });
            await expect(setWorkItemReviewSteps(viewer, item.id, steps(twoSteps()))).rejects.toMatchObject({ status: 403, details: { reason: 'PM_WORK_ITEMS_EDIT_REQUIRED' } });
            await expect(getWorkItemReview(guest, item.id)).rejects.toMatchObject({ status: 403 });

            const planned = await setWorkItemReviewSteps(max, item.id, steps(twoSteps()));
            expect(planned.rounds).toHaveLength(1);
            const round = planned.rounds[0]!;
            expect(round).toMatchObject({ number: 1, status: 'PLANNED' });
            expect(round.steps.map((s) => [s.position, s.name, s.mode, s.status])).toEqual([
                [1, 'Peer review', 'ALL', 'PENDING'],
                [2, 'Legal', 'ANY', 'PENDING'],
            ]);
            expect(await audits(item.id, 'WORK_ITEM_REVIEW_STEPS_CHANGED')).toBe(1);

            // A second edit names the round's version (If-Match): 428 without, 409 when stale.
            await expect(setWorkItemReviewSteps(owner, item.id, steps(twoSteps()))).rejects.toMatchObject({ status: 428 });
            await expect(setWorkItemReviewSteps(owner, item.id, steps(twoSteps()), round.version + 5)).rejects.toMatchObject({ status: 409 });
            const again = await setWorkItemReviewSteps(owner, item.id, steps(twoSteps().slice(0, 1)), round.version);
            expect(again.rounds[0]!.steps).toHaveLength(1);
            expect(again.rounds[0]!.version).toBe(round.version + 1);
        });
    });

    describe('a round from send to completion', () => {
        let itemId = '';
        let round1Id = '';
        const snapshot = async (roundId: string) => ({
            round: await prisma.workItemReviewRound.findUniqueOrThrow({ where: { id: roundId } }),
            steps: await prisma.workItemReviewStep.findMany({ where: { roundId }, orderBy: { position: 'asc' } }),
            reviewers: await prisma.workItemReviewer.findMany({ where: { roundId }, orderBy: [{ stepId: 'asc' }, { userId: 'asc' }] }),
        });
        let round1AtItsEnd: Awaited<ReturnType<typeof snapshot>> | null = null;

        it('send opens the first step, stores its due day and clears waiting on', async () => {
            const item = await newItem('Review me', { waitingOnUserId: max.userId });
            itemId = item.id;
            const planned = await setWorkItemReviewSteps(owner, itemId, steps(twoSteps()));
            round1Id = planned.rounds[0]!.id;
            const sent = await sendWorkItemReview(owner, itemId);
            const round = sent.rounds[0]!;
            expect(round).toMatchObject({ status: 'OPEN', startedByUserId: owner.userId });
            const first = round.steps[0]!;
            expect(first.status).toBe('OPEN');
            expect(first.pendingUserIds.sort()).toEqual([max.userId, viewer.userId].sort());
            expect(first.dueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect([0, 6]).not.toContain(new Date(`${first.dueOn}T00:00:00Z`).getUTCDay());
            expect(sent.waitingOnReviewerIds.sort()).toEqual([max.userId, viewer.userId].sort());
            const row = await prisma.workItem.findUniqueOrThrow({ where: { id: itemId } });
            expect(row.waitingOnUserId).toBeNull();
            expect(await audits(itemId, 'WORK_ITEM_REVIEW_ROUND_STARTED')).toBe(1);
            expect(await audits(itemId, 'WORK_ITEM_REVIEW_STEP_OPENED')).toBe(1);
            expect(await rung()).toEqual([
                `Max: Olive asks you to review ${item.key} "Review me", step "Peer review".`,
                `Vic: Olive asks you to review ${item.key} "Review me", step "Peer review".`,
            ]);
        });

        it('refuses waiting on by hand while the round is open', async () => {
            await expect(setWorkItemWaitingOn(owner, itemId, { userId: rae.userId })).rejects.toMatchObject({ status: 409, details: { reason: 'REVIEW_ROUND_OPEN' } });
        });

        it('lists the item under reviewerId=me for a pending reviewer only, its row saying where the review stands (A13d)', async () => {
            const forMax = await listWorkItems(max, { reviewerId: 'me' });
            expect(forMax.items.map((i) => i.id)).toContain(itemId);
            expect(forMax.items.find((i) => i.id === itemId)!.review).toEqual({
                state: 'open',
                roundNumber: 1,
                step: { name: 'Peer review', pendingCount: 2, dueOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
            });
            expect((await listWorkItems(owner, { reviewerId: `${viewer.userId},me` })).items.map((i) => i.id)).toContain(itemId);
            const forRae = await listWorkItems(rae, { reviewerId: 'me' });
            expect(forRae.items.map((i) => i.id)).not.toContain(itemId);
        });

        it('refuses the assignee, someone not named, an API key and a Return without text', async () => {
            const stepId = (await live(itemId)).steps[0]!.id;
            const deniedBefore = await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: itemId } });
            await expect(respondToReviewStep(mia, itemId, stepId, { outcome: 'SIGNED_OFF' })).rejects.toMatchObject({ status: 403, details: { reason: 'REVIEWER_IS_ASSIGNEE' } });
            await expect(respondToReviewStep(rae, itemId, stepId, { outcome: 'SIGNED_OFF' })).rejects.toMatchObject({ status: 403, details: { reason: 'REVIEWER_NOT_NAMED' } });
            await expect(respondToReviewStep(owner, itemId, stepId, { outcome: 'SIGNED_OFF' })).rejects.toMatchObject({ status: 403 });
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: itemId } })).toBe(deniedBefore + 3);
            for (const machine of [{ ...max, apiKeyId: 'key-1' }, { ...max, agentId: 'agent-1' }, { ...max, actorType: 'JOB' as const }]) {
                await expect(respondToReviewStep(machine, itemId, stepId, { outcome: 'SIGNED_OFF' })).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
            }
            await expect(respondToReviewStep(max, itemId, stepId, { outcome: 'RETURNED', text: '   ' })).rejects.toMatchObject({ status: 400, details: { reason: 'RETURN_NEEDS_TEXT' } });
        });

        it('a Viewer signs off and changes the response while the step is open', async () => {
            const stepId = (await live(itemId)).steps[0]!.id;
            const version = (await prisma.workItem.findUniqueOrThrow({ where: { id: itemId } })).version;
            const first = await respondToReviewStep(viewer, itemId, stepId, { outcome: 'SIGNED_OFF', text: 'Looks <b>fine</b>' });
            const vic = first.rounds[0]!.steps[0]!.reviewers.find((r) => r.userId === viewer.userId)!;
            expect(vic).toMatchObject({ outcome: 'SIGNED_OFF', responseText: 'Looks fine', itemVersionAt: version });
            const changed = await respondToReviewStep(viewer, itemId, stepId, { outcome: 'SIGNED_OFF', text: 'Looks fine to me' });
            expect(changed.rounds[0]!.steps[0]!.reviewers.find((r) => r.userId === viewer.userId)!.responseText).toBe('Looks fine to me');
            expect(changed.rounds[0]!.steps[0]!.status).toBe('OPEN');
            expect(await audits(itemId, 'WORK_ITEM_REVIEW_RESPONDED')).toBe(1);
            expect(await audits(itemId, 'WORK_ITEM_REVIEW_RESPONSE_CHANGED')).toBe(1);
            // The text is never in the audit trail.
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: itemId } });
            expect(JSON.stringify(entries)).not.toContain('Looks fine');
            // At rest it is ciphertext.
            const [stored] = await prisma.$queryRaw<Array<{ text: string }>>`SELECT "responseText" AS text FROM pm."WorkItemReviewer" WHERE "stepId" = ${stepId} AND "userId" = ${viewer.userId}`;
            expect(stored!.text).toMatch(/^v\d+:/);
        });

        it('the last sign-off completes the step; the next opens and asks its reviewers', async () => {
            const stepId = (await live(itemId)).steps[0]!.id;
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            const after = await respondToReviewStep(max, itemId, stepId, { outcome: 'SIGNED_OFF' });
            const [peer, legal] = after.rounds[0]!.steps;
            expect(peer!.status).toBe('COMPLETED');
            expect(legal!.status).toBe('OPEN');
            expect(legal!.pendingUserIds.sort()).toEqual([rae.userId, admin.userId].sort());
            // Asked by whoever sent the round, not by whoever answered the step before.
            expect((await rung()).map((r) => r.replace(/SUP-\d+/, 'SUP-n'))).toEqual(['Ada: Olive asks you to review SUP-n "Review me", step "Legal".', 'Rae: Olive asks you to review SUP-n "Review me", step "Legal".']);
            // The completed step is frozen: Vic can no longer change their response.
            await expect(respondToReviewStep(viewer, itemId, peer!.id, { outcome: 'RETURNED', text: 'second thoughts' })).rejects.toMatchObject({
                status: 409,
                details: { reason: 'REVIEW_STEP_NOT_OPEN' },
            });
            await expect(
                raw(owner, (db) =>
                    db.$executeRaw`UPDATE pm."WorkItemReviewer" SET "outcome" = 'RETURNED', "responseText" = 'v2:x' WHERE "stepId" = ${peer!.id} AND "userId" = ${viewer.userId}`,
                ),
            ).rejects.toThrow(/REVIEW_RESPONSE_FROZEN/);
        });

        it('a Return ends the round, plans the next one unsent, and names the assignee as waited on', async () => {
            const legalId = (await live(itemId)).steps[1]!.id;
            const returned = await respondToReviewStep(rae, itemId, legalId, { outcome: 'RETURNED', text: 'Clause 4 is missing.' });
            const [next, ended] = returned.rounds;
            expect(ended).toMatchObject({ id: round1Id, status: 'RETURNED', endReason: 'RETURNED' });
            // Taken at its end; compared after rounds 2 and 3 (H2).
            round1AtItsEnd = await snapshot(round1Id);
            expect(next).toMatchObject({ number: 2, status: 'PLANNED' });
            expect(next!.steps.map((s) => [s.name, s.mode, s.status])).toEqual([
                ['Peer review', 'ALL', 'PENDING'],
                ['Legal', 'ANY', 'PENDING'],
            ]);
            expect(next!.steps[0]!.reviewers.map((r) => r.userId).sort()).toEqual([max.userId, viewer.userId].sort());
            expect(next!.steps[1]!.reviewers.map((r) => r.userId).sort()).toEqual([rae.userId, admin.userId].sort());
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: itemId } })).waitingOnUserId).toBe(mia.userId);
            // Who returned it and at which step, never what they wrote; never the one who returned it.
            expect((await rung()).map((r) => r.replace(/SUP-\d+/, 'SUP-n'))).toEqual(['Mia: Rae returned SUP-n "Review me" at the review step "Legal".', 'Olive: Rae returned SUP-n "Review me" at the review step "Legal".']);
            // A person may set waiting on again once the round has ended.
            await setWorkItemWaitingOn(owner, itemId, { userId: max.userId });
        });

        it('in an "all" step one Return returns it at once and withdraws the others', async () => {
            await sendWorkItemReview(owner, itemId);
            const round2 = await live(itemId);
            expect(round2).toMatchObject({ number: 2, status: 'OPEN' });
            const peer = round2.steps[0]!;
            const after = await respondToReviewStep(max, itemId, peer.id, { outcome: 'RETURNED', text: 'Tests fail.' });
            const ended = after.rounds.find((r) => r.number === 2)!;
            expect(ended.status).toBe('RETURNED');
            const vic = ended.steps[0]!.reviewers.find((r) => r.userId === viewer.userId)!;
            expect(vic).toMatchObject({ outcome: null, withdrawnReason: 'STEP_ENDED' });
            expect(ended.steps[1]!.status).toBe('WITHDRAWN');
            expect(after.rounds[0]).toMatchObject({ number: 3, status: 'PLANNED' });
        });

        it('round 3 completes: every step signed off; the assignee is waited on and told', async () => {
            await sendWorkItemReview(owner, itemId);
            const peer = (await live(itemId)).steps[0]!;
            await respondToReviewStep(max, itemId, peer.id, { outcome: 'SIGNED_OFF' });
            await respondToReviewStep(viewer, itemId, peer.id, { outcome: 'SIGNED_OFF' });
            const legal = (await live(itemId)).steps[1]!;
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            const done = await respondToReviewStep(rae, itemId, legal.id, { outcome: 'SIGNED_OFF' });
            expect(done.rounds[0]).toMatchObject({ number: 3, status: 'COMPLETED', endReason: 'COMPLETED' });
            expect(done.rounds).toHaveLength(3);
            expect(done.waitingOnReviewerIds).toEqual([]);
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: itemId } })).waitingOnUserId).toBe(mia.userId);
            expect((await rung()).map((r) => r.replace(/SUP-\d+/, 'SUP-n'))).toEqual(['Mia: Round 3 of the review of SUP-n "Review me" is complete.', 'Olive: Round 3 of the review of SUP-n "Review me" is complete.']);
            // Nothing live: a send needs a new plan, which a person may make.
            await expect(sendWorkItemReview(owner, itemId)).rejects.toMatchObject({ status: 409 });
            expect(done.viewer).toMatchObject({ editSteps: true, send: false, withdraw: false, skip: false, respondStepId: null });
        });

        describe('an ended round is never rewritten', () => {
            it('round 1 is byte for byte what it was when it ended, after rounds 2 and 3', async () => {
                // Round 1 ended with the Return above; rounds 2 and 3 have run since.
                expect(round1AtItsEnd).not.toBeNull();
                const now = await snapshot(round1Id);
                expect(now).toEqual(round1AtItsEnd);
                expect(now.round.status).toBe('RETURNED');
                expect(now.reviewers.map((r) => `${r.userId === rae.userId ? 'rae' : r.userId === max.userId ? 'max' : r.userId === admin.userId ? 'ada' : 'vic'} ${r.outcome}`).sort()).toEqual([
                    'ada null',
                    'max SIGNED_OFF',
                    'rae RETURNED',
                    'vic SIGNED_OFF',
                ]);
            });

            it('refuses every direct write to an ended round as app_user', async () => {
                const before = await snapshot(round1Id);
                const step = before.steps[0]!;
                const reviewer = before.reviewers[0]!;
                const writes: Array<[string, () => Promise<unknown>]> = [
                    ['a response', () => raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewer" SET "outcome" = 'RETURNED', "responseText" = 'v2:x' WHERE "id" = ${reviewer.id}`)],
                    ['a withdrawal', () => raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewer" SET "withdrawnAt" = now(), "withdrawnReason" = 'STEP_ENDED', "outcome" = NULL WHERE "id" = ${reviewer.id}`)],
                    ['a step name', () => raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewStep" SET "name" = 'Rewritten' WHERE "id" = ${step.id}`)],
                    ['a step status', () => raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewStep" SET "status" = 'OPEN', "endedAt" = NULL WHERE "id" = ${step.id}`)],
                    ['a round status', () => raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewRound" SET "status" = 'COMPLETED', "endReason" = 'COMPLETED' WHERE "id" = ${round1Id}`)],
                    ['a step delete', () => raw(owner, (db) => db.$executeRaw`DELETE FROM pm."WorkItemReviewStep" WHERE "id" = ${step.id}`)],
                    ['a reviewer delete', () => raw(owner, (db) => db.$executeRaw`DELETE FROM pm."WorkItemReviewer" WHERE "id" = ${reviewer.id}`)],
                    ['a round delete', () => raw(owner, (db) => db.$executeRaw`DELETE FROM pm."WorkItemReviewRound" WHERE "id" = ${round1Id}`)],
                    ['a new step', () => raw(owner, (db) => db.$executeRaw`INSERT INTO pm."WorkItemReviewStep" ("id","tenantId","roundId","workItemId","position","name","dueInWorkingDays") VALUES ('planted', ${A}, ${round1Id}, ${itemId}, 9, 'Planted', 1)`)],
                    ['a new reviewer', () => raw(owner, (db) => db.$executeRaw`INSERT INTO pm."WorkItemReviewer" ("id","tenantId","stepId","roundId","workItemId","userId","addedById") VALUES ('planted', ${A}, ${step.id}, ${round1Id}, ${itemId}, ${rae.userId}, ${owner.userId})`)],
                ];
                for (const [what, write] of writes) {
                    await expect(write()).rejects.toThrow(/REVIEW_|REVIEWER_|permission denied|duplicate/);
                    void what;
                }
                expect(await snapshot(round1Id)).toEqual(before);
            });

            it('admits the key rotations\' re-wrap of the response text, and nothing beside it', async () => {
                const rows = await prisma.workItemReviewer.findMany({ where: { roundId: round1Id, responseText: { not: null } }, orderBy: { id: 'asc' } });
                expect(rows.length).toBeGreaterThanOrEqual(1);
                const row = rows.find((r) => r.userId === rae.userId)!;
                const original = row.responseText!;
                const other = (await prisma.workItemReviewer.findFirstOrThrow({ where: { tenantId: A, responseText: { not: null }, id: { not: row.id } } })).responseText!;
                expect(original).toMatch(/^v\d+:/);
                // One ciphertext for another, every other column unchanged: passes.
                await raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewer" SET "responseText" = ${other} WHERE "id" = ${row.id}`);
                await raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewer" SET "responseText" = ${original} WHERE "id" = ${row.id}`);
                // Plaintext in its place, or the text with another column, is refused.
                await expect(raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewer" SET "responseText" = 'plain' WHERE "id" = ${row.id}`)).rejects.toThrow(/REVIEW_ROUND_ENDED/);
                await expect(
                    raw(owner, (db) => db.$executeRaw`UPDATE pm."WorkItemReviewer" SET "responseText" = ${other}, "itemVersionAt" = 99 WHERE "id" = ${row.id}`),
                ).rejects.toThrow(/REVIEW_ROUND_ENDED/);
                expect((await prisma.workItemReviewer.findUniqueOrThrow({ where: { id: row.id } })).responseText).toBe(original);
            });
        });
    });

    describe('skip, standing and "zero is never complete"', () => {
        it('a member without standing is refused a skip and a reviewer removal (audited); an admin skips', async () => {
            const item = await newItem('Skip me');
            await setWorkItemReviewSteps(owner, item.id, steps(twoSteps()));
            await sendWorkItemReview(owner, item.id);
            const peer = (await live(item.id)).steps[0]!;
            await expect(skipReviewStep(max, item.id, peer.id)).rejects.toMatchObject({ status: 403, details: { reason: 'REVIEW_STANDING_REQUIRED' } });
            await expect(removeReviewStepReviewer(rae, item.id, peer.id, viewer.userId)).rejects.toMatchObject({ status: 403 });
            const skipped = await skipReviewStep(admin, item.id, peer.id);
            const round = skipped.rounds[0]!;
            expect(round.steps[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'PERSON_SKIPPED', skippedByUserId: admin.userId });
            expect(round.steps[0]!.reviewers.every((r) => r.withdrawnReason === 'STEP_ENDED')).toBe(true);
            expect(round.steps[1]!.status).toBe('OPEN');
            expect(await audits(item.id, 'WORK_ITEM_REVIEW_STEP_SKIPPED')).toBe(1);
            // The assignee may skip too: the last step completes the round by a skip.
            const done = await skipReviewStep(mia, item.id, round.steps[1]!.id);
            expect(done.rounds[0]).toMatchObject({ status: 'COMPLETED' });
        });

        it('a step whose last reviewer left stays open, flagged, and closes only by a skip (NO_REVIEWERS_LEFT)', async () => {
            const email = `pm-review-lee-${SUITE}@example.com`;
            const leaver = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Lee' } });
            users.Lee = leaver.id;
            const membership = await prisma.tenantMembership.create({ data: { tenantId: A, userId: leaver.id, role: 'EDITOR' } });
            const item = await newItem('Left behind');
            await setWorkItemReviewSteps(owner, item.id, steps([{ name: 'Solo', mode: 'ALL', dueInWorkingDays: 1, memberIds: [leaver.id] }]));
            await sendWorkItemReview(owner, item.id);
            await removeTenantMember(owner, { membershipId: membership.id });
            const round = await live(item.id);
            const solo = round.steps[0]!;
            expect(solo.status).toBe('OPEN');
            expect(solo.noReviewersLeft).toBe(true);
            expect(solo.reviewers[0]).toMatchObject({ userId: leaver.id, withdrawnReason: 'MEMBER_REMOVED', outcome: null });
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_REVIEWERS_WITHDRAWN_ON_MEMBER_REMOVAL' } })).toBe(1);
            const closed = await skipReviewStep(owner, item.id, solo.id);
            expect(closed.rounds[0]!.steps[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_REVIEWERS_LEFT' });
            expect(closed.rounds[0]!.status).toBe('COMPLETED');
        });

        it('taking the last reviewer off an open step rings its owners, whoever did it: it waits on them', async () => {
            const item = await newItem('Emptied');
            await setWorkItemReviewSteps(owner, item.id, steps([{ name: 'Solo', mode: 'ALL', dueInWorkingDays: 1, memberIds: [max.userId] }]));
            await sendWorkItemReview(owner, item.id);
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            const stepId = (await live(item.id)).steps[0]!.id;
            const after = await removeReviewStepReviewer(owner, item.id, stepId, max.userId);
            expect(after.rounds[0]!.steps[0]).toMatchObject({ status: 'OPEN', noReviewersLeft: true });
            const said = `The review step "Solo" of ${item.key} "Emptied" has nobody left to respond: skip it, add a reviewer or withdraw the round.`;
            expect(await rung()).toEqual([`Mia: ${said}`, `Olive: ${said}`]);
        });

        it('send refuses a round whose step has nobody left to ask, wherever the step stands (NO_REVIEWERS)', async () => {
            const item = await newItem('Nobody');
            await setWorkItemReviewSteps(owner, item.id, steps([
                { name: 'First', mode: 'ALL', dueInWorkingDays: 1, memberIds: [max.userId] },
                { name: 'Gone', mode: 'ANY', dueInWorkingDays: 1, memberIds: [rae.userId] },
            ]));
            const member = { tenantId_userId: { tenantId: A, userId: rae.userId } };
            await prisma.tenantMembership.update({ where: member, data: { status: 'DEACTIVATED' } });
            await expect(sendWorkItemReview(owner, item.id)).rejects.toMatchObject({ status: 409, details: { reason: 'NO_REVIEWERS' } });
            expect((await live(item.id)).status).toBe('PLANNED');
            await prisma.tenantMembership.update({ where: member, data: { status: 'ACTIVE' } });
            expect((await sendWorkItemReview(owner, item.id)).rounds[0]!.status).toBe('OPEN');
        });

        it('a response and a skip racing: exactly one lands', async () => {
            const item = await newItem('Race');
            await setWorkItemReviewSteps(owner, item.id, steps([{ name: 'Only', mode: 'ALL', dueInWorkingDays: 1, memberIds: [max.userId] }]));
            await sendWorkItemReview(owner, item.id);
            const stepId = (await live(item.id)).steps[0]!.id;
            const results = await Promise.allSettled([
                respondToReviewStep(max, item.id, stepId, { outcome: 'SIGNED_OFF' }),
                skipReviewStep(owner, item.id, stepId),
            ]);
            expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
            expect(rejected.reason).toMatchObject({ status: 409 });
            const step = (await getWorkItemReview(owner, item.id)).rounds[0]!.steps[0]!;
            expect(['COMPLETED', 'SKIPPED']).toContain(step.status);
        });

        it('adding a reviewer to an open step asks them at once; removing a pending one (with standing) can complete it', async () => {
            const item = await newItem('Add and remove');
            await setWorkItemReviewSteps(owner, item.id, steps([{ name: 'Pair', mode: 'ALL', dueInWorkingDays: 1, memberIds: [max.userId] }]));
            await sendWorkItemReview(owner, item.id);
            const stepId = (await live(item.id)).steps[0]!.id;
            await expect(addReviewStepReviewer(owner, item.id, stepId, { userId: mia.userId })).rejects.toMatchObject({ status: 400, details: { reason: 'REVIEWER_IS_ASSIGNEE' } });
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            const added = await addReviewStepReviewer(max, item.id, stepId, { userId: rae.userId });
            expect(added.rounds[0]!.steps[0]!.pendingUserIds.sort()).toEqual([max.userId, rae.userId].sort());
            expect(await rung()).toEqual([`Rae: Max asks you to review ${item.key} "Add and remove", step "Pair".`]);
            await respondToReviewStep(max, item.id, stepId, { outcome: 'SIGNED_OFF' });
            const removed = await removeReviewStepReviewer(owner, item.id, stepId, rae.userId);
            expect(removed.rounds[0]).toMatchObject({ status: 'COMPLETED' });
            expect(removed.rounds[0]!.steps[0]!.reviewers.find((r) => r.userId === rae.userId)!.withdrawnReason).toBe('REMOVED_BY_PERSON');
            // A withdrawn person is not added back to the same step.
            await expect(addReviewStepReviewer(owner, item.id, stepId, { userId: rae.userId })).rejects.toMatchObject({ status: 409 });
        });
    });

    describe('an assignee change withdraws the new assignee as a reviewer', () => {
        it('withdraws their pending row (BECAME_ASSIGNEE), audited, and settles the step', async () => {
            const item = await newItem('Reassign');
            await setWorkItemReviewSteps(owner, item.id, steps([{ name: 'Pair', mode: 'ALL', dueInWorkingDays: 1, memberIds: [max.userId, rae.userId] }]));
            await sendWorkItemReview(owner, item.id);
            const stepId = (await live(item.id)).steps[0]!.id;
            await respondToReviewStep(max, item.id, stepId, { outcome: 'SIGNED_OFF' });
            await assignWorkItem(owner, item.id, { assigneeId: rae.userId });
            const round = (await getWorkItemReview(owner, item.id)).rounds[0]!;
            expect(round.steps[0]!.reviewers.find((r) => r.userId === rae.userId)!.withdrawnReason).toBe('BECAME_ASSIGNEE');
            // Max had signed off and nobody else is asked: the step and the round complete.
            expect(round.status).toBe('COMPLETED');
            expect(await audits(item.id, 'WORK_ITEM_REVIEWER_WITHDRAWN')).toBe(1);
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } })).waitingOnUserId).toBe(rae.userId);
        });

        it('a bulk assign does the same, item by item', async () => {
            const item = await newItem('Reassign in bulk');
            await setWorkItemReviewSteps(owner, item.id, steps([{ name: 'Pair', mode: 'ALL', dueInWorkingDays: 1, memberIds: [max.userId, rae.userId] }]));
            await sendWorkItemReview(owner, item.id);
            await bulkAssignWorkItems(owner, { workItemIds: [item.id], assigneeId: rae.userId });
            expect((await live(item.id)).steps[0]!.pendingUserIds).toEqual([max.userId]);
            expect(await audits(item.id, 'WORK_ITEM_REVIEWER_WITHDRAWN')).toBe(1);
        });
    });

    describe('every close and every delete withdraws an open round', () => {
        const openRound = async (title: string, extra: Record<string, unknown> = {}) => {
            const item = await newItem(title, extra);
            await setWorkItemReviewSteps(owner, item.id, steps([{ name: 'One', mode: 'ALL', dueInWorkingDays: 1, memberIds: [max.userId] }]));
            await sendWorkItemReview(owner, item.id);
            return item;
        };
        const expectWithdrawn = async (id: string, reason: 'ITEM_CLOSED' | 'ITEM_DELETED') => {
            const round = await prisma.workItemReviewRound.findFirstOrThrow({ where: { workItemId: id }, orderBy: { number: 'desc' } });
            expect(round).toMatchObject({ status: 'WITHDRAWN', endReason: reason });
            const reviewers = await prisma.workItemReviewer.findMany({ where: { roundId: round.id } });
            expect(reviewers.every((r) => r.withdrawnReason === 'STEP_ENDED')).toBe(true);
            expect((await prisma.workItemReviewStep.findMany({ where: { roundId: round.id } })).every((s) => s.status === 'WITHDRAWN')).toBe(true);
        };

        it('a state change, and a reopen does not reopen it', async () => {
            const item = await openRound('Close single');
            await setWorkItemState(owner, item.id, { stateId: doneStateId });
            await expectWithdrawn(item.id, 'ITEM_CLOSED');
            const states = await listWorkflowStates(owner, teamId);
            await setWorkItemState(owner, item.id, { stateId: states.find((s) => s.category === 'UNSTARTED')!.id });
            expect((await getWorkItemReview(owner, item.id)).rounds[0]!.status).toBe('WITHDRAWN');
        });

        it('a bulk state change', async () => {
            const item = await openRound('Close bulk');
            await bulkSetWorkItemState(owner, { workItemIds: [item.id], stateCategory: 'CANCELLED' });
            await expectWithdrawn(item.id, 'ITEM_CLOSED');
        });

        it('a board move', async () => {
            const item = await openRound('Close board');
            await moveWorkItemOnBoard(owner, item.id, { stateId: cancelledStateId });
            await expectWithdrawn(item.id, 'ITEM_CLOSED');
        });

        it('a duplicate mark', async () => {
            const original = await newItem('Original');
            const item = await openRound('Close duplicate');
            await addWorkItemRelation(owner, item.id, { type: 'DUPLICATES', toId: original.id });
            await expectWithdrawn(item.id, 'ITEM_CLOSED');
        });

        it("a state's delete into a closed state", async () => {
            const extra = await createWorkflowState(owner, teamId, { name: 'Parked', category: 'STARTED' });
            const item = await openRound('Close state delete');
            await moveWorkItemOnBoard(owner, item.id, { stateId: extra.id });
            expect((await live(item.id)).status).toBe('OPEN');
            await deleteWorkflowState(owner, teamId, extra.id, { moveToStateId: doneStateId });
            await expectWithdrawn(item.id, 'ITEM_CLOSED');
        });

        it('the answer of a question-like type', async () => {
            const question = await addQuestionType(owner);
            const item = await openRound('Close answer', { typeId: question.id, dueDate: '2099-01-01', waitingOnUserId: max.userId });
            const comment = await addComment(rae, item.id, { body: 'The answer' });
            await markWorkItemAnswer(owner, item.id, { commentId: comment.id });
            await expectWithdrawn(item.id, 'ITEM_CLOSED');
        });

        it('a delete, and a restore does not reopen it', async () => {
            const item = await openRound('Delete me');
            await deleteWorkItem(owner, item.id);
            await expectWithdrawn(item.id, 'ITEM_DELETED');
            await restoreWorkItem(owner, item.id);
            expect((await getWorkItemReview(owner, item.id)).rounds[0]!.status).toBe('WITHDRAWN');
        });

        it('a bulk delete', async () => {
            const item = await openRound('Delete us');
            await bulkDeleteWorkItems(owner, [item.id]);
            await expectWithdrawn(item.id, 'ITEM_DELETED');
        });

        it('a person withdrawing the round plans the next one; a planned round survives a close', async () => {
            const item = await openRound('Withdraw me');
            const after = await withdrawWorkItemReview(owner, item.id);
            expect(after.rounds.map((r) => [r.number, r.status])).toEqual([
                [2, 'PLANNED'],
                [1, 'WITHDRAWN'],
            ]);
            expect(after.rounds[1]!.endReason).toBe('WITHDRAWN_BY_PERSON');
            await setWorkItemState(owner, item.id, { stateId: doneStateId });
            expect((await getWorkItemReview(owner, item.id)).rounds[0]!.status).toBe('PLANNED');
            await expect(sendWorkItemReview(owner, item.id)).rejects.toMatchObject({ status: 409, details: { reason: 'ITEM_CLOSED' } });
        });

        it('the purge removes rounds with the item', async () => {
            const item = await openRound('Purge me');
            await prisma.workItem.delete({ where: { id: item.id } });
            expect(await prisma.workItemReviewRound.count({ where: { workItemId: item.id } })).toBe(0);
            expect(await prisma.workItemReviewer.count({ where: { workItemId: item.id } })).toBe(0);
        });
    });

    describe('bells and due days', () => {
        it("a response rings the item's watchers, save whoever the review itself tells, and nobody about their own act", async () => {
            const item = await newItem('Watched');
            for (const who of [mia, rae, max]) await addWatcher(owner, item.id, who.userId);
            await setWorkItemReviewSteps(max, item.id, steps([{ name: 'Only', mode: 'ANY', dueInWorkingDays: 1, memberIds: [max.userId, viewer.userId] }]));
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            // Max sends a round that names Max too: nobody is rung for what they ask of themselves.
            await sendWorkItemReview(max, item.id);
            expect(await rung()).toEqual([`Vic: Max asks you to review ${item.key} "Watched", step "Only".`]);
            const stepId = (await live(item.id)).steps[0]!.id;
            await respondToReviewStep(viewer, item.id, stepId, { outcome: 'RETURNED', text: 'the secret of the response' });
            expect(await rung()).toEqual([
                `Max: Vic returned ${item.key} "Watched" at the review step "Only".`,
                `Mia: Vic returned ${item.key} "Watched" at the review step "Only".`,
                `Rae: ${item.key} "Watched": review returned`,
            ]);
        });

        it("counts the due day on the team's working calendar, and a later change of the calendar never moves it", async () => {
            const team = (await createTeam(owner, { name: 'Weekenders' })).id;
            const project = (await createProject(owner, { teamId: team, name: 'Weekend', keyPrefix: 'WKN' })).id;
            await setTeamWorkingCalendar(owner, team, { name: 'Weekend', timeZone: 'UTC', workingWeekdays: [6, 7] });
            const item = await newItem('On weekends', { projectId: project });
            await setWorkItemReviewSteps(owner, item.id, steps([{ name: 'Weekend', mode: 'ALL', dueInWorkingDays: 3, memberIds: [max.userId] }]));
            const cal = (await runInPmContext(owner, (db) => resolveWorkingCalendars(db, owner, [team]))).forTeam(team);
            const expected = epochDayToDate(workingDaysAfter(cal.compiled, todayIn('UTC', new Date()), 3)).toISOString().slice(0, 10);
            await sendWorkItemReview(owner, item.id);
            const dueOn = (await live(item.id)).steps[0]!.dueOn!;
            expect(dueOn).toBe(expected);
            expect([0, 6]).toContain(new Date(`${dueOn}T00:00:00Z`).getUTCDay());
            await addWorkspaceHolidays(owner, { holidays: [{ day: dueOn, name: 'A day off' }] });
            await setTeamWorkingCalendar(owner, team, { name: 'Weekend', timeZone: 'UTC', workingWeekdays: [1] });
            expect((await live(item.id)).steps[0]!.dueOn).toBe(dueOn);
        });
    });

    describe('isolation, as app_user', () => {
        let itemId = '';
        beforeAll(async () => {
            const item = await newItem('Isolated');
            itemId = item.id;
            await setWorkItemReviewSteps(owner, itemId, steps(twoSteps()));
        });
        const snapshotA = async () => ({
            rounds: await prisma.workItemReviewRound.findMany({ where: { tenantId: A }, orderBy: { id: 'asc' } }),
            steps: await prisma.workItemReviewStep.findMany({ where: { tenantId: A }, orderBy: { id: 'asc' } }),
            reviewers: await prisma.workItemReviewer.findMany({ where: { tenantId: A }, orderBy: { id: 'asc' } }),
        });

        it("B reads and counts none of A's rows", async () => {
            expect(await runInPmContext(outsider, (db) => db.workItemReviewRound.count({}))).toBe(0);
            expect(await runInPmContext(outsider, (db) => db.workItemReviewStep.count({}))).toBe(0);
            expect(await runInPmContext(outsider, (db) => db.workItemReviewer.count({}))).toBe(0);
            expect(await raw(owner, (db) => db.workItemReviewStep.count({ where: { workItemId: itemId } }))).toBe(2);
            await expect(getWorkItemReview(outsider, itemId)).rejects.toMatchObject({ status: 404 });
        });

        it('a workspace whose PM is withdrawn reads none of its own', async () => {
            const without = as('Olive', 'OWNER', 'OWNER', A, []);
            expect(await runInPmContext(without, (db) => db.workItemReviewRound.count({}))).toBe(0);
            expect(await runInPmContext(without, (db) => db.workItemReviewer.count({}))).toBe(0);
        });

        it("B changes or removes none of A's rows and cannot create one in A", async () => {
            const before = await snapshotA();
            const r1 = await runInPmContext(outsider, (db) => db.workItemReviewStep.updateMany({ where: { tenantId: A }, data: { name: 'Hijacked' } }));
            expect(r1.count).toBe(0);
            const r2 = await runInPmContext(outsider, (db) => db.workItemReviewStep.deleteMany({ where: { tenantId: A } }));
            expect(r2.count).toBe(0);
            const r4 = await runInPmContext(outsider, (db) => db.workItemReviewRound.updateMany({ where: { tenantId: A }, data: { version: 99 } }));
            expect(r4.count).toBe(0);
            const r5 = await runInPmContext(outsider, (db) => db.workItemReviewer.updateMany({ where: { tenantId: A }, data: { withdrawnAt: new Date(), withdrawnReason: 'NOT_ELIGIBLE' } }));
            expect(r5.count).toBe(0);
            expect(await snapshotA()).toEqual(before);
            const round = before.rounds.find((r) => r.workItemId === itemId)!;
            await expect(
                runInPmContext(outsider, (db) => db.workItemReviewRound.create({ data: { tenantId: A, workItemId: itemId, number: 9, createdById: outsider.userId } })),
            ).rejects.toThrow();
            await expect(
                runInPmContext(outsider, (db) =>
                    db.workItemReviewStep.create({ data: { tenantId: A, roundId: round.id, workItemId: itemId, position: 9, name: 'Planted', dueInWorkingDays: 1 } }),
                ),
            ).rejects.toThrow();
        });
    });

    it('the audit chain verifies', async () => {
        expect((await verifyAuditChain(A, prisma)).valid).toBe(true);
    });
});
