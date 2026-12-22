/**
 * A work item type's default review steps and its Done check, against a real
 * database (Islestone module A13b):
 *
 *   - the two tables are the workspace's: as `app_user` in workspace B, and in
 *     a workspace whose PM is withdrawn, nothing of A's is read, changed,
 *     removed or created;
 *   - the route matrix: reads under `pm_projects.view`, a change under
 *     `pm_admin.manage`, every key refusal a 403 with an `AUTHZ_DENIED` row;
 *   - setting the defaults: active members only, each step naming somebody,
 *     audited with ids and counts;
 *   - every create path copies them into round 1, PLANNED, never opened: the
 *     dialog and the API, template sub-items, a project template's starter
 *     items, an accepted request and a repeat's copies; the assignee and
 *     people who may not review are dropped, and named;
 *   - a later change to the defaults changes no item; a removed member leaves
 *     every default (the membership's key cascades);
 *   - the Done check: every state path into Done (single, bulk, the board, the
 *     answer, a state's delete, a create into Done) is refused 409
 *     `REVIEW_INCOMPLETE` while the newest round with steps has not completed;
 *     cancelling and a move between Done states are never held; a type that
 *     does not require review holds nothing, nor does an item with no round;
 *   - the audit chain verifies.
 *
 * Islestone's `tests/integration/review-defaults.test.ts` (2.8c; its ADR 0009
 * and owner decisions 149 and 158 to 160), same licensor.
 */
import { randomUUID } from 'crypto';

import { NextRequest } from 'next/server';
import type { PrismaClient, Role } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';

const getTenantCtxMock = jest.fn<Promise<RequestContext>, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    ...jest.requireActual('@/app-layer/context'),
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import * as reviewStepsRoute from '@/app/api/t/[tenantSlug]/pm/work-item-types/[typeId]/review-steps/route';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { acceptIntakeRequest, sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createProject } from '@/app-layer/usecases/pm/project';
import { saveProjectAsTemplate } from '@/app-layer/usecases/pm/project-template';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { bulkSetWorkItemState } from '@/app-layer/usecases/pm/work-item-bulk';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { moveWorkItemOnBoard } from '@/app-layer/usecases/pm/work-item-moves';
import { getWorkItemReview, respondToReviewStep, sendWorkItemReview, setWorkItemReviewSteps, withdrawWorkItemReview } from '@/app-layer/usecases/pm/work-item-review';
import { getTypeReviewSteps, setTypeReviewSteps } from '@/app-layer/usecases/pm/work-item-review-defaults';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { createWorkflowState, deleteWorkflowState, listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { verifyAuditChain } from '@/lib/audit';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-rdef-a-${SUITE}`;
const B = `pm-rdef-b-${SUITE}`;
const users: Record<string, string> = {};
const orgIds: string[] = [];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST'] as const;
type PmRole = (typeof ROLES)[number];
type StepIn = { name: string; mode: 'ALL' | 'ANY'; dueInWorkingDays: number; memberIds?: string[] };

const held = { status: 409, details: { reason: 'REVIEW_INCOMPLETE' } };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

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

describeFn("a type's default review steps and the Done check", () => {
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
    let doneStateId = '';
    let otherDoneStateId = '';
    let cancelledStateId = '';
    let startedStateId = '';
    let typeSeq = 0;

    const stepsOf = (s: StepIn[]) => s.map((x) => ({ memberIds: [] as string[], recipientListIds: [] as string[], ...x }));
    const defaults = (): StepIn[] => [
        { name: 'Peer review', mode: 'ALL', dueInWorkingDays: 2, memberIds: [max.userId, mia.userId] },
        { name: 'Legal', mode: 'ANY', dueInWorkingDays: 3, memberIds: [rae.userId] },
    ];
    /** A type with the two default steps; `required` for the Done check. */
    const reviewedType = async (required: boolean, steps: StepIn[] = defaults()) => {
        typeSeq += 1;
        const type = await createWorkItemType(owner, { name: `Reviewed ${typeSeq}` });
        await setTypeReviewSteps(owner, type.id, { reviewRequiredForDone: required, steps: stepsOf(steps) });
        return type.id;
    };
    const roundsOf = (workItemId: string) =>
        prisma.workItemReviewRound.findMany({
            where: { tenantId: A, workItemId },
            orderBy: { number: 'asc' },
            include: { steps: { orderBy: { position: 'asc' }, include: { reviewers: true } } },
        });
    const newItem = (typeId: string, extra: Record<string, unknown> = {}) =>
        createWorkItem(owner, { projectId, typeId, title: 'Held', assigneeId: mia.userId, ...extra } as Parameters<typeof createWorkItem>[1]);
    /** Send round 1 and sign every step off, as the people named. */
    const completeReview = async (workItemId: string) => {
        await sendWorkItemReview(owner, workItemId);
        for (const signer of [max, rae]) {
            const step = (await getWorkItemReview(owner, workItemId)).rounds[0]!.steps.find((s) => s.status === 'OPEN')!;
            await respondToReviewStep(signer, workItemId, step.id, { outcome: 'SIGNED_OFF' });
        }
        expect((await getWorkItemReview(owner, workItemId)).rounds[0]!.status).toBe('COMPLETED');
    };
    const createdAudit = async (id: string) => (await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: id, action: 'WORK_ITEM_CREATED' } }))?.metadataJson;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        for (const id of [A, B]) {
            const org = await prisma.organization.create({ data: { name: `${id}-org`, slug: `${id}-org` } });
            orgIds.push(org.id);
            await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: org.id } });
            await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'PM' } });
        }
        const mk = async (key: string, tenantId: string, role: Role, pmRole: PmRole) => {
            const email = `pm-rdef-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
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
        guest = await mk('Gus', A, 'READER', 'GUEST');
        outsider = await mk('Bea', B, 'OWNER', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        projectId = (await createProject(owner, { teamId, name: 'Support', keyPrefix: 'SUP' })).id;
        const states = await listWorkflowStates(owner, teamId);
        doneStateId = states.find((s) => s.category === 'DONE')!.id;
        cancelledStateId = states.find((s) => s.category === 'CANCELLED')!.id;
        startedStateId = states.find((s) => s.category === 'STARTED')!.id;
        otherDoneStateId = (await createWorkflowState(owner, teamId, { name: 'Shipped', category: 'DONE' })).id;
    });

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
        const sys = [`sys_${A}`, `sys_${B}`];
        await deleteAuditRowsForUsers(prisma, [...sys, ...Object.values(users)]);
        await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
        await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
        await prisma.user.deleteMany({ where: { id: { in: [...sys, ...Object.values(users)] } } });
        await prisma.$disconnect();
    });

    describe('setting the defaults', () => {
        it('stores them in order with whom each names, replaces them as a whole, and audits ids and counts', async () => {
            const typeId = await reviewedType(true);
            const got = await getTypeReviewSteps(viewer, typeId);
            expect(got.reviewRequiredForDone).toBe(true);
            expect(got.steps.map((s) => [s.position, s.name, s.mode, s.dueInWorkingDays, s.memberIds.length])).toEqual([
                [1, 'Peer review', 'ALL', 2, 2],
                [2, 'Legal', 'ANY', 3, 1],
            ]);
            expect([...got.steps[0]!.memberIds].sort()).toEqual([max.userId, mia.userId].sort());
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: typeId, action: 'WORK_ITEM_TYPE_REVIEW_STEPS_SET' } });
            expect(entry?.metadataJson).toMatchObject({ stepCount: 2, stepCountBefore: 0, reviewRequiredForDone: true });
            expect(entry?.detailsJson).toMatchObject({ changedFields: ['reviewSteps', 'reviewRequiredForDone'] });
            expect(JSON.stringify([entry?.metadataJson, entry?.detailsJson, entry?.details])).not.toContain('Peer review');
            const after = await setTypeReviewSteps(admin, typeId, { reviewRequiredForDone: false, steps: stepsOf([{ name: 'Only', mode: 'ANY', dueInWorkingDays: 1, memberIds: [rae.userId, rae.userId] }]) });
            expect(after).toMatchObject({ reviewRequiredForDone: false, steps: [{ position: 1, name: 'Only', memberIds: [rae.userId] }] });
            expect(await getTypeReviewSteps(owner, typeId)).toEqual(after);
        });

        it('refuses a step naming nobody, a guest, a stranger, a blank name, a member without the key and an unknown type', async () => {
            const typeId = (await createWorkItemType(owner, { name: 'Strict' })).id;
            const put = (steps: StepIn[], ctx = owner, id = typeId) => setTypeReviewSteps(ctx, id, { reviewRequiredForDone: false, steps: stepsOf(steps) });
            const one = (over: Partial<StepIn> = {}): StepIn[] => [{ name: 'Check', mode: 'ALL', dueInWorkingDays: 1, memberIds: [rae.userId], ...over }];
            await expect(put(one({ memberIds: [] }))).rejects.toMatchObject({ status: 400, details: { reason: 'STEP_HAS_NO_REVIEWERS' } });
            await expect(put(one({ memberIds: ['nobody'] }))).rejects.toMatchObject({ status: 400, details: { reason: 'REVIEWER_NOT_ELIGIBLE' } });
            await expect(put(one({ memberIds: [guest.userId] }))).rejects.toMatchObject({ status: 400, details: { reason: 'REVIEWER_NOT_ELIGIBLE' } });
            await expect(put(one({ memberIds: [outsider.userId] }))).rejects.toMatchObject({ status: 400, details: { reason: 'REVIEWER_NOT_ELIGIBLE' } });
            await expect(put(one({ name: '   ' }))).rejects.toMatchObject({ status: 400, details: { reason: 'STEP_NAME_INVALID' } });
            await expect(put(one(), mia)).rejects.toMatchObject({ status: 403 });
            await expect(put(one(), owner, 'no-such-type')).rejects.toMatchObject({ status: 404 });
            expect((await getTypeReviewSteps(owner, typeId)).steps).toEqual([]);
        });
    });

    describe('every create path copies them, never opened', () => {
        const planned = async (id: string) => (await roundsOf(id)).map((r) => [r.number, r.status, r.steps.length]);

        it('the dialog and the API: round 1 PLANNED, the assignee dropped and named, nobody asked', async () => {
            const typeId = await reviewedType(false);
            const item = await newItem(typeId, { title: 'From the dialog' });
            const [round, ...more] = await roundsOf(item.id);
            expect(more).toEqual([]);
            expect(round).toMatchObject({ number: 1, status: 'PLANNED', startedAt: null, createdById: owner.userId });
            expect(round!.steps.map((s) => [s.position, s.name, s.mode, s.dueInWorkingDays, s.status, s.reviewers.map((r) => r.userId)])).toEqual([
                [1, 'Peer review', 'ALL', 2, 'PENDING', [max.userId]],
                [2, 'Legal', 'ANY', 3, 'PENDING', [rae.userId]],
            ]);
            expect(await createdAudit(item.id)).toMatchObject({ reviewStepsFromType: 2, reviewDefaultsDropped: [{ userId: mia.userId, reason: 'BECAME_ASSIGNEE' }] });
            expect(await prisma.notification.count({ where: { tenantId: A, type: 'PM_WORK_ITEM_REVIEW_REQUESTED' as never } })).toBe(0);
        });

        it('a person who has lost their view of the projects is dropped; a step left naming nobody stays and cannot be sent', async () => {
            const typeId = await reviewedType(false, [{ name: 'Vic only', mode: 'ALL', dueInWorkingDays: 1, memberIds: [viewer.userId] }]);
            const roleOf = { where: { tenantId_userId_module: { tenantId: A, userId: viewer.userId, module: 'PM' as const } } };
            await prisma.tenantModuleRole.update({ ...roleOf, data: { role: 'GUEST' } });
            const item = await newItem(typeId).finally(() => prisma.tenantModuleRole.update({ ...roleOf, data: { role: 'VIEWER' } }));
            const [round] = await roundsOf(item.id);
            expect(round!.steps.map((s) => [s.name, s.reviewers.length])).toEqual([['Vic only', 0]]);
            expect(await createdAudit(item.id)).toMatchObject({ reviewDefaultsDropped: [{ userId: viewer.userId, reason: 'NOT_ELIGIBLE' }] });
            await expect(sendWorkItemReview(owner, item.id)).rejects.toMatchObject({ status: 409, details: { reason: 'NO_REVIEWERS' } });
        });

        it("a template's item and each of its sub-items", async () => {
            const typeId = await reviewedType(false);
            const template = await createWorkItemTemplate(owner, projectId, { name: 'Plan', title: 'Plan', typeId, subItems: [{ title: 'Step one' }, { title: 'Step two' }] });
            const made = await createWorkItem(owner, { projectId, templateId: template.id });
            const subs = await prisma.workItem.findMany({ where: { tenantId: A, parentId: made.id }, select: { id: true } });
            expect(subs).toHaveLength(2);
            for (const id of [made.id, ...subs.map((s) => s.id)]) expect(await planned(id)).toEqual([[1, 'PLANNED', 2]]);
        });

        it("a project template's starter items", async () => {
            const typeId = await reviewedType(false);
            const source = (await createProject(owner, { teamId, name: 'Source', keyPrefix: 'SRC' })).id;
            await createWorkItem(owner, { projectId: source, typeId, title: 'a starter' });
            const template = await saveProjectAsTemplate(owner, { fromProjectId: source, name: 'Starter', includeItems: true });
            const made = await createProject(owner, { teamId, name: 'From the template', keyPrefix: 'NEW', templateId: template.id });
            const starter = await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, projectId: made.id }, select: { id: true } });
            expect(await planned(starter.id)).toEqual([[1, 'PLANNED', 2]]);
        });

        it('an accepted request', async () => {
            const typeId = await reviewedType(false);
            await setProjectIntake(owner, projectId, { enabled: true, notifyUserIds: [] });
            const form = await createIntakeForm(owner, { projectId, name: 'Report', definition: { fields: [] } } as Parameters<typeof createIntakeForm>[1]);
            const sent = await sendIntakeRequest(mia, form.id, { title: 'Please look', answers: {} });
            const request = await prisma.intakeRequest.findUniqueOrThrow({ where: { id: sent.id }, select: { version: true } });
            const accepted = await acceptIntakeRequest(owner, sent.id, { typeId }, request.version);
            expect(await planned(accepted.workItemId!)).toEqual([[1, 'PLANNED', 2]]);
        });

        it("a repeat's copy", async () => {
            const typeId = await reviewedType(false);
            const source = await createWorkItem(rae, { projectId, typeId, title: 'Monthly close', dueDate: day(0) });
            const rule = await setWorkItemRecurrence(rae, source.id, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
            const sys = await buildTenantSystemJobContext({ tenantId: A, tenantSlug: A, job: 'pm-work-item-recurrence', discriminator: 'pm-review-defaults-test' } as never);
            expect(await runWorkspaceRecurrences(sys, new Date(`${rule.nextOccurrenceOn!}T00:00:00Z`))).toMatchObject({ created: 1, held: 0, failed: 0 });
            const copy = await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, recurrenceId: rule.id, id: { not: source.id } }, orderBy: { createdAt: 'desc' }, select: { id: true } });
            expect(await planned(copy.id)).toEqual([[1, 'PLANNED', 2]]);
        });

        it('a type with no defaults plans nothing; a later change changes no item; a removed member leaves every default', async () => {
            const bare = (await createWorkItemType(owner, { name: 'Bare of steps' })).id;
            expect(await roundsOf((await newItem(bare)).id)).toEqual([]);
            const typeId = await reviewedType(false);
            const item = await newItem(typeId, { title: 'Copied before' });
            await setTypeReviewSteps(owner, typeId, { reviewRequiredForDone: false, steps: [] });
            expect((await roundsOf(item.id))[0]!.steps).toHaveLength(2);
            const email = `pm-rdef-leo-${SUITE}@example.com`;
            users.Leo = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Leo' } })).id;
            const membership = await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.Leo, role: 'EDITOR' } });
            await setTypeReviewSteps(owner, typeId, { reviewRequiredForDone: false, steps: stepsOf([{ name: 'Leo', mode: 'ALL', dueInWorkingDays: 1, memberIds: [users.Leo, max.userId] }]) });
            await removeTenantMember(owner, { membershipId: membership.id });
            expect((await getTypeReviewSteps(owner, typeId)).steps[0]!.memberIds).toEqual([max.userId]);
        });
    });

    describe('the Done check', () => {
        it('a single state change into Done is refused until the round completes; cancelling never is', async () => {
            const typeId = await reviewedType(true);
            const item = await newItem(typeId);
            await expect(setWorkItemState(owner, item.id, { stateId: doneStateId })).rejects.toMatchObject(held);
            await expect(setWorkItemState(admin, item.id, { stateId: doneStateId })).rejects.toThrow(`${item.key} cannot move to Done: round 1 of its review has not been sent. Cancelling is always allowed.`);
            expect((await getWorkItem(owner, item.id)).stateCategory).not.toBe('DONE');
            await completeReview(item.id);
            expect((await setWorkItemState(owner, item.id, { stateId: doneStateId })).stateCategory).toBe('DONE');
            // Between two Done states: never held.
            expect((await setWorkItemState(owner, item.id, { stateId: otherDoneStateId })).stateId).toBe(otherDoneStateId);
            const cancelled = await newItem(typeId);
            expect((await setWorkItemState(owner, cancelled.id, { stateId: cancelledStateId })).stateCategory).toBe('CANCELLED');
        });

        it('an open, returned or withdrawn round holds; an item reopened after a close withdrew its round stays held', async () => {
            const typeId = await reviewedType(true);
            const item = await newItem(typeId);
            await sendWorkItemReview(owner, item.id);
            await expect(setWorkItemState(owner, item.id, { stateId: doneStateId })).rejects.toThrow(/round 1 of its review is open at the step "Peer review"/);
            const step = (await getWorkItemReview(owner, item.id)).rounds[0]!.steps[0]!;
            await respondToReviewStep(max, item.id, step.id, { outcome: 'RETURNED', text: 'Needs work' });
            await expect(setWorkItemState(owner, item.id, { stateId: doneStateId })).rejects.toMatchObject({ details: { roundNumber: 2, roundStatus: 'PLANNED' } });
            // The planned round emptied of its steps leaves the returned one deciding.
            const two = (await getWorkItemReview(owner, item.id)).rounds[0]!;
            await setWorkItemReviewSteps(owner, item.id, { steps: [] }, two.version);
            await expect(setWorkItemState(owner, item.id, { stateId: doneStateId })).rejects.toThrow(/round 1 of its review was returned/);
            const gone = await newItem(typeId);
            await sendWorkItemReview(owner, gone.id);
            await withdrawWorkItemReview(owner, gone.id);
            await expect(setWorkItemState(owner, gone.id, { stateId: doneStateId })).rejects.toMatchObject(held);
            // Cancelled (the close withdraws the round), reopened: still held until a new round completes.
            const other = await newItem(typeId);
            await sendWorkItemReview(owner, other.id);
            await setWorkItemState(owner, other.id, { stateId: cancelledStateId });
            await setWorkItemState(owner, other.id, { stateId: startedStateId });
            await expect(setWorkItemState(owner, other.id, { stateId: doneStateId })).rejects.toThrow(/round 1 of its review was withdrawn/);
        });

        it('a type that does not require review holds nothing, nor does an item with no review steps', async () => {
            const loose = await reviewedType(false);
            expect((await setWorkItemState(owner, (await newItem(loose)).id, { stateId: doneStateId })).stateCategory).toBe('DONE');
            const bare = (await createWorkItemType(owner, { name: 'Bare' })).id;
            await setTypeReviewSteps(owner, bare, { reviewRequiredForDone: true, steps: [] });
            expect((await setWorkItemState(owner, (await newItem(bare)).id, { stateId: doneStateId })).stateCategory).toBe('DONE');
            // A planned round emptied of its steps is no review.
            const emptied = await newItem(await reviewedType(true));
            const round = (await getWorkItemReview(owner, emptied.id)).rounds[0]!;
            await setWorkItemReviewSteps(owner, emptied.id, { steps: [] }, round.version);
            expect((await setWorkItemState(owner, emptied.id, { stateId: doneStateId })).stateCategory).toBe('DONE');
        });

        it('bulk is all or nothing, naming the held item', async () => {
            const a = await newItem(await reviewedType(false));
            const b = await newItem(await reviewedType(true));
            await expect(bulkSetWorkItemState(owner, { workItemIds: [a.id, b.id], stateCategory: 'DONE' })).rejects.toMatchObject({ ...held, details: { workItemId: b.id } });
            expect((await getWorkItem(owner, a.id)).stateCategory).not.toBe('DONE');
            await bulkSetWorkItemState(owner, { workItemIds: [a.id, b.id], stateCategory: 'CANCELLED' });
            expect((await getWorkItem(owner, b.id)).stateCategory).toBe('CANCELLED');
        });

        it('the board move and the answer are refused the same way', async () => {
            const typeId = await reviewedType(true);
            const item = await newItem(typeId);
            await expect(moveWorkItemOnBoard(owner, item.id, { stateId: doneStateId })).rejects.toMatchObject(held);
            await setTypeField(owner, typeId, { field: 'answer', requirement: 'OPTIONAL' });
            const asked = await newItem(typeId);
            const comment = await addComment(rae, asked.id, { body: 'This is the answer' });
            const mark = () => markWorkItemAnswer(owner, asked.id, { commentId: comment.id, stateId: doneStateId });
            await expect(mark()).rejects.toMatchObject(held);
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: asked.id }, select: { answerCommentId: true } })).answerCommentId).toBeNull();
            await completeReview(asked.id);
            expect((await mark()).stateCategory).toBe('DONE');
        });

        it("a state's delete into a Done state is refused while an item in it is held", async () => {
            const typeId = await reviewedType(true);
            const extra = await createWorkflowState(owner, teamId, { name: 'Doing', category: 'STARTED' });
            const [one, two] = [await newItem(typeId, { stateId: extra.id }), await newItem(typeId, { stateId: extra.id })];
            const remove = () => deleteWorkflowState(owner, teamId, extra.id, { moveToStateId: doneStateId });
            await expect(remove()).rejects.toMatchObject({ status: 409, details: { reason: 'REVIEW_INCOMPLETE', itemCount: 2 } });
            await completeReview(one.id);
            await expect(remove()).rejects.toThrow(`A work item in this state cannot move to Done until its review is complete (${two.key}).`);
            await completeReview(two.id);
            expect(await remove()).toMatchObject({ deleted: true, movedItems: 2 });
        });

        it('a create into a Done state is refused when the copied steps would hold it, and leaves nothing', async () => {
            const typeId = await reviewedType(true);
            await expect(newItem(typeId, { stateId: doneStateId, title: 'born done' })).rejects.toMatchObject({ ...held, details: { atCreate: true } });
            expect(await prisma.workItem.count({ where: { tenantId: A, title: 'born done' } })).toBe(0);
            expect((await newItem(await reviewedType(false), { stateId: doneStateId })).stateCategory).toBe('DONE');
        });
    });

    describe('the route matrix', () => {
        const ctxFor = (role: PmRole) => ({ OWNER: owner, ADMIN: admin, MEMBER: max, VIEWER: viewer, GUEST: guest })[role];
        const denied = () => prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED' } });
        const call = async (role: PmRole, method: 'GET' | 'PUT', typeId: string, body?: unknown) => {
            getTenantCtxMock.mockResolvedValue({ ...ctxFor(role), requestId: `rdef-${role}-${Math.random()}` });
            const req = new NextRequest(`http://localhost/api/t/${A}/pm/work-item-types/${typeId}/review-steps`, {
                method,
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.7' },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            return (await reviewStepsRoute[method](req, { params: Promise.resolve({ tenantSlug: A, typeId }) })).status;
        };
        const EXPECT = {
            GET: { OWNER: 200, ADMIN: 200, MEMBER: 200, VIEWER: 200, GUEST: 403 },
            PUT: { OWNER: 200, ADMIN: 200, MEMBER: 403, VIEWER: 403, GUEST: 403 },
        } as const;

        it.each(ROLES.flatMap((role) => (['GET', 'PUT'] as const).map((m) => [m, role] as const)))('%s as %s', async (method, role) => {
            const typeId = (await createWorkItemType(owner, { name: `Matrix ${method} ${role}` })).id;
            const before = await denied();
            const body = { reviewRequiredForDone: true, steps: stepsOf([{ name: 'Check', mode: 'ALL', dueInWorkingDays: 2, memberIds: [rae.userId] }]) };
            const status = await call(role, method, typeId, method === 'PUT' ? body : undefined);
            expect({ method, role, status }).toEqual({ method, role, status: EXPECT[method][role] });
            expect(await denied()).toBe(before + (status === 403 ? 1 : 0));
        });

        it('a body that does not parse is a 400', async () => {
            const typeId = (await createWorkItemType(owner, { name: 'Matrix bad' })).id;
            expect(await call('OWNER', 'PUT', typeId, { steps: [] })).toBe(400);
        });
    });

    describe('isolation, as app_user', () => {
        let typeId = '';
        beforeAll(async () => {
            typeId = await reviewedType(true);
        });
        const snapshotA = async () => ({
            steps: await prisma.workItemTypeReviewStep.findMany({ where: { tenantId: A }, orderBy: { id: 'asc' } }),
            reviewers: await prisma.workItemTypeReviewStepReviewer.findMany({ where: { tenantId: A }, orderBy: { id: 'asc' } }),
        });

        it("B, and A without PM, read and count none of A's rows", async () => {
            const withdrawn = as('Olive', 'OWNER', 'OWNER', A, []);
            for (const ctx of [outsider, withdrawn]) {
                expect(await runInPmContext(ctx, (db) => db.workItemTypeReviewStep.count({}))).toBe(0);
                expect(await runInPmContext(ctx, (db) => db.workItemTypeReviewStepReviewer.count({}))).toBe(0);
            }
            expect(await runInPmContext(owner, (db) => db.workItemTypeReviewStep.count({ where: { typeId } }))).toBe(2);
            await expect(getTypeReviewSteps(outsider, typeId)).rejects.toMatchObject({ status: 404 });
        });

        it("B changes or removes none of A's rows and cannot create one in A", async () => {
            const before = await snapshotA();
            const none = [
                await runInPmContext(outsider, (db) => db.workItemTypeReviewStep.updateMany({ where: { tenantId: A }, data: { name: 'Hijacked' } })),
                await runInPmContext(outsider, (db) => db.workItemTypeReviewStep.deleteMany({ where: { tenantId: A } })),
                await runInPmContext(outsider, (db) => db.workItemTypeReviewStepReviewer.deleteMany({ where: { tenantId: A } })),
            ];
            expect(none.map((r) => r.count)).toEqual([0, 0, 0]);
            await expect(
                runInPmContext(outsider, (db) => db.workItemTypeReviewStep.create({ data: { tenantId: A, typeId, position: 9, name: 'Planted', dueInWorkingDays: 1 } })),
            ).rejects.toThrow();
            await expect(
                runInPmContext(outsider, (db) => db.workItemTypeReviewStepReviewer.create({ data: { tenantId: A, stepId: before.steps[0]!.id, userId: rae.userId } })),
            ).rejects.toThrow();
            expect(await snapshotA()).toEqual(before);
        });

        it('the database refuses a nameless step, a step due beyond 60 days, and a reviewer who is no member', async () => {
            const bad = (data: Record<string, unknown>) =>
                prisma.workItemTypeReviewStep.create({ data: { tenantId: A, typeId, position: 9, name: 'Fine', dueInWorkingDays: 1, ...data } as never });
            await expect(bad({ name: '' })).rejects.toThrow(/WorkItemTypeReviewStep_name_length/);
            await expect(bad({ dueInWorkingDays: 61 })).rejects.toThrow(/WorkItemTypeReviewStep_due_in_working_days/);
            await expect(bad({ position: 0 })).rejects.toThrow(/WorkItemTypeReviewStep_position_positive/);
            const stepId = (await snapshotA()).steps[0]!.id;
            await expect(prisma.workItemTypeReviewStepReviewer.create({ data: { tenantId: A, stepId, userId: outsider.userId } })).rejects.toThrow();
        });
    });

    it('the audit chain verifies', async () => {
        expect((await verifyAuditChain(A, prisma)).valid).toBe(true);
    });
});
