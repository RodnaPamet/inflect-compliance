/**
 * The PM module's work items (Islestone module A2b): create, read, list,
 * edit, state, assign, delete with sub-items and restore, through the
 * usecases the routes call, against a real database.
 *
 * The workspace holds PM (the release flag names it and its organization
 * holds the grant); a second workspace does not, so every usecase answers it
 * 404. Contexts carry the module role's keys (`withModuleRoles`), as the
 * request context builder lays them.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createLabel } from '@/app-layer/usecases/pm/label';
import {
    assignWorkItem,
    createWorkItem,
    deleteWorkItem,
    getWorkItem,
    getWorkItemByKey,
    listDeletedWorkItems,
    listSubItems,
    listWorkItems,
    restoreWorkItem,
    setWorkItemState,
    updateWorkItem,
} from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemOnBoard, moveWorkItemToProject, reorderWorkItem, reparentWorkItem } from '@/app-layer/usecases/pm/work-item-moves';
import { addWorkItemRelation, listWorkItemRelations, removeWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { removeWorkItemLabel, setWorkItemLabels } from '@/app-layer/usecases/pm/work-item-labels';
import {
    addComment,
    addWatcher,
    addWorkItemLink,
    deleteComment,
    editComment,
    getWorkItemActivity,
    listComments,
    listWatchers,
    listWorkItemLinks,
    removeWorkItemLink,
    unwatchWorkItem,
    watchWorkItem,
} from '@/app-layer/usecases/pm/work-item-collab';
import { bulkAssignWorkItems, bulkDeleteWorkItems, bulkSetWorkItemDueDate, bulkSetWorkItemState } from '@/app-layer/usecases/pm/work-item-bulk';
import { getPmWorkItemViewConfig, listPmMembers, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-wi-a-${SUITE}`;
const B = `pm-wi-b-${SUITE}`;
const ORG = `pm-wi-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key` in `tenantId`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string | null, tenantId = A, inflectRole: Role = 'OWNER') {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );

describeFn('the PM work items', () => {
    let projectId = '';
    let teamId = '';
    let typeId = '';
    let done = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'member', 'viewer', 'outsider']) {
            const email = `pm-wi-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.member, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        // An AI_ADMIN holds no PM role (decision 817), so it cannot be named.
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.outsider, role: 'AI_ADMIN' } });
        const owner = as('owner', 'OWNER');
        const team = await createTeam(owner, { name: 'Core' });
        teamId = team.id;
        done = team.workflowStates.find((s) => s.name === 'Done')!.id;
        typeId = (await listWorkItemTypes(owner))[0].id;
        projectId = (await createProject(owner, { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it("an item takes the project's next number, the team's default state and a place after the last item", async () => {
        const member = as('member', 'MEMBER', A, 'EDITOR');
        const first = await createWorkItem(member, { projectId, typeId, title: 'First', description: 'Line one\nLine two' });
        const second = await createWorkItem(member, { projectId, typeId, title: 'Second' });
        expect([first.key, second.key]).toEqual(['WEB-1', 'WEB-2']);
        expect(first.sortKey < second.sortKey).toBe(true);
        const read = await getWorkItem(member, first.id);
        expect(read.state.name).toBe('Todo');
        // A plain string is converted by its lines (never as Markdown) and kept as a document.
        expect(read.description).toEqual({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Line one' }, { type: 'hardBreak' }, { type: 'text', text: 'Line two' }] }],
        });
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_CREATED', entityId: first.id } })).toBe(1);
        const page = await listWorkItems(member, { projectId });
        expect(page.items.map((i) => i.key)).toEqual(['WEB-1', 'WEB-2']);
        expect((await getWorkItemByKey(member, 'web-2')).item.id).toBe(second.id);
    });

    it('a title or description edit names the version it read; a stale version is a conflict carrying the current row', async () => {
        const member = as('member', 'MEMBER', A, 'EDITOR');
        const item = await createWorkItem(member, { projectId, typeId, title: 'Versioned' });
        expect(await reason(updateWorkItem(member, item.id, { title: 'No version' }))).toMatch(/^428/);
        const changed = await updateWorkItem(member, item.id, { title: 'Renamed' }, item.version);
        expect(changed.version).toBe(item.version + 1);
        expect(await reason(updateWorkItem(member, item.id, { title: 'Stale' }, item.version))).toBe('VERSION_CONFLICT');
        expect(await reason(updateWorkItem(member, item.id, { startDate: '2026-12-20', dueDate: '2026-12-19' }))).toBe('START_AFTER_DUE');
    });

    it('the keys come from the module role: a VIEWER reads but writes nothing; no role reads nothing', async () => {
        const viewer = as('viewer', 'VIEWER', A, 'READER');
        expect((await listWorkItems(viewer, { projectId })).items.length).toBeGreaterThan(0);
        expect(await reason(createWorkItem(viewer, { projectId, typeId, title: 'Nope' }))).toBe('PM_WORK_ITEMS_CREATE_REQUIRED');
        expect(await reason(listWorkItems(as('outsider', null, A, 'AI_ADMIN')))).toBe('PM_WORK_ITEMS_VIEW_REQUIRED');
        expect(await reason(listWorkItems(as('owner', 'OWNER', B)))).toBe('MODULE_NOT_GRANTED');
    });

    it('only a member holding a role in projects is assignable; closing records the time and reopening clears it', async () => {
        const member = as('member', 'MEMBER', A, 'EDITOR');
        const item = await createWorkItem(member, { projectId, typeId, title: 'Assign me' });
        expect(await reason(assignWorkItem(member, item.id, { assigneeId: users.outsider }))).toBe('NOT_A_MEMBER');
        const assigned = await assignWorkItem(member, item.id, { assigneeId: users.viewer });
        expect(assigned.assigneeId).toBe(users.viewer);
        const closed = await setWorkItemState(member, item.id, { stateId: done });
        expect(closed.stateCategory).toBe('DONE');
        expect(closed.completedAt).not.toBeNull();
        const todo = await prisma.workflowState.findFirstOrThrow({ where: { teamId, name: 'Todo' } });
        expect((await setWorkItemState(member, item.id, { stateId: todo.id })).completedAt).toBeNull();
    });

    it('a delete takes the live sub-items under one deletion, and a restore brings back exactly that group', async () => {
        const member = as('member', 'MEMBER', A, 'EDITOR');
        const parent = await createWorkItem(member, { projectId, typeId, title: 'Parent' });
        const child = await createWorkItem(member, { projectId, typeId, title: 'Child', parentId: parent.id });
        const grandchild = await createWorkItem(member, { projectId, typeId, title: 'Grandchild', parentId: child.id });
        expect((await listSubItems(member, parent.id)).items.map((i) => i.id)).toEqual([child.id]);
        expect(await reason(deleteWorkItem(member, parent.id))).toBe('PM_WORK_ITEMS_DELETE_REQUIRED');
        const owner = as('owner', 'OWNER');
        const deleted = await deleteWorkItem(owner, parent.id);
        expect(deleted.count).toBe(3);
        expect(await reason(getWorkItem(owner, grandchild.id))).toMatch(/^404/);
        expect((await listDeletedWorkItems(owner)).rows.map((r) => r.id).sort()).toEqual([parent.id, child.id, grandchild.id].sort());
        // A sub-item of the group is restored with it, never alone.
        expect(await reason(restoreWorkItem(owner, child.id))).toBe('written');
        expect((await getWorkItem(owner, grandchild.id)).parent?.id).toBe(child.id);
        expect((await getWorkItem(owner, parent.id)).id).toBe(parent.id);
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_RESTORED' } })).toBe(1);
    });

    it("a parent in another project is refused; labels are set on create and filter the list", async () => {
        const owner = as('owner', 'OWNER');
        const other = await createProject(owner, { teamId, name: 'Other', keyPrefix: 'OTH' });
        const there = await createWorkItem(owner, { projectId: other.id, typeId, title: 'Elsewhere' });
        expect(await reason(createWorkItem(owner, { projectId, typeId, title: 'Orphan', parentId: there.id }))).toBe('PARENT_IN_OTHER_PROJECT');
        const label = await createLabel(owner, { teamId, name: 'urgent' });
        const labelled = await createWorkItem(owner, { projectId, typeId, title: 'Labelled', labelIds: [label.id] });
        expect(labelled.labelIds).toEqual([label.id]);
        expect((await listWorkItems(owner, { labelId: label.id })).items.map((i) => i.id)).toEqual([labelled.id]);
    });

    it("an archived project's items are read-only", async () => {
        const owner = as('owner', 'OWNER');
        const archived = await createProject(owner, { teamId, name: 'Frozen', keyPrefix: 'FRZ' });
        const item = await createWorkItem(owner, { projectId: archived.id, typeId, title: 'Before' });
        await setProjectArchived(owner, archived.id, true);
        expect(await reason(updateWorkItem(owner, item.id, { priority: 'HIGH' }))).toBe('PROJECT_ARCHIVED');
        expect(await reason(createWorkItem(owner, { projectId: archived.id, typeId, title: 'After' }))).toBe('PROJECT_ARCHIVED');
    });
    it('a reorder places an item between its neighbours without a new version; a board drop moves state and place together', async () => {
        const owner = as('owner', 'OWNER');
        const project = await createProject(owner, { teamId, name: 'Order', keyPrefix: 'ORD' });
        const [a, b, c] = [await createWorkItem(owner, { projectId: project.id, typeId, title: 'A' }), await createWorkItem(owner, { projectId: project.id, typeId, title: 'B' }), await createWorkItem(owner, { projectId: project.id, typeId, title: 'C' })];
        const moved = await reorderWorkItem(owner, c.id, { afterId: a.id });
        expect(moved.version).toBe(c.version);
        expect((await listWorkItems(owner, { projectId: project.id })).items.map((i) => i.title)).toEqual(['A', 'C', 'B']);
        const inProgress = await prisma.workflowState.findFirstOrThrow({ where: { teamId, name: 'In progress' } });
        const dropped = await moveWorkItemOnBoard(owner, b.id, { stateId: inProgress.id, position: { beforeId: a.id } }, b.version);
        expect(dropped.stateCategory).toBe('STARTED');
        expect(dropped.startedAt).not.toBeNull();
        expect((await listWorkItems(owner, { projectId: project.id })).items.map((i) => i.title)).toEqual(['B', 'A', 'C']);
        expect(await reason(moveWorkItemOnBoard(owner, b.id, { stateId: done }, b.version))).toBe('VERSION_CONFLICT');
    });

    it('a re-parent refuses a cycle and moves an item to the top level', async () => {
        const owner = as('owner', 'OWNER');
        const root = await createWorkItem(owner, { projectId, typeId, title: 'Root' });
        const child = await createWorkItem(owner, { projectId, typeId, title: 'Child', parentId: root.id });
        expect(await reason(reparentWorkItem(owner, root.id, { parentId: child.id }))).toBe('PARENT_WOULD_CYCLE');
        const top = await reparentWorkItem(owner, child.id, { parentId: null });
        expect(top.parent).toBeNull();
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_REPARENTED', entityId: child.id } })).toBe(1);
    });

    it("a move to another team's project renumbers the subtree, keeps the old keys and maps the states; a sub-item never moves alone", async () => {
        const owner = as('owner', 'OWNER');
        const ops = await createTeam(owner, { name: 'Ops' });
        const dest = await createProject(owner, { teamId: ops.id, name: 'Ops board', keyPrefix: 'OPB' });
        const label = await createLabel(owner, { teamId, name: 'core-only' });
        const root = await createWorkItem(owner, { projectId, typeId, title: 'Moving', labelIds: [label.id] });
        const sub = await createWorkItem(owner, { projectId, typeId, title: 'Moving child', parentId: root.id });
        expect(await reason(moveWorkItemToProject(owner, sub.id, { projectId: dest.id }))).toBe('SUB_ITEM_MOVE_REFUSED');
        const out = await moveWorkItemToProject(owner, root.id, { projectId: dest.id });
        expect([out.fromKey, out.toKey, out.movedCount]).toEqual([root.key, 'OPB-1', 2]);
        const opsTodo = ops.workflowStates.find((s) => s.name === 'Todo')!;
        expect(out.item.state.id).toBe(opsTodo.id);
        expect(out.item.labels).toEqual([]);
        const byOldKey = await getWorkItemByKey(owner, root.key);
        expect([byOldKey.item.id, byOldKey.canonicalKey, byOldKey.redirected]).toEqual([root.id, 'OPB-1', true]);
        expect((await getWorkItem(owner, sub.id)).key).toBe('OPB-2');
    });

    it('relations: a BLOCKS cycle is refused, a duplicate is cancelled and cannot chain, removal is scoped to its item', async () => {
        const owner = as('owner', 'OWNER');
        const [x, y, z] = [await createWorkItem(owner, { projectId, typeId, title: 'X' }), await createWorkItem(owner, { projectId, typeId, title: 'Y' }), await createWorkItem(owner, { projectId, typeId, title: 'Z' })];
        await addWorkItemRelation(owner, x.id, { type: 'BLOCKS', toId: y.id });
        await addWorkItemRelation(owner, y.id, { type: 'BLOCKS', toId: z.id });
        expect(await reason(addWorkItemRelation(owner, z.id, { type: 'BLOCKS', toId: x.id }))).toBe('RELATION_WOULD_CYCLE');
        expect(await reason(addWorkItemRelation(owner, y.id, { type: 'BLOCKS', toId: x.id }))).toBe('RELATION_EXISTS');
        expect(await reason(addWorkItemRelation(owner, x.id, { type: 'BLOCKS', toId: x.id }))).toBe('SELF_RELATION');
        const relates = await addWorkItemRelation(owner, z.id, { type: 'RELATES', toId: x.id });
        expect(relates.fromId < relates.toId).toBe(true);
        await addWorkItemRelation(owner, z.id, { type: 'DUPLICATES', toId: x.id });
        expect((await getWorkItem(owner, z.id)).stateCategory).toBe('CANCELLED');
        expect(await reason(addWorkItemRelation(owner, y.id, { type: 'DUPLICATES', toId: z.id }))).toBe('TARGET_IS_DUPLICATE');
        const listed = await listWorkItemRelations(owner, y.id);
        expect(listed.outgoing.map((r) => r.item)).toEqual([expect.objectContaining({ id: z.id, hidden: false })]);
        expect(await reason(removeWorkItemRelation(owner, x.id, listed.outgoing[0]!.id))).toMatch(/^404/);
        expect(await reason(removeWorkItemRelation(owner, y.id, listed.outgoing[0]!.id))).toBe('written');
    });

    it("an item's labels are replaced as a whole under one version, and a label of another team is refused", async () => {
        const owner = as('owner', 'OWNER');
        const ours = await createLabel(owner, { teamId, name: 'ours' });
        const theirs = await createLabel(owner, { teamId: (await createTeam(owner, { name: 'Elsewhere' })).id, name: 'theirs' });
        const item = await createWorkItem(owner, { projectId, typeId, title: 'Labels' });
        expect(await reason(setWorkItemLabels(owner, item.id, [theirs.id]))).toBe('LABEL_OF_ANOTHER_TEAM');
        const set = await setWorkItemLabels(owner, item.id, [ours.id], item.version);
        expect([set.labelIds, set.version]).toEqual([[ours.id], item.version + 1]);
        expect(await reason(setWorkItemLabels(owner, item.id, [], item.version))).toBe('VERSION_CONFLICT');
        expect(await removeWorkItemLabel(owner, item.id, ours.id)).toEqual([]);
    });

    it('bulk acts answer each id, change only what differs, and a state change is all or nothing', async () => {
        const owner = as('owner', 'OWNER');
        const items = [await createWorkItem(owner, { projectId, typeId, title: 'Bulk 1' }), await createWorkItem(owner, { projectId, typeId, title: 'Bulk 2' })];
        const ids = items.map((i) => i.id);
        const assigned = await bulkAssignWorkItems(owner, { workItemIds: [...ids, 'missing-id'], assigneeId: users.member });
        expect(assigned.results).toEqual([{ id: ids[0], status: 'ok' }, { id: ids[1], status: 'ok' }, { id: 'missing-id', status: 'not_found' }]);
        expect(await reason(bulkSetWorkItemDueDate(owner, { workItemIds: ids, dueDate: '2027-01-15' }))).toBe('written');
        expect((await bulkSetWorkItemState(owner, { workItemIds: ids, stateCategory: 'DONE' })).count).toBe(2);
        expect((await getWorkItem(owner, ids[0]!)).stateCategory).toBe('DONE');
        const deleted = await bulkDeleteWorkItems(owner, ids);
        expect([deleted.count, deleted.deletedRows]).toEqual([2, 2]);
        expect(await reason(bulkAssignWorkItems(as('viewer', 'VIEWER', A, 'READER'), { workItemIds: ids, assigneeId: null }))).toBe('PM_WORK_ITEMS_ASSIGN_REQUIRED');
    });
    it("comments: its author edits, its author or an administrator deletes (moderation), and the text is stored as a document", async () => {
        const member = as('member', 'MEMBER', A, 'EDITOR');
        const owner = as('owner', 'OWNER');
        const item = await createWorkItem(owner, { projectId, typeId, title: 'Discussed' });
        const mine = await addComment(member, item.id, { body: 'first\nsecond' });
        expect(mine.body).toMatchObject({ type: 'doc' });
        expect(await reason(addComment(member, item.id, { body: '  ' }))).toBe('COMMENT_EMPTY');
        expect(await reason(editComment(owner, item.id, mine.id, { body: 'not mine' }))).toBe('COMMENT_EDIT_AUTHOR_ONLY');
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: mine.id } })).toBe(1);
        expect((await editComment(member, item.id, mine.id, { body: 'edited' })).edited).toBe(true);
        const theirs = await addComment(owner, item.id, { body: 'from the owner' });
        expect(await reason(deleteComment(member, item.id, theirs.id))).toBe('COMMENT_DELETE_AUTHOR_OR_ADMIN');
        expect((await deleteComment(owner, item.id, mine.id)).basis).toBe('moderation');
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'COMMENT_MODERATED', entityId: mine.id } })).toBe(1);
        expect((await listComments(member, item.id)).items.map((c) => c.id)).toEqual([theirs.id]);
        // Each comment carries what the reader may do with it, asked on the server.
        expect((await listComments(member, item.id)).items[0]!.affordances).toEqual({ edit: false, delete: false, markAnswer: false, isAnswer: false });
        expect((await listComments(owner, item.id)).items[0]!.affordances).toEqual({ edit: true, delete: true, markAnswer: false, isAnswer: false });
        // The stored text is ciphertext, by the manifest.
        const raw = await prisma.$queryRaw<Array<{ body: string }>>`SELECT "body" FROM pm."PmComment" WHERE "id" = ${theirs.id}`;
        expect(raw[0]!.body).not.toContain('from the owner');
    });

    it("watchers: a reader watches and stops; watching another person takes the edit key; only a member with a role in projects", async () => {
        const viewer = as('viewer', 'VIEWER', A, 'READER');
        const owner = as('owner', 'OWNER');
        const item = await createWorkItem(owner, { projectId, typeId, title: 'Watched' });
        expect((await watchWorkItem(viewer, item.id)).watching).toBe(true);
        expect(await reason(addWatcher(viewer, item.id, users.member))).toBe('PM_WORK_ITEMS_EDIT_REQUIRED');
        expect(await reason(addWatcher(owner, item.id, users.outsider))).toBe('NOT_A_MEMBER');
        await addWatcher(owner, item.id, users.member);
        expect((await listWatchers(viewer, item.id)).map((w) => w.userId).sort()).toEqual([users.member, users.viewer].sort());
        await unwatchWorkItem(viewer, item.id);
        expect((await listWatchers(owner, item.id)).map((w) => w.userId)).toEqual([users.member]);
    });

    it('links: an http URL is kept, anything else refused, and removal is scoped to its item', async () => {
        const owner = as('owner', 'OWNER');
        const item = await createWorkItem(owner, { projectId, typeId, title: 'Linked' });
        const other = await createWorkItem(owner, { projectId, typeId, title: 'Other' });
        expect(await reason(addWorkItemLink(owner, item.id, { type: 'URL', location: 'javascript:alert(1)' }))).toBe('LINK_NOT_HTTP');
        const link = await addWorkItemLink(owner, item.id, { type: 'PULL_REQUEST', location: 'https://example.com/pr/1?a=1&region=eu', title: 'PR <b>1</b>' });
        expect(link.location).toBe('https://example.com/pr/1?a=1&region=eu');
        expect(await reason(removeWorkItemLink(owner, other.id, link.id))).toMatch(/^404/);
        expect((await listWorkItemLinks(owner, item.id)).map((l) => l.id)).toEqual([link.id]);
        await removeWorkItemLink(owner, item.id, link.id);
        expect(await listWorkItemLinks(owner, item.id)).toEqual([]);
    });

    it("an item's Activity merges its changes and comments newest first, and pages through them", async () => {
        const owner = as('owner', 'OWNER');
        const item = await createWorkItem(owner, { projectId, typeId, title: 'Busy' });
        await updateWorkItem(owner, item.id, { priority: 'HIGH' });
        const comment = await addComment(owner, item.id, { body: 'a note' });
        await setWorkItemState(owner, item.id, { stateId: done });
        const first = await getWorkItemActivity(owner, item.id, { limit: 2 });
        expect(first.items.map((e) => (e.kind === 'comment' ? 'comment' : e.action))).toEqual(['WORK_ITEM_STATE_CHANGED', 'comment']);
        expect(first.items[1]).toMatchObject({ kind: 'comment', id: comment.id });
        const second = await getWorkItemActivity(owner, item.id, { limit: 2, cursor: first.pageInfo.nextCursor });
        expect(second.items.map((e) => (e.kind === 'comment' ? 'comment' : e.action))).toEqual(['WORK_ITEM_UPDATED', 'WORK_ITEM_CREATED']);
        expect(await reason(getWorkItemActivity(owner, 'missing-item'))).toMatch(/^404/);
    });
    it('the view configuration and the roster the pages read (A3): the reader\'s projects, teams, states, types, and the members holding a module role', async () => {
        const viewer = as('viewer', 'VIEWER', A, 'READER');
        const config = await getPmWorkItemViewConfig(viewer);
        expect(config.projects.map((p) => p.keyPrefix)).toContain('WEB');
        expect(config.teams.map((t) => t.id)).toContain(teamId);
        expect(config.states.filter((s) => s.teamId === teamId).map((s) => s.name)).toEqual(expect.arrayContaining(['Todo', 'Done']));
        expect(config.types.length).toBeGreaterThan(0);
        // A page across projects carries no custom fields (A5c).
        expect(config.customFields).toEqual([]);
        const roster = (await listPmMembers(viewer)).map((m) => m.id);
        // An AI_ADMIN holds no role in the module, so no picker offers them.
        expect(roster).toEqual(expect.arrayContaining([users.owner, users.member, users.viewer]));
        expect(roster).not.toContain(users.outsider);
        expect(workItemAffordances(viewer)).toEqual({ create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false, nameGoals: false, time: { view: true, track: false } });
        expect(workItemAffordances(as('member', 'MEMBER', A, 'EDITOR'))).toMatchObject({ create: true, edit: true, comment: true });
        // A workspace that does not hold the module reads none of it.
        expect(await reason(getPmWorkItemViewConfig(as('owner', 'OWNER', B)))).toBe('MODULE_NOT_GRANTED');
        expect(await reason(listPmMembers(as('owner', 'OWNER', B)))).toBe('MODULE_NOT_GRANTED');
    });
});
