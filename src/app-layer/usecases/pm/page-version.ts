/**
 * The versions of a PM page (Islestone module A27a; Islestone's
 * `usecases/page-version.ts`, sub-phase 4.1e, same licensor; its ADR 0015 §4,
 * owner decisions 348 to 350 and 361).
 *
 *   - `listPageVersions` (`pm_pages.view`): a page's versions, newest first,
 *     without their content, and what the caller may do (`save`, `restore`: a
 *     person who edits pages, in a tree that takes writes); the people's names
 *     for a reader of work items.
 *   - `getPageVersionContent` (`pm_pages.view`; `current` is the page's stored
 *     content): the validated document, which names things by id only and is
 *     drawn as a stored page is, and the same content as Markdown for the
 *     compare (decision 350), its references resolved for this reader. A
 *     canvas's is its validated records too (A30b, its decision 395), drawn and
 *     compared as shapes; an item's shape holds the item's id alone.
 *   - `savePageVersion` and `restorePageVersion` (`pm_pages.edit`, a person's
 *     acts): sent to the collaboration server's private port (decision 361),
 *     which records the version in the store path's own transaction and audits
 *     it as the person. The app never writes `PageVersion` or `PageContent`.
 *     An archived project's page is refused (409 `PROJECT_ARCHIVED`); the
 *     server unreachable is a 503 and changes nothing.
 */
import { EMPTY_PAGE_CONTENT_JSON } from '@/app-layer/domain/pm/page-version';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { assertCanEditPages, assertCanReadPages, mayEditPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageVersionRepository, PAGE_VERSIONS_TAKE } from '@/app-layer/repositories/pm/PageVersionRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { applyPageChange, CollaborationRefusedError, CollaborationUnavailableError, type PageChange } from '@/lib/pm/collab/internal';
import { canvasContentRecords } from '@/lib/pm/canvas/restore';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { storedDocumentOf } from '@/lib/pm/canvas/text-document';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { pageToMarkdown, type PageJsonNode } from '@/lib/pm/pages/markdown';
import type { PageScope } from '@/lib/pm/pages/types';
import { CURRENT_VERSION_ID, PAGE_VERSION_NAME_MAX, type PageVersionContentData, type PageVersionsData, type PageVersionWriteData } from '@/lib/pm/pages/versions';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { loadReadablePage, toPageDto } from './page';
import { pageTextLabels, resolvePageReferences } from './page-references';

/** At most this many people are named in a version list. */
const PEOPLE_MAX = 500;

const isArchived = (scope: PageScope): boolean => scope.kind === 'project' && scope.archived;

function versionNotFound(): never {
    throw notFound('Version not found', { reason: 'PAGE_VERSION_NOT_FOUND' });
}

export async function listPageVersions(ctx: RequestContext, pageId: string): Promise<PageVersionsData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmReadContext(ctx, async (db) => {
        const { page, scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        const rows = await PageVersionRepository.list(db, ctx, page.id, PAGE_VERSIONS_TAKE + 1);
        const shown = rows.slice(0, PAGE_VERSIONS_TAKE);
        const named = new Set(shown.flatMap((r) => [...(r.createdByUserId ? [r.createdByUserId] : []), ...r.contributorIds]));
        const parties = mayReadWorkItems(ctx) ? await PmMemberRepository.partiesOf(db, ctx, [...named].slice(0, PEOPLE_MAX)) : new Map<string, { name: string | null }>();
        const write = mayEditPages(ctx) && !isArchived(scope) && !ctx.apiKeyId && !ctx.agentId;
        return {
            page: toPageDto(page),
            currentAt: page.contentUpdatedAt?.toISOString() ?? null,
            versions: shown.map((r) => ({
                id: r.id,
                number: r.number,
                origin: r.origin,
                name: r.name,
                createdAt: r.createdAt.toISOString(),
                createdByUserId: r.createdByUserId,
                contributorIds: r.contributorIds,
            })),
            truncated: rows.length > PAGE_VERSIONS_TAKE,
            people: Object.fromEntries([...parties].flatMap(([id, p]) => (p.name ? [[id, p.name]] : []))),
            affordances: { save: write, restore: write },
        };
    });
}

export async function getPageVersionContent(ctx: RequestContext, pageId: string, versionId: string, locale: string): Promise<PageVersionContentData> {
    await assertCanReadPages(ctx, pageId);
    const labels = await pageTextLabels(locale);
    return runInPmReadContext(ctx, async (db) => {
        const { page } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        const version =
            versionId === CURRENT_VERSION_ID
                ? { id: CURRENT_VERSION_ID, number: null, contentJson: (await PageContentRepository.readProjection(db, ctx, page.id))?.contentJson ?? null }
                : await PageVersionRepository.get(db, ctx, page.id, versionId);
        if (!version) versionNotFound();
        const content = storedDocumentOf(page.kind, version.contentJson);
        const doc = (content ?? JSON.parse(EMPTY_PAGE_CONTENT_JSON)) as PageJsonNode;
        return {
            id: version.id,
            number: version.number,
            content,
            markdown: pageToMarkdown(doc, await resolvePageReferences(db, ctx, doc), labels),
            ...(page.kind === 'CANVAS' ? { canvas: { records: [...(canvasContentRecords(version.contentJson ?? '') ?? new Map<string, CanvasRecord>()).values()] } } : {}),
        };
    });
}

/** The page a save or a restore may change, read and checked as the caller; the version too, when one is named. */
async function assertVersionable(ctx: RequestContext, pageId: string, versionId?: string): Promise<void> {
    await runInPmReadContext(ctx, async (db) => {
        const { page, scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        if (isArchived(scope)) throw new ConflictError('The project is archived. Unarchive it to change its pages.', { reason: 'PROJECT_ARCHIVED' });
        if (versionId !== undefined && !(await PageVersionRepository.exists(db, ctx, page.id, versionId))) versionNotFound();
    });
}

async function changePage(ctx: RequestContext, pageId: string, change: PageChange['change']): Promise<Required<PageVersionWriteData>> {
    try {
        const { version, beforeRestoreVersion = null } = await applyPageChange({ tenantId: ctx.tenantId, pageId, actorUserId: ctx.userId, change });
        // Each of the two answers the version it saved or restored to.
        if (!version) throw new CollaborationUnavailableError();
        return { version, beforeRestoreVersion };
    } catch (err) {
        // The version went with its page meanwhile.
        if (err instanceof CollaborationRefusedError && err.refusal === 'not_found') versionNotFound();
        throw err;
    }
}

export async function savePageVersion(ctx: RequestContext, pageId: string, input: { name?: string | null }): Promise<PageVersionWriteData> {
    await assertCanEditPages(ctx, pageId);
    assertActingAsPerson(ctx, 'Saving a version');
    const name = sanitizePlainText(input.name ?? '').replace(/\s+/g, ' ').trim();
    if (name.length > PAGE_VERSION_NAME_MAX) throw badRequest(`A version's name is at most ${PAGE_VERSION_NAME_MAX} characters.`, { reason: 'VERSION_NAME_TOO_LONG' });
    await assertVersionable(ctx, pageId);
    const { version } = await changePage(ctx, pageId, { kind: 'saveVersion', name: name || null });
    return { version };
}

export async function restorePageVersion(ctx: RequestContext, pageId: string, versionId: string): Promise<PageVersionWriteData> {
    await assertCanEditPages(ctx, pageId);
    assertActingAsPerson(ctx, 'Restoring a version');
    await assertVersionable(ctx, pageId, versionId);
    return changePage(ctx, pageId, { kind: 'restoreVersion', versionId });
}
