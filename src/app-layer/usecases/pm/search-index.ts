/**
 * Rebuilding a workspace's search vectors (Islestone module A11a; Islestone's
 * `search-index.ts`, sub-phase 2.7f, same licensor; its ADR 0008 D1).
 *
 * `rebuildSearchIndex` reads every source whose vector is missing or built at
 * an older revision (`SEARCH_VECTOR_REVISION`), or every source when forced,
 * through the decrypting client, and rewrites its row with
 * `SearchVectorRepository.replaceForSource`, the seam every write uses. It is
 * the backfill of the items and comments written before A11 and the rebuild
 * after a change to the configuration, its dictionary or `searchableText` (a
 * revision bump, never a data migration). It walks each kind of source in id
 * order, one page of `REBUILD_PAGE_SIZE` sources at a time, each in its own
 * transaction, and rewrites the page's stale ones: a page reads only its own
 * rows, so a run is linear in the workspace, and a source that yields no
 * vector (a description of mention tokens only) is passed, not re-read for
 * ever. A run writes at most `MAX_PAGES` pages' worth of sources of each kind;
 * the next night continues where the revision says. A text that changed without
 * its vector (written by an image from before search, after a rollback) is NOT
 * found: nothing says when a description was written, so the release after such a
 * rollback raises the revision. A rotation of the
 * workspace's key needs no rebuild: a vector holds stems, not ciphertext. Page
 * bodies and page comments are walked the same way (A11d), and the names of listed
 * attachments (A32g).
 *
 * `requestSearchIndexRebuild` is a module Admin's on-demand forced rebuild of
 * their own workspace (`pm_admin.manage`), audited, run by the job as that
 * admin, re-resolved when it runs.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageWorkConfig, mayManageWorkConfig } from '@/app-layer/policies/pm/work-config';
import { AttachmentSearchVectorRepository } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageSearchVectorRepository } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import { REBUILD_PAGE_SIZE, SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext } from '@/lib/pm/db-context';
import { SEARCH_VECTOR_REVISION } from '@/lib/pm/search/configuration';

/** Pages' worth of sources of each kind one run writes per workspace (500 sources a page). */
export const MAX_PAGES = 200;

/** The most sources of each kind one run writes per workspace. */
const MAX_WRITES = MAX_PAGES * REBUILD_PAGE_SIZE;

export interface SearchIndexRebuildResult {
    descriptions: number;
    comments: number;
    /** Page bodies and page comments (A11d). */
    pageBodies: number;
    pageComments: number;
    /** Listed attachments' names (A32g). */
    fileNames: number;
    /** Vectors of deleted comments and removed attachments, removed. */
    removed: number;
    /** False when a kind stopped at its write cap (the next run continues). */
    complete: boolean;
}

/**
 * Walk one kind of source to its end or its write cap: each step reads one
 * bounded page in its own transaction and rewrites the page's stale sources.
 * Returns the sources written and whether the walk ended.
 */
async function walkKind(
    ctx: RequestContext,
    step: (db: PrismaTx, cursor: string | null) => Promise<{ written: number; next: string | null }>,
): Promise<{ written: number; ended: boolean }> {
    let written = 0;
    let cursor: string | null = null;
    for (;;) {
        if (written >= MAX_WRITES) return { written, ended: false };
        const at: string | null = cursor;
        // guardrail-allow: n+1 — one transaction per bounded page of the keyset walk.
        const page: { written: number; next: string | null } = await runInPmContext(ctx, (db) => step(db, at));
        written += page.written;
        cursor = page.next;
        if (cursor === null) return { written, ended: true };
    }
}

export async function rebuildSearchIndex(ctx: RequestContext, opts: { force?: boolean } = {}): Promise<SearchIndexRebuildResult> {
    const force = opts.force === true;
    // The text did not change: every row keeps its time (decision 250's walk).
    const keep = { keepTime: true } as const;

    const descriptions = await walkKind(ctx, async (db, cursor) => {
        const page = await SearchVectorRepository.staleDescriptionPage(db, ctx, cursor, { force });
        const texts = await SearchVectorRepository.descriptionTexts(db, ctx, page.ids);
        for (const id of page.ids) {
            // guardrail-allow: n+1 — one write per source of a bounded page (REBUILD_PAGE_SIZE).
            await SearchVectorRepository.replaceForSource(db, ctx, { workItemId: id, commentId: null }, texts.get(id) ?? null, keep);
        }
        return { written: page.ids.length, next: page.next };
    });

    const comments = await walkKind(ctx, async (db, cursor) => {
        const page = await SearchVectorRepository.staleCommentPage(db, ctx, cursor, { force });
        const rows = await SearchVectorRepository.commentTexts(db, ctx, page.ids);
        for (const row of rows) {
            // guardrail-allow: n+1 — one write per source of a bounded page (REBUILD_PAGE_SIZE).
            await SearchVectorRepository.replaceForSource(db, ctx, { workItemId: row.workItemId, commentId: row.id }, row.body, keep);
        }
        return { written: rows.length, next: page.next };
    });

    // Pages (A11d): bodies from their plain-text projection, live page comments
    // from theirs, the same walk.
    const pageBodies = await walkKind(ctx, async (db, cursor) => {
        const page = await PageContentRepository.storedBodyPage(db, ctx, cursor, REBUILD_PAGE_SIZE);
        const stale = await PageSearchVectorRepository.staleBodies(db, ctx, page.ids, { force });
        const texts = await PageContentRepository.plainTexts(db, ctx, stale);
        for (const id of stale) {
            // guardrail-allow: n+1 — one write per source of a bounded page (REBUILD_PAGE_SIZE).
            await PageSearchVectorRepository.replaceForSource(db, ctx, { pageId: id, commentId: null }, texts.get(id) ?? null, keep);
        }
        return { written: stale.length, next: page.next };
    });

    const pageComments = await walkKind(ctx, async (db, cursor) => {
        const page = await PageSearchVectorRepository.staleCommentPage(db, ctx, cursor, { force });
        const rows = await PageSearchVectorRepository.commentTexts(db, ctx, page.ids);
        for (const row of rows) {
            // guardrail-allow: n+1 — one write per source of a bounded page (REBUILD_PAGE_SIZE).
            await PageSearchVectorRepository.replaceForSource(db, ctx, { pageId: row.pageId, commentId: row.id }, row.body, keep);
        }
        return { written: rows.length, next: page.next };
    });

    const fileNames = await walkKind(ctx, async (db, cursor) => {
        const page = await AttachmentSearchVectorRepository.stalePage(db, ctx, cursor, { force });
        const rows = await AttachmentSearchVectorRepository.names(db, ctx, page.ids);
        for (const row of rows) {
            // guardrail-allow: n+1 — one write per source of a bounded page (REBUILD_PAGE_SIZE).
            await AttachmentSearchVectorRepository.replaceForAttachment(db, ctx, row.id, row.place, row.fileName, keep);
        }
        return { written: rows.length, next: page.next };
    });

    const removed = await runInPmContext(
        ctx,
        async (db) =>
            (await SearchVectorRepository.removeDeletedCommentRows(db, ctx)) +
            (await PageSearchVectorRepository.removeDeletedCommentRows(db, ctx)) +
            (await AttachmentSearchVectorRepository.removeDeletedRows(db, ctx)),
    );

    const result: SearchIndexRebuildResult = {
        descriptions: descriptions.written,
        comments: comments.written,
        pageBodies: pageBodies.written,
        pageComments: pageComments.written,
        fileNames: fileNames.written,
        removed,
        complete: descriptions.ended && comments.ended && pageBodies.ended && pageComments.ended && fileNames.ended,
    };

    if (result.descriptions + result.comments + result.pageBodies + result.pageComments + result.fileNames + result.removed > 0 || force) {
        // Counts only: never a word of the text.
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'SEARCH_INDEX_REBUILT',
                entityType: 'SearchVector',
                entityId: ctx.tenantId,
                details: `Rebuilt ${result.descriptions} description, ${result.comments} comment, ${result.pageBodies} page, ${result.pageComments} page comment and ${result.fileNames} file name search vector(s)`,
                detailsJson: { category: 'custom', event: 'search_index_rebuilt', revision: SEARCH_VECTOR_REVISION, force, ...result },
            }),
        );
    }
    return result;
}

/**
 * A module Admin asks for a forced rebuild of their workspace (`POST
 * /api/t/:slug/pm/search-index/rebuild`). Audited here; the job re-resolves
 * the admin when it runs and refuses if they are gone.
 */
export async function requestSearchIndexRebuild(ctx: RequestContext): Promise<{ queued: true }> {
    await assertCanManageWorkConfig(ctx);
    await runInPmContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'SEARCH_INDEX_REBUILD_REQUESTED',
            entityType: 'SearchVector',
            entityId: ctx.tenantId,
            details: "Requested a rebuild of the workspace's search index",
            detailsJson: { category: 'custom', event: 'search_index_rebuild_requested', revision: SEARCH_VECTOR_REVISION },
        }),
    );
    const { enqueue } = await import('@/app-layer/jobs/queue');
    await enqueue('pm-search-index-rebuild', { tenantId: ctx.tenantId, force: true, requestedByUserId: ctx.userId });
    return { queued: true };
}

/**
 * The job's run (`pm-search-index-rebuild`). An admin's request runs AS that
 * admin, re-resolved now: one who left or lost `pm_admin.manage` is a refusal,
 * never a fallback to the system user. The nightly pass runs as the
 * workspace's system user.
 */
export type SearchIndexRebuildRun = { outcome: 'rebuilt'; result: SearchIndexRebuildResult } | { outcome: 'refused' };

export async function runRequestedRebuild(admin: RequestContext | null, opts: { force: boolean }): Promise<SearchIndexRebuildRun> {
    if (!admin || !mayManageWorkConfig(admin)) return { outcome: 'refused' };
    return { outcome: 'rebuilt', result: await rebuildSearchIndex(admin, opts) };
}
