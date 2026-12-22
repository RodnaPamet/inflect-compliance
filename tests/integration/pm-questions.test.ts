/**
 * Questions and the marked answer (Islestone module A10c), against a real
 * database, as `app_user`:
 *
 *   - what migration `20261222120000_pm_answers` adds: the composite key
 *     refusing another item's comment, the trigger refusing a soft delete of
 *     the marked comment while a re-wrap of its text passes;
 *   - "Add the Question type": the type and its field set in one go, under
 *     `pm_admin.manage`, a taken name refused, nothing seeded;
 *   - the creator of an item whose type shows the answer watches it, on a
 *     create and on a template's sub-items;
 *   - marking: a person under `pm_work_items.edit` only, where the field set
 *     shows the answer; an open item moves to the team's first live Done state
 *     or the one chosen, waiting on cleared, one transition, audited; a closed
 *     item keeps its state;
 *   - clearing keeps the state; the marked comment is locked for edit and
 *     delete, an administrator moderates by clearing then deleting; what the
 *     comments list offers follows;
 *   - an answered item is purged with its comments; the audit chain verifies.
 *
 * Islestone's `tests/integration/questions.test.ts`, same licensor, on the
 * module's tables, keys and contexts. Its bells are `pm-bells.test.ts`'s.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import type { RequestContext } from '@/app-layer/types';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { clearWorkItemAnswer, markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { addComment, deleteComment, editComment, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { purgeWorkspaceWorkItems, WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { addQuestionType, createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { createWorkflowState, listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { verifyAuditChain } from '@/lib/audit';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { itemTextPlainText } from '@/lib/pm/item-text';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-qna-a-${SUITE}`;
const ORG = `pm-qna-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole: string | null, heldModules: GrantedModuleId[] = ['PM']) {
    const inflectRole: Role = 'OWNER';
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('owner', 'OWNER');
const member = () => as('member', 'MEMBER');
const viewer = () => as('viewer', 'VIEWER');

describeFn('questions and the marked answer', () => {
    let today: Date;
    const k = (n: number) => dayKey(addDays(today, n));
    let teamId = '';
    let projectId = '';
    let doneStateId = '';
    let cancelledStateId = '';
    let questionTypeId = '';
    let plainTypeId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        today = cycleToday();
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['member', 'EDITOR'], ['viewer', 'READER']] as Array<[string, Role]>) {
            const email = `pm-qna-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
        }
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Questions', keyPrefix: 'QNA' })).id;
        const states = await listWorkflowStates(owner(), teamId);
        doneStateId = states.find((s) => s.category === 'DONE')!.id;
        cancelledStateId = states.find((s) => s.category === 'CANCELLED')!.id;
        plainTypeId = (await createWorkItemType(owner(), { name: 'Plain' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { assigneeId: null, waitingOnUserId: null } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        // Deleting the workspace takes answered items and their comments together (the key is NO ACTION).
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    /** An open question by the member, waiting on the owner, with a comment by each. */
    const askQuestion = async (title: string) => {
        const item = await createWorkItem(member(), { projectId, typeId: questionTypeId, title, dueDate: k(5), waitingOnUserId: users.owner });
        const mine = await addComment(member(), item.id, { body: 'What is the deadline?' });
        const reply = await addComment(owner(), item.id, { body: 'Friday, end of day.' });
        return { item, mine, reply };
    };
    const watchers = (workItemId: string) => prisma.workItemWatcher.count({ where: { tenantId: A, workItemId } });

    describe('Add the Question type', () => {
        it("makes the type and its field set under the module's administration; nothing is seeded; a taken name is refused", async () => {
            expect(await prisma.workItemType.count({ where: { tenantId: A, name: 'Question' } })).toBe(0);
            await expect(addQuestionType(member())).rejects.toMatchObject({ status: 403 });
            const type = await addQuestionType(owner());
            questionTypeId = type.id;
            expect(type.name).toBe('Question');
            const rows = await prisma.workItemTypeField.findMany({ where: { tenantId: A, typeId: type.id }, orderBy: { builtInField: 'asc' } });
            expect(rows.map((r) => [r.builtInField, r.requirement])).toEqual([
                ['answer', 'OPTIONAL'],
                ['dueDate', 'REQUIRED'],
                ['waitingOn', 'REQUIRED'],
            ]);
            await expect(addQuestionType(owner())).rejects.toMatchObject({ status: 409, details: { reason: 'TYPE_NAME_TAKEN' } });
            await expect(addQuestionType(owner(), { name: 'Support question' })).resolves.toMatchObject({ name: 'Support question' });
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_TYPE_FIELD_SET', entityId: type.id } })).toBe(3);
        });

        it('its items need a due date and someone they wait on', async () => {
            await expect(createWorkItem(member(), { projectId, typeId: questionTypeId, title: 'bare' })).rejects.toMatchObject({
                status: 400,
                details: { reason: 'FIELD_SET_UNMET', fields: ['waitingOn', 'dueDate'] },
            });
        });
    });

    describe('the creator watches', () => {
        it('when the type shows the answer, and not otherwise', async () => {
            const { item } = await askQuestion('who watches');
            expect(await prisma.workItemWatcher.findMany({ where: { tenantId: A, workItemId: item.id }, select: { userId: true } })).toEqual([{ userId: users.member }]);
            const plain = await createWorkItem(member(), { projectId, typeId: plainTypeId, title: 'plain' });
            expect(await watchers(plain.id)).toBe(0);
            const created = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'WORK_ITEM_CREATED', entityId: item.id } });
            expect(JSON.stringify(created?.metadataJson)).toContain('creatorWatching');
        });

        it("on a template's sub-items too", async () => {
            const typeId = (await createWorkItemType(owner(), { name: 'Open question' })).id;
            await setTypeField(owner(), typeId, { field: 'answer', requirement: 'OPTIONAL' });
            const template = await createWorkItemTemplate(owner(), projectId, { name: 'Two questions', title: 'Ask', typeId, subItems: [{ title: 'And this' }] });
            const parent = await createWorkItem(member(), { projectId, templateId: template.id });
            const sub = await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, parentId: parent.id }, select: { id: true } });
            expect(await watchers(parent.id)).toBe(1);
            expect(await watchers(sub.id)).toBe(1);
        });
    });

    describe('marking', () => {
        it("moves an open item to the team's first Done state, clears waiting on, records one transition and audits both", async () => {
            const { item, reply } = await askQuestion('when is it due');
            expect(item.waitingOnUserId).toBe(users.owner);
            const before = await prisma.workItemTransition.count({ where: { tenantId: A, workItemId: item.id } });
            const marked = await markWorkItemAnswer(owner(), item.id, { commentId: reply.id }, item.version);
            expect(marked).toMatchObject({ answerCommentId: reply.id, stateId: doneStateId, stateCategory: 'DONE', waitingOnUserId: null });
            expect(marked.answer).toMatchObject({ id: reply.id, authorUserId: users.owner });
            expect(itemTextPlainText(marked.answer!.body!)).toBe('Friday, end of day.');
            expect(marked.version).toBe(item.version + 1);
            expect(await prisma.workItemTransition.count({ where: { tenantId: A, workItemId: item.id } })).toBe(before + 1);
            const actions = (await prisma.auditLog.findMany({ where: { tenantId: A, entityId: item.id }, orderBy: { createdAt: 'asc' }, select: { action: true } })).map((a) => a.action);
            expect(actions.slice(-2)).toEqual(['WORK_ITEM_ANSWER_MARKED', 'WORK_ITEM_STATE_CHANGED']);
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: item.id, action: 'WORK_ITEM_ANSWER_MARKED' } });
            expect(JSON.stringify(entry)).not.toContain('Friday');
            // The same comment again changes nothing.
            expect((await markWorkItemAnswer(owner(), item.id, { commentId: reply.id })).version).toBe(marked.version);
        });

        it('moves it to the Done state the person chose when the team has several; refuses one that is not', async () => {
            const released = await createWorkflowState(owner(), teamId, { name: 'Released', category: 'DONE' });
            const { item, reply } = await askQuestion('which done');
            await expect(markWorkItemAnswer(owner(), item.id, { commentId: reply.id, stateId: cancelledStateId })).rejects.toMatchObject({ status: 400, details: { reason: 'NOT_A_DONE_STATE' } });
            await expect(markWorkItemAnswer(owner(), item.id, { commentId: reply.id, stateId: released.id })).resolves.toMatchObject({ stateId: released.id });
        });

        it('on a closed item changes only the answer; clearing keeps the state and never reopens', async () => {
            const { item, mine, reply } = await askQuestion('closed already');
            await setWorkItemState(owner(), item.id, { stateId: cancelledStateId });
            expect(await markWorkItemAnswer(member(), item.id, { commentId: mine.id })).toMatchObject({ answerCommentId: mine.id, stateId: cancelledStateId });
            expect(await markWorkItemAnswer(member(), item.id, { commentId: reply.id })).toMatchObject({ answerCommentId: reply.id, stateId: cancelledStateId });
            expect(await clearWorkItemAnswer(member(), item.id)).toMatchObject({ answerCommentId: null, stateId: cancelledStateId, answer: null });
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_ANSWER_CLEARED', entityId: item.id } })).toBe(1);
        });

        it("is a person's act: an API key, an agent, a job and a viewer are refused", async () => {
            const { item, reply } = await askQuestion('who may mark');
            const key = { ...owner(), apiKeyId: 'key-1' } as RequestContext;
            const agent = { ...owner(), agentId: 'agent-1' } as RequestContext;
            const job = { ...owner(), actorType: 'JOB' } as RequestContext;
            for (const ctx of [key, agent, job]) {
                await expect(markWorkItemAnswer(ctx, item.id, { commentId: reply.id })).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
                await expect(clearWorkItemAnswer(ctx, item.id)).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
            }
            await expect(markWorkItemAnswer(viewer(), item.id, { commentId: reply.id })).rejects.toMatchObject({ status: 403 });
            await expect(clearWorkItemAnswer(viewer(), item.id)).rejects.toMatchObject({ status: 403 });
        });

        it("is refused where the type hides the answer, for another item's or a deleted comment, and on a stale version", async () => {
            const plain = await createWorkItem(member(), { projectId, typeId: plainTypeId, title: 'not a question' });
            const c = await addComment(member(), plain.id, { body: 'hello' });
            await expect(markWorkItemAnswer(owner(), plain.id, { commentId: c.id })).rejects.toMatchObject({ status: 400, details: { reason: 'FIELD_HIDDEN', fields: ['answer'] } });
            const { item, mine, reply } = await askQuestion('stale');
            await expect(markWorkItemAnswer(owner(), item.id, { commentId: c.id })).rejects.toMatchObject({ status: 404 });
            await deleteComment(member(), item.id, mine.id);
            await expect(markWorkItemAnswer(owner(), item.id, { commentId: mine.id })).rejects.toMatchObject({ status: 404 });
            const fresh = await getWorkItem(owner(), item.id);
            await expect(markWorkItemAnswer(owner(), item.id, { commentId: reply.id }, fresh.version - 1)).rejects.toMatchObject({ status: 409, details: { reason: 'VERSION_CONFLICT' } });
        });

        it('showing the answer on another type makes it question-like: no type identity in code', async () => {
            const typeId = (await createWorkItemType(owner(), { name: 'Decision' })).id;
            await setTypeField(owner(), typeId, { field: 'answer', requirement: 'OPTIONAL' });
            const item = await createWorkItem(member(), { projectId, typeId, title: 'pick a vendor' });
            const c = await addComment(owner(), item.id, { body: 'Vendor B' });
            await expect(markWorkItemAnswer(member(), item.id, { commentId: c.id })).resolves.toMatchObject({ answerCommentId: c.id, stateCategory: 'DONE' });
        });
    });

    describe('the marked comment is locked', () => {
        const offered = async (ctx: RequestContext, workItemId: string, commentId: string) => (await listComments(ctx, workItemId)).items.find((c) => c.id === commentId)?.affordances;

        it('its author cannot edit it and an administrator cannot delete it until the answer is cleared; then the administrator moderates', async () => {
            const { item, mine, reply } = await askQuestion('locked');
            expect(await offered(member(), item.id, mine.id)).toEqual({ edit: true, delete: true, markAnswer: true, isAnswer: false });
            expect(await offered(viewer(), item.id, mine.id)).toEqual({ edit: false, delete: false, markAnswer: false, isAnswer: false });
            await markWorkItemAnswer(owner(), item.id, { commentId: mine.id });
            expect(await offered(member(), item.id, mine.id)).toEqual({ edit: false, delete: false, markAnswer: false, isAnswer: true });
            expect(await offered(owner(), item.id, reply.id)).toEqual({ edit: true, delete: true, markAnswer: true, isAnswer: false });
            const locked = { status: 409, details: { reason: 'ANSWER_LOCKED' } };
            await expect(editComment(member(), item.id, mine.id, { body: 'changed' })).rejects.toMatchObject(locked);
            await expect(deleteComment(member(), item.id, mine.id)).rejects.toMatchObject(locked);
            await expect(deleteComment(owner(), item.id, mine.id)).rejects.toMatchObject(locked);
            await clearWorkItemAnswer(owner(), item.id);
            await expect(deleteComment(owner(), item.id, mine.id)).resolves.toMatchObject({ deleted: true, basis: 'moderation' });
        });

        it("offers no mark where the item's type hides the answer", async () => {
            const plain = await createWorkItem(member(), { projectId, typeId: plainTypeId, title: 'nothing to answer' });
            const c = await addComment(member(), plain.id, { body: 'hello' });
            expect(await offered(owner(), plain.id, c.id)).toMatchObject({ markAnswer: false });
        });

        it('a mark and a delete of the same comment at once leave no deleted answer', async () => {
            const { item, reply } = await askQuestion('raced');
            const outcomes = await Promise.allSettled([markWorkItemAnswer(member(), item.id, { commentId: reply.id }), deleteComment(owner(), item.id, reply.id)]);
            expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
            const row = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id }, select: { answerCommentId: true, answer: { select: { deletedAt: true } } } });
            expect(row.answer?.deletedAt ?? null).toBeNull();
        });

        it("the database refuses another item's comment and a soft delete of the marked one; a re-wrap of its text passes", async () => {
            const a = await askQuestion('db a');
            const b = await askQuestion('db b');
            await expect(prisma.workItem.update({ where: { id: a.item.id }, data: { answerCommentId: b.reply.id } })).rejects.toThrow(/answerCommentId|Foreign key/);
            await markWorkItemAnswer(owner(), a.item.id, { commentId: a.reply.id });
            await expect(prisma.pmComment.update({ where: { id: a.reply.id }, data: { deletedAt: new Date() } })).rejects.toThrow(/ANSWER_COMMENT_LOCKED/);
            const stored = await prisma.pmComment.findUniqueOrThrow({ where: { id: a.reply.id }, select: { body: true } });
            await expect(prisma.pmComment.update({ where: { id: a.reply.id }, data: { body: stored.body } })).resolves.toBeTruthy();
        });
    });

    describe('the purge and the trail', () => {
        it('an answered item is purged with its comments (the key is NO ACTION)', async () => {
            const { item, reply } = await askQuestion('purged');
            await markWorkItemAnswer(owner(), item.id, { commentId: reply.id });
            await prisma.workItem.update({ where: { id: item.id }, data: { deletedAt: new Date(Date.now() - (WORK_ITEM_PURGE_DAYS + 1) * 86_400_000), deletionId: randomUUID() } });
            const sys = await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-purge' });
            expect(await purgeWorkspaceWorkItems(sys)).toMatchObject({ items: 1 });
            expect(await prisma.pmComment.count({ where: { workItemId: item.id } })).toBe(0);
        });

        it('the audit chain verifies', async () => {
            expect((await verifyAuditChain(A)).valid).toBe(true);
        });
    });
});
