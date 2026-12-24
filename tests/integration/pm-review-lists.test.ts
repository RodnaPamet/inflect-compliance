/**
 * A recipient list named as a reviewer (Islestone module A13e), against a real
 * database, as `app_user`: a step of an item's review and a default step of a
 * type name lists beside members; a list becomes people when its step opens,
 * each once, and a later change of the list touches no open step; lists that
 * may not be named are refused, and a list that names nobody any more never
 * completes a step; the next round names the list again, never its people; and
 * the catalogue: the trigger, the CHECK, the grants, the policies, the purge of
 * a project whose list a moved item still names, and nothing of one
 * workspace's read or written from another.
 *
 * Islestone's cases in `tests/integration/reviews.test.ts` and
 * `review-defaults.test.ts` (2.8a and 2.8c), same licensor; its owner
 * decisions 154, 158 and 159.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { runPmWorkItemPurge } from '@/lib/modules/pm/jobs';
import type { RequestContext } from '@/app-layer/types';
import { createProject, deleteProject } from '@/app-layer/usecases/pm/project';
import { changeRecipientListMembers, createRecipientList, setRecipientListArchived } from '@/app-layer/usecases/pm/recipient-list';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { getWorkItemReview, removeReviewStepReviewer, respondToReviewStep, sendWorkItemReview, setWorkItemReviewSteps, withdrawWorkItemReview } from '@/app-layer/usecases/pm/work-item-review';
import { getTypeReviewSteps, setTypeReviewSteps } from '@/app-layer/usecases/pm/work-item-review-defaults';
import { createWorkItemType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-rlst-a-${SUITE}`;
const B = `pm-rlst-b-${SUITE}`;
const ORG = `pm-rlst-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

type StepIn = { name: string; mode?: 'ALL' | 'ANY'; memberIds?: string[]; recipientListIds?: string[] };

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('olive', 'OWNER', 'OWNER');
const other = () => as('bea', 'OWNER', 'OWNER', B);
const steps = (s: StepIn[]) => s.map((x) => ({ mode: 'ALL' as const, dueInWorkingDays: 2, memberIds: [], recipientListIds: [], ...x }));
const refused = (status: number, reason: string) => ({ status, details: expect.objectContaining({ reason }) });

describeFn('a recipient list named as a reviewer', () => {
    let teamId = '';
    let projectId = '';
    let opsId = '';
    let typeId = '';
    let seq = 0;

    const addUser = async (key: string, role: Role, pmRole: string | null, tenantId = A) => {
        const email = `pm-rlst-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        if (pmRole) await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole } });
    };
    /** A live list of the workspace, or of `scope`, holding these people. */
    const list = async (keys: string[], scope: string | null = null) => {
        seq += 1;
        return (await createRecipientList(owner(), scope, { name: `List ${seq}`, userIds: keys.map((k) => users[k]!) })).id;
    };
    const item = async (title: string, extra: Record<string, unknown> = {}) =>
        createWorkItem(owner(), { projectId, typeId, title, assigneeId: users.mia, ...extra } as Parameters<typeof createWorkItem>[1]);
    const plan = async (id: string, s: StepIn[]) => (await setWorkItemReviewSteps(owner(), id, { steps: steps(s) })).rounds[0]!;
    const liveStep = async (id: string, position = 1) => (await getWorkItemReview(owner(), id)).rounds[0]!.steps.find((s) => s.position === position)!;
    const nameOf = (id: string) => Object.keys(users).find((k) => users[k] === id);
    /** Whom a step asks, `name` or `name via <list id>`, in a stable order. */
    const asked = (step: { reviewers: Array<{ userId: string; viaRecipientListId: string | null; withdrawnAt: string | null }> }) =>
        step.reviewers.filter((r) => r.withdrawnAt === null).map((r) => [nameOf(r.userId), r.viaRecipientListId]).sort();
    const rung = async () => {
        const rows = await prisma.notification.findMany({ where: { tenantId: A, type: 'PM_WORK_ITEM_REVIEW_REQUESTED' as never }, select: { userId: true, message: true } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        return rows.map((r) => nameOf(r.userId)).sort();
    };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await addUser('olive', 'OWNER', 'OWNER');
        for (const key of ['mia', 'max', 'rae', 'leo']) await addUser(key, 'EDITOR', 'MEMBER');
        await addUser('vic', 'READER', 'VIEWER');
        await addUser('bea', 'OWNER', 'OWNER', B);
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Support', keyPrefix: 'SUP' })).id;
        opsId = (await createProject(owner(), { teamId, name: 'Ops', keyPrefix: 'OPS' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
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
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const sys = [`sys_${A}`, `sys_${B}`];
        await deleteAuditRowsForUsers(prisma, [...sys, ...Object.values(users)]);
        await prisma.user.deleteMany({ where: { id: { in: [...sys, ...Object.values(users)] } } });
        await prisma.$disconnect();
    });

    describe('on an item', () => {
        it('names the list until the step opens, then asks its people, each once: never the assignee, nobody who lost the module, a member named directly as themselves', async () => {
            const legal = await list(['rae', 'mia', 'vic', 'max', 'leo']);
            const { id } = await item('Read the contract');
            const planned = await plan(id, [{ name: 'Legal', recipientListIds: [legal, legal], memberIds: [users.max!] }]);
            expect(planned.steps[0]).toMatchObject({ lists: [{ id: legal, name: expect.any(String), archived: false }], status: 'PENDING' });
            expect(asked(planned.steps[0]!)).toEqual([['max', null]]);

            const roleOf = { where: { tenantId_userId_module: { tenantId: A, userId: users.leo!, module: 'PM' as const } } };
            await prisma.tenantModuleRole.update({ ...roleOf, data: { role: 'GUEST' } });
            const sent = await sendWorkItemReview(owner(), id).finally(() => prisma.tenantModuleRole.update({ ...roleOf, data: { role: 'MEMBER' } }));
            const step = sent.rounds[0]!.steps[0]!;
            expect(step.status).toBe('OPEN');
            expect(asked(step)).toEqual([['max', null], ['rae', legal], ['vic', legal]]);
            expect([...sent.waitingOnReviewerIds].sort()).toEqual([users.max, users.rae, users.vic].sort());
            expect(await rung()).toEqual(['max', 'rae', 'vic']);
            const opened = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: id, action: 'WORK_ITEM_REVIEW_STEP_OPENED' } });
            expect(opened.detailsJson).toMatchObject({ recipientListIds: [legal], dropped: [] });
        });

        it('a later change of the list asks nobody new and takes nobody away; an "all" step waits for everyone who came from it', async () => {
            const board = await list(['max', 'rae']);
            const { id } = await item('Fixed when it opens');
            await plan(id, [{ name: 'Board', recipientListIds: [board] }]);
            await sendWorkItemReview(owner(), id);
            await changeRecipientListMembers(owner(), null, board, { add: [users.leo!], remove: [users.rae!] });
            await setRecipientListArchived(owner(), null, board, true);
            const step = await liveStep(id);
            expect(asked(step)).toEqual([['max', board], ['rae', board]]);
            expect(step.lists).toEqual([{ id: board, name: expect.any(String), archived: true }]);
            await expect(respondToReviewStep(as('leo'), id, step.id, { outcome: 'SIGNED_OFF' })).rejects.toMatchObject({ status: 403 });
            await respondToReviewStep(as('max'), id, step.id, { outcome: 'SIGNED_OFF' });
            expect((await liveStep(id)).status).toBe('OPEN');
            const done = await respondToReviewStep(as('rae'), id, step.id, { outcome: 'SIGNED_OFF' });
            expect(done.rounds[0]).toMatchObject({ status: 'COMPLETED' });
        });

        it("refuses a list that is archived, another project's, another workspace's or unknown, and a step naming nobody; its own project's list is fine", async () => {
            const { id } = await item('Which lists');
            const archived = await list(['max']);
            await setRecipientListArchived(owner(), null, archived, true);
            const foreign = (await createRecipientList(other(), null, { name: 'Theirs', userIds: [users.bea!] })).id;
            const unusable = refused(400, 'RECIPIENT_LIST_NOT_USABLE');
            await expect(plan(id, [{ name: 'X', recipientListIds: [archived] }])).rejects.toMatchObject(unusable);
            await expect(plan(id, [{ name: 'X', recipientListIds: [await list(['max'], opsId)] }])).rejects.toMatchObject(unusable);
            await expect(plan(id, [{ name: 'X', recipientListIds: [foreign] }])).rejects.toMatchObject(unusable);
            await expect(plan(id, [{ name: 'X', recipientListIds: ['nothing'] }])).rejects.toMatchObject(unusable);
            await expect(plan(id, [{ name: 'X' }])).rejects.toMatchObject(refused(400, 'STEP_HAS_NO_REVIEWERS'));
            const own = await list(['max'], projectId);
            expect((await plan(id, [{ name: 'X', recipientListIds: [own] }])).steps[0]!.lists.map((l) => l.id)).toEqual([own]);
        });

        it('is not sent while any step resolves to nobody: an empty list, an archived one, a list of the assignee alone', async () => {
            const nobody = refused(409, 'NO_REVIEWERS');
            const empty = await item('An empty list');
            await plan(empty.id, [{ name: 'Empty', recipientListIds: [await list([])] }]);
            await expect(sendWorkItemReview(owner(), empty.id)).rejects.toMatchObject(nobody);
            const own = await item('The assignee alone');
            await plan(own.id, [{ name: 'Own work', recipientListIds: [await list(['mia'])] }]);
            await expect(sendWorkItemReview(owner(), own.id)).rejects.toMatchObject(nobody);
            const gone = await list(['rae']);
            const later = await item('A later step');
            await plan(later.id, [{ name: 'Peer', memberIds: [users.max!] }, { name: 'Gone', recipientListIds: [gone] }]);
            await setRecipientListArchived(owner(), null, gone, true);
            await expect(sendWorkItemReview(owner(), later.id)).rejects.toMatchObject(nobody);
            expect(await rung()).toEqual([]);
        });

        it('opened in its turn with nobody left on the list, a step stays open and flagged, and its owners hear it; it never completes', async () => {
            const gone = await list(['rae']);
            const { id } = await item('Gone meanwhile');
            await plan(id, [{ name: 'Peer', memberIds: [users.max!] }, { name: 'Gone', recipientListIds: [gone] }]);
            await sendWorkItemReview(owner(), id);
            await setRecipientListArchived(owner(), null, gone, true);
            await rung();
            await respondToReviewStep(as('max'), id, (await liveStep(id)).id, { outcome: 'SIGNED_OFF' });
            expect(await liveStep(id, 2)).toMatchObject({ status: 'OPEN', noReviewersLeft: true, reviewers: [] });
            expect(await rung()).toEqual(['mia', 'olive']);
        });

        it('a person withdrawn from a step before it opens is not asked again through its list', async () => {
            const pair = await list(['max', 'rae']);
            const { id } = await item('Taken off first');
            await plan(id, [{ name: 'Peer', memberIds: [users.max!], recipientListIds: [pair] }]);
            await removeReviewStepReviewer(owner(), id, (await liveStep(id)).id, users.max!);
            await sendWorkItemReview(owner(), id);
            expect(asked(await liveStep(id))).toEqual([['rae', pair]]);
            expect(await rung()).toEqual(['rae']);
        });

        it('a returned and a withdrawn round leave the list to the next one, never its people; an archived list is not copied', async () => {
            const [kept, dropped] = [await list(['rae']), await list(['leo'])];
            const { id } = await item('Round again');
            await plan(id, [{ name: 'Both', mode: 'ANY', memberIds: [users.max!], recipientListIds: [kept, dropped] }]);
            await sendWorkItemReview(owner(), id);
            await respondToReviewStep(as('rae'), id, (await liveStep(id)).id, { outcome: 'RETURNED', text: 'Not yet' });
            const second = (await getWorkItemReview(owner(), id)).rounds[0]!;
            expect(second).toMatchObject({ number: 2, status: 'PLANNED' });
            expect(asked(second.steps[0]!)).toEqual([['max', null]]);
            expect(second.steps[0]!.lists.map((l) => l.id).sort()).toEqual([kept, dropped].sort());
            await sendWorkItemReview(owner(), id);
            await setRecipientListArchived(owner(), null, dropped, true);
            const third = (await withdrawWorkItemReview(owner(), id)).rounds[0]!;
            expect(third).toMatchObject({ number: 3, status: 'PLANNED' });
            expect(third.steps[0]!.lists.map((l) => l.id)).toEqual([kept]);
            expect(asked(third.steps[0]!)).toEqual([['max', null]]);
        });

        it('a member who came from a list and leaves the workspace is withdrawn, as any reviewer', async () => {
            await addUser('sam', 'EDITOR', 'MEMBER');
            const pair = await list(['max', 'sam']);
            const { id } = await item('Somebody leaves');
            await plan(id, [{ name: 'Pair', recipientListIds: [pair] }]);
            await sendWorkItemReview(owner(), id);
            const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: users.sam } });
            await removeTenantMember(owner(), { membershipId: membership.id });
            const step = await liveStep(id);
            expect(asked(step)).toEqual([['max', pair]]);
            expect(step.reviewers.find((r) => r.userId === users.sam)).toMatchObject({ withdrawnReason: 'MEMBER_REMOVED', viaRecipientListId: pair });
        });
    });

    describe('on a default step of a type', () => {
        const typeWith = async (s: StepIn[]) => {
            seq += 1;
            const type = await createWorkItemType(owner(), { name: `Listed ${seq}` });
            await setTypeReviewSteps(owner(), type.id, { reviewRequiredForDone: false, steps: steps(s) });
            return type.id;
        };

        it('keeps members and workspace lists apart, and copies a list as a list onto a new item', async () => {
            const legal = await list(['rae', 'vic']);
            const listed = await typeWith([{ name: 'Legal', memberIds: [users.max!, users.mia!], recipientListIds: [legal, legal] }, { name: 'List only', recipientListIds: [legal] }]);
            const got = await getTypeReviewSteps(as('vic', 'VIEWER', 'READER'), listed);
            expect(got.steps.map((s) => [s.memberIds.length, s.recipientListIds, s.lists.map((l) => l.archived)])).toEqual([[2, [legal], [false]], [0, [legal], [false]]]);
            const { id } = await item('Copied', { typeId: listed });
            const round = (await getWorkItemReview(owner(), id)).rounds[0]!;
            expect(round.status).toBe('PLANNED');
            expect(round.steps.map((s) => [asked(s), s.lists.map((l) => l.id)])).toEqual([[[['max', null]], [legal]], [[], [legal]]]);
            await sendWorkItemReview(owner(), id);
            expect(asked(await liveStep(id))).toEqual([['max', null], ['rae', legal], ['vic', legal]]);
        });

        it("refuses a project's list and an archived one; one archived afterwards is left out of the copy, and the create says so", async () => {
            const gone = await list(['rae']);
            await expect(typeWith([{ name: 'Desk', recipientListIds: [await list(['rae'], projectId)] }])).rejects.toMatchObject(refused(400, 'RECIPIENT_LIST_NOT_USABLE'));
            const listed = await typeWith([{ name: 'Board', recipientListIds: [gone] }]);
            await setRecipientListArchived(owner(), null, gone, true);
            await expect(typeWith([{ name: 'Board', recipientListIds: [gone] }])).rejects.toMatchObject(refused(400, 'RECIPIENT_LIST_NOT_USABLE'));
            expect((await getTypeReviewSteps(owner(), listed)).steps[0]!.lists).toEqual([{ id: gone, name: expect.any(String), archived: true }]);
            const { id } = await item('Left out', { typeId: listed });
            expect((await liveStep(id)).lists).toEqual([]);
            const created = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: id, action: 'WORK_ITEM_CREATED' } });
            expect(created.metadataJson).toMatchObject({ reviewStepsFromType: 1, reviewDefaultListsDropped: [gone] });
        });

        it('the database holds a default reviewer to exactly one of the two', async () => {
            const legal = await list(['rae']);
            const listed = await typeWith([{ name: 'Legal', recipientListIds: [legal] }]);
            const step = await prisma.workItemTypeReviewStep.findFirstOrThrow({ where: { typeId: listed } });
            const make = (data: { userId?: string; recipientListId?: string }) => prisma.workItemTypeReviewStepReviewer.create({ data: { tenantId: A, stepId: step.id, ...data } });
            await expect(make({ userId: users.rae, recipientListId: legal })).rejects.toThrow(/WorkItemTypeReviewStepReviewer_one_target/);
            await expect(make({})).rejects.toThrow(/WorkItemTypeReviewStepReviewer_one_target/);
        });
    });

    describe('what the database holds', () => {
        it('the table: forced row-level security with the RESTRICTIVE module policy, app_user deletes, a trigger with a search path of its own', async () => {
            const policies = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname::text, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'WorkItemReviewStepList' ORDER BY 1`;
            expect(policies.map((p) => [p.policyname, p.permissive])).toEqual([
                ['module_visibility', 'RESTRICTIVE'],
                ['superuser_bypass', 'PERMISSIVE'],
                ['tenant_isolation', 'PERMISSIVE'],
                ['tenant_isolation_insert', 'PERMISSIVE'],
            ]);
            const [table] = await prisma.$queryRaw<Array<{ rls: boolean; forced: boolean; write: boolean }>>`
                SELECT relrowsecurity AS rls, relforcerowsecurity AS forced, 
                       has_table_privilege('app_user', oid, 'SELECT') AND has_table_privilege('app_user', oid, 'INSERT')
                       AND has_table_privilege('app_user', oid, 'UPDATE') AND has_table_privilege('app_user', oid, 'DELETE') AS write
                  FROM pg_class WHERE oid = 'pm."WorkItemReviewStepList"'::regclass`;
            expect(table).toEqual({ rls: true, forced: true, write: true });
            const triggers = await prisma.$queryRaw<Array<{ tgname: string; config: string[] | null }>>`
                SELECT t.tgname::text, p.proconfig::text[] AS config FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                 WHERE NOT t.tgisinternal AND t.tgrelid = 'pm."WorkItemReviewStepList"'::regclass`;
            expect(triggers).toEqual([{ tgname: 'work_item_review_step_list_frozen', config: ['search_path=pg_catalog, pg_temp'] }]);
        });

        it("an open step's lists and the list a reviewer came from never change", async () => {
            const [first, second] = [await list(['max', 'rae']), await list(['leo'])];
            const { id } = await item('Frozen');
            await plan(id, [{ name: 'Peer', recipientListIds: [first] }]);
            const stepId = (await sendWorkItemReview(owner(), id)).rounds[0]!.steps[0]!.id;
            const write = (fn: (db: Parameters<Parameters<typeof runInPmContext>[1]>[0]) => Promise<unknown>) => runInPmContext(owner(), fn);
            await expect(write((db) => db.workItemReviewStepList.create({ data: { tenantId: A, stepId, recipientListId: second } }))).rejects.toThrow(/REVIEW_STEP_FROZEN/);
            await expect(write((db) => db.workItemReviewStepList.deleteMany({ where: { stepId } }))).rejects.toThrow(/REVIEW_STEP_FROZEN/);
            await expect(write((db) => db.workItemReviewer.updateMany({ where: { stepId }, data: { viaRecipientListId: null } }))).rejects.toThrow(/REVIEW_RESPONSE_FROZEN/);
            expect(await prisma.workItemReviewStepList.count({ where: { stepId } })).toBe(1);
        });

        it('the purge of a project takes its lists though an item that moved away still names one; its reviewers stay', async () => {
            const { id: doomed } = await createProject(owner(), { teamId, name: 'Doomed', keyPrefix: 'DOO' });
            const theirs = await list(['max', 'rae'], doomed);
            const { id } = await item('Moved away', { projectId: doomed });
            await plan(id, [{ name: 'Peer', mode: 'ANY', recipientListIds: [theirs] }]);
            await sendWorkItemReview(owner(), id);
            await respondToReviewStep(as('max'), id, (await liveStep(id)).id, { outcome: 'SIGNED_OFF' });
            await moveWorkItemToProject(owner(), id, { projectId: opsId });
            await deleteProject(owner(), doomed);
            await prisma.project.update({ where: { id: doomed }, data: { deletedAt: new Date(Date.now() - 40 * 86_400_000) } });

            await runPmWorkItemPurge({ tenantId: A });

            expect(await prisma.project.count({ where: { id: doomed } })).toBe(0);
            expect(await prisma.recipientList.count({ where: { id: theirs } })).toBe(0);
            const step = await liveStep(id);
            expect(step).toMatchObject({ status: 'COMPLETED', lists: [] });
            expect(step.reviewers.map((r) => [nameOf(r.userId), r.outcome, r.viaRecipientListId]).sort()).toEqual([['max', 'SIGNED_OFF', theirs], ['rae', null, theirs]]);
        });

        it("another workspace reads, removes and adds none of A's", async () => {
            const { id } = await item('Not theirs');
            const legal = await list(['rae']);
            const stepId = (await plan(id, [{ name: 'Legal', recipientListIds: [legal] }])).steps[0]!.id;
            const inB = <T>(fn: (db: Parameters<Parameters<typeof runInPmContext>[1]>[0]) => Promise<T>) => runInPmContext(other(), fn);
            expect(await inB((db) => db.workItemReviewStepList.count({}))).toBe(0);
            expect(await inB((db) => db.workItemReviewStepList.deleteMany({ where: { tenantId: A } }))).toEqual({ count: 0 });
            await expect(inB((db) => db.workItemReviewStepList.create({ data: { tenantId: A, stepId, recipientListId: legal } }))).rejects.toThrow();
            expect(await prisma.workItemReviewStepList.count({ where: { stepId } })).toBe(1);
        });
    });
});
