/**
 * The PM module's recipient lists (Islestone module A12g; Islestone's
 * `usecases/recipient-list.ts`, sub-phase 2.7e, same licensor; its owner
 * decisions 79 and 138 to 142; ADR 0006 "Recipient list").
 *
 * - A list is the workspace's (`projectId` null) or one project's: a name
 *   unique in its scope, an optional description and its people, each an
 *   active member with a role in the module when added. A removed member
 *   leaves every list with the membership (the foreign key cascades).
 * - The routes are split by scope (`/pm/recipient-lists/...` and
 *   `/pm/projects/:id/recipient-lists/...`), so each carries the literal key
 *   its scope takes (decision 140, `policies/pm/recipient-list.ts`); a list
 *   named under the wrong scope is a 404.
 * - Lists are archived and restored, never deleted (decision 141). An
 *   archived list is read-only and resolves to nobody; restoring it brings
 *   back what named it. An archived project's lists are read-only, like its
 *   items.
 * - Adding a list to an item's watchers copies the people it resolves to now
 *   as ordinary watchers, each free to stop watching (decision 139); the rest
 *   are skipped and counted, and nobody is told.
 *
 * Every write is audited (`logEvent`, with the transaction client), naming
 * ids, never more than the list's own name.
 */
import { logEvent } from '@/app-layer/events/audit';
import { resolveListRecipients } from '@/app-layer/notifications/pm/recipient-list';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanManageListsOf, assertCanReadRecipientLists } from '@/app-layer/policies/pm/recipient-list';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { RecipientListRepository, type RecipientListRow, type RecipientListScope } from '@/app-layer/repositories/pm/RecipientListRepository';
import { WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { RECIPIENT_LIST_DESCRIPTION_MAX, RECIPIENT_LIST_MEMBERS_MAX, RECIPIENT_LIST_NAME_MAX, type RecipientListData, type RecipientListWatchersResult } from '@/lib/pm/recipient-lists/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { auditWords } from './audit-words';
import { refuseForSeat } from './person-refusal';
import { assertProjectWritable, keyOf, loadVisibleItem } from './work-item-shared';

// ─── Shapes and checks ────────────────────────────────────────────────────

async function withMembers(db: PrismaTx, ctx: RequestContext, rows: readonly RecipientListRow[]): Promise<RecipientListData[]> {
    const by = new Map<string, string[]>(rows.map((r) => [r.id, []]));
    for (const m of await RecipientListRepository.listMembers(db, ctx, [...by.keys()])) by.get(m.listId)?.push(m.userId);
    return rows.map((r) => ({
        id: r.id,
        projectId: r.projectId,
        name: r.name,
        description: r.description,
        archived: r.archivedAt !== null,
        memberUserIds: by.get(r.id) ?? [],
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
    }));
}

function cleanName(raw: string): string {
    const name = sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
    if (!name) throw badRequest('A recipient list needs a name.');
    if (name.length > RECIPIENT_LIST_NAME_MAX) throw badRequest(`A recipient list name is at most ${RECIPIENT_LIST_NAME_MAX} characters.`);
    return name;
}

function cleanDescription(raw: string | null | undefined): string | null {
    const text = sanitizePlainText(raw ?? '').trim();
    if (text.length > RECIPIENT_LIST_DESCRIPTION_MAX) throw badRequest(`A recipient list's description is at most ${RECIPIENT_LIST_DESCRIPTION_MAX} characters.`);
    return text || null;
}

async function assertNameFree(db: PrismaTx, ctx: RequestContext, projectId: string | null, name: string, exceptId?: string): Promise<void> {
    if (!(await RecipientListRepository.nameTaken(db, ctx, projectId, name, exceptId))) return;
    if (projectId) throw new ConflictError(`This project already has a recipient list named ${name}.`, { reason: 'RECIPIENT_LIST_NAME_TAKEN' });
    throw new ConflictError(`The workspace already has a recipient list named ${name}.`, { reason: 'RECIPIENT_LIST_NAME_TAKEN' });
}

function assertListOpen(list: RecipientListRow): void {
    if (list.archivedAt) throw new ConflictError('The recipient list is archived; restore it to change it.', { reason: 'RECIPIENT_LIST_ARCHIVED' });
}

/** Active members who see the list's project, if it has one. Their memberships are read FOR KEY SHARE, so a removal in flight is waited for and seen. */
async function assertActiveMembers(db: PrismaTx, ctx: RequestContext, projectId: string | null, userIds: readonly string[]): Promise<void> {
    const active = await PmMemberRepository.lockActiveUserIds(db, ctx, projectId, userIds);
    if (userIds.every((id) => active.has(id))) return;
    await refuseForSeat(db, ctx, userIds);
    if (projectId !== null) throw badRequest('Only active members who can see this project can be on its recipient list.');
    throw badRequest('Only active members who use Islestone can be on a recipient list.');
}

function assertSize(count: number): void {
    if (count > RECIPIENT_LIST_MEMBERS_MAX) throw badRequest(`A recipient list holds at most ${RECIPIENT_LIST_MEMBERS_MAX} people.`);
}

/** The project of a project's scope, visible, or a 404. `null` is the workspace. */
async function loadScope(db: PrismaTx, ctx: RequestContext, projectId: string | null) {
    if (projectId === null) return null;
    const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), projectId);
    if (!project) throw notFound('Project not found');
    return project;
}

/** A list of this scope, or a 404 (a list of another scope is not this scope's). */
async function loadList(db: PrismaTx, ctx: RequestContext, projectId: string | null, listId: string): Promise<RecipientListRow> {
    const list = await RecipientListRepository.getById(db, ctx, listId);
    if (!list || list.projectId !== projectId) throw notFound('Recipient list not found');
    return list;
}

const scopeLabel = (project: { keyPrefix: string } | null): string => (project ? `project ${project.keyPrefix}` : 'the workspace');

// ─── Reads ────────────────────────────────────────────────────────────────

export interface ListRecipientListsQuery {
    /** The live lists usable on this project's items: the workspace's and the project's. */
    projectId?: string;
    /** The live lists usable on any visible project's items (the intake settings). */
    usable?: boolean;
    /** The workspace's own lists only: include archived ones. */
    includeArchived?: boolean;
}

/** The workspace's lists, or the lists usable on one or every visible project's items. */
export async function listRecipientLists(ctx: RequestContext, query: ListRecipientListsQuery = {}): Promise<RecipientListData[]> {
    await assertCanReadRecipientLists(ctx);
    return runInPmReadContext(ctx, async (db) => {
        let scope: RecipientListScope = { kind: 'workspace' };
        if (query.projectId) scope = { kind: 'usable', projectIds: [(await loadScope(db, ctx, query.projectId))!.id] };
        else if (query.usable) scope = { kind: 'usable', projectIds: (await ProjectRepository.list(db, ctx, await visibleProjects(ctx, db), { includeArchived: true })).map((p) => p.id) };
        return withMembers(db, ctx, await RecipientListRepository.list(db, ctx, scope, { includeArchived: scope.kind === 'workspace' && query.includeArchived === true }));
    });
}

/** One visible project's own lists. */
export async function listProjectRecipientLists(ctx: RequestContext, projectId: string, opts: { includeArchived?: boolean } = {}): Promise<RecipientListData[]> {
    await assertCanReadRecipientLists(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const project = await loadScope(db, ctx, projectId);
        return withMembers(db, ctx, await RecipientListRepository.list(db, ctx, { kind: 'project', projectId: project!.id }, opts));
    });
}

export async function getRecipientList(ctx: RequestContext, projectId: string | null, listId: string): Promise<RecipientListData> {
    await assertCanReadRecipientLists(ctx);
    return runInPmReadContext(ctx, async (db) => {
        await loadScope(db, ctx, projectId);
        return (await withMembers(db, ctx, [await loadList(db, ctx, projectId, listId)]))[0]!;
    });
}

// ─── Writes ───────────────────────────────────────────────────────────────

/** Open a write in one scope: the project (visible and not archived) and the scope's lock, since names are unique in it. */
async function openScope(db: PrismaTx, ctx: RequestContext, projectId: string | null) {
    const project = await loadScope(db, ctx, projectId);
    if (project) assertProjectWritable(project);
    await RecipientListRepository.lockScope(db, ctx, projectId);
    return project;
}

export async function createRecipientList(ctx: RequestContext, projectId: string | null, input: { name: string; description?: string | null; userIds?: string[] }): Promise<RecipientListData> {
    await assertCanManageListsOf(ctx, projectId);
    const name = cleanName(input.name);
    const description = cleanDescription(input.description);
    const userIds = [...new Set(input.userIds ?? [])];
    assertSize(userIds.length);
    return runInPmContext(ctx, async (db) => {
        const project = await openScope(db, ctx, projectId);
        await assertNameFree(db, ctx, projectId, name);
        await assertActiveMembers(db, ctx, projectId, userIds);
        const list = await RecipientListRepository.create(db, ctx, { projectId, name, description });
        await RecipientListRepository.addMembers(db, ctx, list.id, userIds);
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'RECIPIENT_LIST_CREATED',
            entityType: 'RecipientList',
            entityId: list.id,
            details: `Created recipient list ${say(name)} in ${scopeLabel(project)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'RecipientList', operation: 'created', summary: 'RECIPIENT_LIST_CREATED' },
            metadata: { projectId, memberUserIds: userIds },
        });
        return (await withMembers(db, ctx, [list]))[0]!;
    });
}

/** Rename a list, or change (or clear) its description. */
export async function updateRecipientList(ctx: RequestContext, projectId: string | null, listId: string, input: { name?: string; description?: string | null }): Promise<RecipientListData> {
    await assertCanManageListsOf(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const project = await openScope(db, ctx, projectId);
        const list = await loadList(db, ctx, projectId, listId);
        assertListOpen(list);
        const name = input.name === undefined ? list.name : cleanName(input.name);
        const description = input.description === undefined ? list.description : cleanDescription(input.description);
        const data = { ...(name !== list.name ? { name } : {}), ...(description !== list.description ? { description } : {}) };
        const changedFields = Object.keys(data);
        if (changedFields.length === 0) return (await withMembers(db, ctx, [list]))[0]!;
        if (name !== list.name) await assertNameFree(db, ctx, projectId, name, list.id);
        const after = await RecipientListRepository.update(db, ctx, list.id, data);
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'RECIPIENT_LIST_UPDATED',
            entityType: 'RecipientList',
            entityId: list.id,
            details: `Changed recipient list ${say(after.name)} in ${scopeLabel(project)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'RecipientList', operation: 'updated', changedFields, summary: 'RECIPIENT_LIST_UPDATED' },
            metadata: { projectId, changedFields },
        });
        return (await withMembers(db, ctx, [after]))[0]!;
    });
}

/** The one member write: who is added and who removed, in one entry naming their ids. */
async function changeMembers(
    ctx: RequestContext,
    projectId: string | null,
    listId: string,
    plan: (current: ReadonlySet<string>) => { add: readonly string[]; remove: readonly string[] },
): Promise<RecipientListData> {
    return runInPmContext(ctx, async (db) => {
        const project = await openScope(db, ctx, projectId);
        const list = await loadList(db, ctx, projectId, listId);
        assertListOpen(list);
        const current = new Set((await RecipientListRepository.listMembers(db, ctx, [list.id])).map((m) => m.userId));
        const { add, remove } = plan(current);
        if (add.some((id) => remove.includes(id))) throw badRequest('A person cannot be both added and removed.');
        const added = [...new Set(add)].filter((id) => !current.has(id));
        const removed = [...new Set(remove)].filter((id) => current.has(id));
        assertSize(current.size + added.length - removed.length);
        await assertActiveMembers(db, ctx, projectId, added);
        await RecipientListRepository.addMembers(db, ctx, list.id, added);
        await RecipientListRepository.removeMembers(db, ctx, list.id, removed);
        if (added.length + removed.length > 0) {
            const say = await auditWords(db, ctx, projectId);
            await logEvent(db, ctx, {
                action: 'RECIPIENT_LIST_MEMBERS_CHANGED',
                entityType: 'RecipientList',
                entityId: list.id,
                details: `Changed the people on recipient list ${say(list.name)} in ${scopeLabel(project)}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'RecipientListMember', operation: 'updated', changedFields: ['members'], summary: 'RECIPIENT_LIST_MEMBERS_CHANGED' },
                metadata: { projectId, addedUserIds: added, removedUserIds: removed },
            });
        }
        return (await withMembers(db, ctx, [list]))[0]!;
    });
}

/** Replace a list's people with `userIds`. */
export async function setRecipientListMembers(ctx: RequestContext, projectId: string | null, listId: string, userIds: readonly string[]): Promise<RecipientListData> {
    await assertCanManageListsOf(ctx, projectId);
    const wanted = new Set(userIds);
    return changeMembers(ctx, projectId, listId, (current) => ({ add: [...wanted], remove: [...current].filter((id) => !wanted.has(id)) }));
}

/** Add and remove people (the page's write: two people editing one list never undo each other). */
export async function changeRecipientListMembers(ctx: RequestContext, projectId: string | null, listId: string, input: { add?: string[]; remove?: string[] }): Promise<RecipientListData> {
    await assertCanManageListsOf(ctx, projectId);
    return changeMembers(ctx, projectId, listId, () => ({ add: input.add ?? [], remove: input.remove ?? [] }));
}

/** Archive a list, which then resolves to nobody, or restore it (decision 141). */
export async function setRecipientListArchived(ctx: RequestContext, projectId: string | null, listId: string, archived: boolean): Promise<RecipientListData> {
    await assertCanManageListsOf(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const project = await openScope(db, ctx, projectId);
        const list = await loadList(db, ctx, projectId, listId);
        if ((list.archivedAt !== null) === archived) return (await withMembers(db, ctx, [list]))[0]!;
        const after = await RecipientListRepository.update(db, ctx, list.id, { archivedAt: archived ? new Date() : null });
        const action = archived ? 'RECIPIENT_LIST_ARCHIVED' : 'RECIPIENT_LIST_RESTORED';
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action,
            entityType: 'RecipientList',
            entityId: list.id,
            details: `${archived ? 'Archived' : 'Restored'} recipient list ${say(list.name)} in ${scopeLabel(project)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'RecipientList', operation: 'updated', changedFields: ['archivedAt'], summary: action },
            metadata: { projectId },
        });
        return (await withMembers(db, ctx, [after]))[0]!;
    });
}

// ─── Watchers (decision 139) ──────────────────────────────────────────────

/** Copy a live list's people who may see the item onto its watchers; one entry names the list and whom it added. */
export async function addRecipientListAsWatchers(ctx: RequestContext, workItemId: string, listId: string): Promise<RecipientListWatchersResult> {
    await assertCanEditWorkItems(ctx, workItemId);
    return runInPmContext(ctx, async (db) => {
        // The item, then the people's memberships FOR KEY SHARE: a member
        // removal's own order, so one in flight is waited for and its person
        // skipped, never met by the watcher rows' foreign key.
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const list = await RecipientListRepository.getById(db, ctx, listId);
        if (!list) throw notFound('Recipient list not found');
        if (list.projectId !== null && list.projectId !== item.projectId) throw badRequest('This recipient list belongs to another project.');
        if (list.archivedAt) throw new ConflictError('The recipient list is archived.', { reason: 'RECIPIENT_LIST_ARCHIVED' });
        const resolved = await resolveListRecipients(db, ctx, { listIds: [list.id], projectId: item.projectId, may: (p) => p.pm_work_items.view });
        const still = await PmMemberRepository.lockActiveUserIds(db, ctx, item.projectId, resolved.userIds);
        const userIds = resolved.userIds.filter((id) => still.has(id));
        const skipped = resolved.named.length - userIds.length;
        const added = await WorkItemWatcherRepository.addMany(db, ctx, item.id, userIds);
        if (added.length > 0) {
            const say = await auditWords(db, ctx, item.projectId);
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_WATCHERS_ADDED_FROM_LIST',
                entityType: 'WorkItem',
                entityId: item.id,
                details: `Added ${added.length} watcher(s) to ${keyOf(item)} from recipient list ${say(list.name)}`,
                detailsJson: { category: 'relationship', operation: 'linked', sourceEntity: 'WorkItem', sourceId: item.id, targetEntity: 'RecipientList', targetId: list.id, relation: 'watcher' },
                metadata: { listId: list.id, watcherUserIds: added, skipped },
            });
        }
        return { listId: list.id, added, alreadyWatching: userIds.filter((id) => !added.includes(id)), skipped };
    });
}
