/**
 * The PM module's pages and their tree (Islestone module A24; Islestone's
 * `src/app-layer/usecases/page.ts`, sub-phase 4.1a, same licensor; its owner
 * decisions 339, 341 to 344 and 376, ADR 0015 §1 and ADR 0016 §1).
 * Each change records its automation event (A35a).
 *
 *   - Two kinds of tree, one table: a project's (`projectId` set) and the
 *     workspace's (`projectId` NULL). A page's parent is in its own tree;
 *     pages nest at most ten levels.
 *   - Visibility equals the tree's: a project page is readable exactly when
 *     its project is visible and live, a workspace page by every holder of
 *     `pm_pages.view`. An archived project's pages are readable and take no
 *     write (409 `PROJECT_ARCHIVED`). A page the caller cannot read is a 404,
 *     never a 403.
 *   - A page is a text page or a canvas (A29a), chosen at create and never
 *     changed (the trigger `page_kind_immutable`); the tree, the keys and every
 *     rule here are the same for both.
 *   - The title is a plaintext row field of at most 200 characters, renamed
 *     by a versioned write (`If-Match` required).
 *   - Every create, move, reorder, delete and restore waits its workspace's
 *     turn (`inPageTreeQueue`), takes the page-tree lock FIRST, then the page
 *     rows it changes in id order. The cycle and depth checks count deleted
 *     pages, so a restore can never break them.
 *   - A move carries the page's whole subtree, deleted rows included, so every
 *     row stays in its parent's tree (the deferred trigger `page_same_scope`
 *     holds the same at commit).
 *   - Delete soft-deletes the page and its live subtree under one
 *     `deletionId`; only the group's root restores it, under a live parent in
 *     a live, unarchived project. There is no page archive: an archived
 *     project makes its pages read-only. The purge is `page-purge.ts`.
 *   - Creating a page writes the row and its empty `PageContent` in one
 *     transaction, and its creator watches it (A26a; its decision 364); the
 *     body is A25's.
 *   - Reads take `pm_pages.view`, creates `.create`, renames and moves
 *     `.edit`, deletes, restores and the Deleted list `.delete`. Every write
 *     is audited with the transaction client, naming the page; titles are
 *     plaintext and named as work-item titles are.
 */
import { randomUUID } from 'node:crypto';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { keyBetween } from '@/app-layer/domain/pm/fractional-index';
import { MAX_PAGE_DEPTH, pageGroupRoots, pageMoveRefusal, subpageFits } from '@/app-layer/domain/pm/page-tree';
import { assertCanCreatePages, assertCanDeletePages, assertCanEditPages, assertCanReadPages, pageAffordances } from '@/app-layer/policies/pm/page';
import { isOpenProject, seesProject, seesTheWorkspacesOwn, visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { ElectricalDesignSettingsRepository } from '@/app-layer/repositories/pm/ElectricalDesignSettingsRepository';
import { PageItemMentionRepository } from '@/app-layer/repositories/pm/PageItemMentionRepository';
import { PageSearchVectorRepository } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import { PageWatcherRepository } from '@/app-layer/repositories/pm/PageWatcherRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { PageRepository, PAGE_SUBTREE_CAP, type PageRow, type PageTreeSpot } from '@/app-layer/repositories/pm/PageRepository';
import { ProjectHoldingsRepository } from '@/app-layer/repositories/pm/ProjectHoldingsRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import type { CanvasPageKind } from '@/lib/pm/canvas/kind';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import {
    PAGE_CHILDREN_PAGE,
    PAGE_DEFAULT_TITLE,
    PAGE_SEARCH_MIN,
    PAGE_SEARCH_TAKE,
    PAGE_TITLE_MAX,
    type DeletedPageData,
    type PageAffordances,
    type PageChildren,
    type PageCrumb,
    type PageData,
    type PageDetail,
    type PageKindValue,
    type PageNode,
    type PageScope,
    type PageSearchHit,
    type PageTreeKey,
} from '@/lib/pm/pages/types';
import type { PageStartingBody } from '@/lib/pm/sample/page-body';
import { SEARCH_ROW_CAP, normaliseSearchQuery } from '@/lib/pm/search/query';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { auditWords } from './audit-words';
import { recordPageEvent } from './automation-events';
import { moveKnowledgeOf } from './knowledge-records';
import { inPageTreeQueue, lockPageTree } from './page-tree-lock';
import { askWhoSees, holdBothEnds, settleArrival } from './project-crossing';
import { takeOutsidersOffPages } from './project-outsiders';
import { endPublicLinks } from './public-link-end';
import { preconditionRequired } from './work-item-shared';

// ─── Shapes ─────────────────────────────────────────────────────────────

export function toPageDto(row: PageRow): PageData {
    return {
        id: row.id,
        projectId: row.projectId,
        parentId: row.parentId,
        title: row.title,
        kind: row.kind,
        canvasKind: row.canvasKind,
        version: row.version,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        contentUpdatedAt: row.contentUpdatedAt?.toISOString() ?? null,
    };
}

function pageNotFound(): never {
    throw notFound('Page not found', { reason: 'PAGE_NOT_FOUND' });
}

function refuseArchived(): never {
    throw new ConflictError('The project is archived. Unarchive it to change its pages.', { reason: 'PROJECT_ARCHIVED' });
}

function wouldCycle(): never {
    throw new ConflictError('A page cannot be placed under itself or a page below it.', { reason: 'PAGE_WOULD_CYCLE' });
}

function tooDeep(depth: number): never {
    throw new ConflictError(`Pages nest at most ${MAX_PAGE_DEPTH} levels. This would make ${depth}.`, { reason: 'PAGE_TOO_DEEP', depth });
}

function notSibling(): never {
    throw badRequest('Place it beside a page under the same parent.', { reason: 'PLACEMENT_NOT_SIBLING' });
}

/** A title, sanitised, 1 to 200 characters; an empty create title is "Untitled". */
function checkedTitle(raw: string | undefined, fallback?: string): string {
    const title = raw === undefined ? '' : sanitizePlainText(raw).trim();
    if (title.length === 0) {
        if (fallback !== undefined) return fallback;
        throw badRequest('A page needs a title.', { reason: 'TITLE_REQUIRED' });
    }
    if (title.length > PAGE_TITLE_MAX) throw badRequest(`A page title is at most ${PAGE_TITLE_MAX} characters.`, { reason: 'TITLE_TOO_LONG' });
    return title;
}

// ─── Trees ──────────────────────────────────────────────────────────────

export function treeRefOf(input: { projectId?: string | null }): PageTreeKey {
    return input.projectId ? { kind: 'project', projectId: input.projectId } : { kind: 'workspace' };
}

/** The tree as the caller may read it: the workspace's, but for a guest, or a visible, live project's (archived included); `null` otherwise. */
async function findTree(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ref: PageTreeKey): Promise<PageScope | null> {
    if (ref.kind === 'workspace') return seesTheWorkspacesOwn(v) ? { kind: 'workspace' } : null;
    const project = await ProjectRepository.getVisible(db, ctx, v, ref.projectId);
    if (!project) return null;
    return { kind: 'project', projectId: project.id, keyPrefix: project.keyPrefix, name: project.name, archived: project.archivedAt !== null, ...(project.isPrivate ? { isPrivate: true } : {}) };
}

/** As {@link findTree}; an unknown, invisible or deleted project is a 404. */
async function resolveTree(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ref: PageTreeKey): Promise<PageScope> {
    const scope = await findTree(db, ctx, v, ref);
    if (!scope) throw notFound('Project not found', { reason: 'PROJECT_NOT_FOUND' });
    return scope;
}

const isArchived = (scope: PageScope): boolean => scope.kind === 'project' && scope.archived;
const projectIdOf = (scope: PageScope): string | null => (scope.kind === 'project' ? scope.projectId : null);

/** As {@link resolveTree}, for a write: an archived project's tree takes none (409 `PROJECT_ARCHIVED`). */
async function resolveWritableTree(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ref: PageTreeKey): Promise<PageScope> {
    const scope = await resolveTree(db, ctx, v, ref);
    if (isArchived(scope)) refuseArchived();
    return scope;
}

/**
 * A live page the caller may read, with its tree; a deleted one, or one whose
 * project is invisible or deleted, is a 404. Also A25's collaboration
 * server's page check.
 */
export async function loadReadablePage(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string): Promise<{ page: PageRow; scope: PageScope }> {
    const page = await PageRepository.getAny(db, ctx, id);
    if (!page || page.deletedAt) pageNotFound();
    const scope = await findTree(db, ctx, v, treeRefOf(page));
    if (!scope) pageNotFound();
    return { page, scope };
}

/** A live parent in the given tree, or a 404: a parent elsewhere reads as absent. */
async function loadParentIn(db: PrismaTx, ctx: RequestContext, projectId: string | null, parentId: string): Promise<PageRow> {
    const parent = await PageRepository.getAny(db, ctx, parentId);
    if (!parent || parent.deletedAt || parent.projectId !== projectId) throw notFound('Parent page not found', { reason: 'PARENT_NOT_FOUND' });
    return parent;
}

/**
 * The sort key for a place among a parent's live children: after one sibling,
 * before one, or last, computed while the tree lock is held. `excludeId` is
 * the page being placed (a reorder among its own siblings).
 */
async function placementKey(db: PrismaTx, ctx: RequestContext, spot: PageTreeSpot, place: { afterId?: string | null; beforeId?: string | null }, excludeId?: string): Promise<string> {
    const named = [place.afterId, place.beforeId].filter((x): x is string => typeof x === 'string' && x !== excludeId);
    const keys = new Map((await PageRepository.siblingKeys(db, ctx, spot, named)).map((r) => [r.id, r.sortKey]));
    if (place.afterId && place.afterId !== excludeId) {
        const at = keys.get(place.afterId);
        if (at === undefined) notSibling();
        return keyBetween(at, await PageRepository.neighbourKey(db, ctx, spot, at, 'after', excludeId));
    }
    if (place.beforeId && place.beforeId !== excludeId) {
        const at = keys.get(place.beforeId);
        if (at === undefined) notSibling();
        return keyBetween(await PageRepository.neighbourKey(db, ctx, spot, at, 'before', excludeId), at);
    }
    return keyBetween(await PageRepository.neighbourKey(db, ctx, spot, null, 'before', excludeId), null);
}

/** A parent's live children in order, a page at a time, each with its live subpages counted. */
async function childrenOf(db: PrismaTx, ctx: RequestContext, spot: PageTreeSpot, afterId?: string): Promise<PageChildren> {
    let after: { sortKey: string; id: string } | undefined;
    if (afterId) {
        const row = await PageRepository.getAny(db, ctx, afterId);
        if (!row || row.deletedAt || row.projectId !== spot.projectId || row.parentId !== spot.parentId) {
            throw badRequest('The cursor names no page of this list.', { reason: 'CURSOR_INVALID' });
        }
        after = { sortKey: row.sortKey, id: row.id };
    }
    const rows = await PageRepository.children(db, ctx, spot, PAGE_CHILDREN_PAGE + 1, after);
    const page = rows.slice(0, PAGE_CHILDREN_PAGE);
    const counts = await PageRepository.childCounts(db, ctx, page.map((r) => r.id));
    const pages: PageNode[] = page.map((r) => ({ ...toPageDto(r), childCount: counts.get(r.id) ?? 0 }));
    return { pages, nextAfter: rows.length > PAGE_CHILDREN_PAGE ? (page[page.length - 1]?.id ?? null) : null };
}

// ─── Reads ──────────────────────────────────────────────────────────────

export interface PageTreeQuery {
    projectId?: string;
    parentId?: string;
    after?: string;
}

/**
 * One tree read: a parent's live children (the top level without a parent),
 * in order, a page at a time (`after`), each with its live subpages counted.
 */
export async function listPageChildren(ctx: RequestContext, query: PageTreeQuery): Promise<PageChildren> {
    await assertCanReadPages(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const projectId = projectIdOf(await resolveTree(db, ctx, v, treeRefOf(query)));
        if (query.parentId) await loadParentIn(db, ctx, projectId, query.parentId);
        return childrenOf(db, ctx, { projectId, parentId: query.parentId ?? null }, query.after);
    });
}

/** A tree's own view (a project's Pages, Workspace pages): its scope, top level and what the caller may do there. */
export async function getPageTree(ctx: RequestContext, ref: PageTreeKey): Promise<{ scope: PageScope; children: PageChildren; affordances: PageAffordances }> {
    await assertCanReadPages(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const scope = await resolveTree(db, ctx, v, ref);
        const children = await childrenOf(db, ctx, { projectId: projectIdOf(scope), parentId: null });
        return { scope, children, affordances: pageAffordances(ctx, { archived: isArchived(scope) }) };
    });
}

/**
 * A page's own view: the row, its tree, its ancestors (root first, one
 * recursive statement), its level, its first page of subpages and what the
 * caller may do on it. Never the body (A25).
 */
export async function getPage(ctx: RequestContext, id: string): Promise<PageDetail> {
    await assertCanReadPages(ctx, id);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const { page, scope } = await loadReadablePage(db, ctx, v, id);
        const chain = await PageRepository.chainUp(db, ctx, page.id);
        const ancestors: PageCrumb[] = chain
            .slice(1)
            .reverse()
            .filter((c) => c.deletedAt === null)
            .map((c) => ({ id: c.id, title: c.title }));
        const children = await childrenOf(db, ctx, { projectId: page.projectId, parentId: page.id });
        return {
            page: toPageDto(page),
            scope,
            ancestors,
            level: chain.length,
            subpageFits: subpageFits(chain.length),
            children,
            affordances: pageAffordances(ctx, { archived: isArchived(scope) }),
            ...(isPmFilesOpen() ? { files: true as const } : {}),
        };
    });
}

/** The visibility of one tree, so that the match's bound is not spent on other projects' pages: never wider than `v`. */
function narrowedToTree(v: ProjectVisibility, projectId: string | null | undefined): ProjectVisibility {
    if (projectId === undefined) return v;
    const only = seesTheWorkspacesOwn(v) ? {} : { projectsOnly: true as const };
    if (projectId === null || !seesProject(v, projectId)) return { kind: 'GRANTED', projectIds: [], ...only };
    return { kind: 'GRANTED', projectIds: [projectId], ...only };
}

/**
 * Pages by title in the trees the caller reads, or in one of them (the move
 * dialog's parent search). An archived project's pages are left out, though
 * they are readable, as the work-item list leaves its items out. The match is
 * the search's (A11d): the title holds the text or all its words, stemmed, the
 * best first. Fewer than {@link PAGE_SEARCH_MIN} characters find nothing.
 */
export async function searchPageTitles(ctx: RequestContext, rawQuery: string, ref?: PageTreeKey): Promise<{ pages: PageSearchHit[] }> {
    await assertCanReadPages(ctx);
    const text = normaliseSearchQuery(rawQuery.replace(/\s+/g, ' '));
    if (text.length < PAGE_SEARCH_MIN) return { pages: [] };
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const wanted = ref === undefined ? undefined : ref.kind === 'project' ? ref.projectId : null;
        const within = narrowedToTree(v, wanted);
        const ids = await PageRepository.searchTitleIds(db, ctx, within, text, { limit: SEARCH_ROW_CAP });
        const rows = new Map((await PageRepository.findSearchRows(db, ctx, within, ids.map((i) => i.id))).map((r) => [r.id, r] as const));
        const pages = ids.flatMap((i) => rows.get(i.id) ?? []).filter((r) => wanted === undefined || r.projectId === wanted);
        return { pages: pages.slice(0, PAGE_SEARCH_TAKE) };
    });
}

/** The Deleted list of one tree: each deleted group's root, newest first, with the group's size. */
export async function listDeletedPages(ctx: RequestContext, ref: PageTreeKey): Promise<{ pages: DeletedPageData[] }> {
    await assertCanDeletePages(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const scope = await resolveTree(db, ctx, v, ref);
        const rows = await PageRepository.listDeletedRoots(db, ctx, projectIdOf(scope));
        return {
            pages: rows.map((r) => ({
                id: r.id,
                projectId: r.projectId,
                parentId: r.parentId,
                title: r.title,
                deletedAt: r.deletedAt!.toISOString(),
                deletedByUserId: r.deletedByUserId,
                deletionId: r.deletionId!,
                groupSize: r.groupSize,
            })),
        };
    });
}

// ─── Writes ─────────────────────────────────────────────────────────────

/** Run a tree write at its workspace's turn, in one transaction that holds the page-tree lock first. */
function inPageTree<T>(ctx: RequestContext, fn: (db: PrismaTx) => Promise<T>): Promise<T> {
    return inPageTreeQueue(ctx.tenantId, () =>
        runInPmContext(ctx, async (db) => {
            await lockPageTree(db, ctx.tenantId);
            return fn(db);
        }),
    );
}

/** The audit entry of one person following a page, or stopping. */
export async function logPageWatch(db: PrismaTx, ctx: RequestContext, page: { id: string; title: string; projectId: string | null }, userId: string, change: { watching: boolean; reason?: 'created' | 'mentioned' | 'commented' }): Promise<void> {
    const why = change.reason ? ` (${change.reason})` : '';
    const say = await auditWords(db, ctx, page.projectId);
    await logEvent(db, ctx, {
        action: change.watching ? 'PAGE_WATCHER_ADDED' : 'PAGE_WATCHER_REMOVED',
        entityType: 'Page',
        entityId: page.id,
        details: `${change.watching ? 'Watching' : 'Stopped watching'} the page ${say(page.title)}${why}`,
        detailsJson: {
            category: 'relationship',
            operation: change.watching ? 'linked' : 'unlinked',
            sourceEntity: 'Page',
            sourceId: page.id,
            targetEntity: 'TenantMembership',
            targetId: userId,
            relation: 'watcher',
        },
        metadata: { watcherUserId: userId, self: userId === ctx.userId, ...(change.reason ? { reason: change.reason } : {}) },
    });
}

export interface CreatePageInput {
    projectId: string | null;
    parentId?: string | null;
    title?: string;
    /** A text page when absent. */
    kind?: PageKindValue;
    /** What a canvas holds (A34d); a whiteboard when absent. */
    canvasKind?: CanvasPageKind;
    afterId?: string | null;
    beforeId?: string | null;
}

/**
 * Create a page (a text page or a canvas) in a tree, under an optional parent (it must fit), at a place
 * among its siblings (last by default), with its empty content row, audited
 * `PAGE_CREATED`. The creator watches it. A canvas may name its own kind (A34d):
 * an electrical design is made only while the workspace's setting is on, asked in
 * the create's own transaction (409 `ELECTRICAL_DESIGN_OFF`; Islestone's
 * decisions 401 and 411).
 */
export async function createPage(ctx: RequestContext, input: CreatePageInput): Promise<PageData> {
    await assertCanCreatePages(ctx);
    const title = checkedTitle(input.title, PAGE_DEFAULT_TITLE);
    const kind = input.kind ?? 'TEXT';
    const canvasKind = kind === 'CANVAS' ? (input.canvasKind ?? 'WHITEBOARD') : null;
    return inPageTree(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const projectId = projectIdOf(await resolveWritableTree(db, ctx, v, treeRefOf(input)));
        const parentId = input.parentId ?? null;
        if (parentId) {
            await loadParentIn(db, ctx, projectId, parentId);
            const chain = await PageRepository.chainUp(db, ctx, parentId);
            if (!subpageFits(chain.length)) tooDeep(chain.length + 1);
        }
        if (canvasKind === 'ELECTRICAL_DESIGN' && !(await ElectricalDesignSettingsRepository.enabled(db, ctx))) {
            throw new ConflictError('Electrical design is off in this workspace.', { reason: 'ELECTRICAL_DESIGN_OFF' });
        }
        const sortKey = await placementKey(db, ctx, { projectId, parentId }, input);
        return toPageDto(await insertPageInTx(db, ctx, { projectId, parentId, title, kind, canvasKind, sortKey }));
    });
}

/** The page's rows, its creator among the watchers, its audit entry and its event. */
async function insertPageInTx(db: PrismaTx, ctx: RequestContext, data: Parameters<typeof PageRepository.create>[2], body?: PageStartingBody): Promise<PageRow> {
    const { projectId, parentId, title, kind, canvasKind } = data;
    const page = await PageRepository.create(db, ctx, data, body);
    // Read FOR KEY SHARE like every row that names a member; the workspace's system user is none.
    const creator = await PmMemberRepository.pageReadersAmong(db, ctx, projectId, [ctx.userId], true);
    await PageWatcherRepository.addMany(db, ctx, page.id, [...creator]);
    const say = await auditWords(db, ctx, projectId);
    await logEvent(db, ctx, {
        action: 'PAGE_CREATED',
        entityType: 'Page',
        entityId: page.id,
        details: `Created ${kind === 'CANVAS' ? 'canvas' : 'page'} ${say(title)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Page', operation: 'created', summary: 'PAGE_CREATED' },
        metadata: { projectId, parentId, kind, ...(canvasKind ? { canvasKind } : {}), creatorWatching: creator.size > 0 },
    });
    recordPageEvent(db, ctx, 'PAGE_CREATED', { id: page.id, projectId, kind }, `${page.id}:created`, { parentId });
    return page;
}

/**
 * The sample project's page (8.2), with the body it starts with, in the
 * transaction that makes the project; the caller holds the page-tree lock. What a
 * store of the body would write beside it is written here: the search vector and
 * the items the page names.
 */
export async function createSamplePageInTx(db: PrismaTx, ctx: RequestContext, projectId: string, title: string, body: PageStartingBody): Promise<void> {
    await assertCanCreatePages(ctx);
    const spot = { projectId, parentId: null };
    const page = await insertPageInTx(db, ctx, { ...spot, title: checkedTitle(title), kind: 'TEXT', canvasKind: null, sortKey: await placementKey(db, ctx, spot, {}) }, body);
    await PageSearchVectorRepository.replaceForSource(db, ctx, { pageId: page.id, commentId: null }, body.plainText);
    await PageItemMentionRepository.replaceForPage(db, ctx, page.id, body.workItemIds);
}

async function throwPageConflict(db: PrismaTx, ctx: RequestContext, id: string): Promise<never> {
    const current = await PageRepository.getAny(db, ctx, id);
    if (!current || current.deletedAt) pageNotFound();
    throw new ConflictError('The page changed since you read it.', { reason: 'VERSION_CONFLICT', version: current.version, page: toPageDto(current) });
}

/**
 * Rename a page: a versioned write naming the version it was based on (428
 * without `If-Match`, 409 `VERSION_CONFLICT` with the current row), audited
 * `PAGE_RENAMED` with the old and new title.
 */
export async function renamePage(ctx: RequestContext, id: string, rawTitle: string, expectedVersion: number | undefined): Promise<PageData> {
    await assertCanEditPages(ctx, id);
    if (expectedVersion === undefined) throw preconditionRequired();
    const title = checkedTitle(rawTitle);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const { page, scope } = await loadReadablePage(db, ctx, v, id);
        if (isArchived(scope)) refuseArchived();
        if (page.version !== expectedVersion) await throwPageConflict(db, ctx, page.id);
        if (title === page.title) return toPageDto(page);
        const count = await PageRepository.rename(db, ctx, page.id, expectedVersion, title);
        if (count === 0) await throwPageConflict(db, ctx, page.id);
        const say = await auditWords(db, ctx, page.projectId);
        await logEvent(db, ctx, {
            action: 'PAGE_RENAMED',
            entityType: 'Page',
            entityId: page.id,
            details: `Renamed page ${say(page.title)} to ${say(title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Page', operation: 'updated', changedFields: ['title'] },
            metadata: { fromTitle: say(page.title), toTitle: say(title) },
        });
        recordPageEvent(db, ctx, 'PAGE_RENAMED', page, `${page.id}:v${expectedVersion + 1}`, {});
        return toPageDto((await PageRepository.getAny(db, ctx, page.id))!);
    });
}

export interface MovePageInput {
    /** The tree it goes to: null the workspace's. */
    projectId: string | null;
    /** The new parent in that tree; null the top level. */
    parentId: string | null;
    afterId?: string | null;
    beforeId?: string | null;
    /** The mover was told who loses and who gains the pages, and wants it (8.4d). */
    confirmWhoSees?: boolean;
}

/** The page and everything below it, deleted rows included, or a 409 past the cap naming the act. */
async function boundedSubtree(db: PrismaTx, ctx: RequestContext, id: string, act: 'move' | 'delete') {
    const subtree = await PageRepository.subtree(db, ctx, id, PAGE_SUBTREE_CAP + 1);
    if (subtree.length > PAGE_SUBTREE_CAP) {
        throw act === 'move'
            ? new ConflictError('This page holds too many pages below it to move in one step.', { reason: 'PAGE_TREE_TOO_LARGE' })
            : new ConflictError('This page holds too many pages below it to delete in one step.', { reason: 'PAGE_TREE_TOO_LARGE' });
    }
    return subtree;
}

/**
 * Move a page with its subtree: to a new parent and a place, in its own tree
 * or another. Never under itself or a page below it (`PAGE_WOULD_CYCLE`),
 * never past ten levels (`PAGE_TOO_DEEP`), never into or out of an archived
 * project (`PROJECT_ARCHIVED`); a deleted or invisible target is a 404. Every
 * row of the subtree, deleted ones included, takes the new tree. `If-Match`,
 * when sent, must name the page's version. Audited `PAGE_MOVED`.
 */
export async function movePage(ctx: RequestContext, id: string, input: MovePageInput, expectedVersion?: number): Promise<PageData> {
    await assertCanEditPages(ctx, id);
    return inPageTree(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const { page, scope: from } = await loadReadablePage(db, ctx, v, id);
        if (isArchived(from)) refuseArchived();
        if (expectedVersion !== undefined && page.version !== expectedVersion) await throwPageConflict(db, ctx, page.id);
        const projectId = projectIdOf(await resolveWritableTree(db, ctx, v, treeRefOf(input)));
        const parentId = input.parentId;
        const changesTree = projectId !== page.projectId;
        const crossing = { from: page.projectId, to: projectId };
        if (changesTree) {
            // 8.4d: who sees either project stands still until this commits, and the mover still sees both.
            const sees = await holdBothEnds(db, ctx, crossing);
            if (page.projectId !== null && !seesProject(sees, page.projectId)) pageNotFound();
            if (projectId !== null && !seesProject(sees, projectId)) throw notFound('Project not found');
        }

        const subtree = await boundedSubtree(db, ctx, page.id, 'move');
        let chain: string[] = [];
        if (parentId) {
            if (subtree.some((s) => s.id === parentId)) wouldCycle();
            await loadParentIn(db, ctx, projectId, parentId);
            chain = (await PageRepository.chainUp(db, ctx, parentId)).map((c) => c.id);
        }
        const refusal = pageMoveRefusal(page.id, chain, subtree.map((s) => s.id), subtree.map((s) => s.depth));
        if (refusal?.reason === 'PAGE_WOULD_CYCLE') wouldCycle();
        if (refusal?.reason === 'PAGE_TOO_DEEP') tooDeep(refusal.depth);

        // Every row of the subtree in id order before the first write.
        const locked = await PageRepository.lockForWrite(db, ctx, subtree.map((s) => s.id));
        const sortKey = await placementKey(db, ctx, { projectId, parentId }, input, page.id);
        if (changesTree) {
            await askWhoSees(db, ctx, crossing, input.confirmWhoSees, async () => (await ProjectHoldingsRepository.watchersOfPages(db, ctx, locked)).map((w) => ({ as: 'PAGE_WATCHER' as const, ...w })));
            await PageRepository.setTree(db, ctx, locked, projectId, page.projectId);
            await moveKnowledgeOf(db, ctx, { pageIds: locked }, projectId);
            await takeOutsidersOffPages(db, ctx, projectId, locked);
            await settleArrival(db, ctx, projectId);
            // 8.4e: nothing of a private project is public; pages moved into an open one keep their links.
            if (!(await isOpenProject(db, ctx.tenantId, projectId))) await endPublicLinks(db, ctx, { pageIds: locked }, 'PAGE_MOVED_INTO_PRIVATE_PROJECT');
        }
        const count = await PageRepository.place(db, ctx, locked, page.id, { parentId, sortKey });
        if (count === 0) pageNotFound();
        const say = await auditWords(db, ctx, [page.projectId, projectId]);
        await logEvent(db, ctx, {
            action: 'PAGE_MOVED',
            entityType: 'Page',
            entityId: page.id,
            details: `Moved page ${say(page.title)}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Page',
                operation: 'updated',
                changedFields: changesTree ? ['parentId', 'projectId', 'sortKey'] : ['parentId', 'sortKey'],
            },
            metadata: {
                fromParentId: page.parentId,
                toParentId: parentId,
                fromProjectId: page.projectId,
                toProjectId: projectId,
                ...(changesTree ? { pagesMoved: locked.length } : {}),
            },
        });
        recordPageEvent(db, ctx, 'PAGE_MOVED', { id: page.id, projectId, kind: page.kind }, `${page.id}:moved:v${page.version}`, { parentId, fromProjectId: page.projectId });
        return toPageDto((await PageRepository.getAny(db, ctx, page.id))!);
    });
}

/**
 * Soft-delete a page: it and every live page below it under one new
 * `deletionId`, audited `PAGE_DELETED`. The `page` notices the write records
 * tell whoever has one of them open.
 */
export async function deletePage(ctx: RequestContext, id: string): Promise<{ deleted: true; deletionId: string; pages: number }> {
    await assertCanDeletePages(ctx, id);
    return inPageTree(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const { page, scope } = await loadReadablePage(db, ctx, v, id);
        if (isArchived(scope)) refuseArchived();
        const subtree = await boundedSubtree(db, ctx, page.id, 'delete');
        const locked = await PageRepository.lockForWrite(db, ctx, subtree.filter((s) => s.deletedAt === null).map((s) => s.id));
        const deletionId = randomUUID();
        const pages = await PageRepository.softDeleteMany(db, ctx, locked, deletionId, new Date());
        await endPublicLinks(db, ctx, { pageIds: locked }, 'PAGE_DELETED');
        const say = await auditWords(db, ctx, page.projectId);
        await logEvent(db, ctx, {
            action: 'PAGE_DELETED',
            entityType: 'Page',
            entityId: page.id,
            details: `Deleted page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Page', operation: 'deleted', summary: 'PAGE_DELETED' },
            metadata: { deletionId, projectId: page.projectId, pages },
        });
        recordPageEvent(db, ctx, 'PAGE_DELETED', page, `${page.id}:deleted:${deletionId}`, {});
        return { deleted: true as const, deletionId, pages };
    });
}

/**
 * Restore a deleted page's group (its `deletionId`): only the group's root
 * restores it (409 `DELETED_WITH_PARENT`, naming the root), only under a live
 * parent (409 `PARENT_DELETED`) in a live, unarchived project (404, 409
 * `PROJECT_ARCHIVED`). A root whose kept sort key a live sibling now holds is
 * placed just after it. Audited `PAGE_RESTORED`.
 */
export async function restorePage(ctx: RequestContext, id: string): Promise<PageData> {
    await assertCanDeletePages(ctx, id);
    return inPageTree(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const page = await PageRepository.getAny(db, ctx, id);
        if (!page || !page.deletedAt || !page.deletionId) pageNotFound();
        const scope = await findTree(db, ctx, v, treeRefOf(page));
        if (!scope) pageNotFound();
        if (isArchived(scope)) refuseArchived();
        const group = await PageRepository.ofDeletion(db, ctx, page.deletionId);
        const roots = pageGroupRoots(group);
        if (!roots.includes(page.id)) {
            throw new ConflictError('This page was deleted with the page above it. Restore that page instead.', { reason: 'DELETED_WITH_PARENT', rootId: roots[0] ?? null });
        }
        if (page.parentId) {
            const parent = await PageRepository.getAny(db, ctx, page.parentId);
            if (parent?.deletedAt) throw new ConflictError(`Restore the page ${parent.title} first.`, { reason: 'PARENT_DELETED', parentId: parent.id });
        }
        const locked = await PageRepository.lockForWrite(db, ctx, group.map((g) => g.id));
        const spot = { projectId: page.projectId, parentId: page.parentId };
        let replaced = false;
        if (await PageRepository.keyTaken(db, ctx, spot, page.sortKey, page.id)) {
            const next = await PageRepository.neighbourKey(db, ctx, spot, page.sortKey, 'after', page.id);
            await PageRepository.setSortKey(db, ctx, locked, page.id, keyBetween(page.sortKey, next));
            replaced = true;
        }
        const pages = await PageRepository.restoreGroup(db, ctx, locked, page.deletionId);
        // 8.4d: whoever lost the project while the pages were deleted still watches them.
        await takeOutsidersOffPages(db, ctx, page.projectId, locked);
        const say = await auditWords(db, ctx, page.projectId);
        await logEvent(db, ctx, {
            action: 'PAGE_RESTORED',
            entityType: 'Page',
            entityId: page.id,
            details: `Restored page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Page', operation: 'restored', summary: 'PAGE_RESTORED' },
            metadata: { deletionId: page.deletionId, pages, ...(replaced ? { replaced: true } : {}) },
        });
        recordPageEvent(db, ctx, 'PAGE_RESTORED', page, `${page.id}:restored:${page.deletionId}`, {});
        return toPageDto((await PageRepository.getAny(db, ctx, page.id))!);
    });
}
