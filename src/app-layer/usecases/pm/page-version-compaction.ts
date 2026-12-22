/**
 * Thin a workspace's automatic page versions (Islestone module A27a;
 * Islestone's `page-version-compaction.ts`, sub-phase 4.1e, same licensor; its
 * owner decisions 348 and 349, the cap of 362), run nightly by the
 * `pm-page-version-compaction` job as the workspace's system user, only while
 * the workspace holds the module.
 *
 * The pages holding automatic versions the rule may thin are walked by page id
 * (`compactionCandidates`); each page's are read without their content and the
 * ones `automaticVersionsToDelete` names are deleted, in a transaction of its
 * own. The delete names the origin in its own `where`, so a saved or
 * before-restore version is never touched, and the trigger
 * `page_version_write_once` refuses those anyway. The newest automatic version
 * is always kept (it leads its own day or week), so a store's numbering,
 * planned from the newest version, never meets a delete. One counts-only
 * `PAGE_VERSIONS_COMPACTED` a run; never a title or a version's content.
 */
import { automaticVersionsToDelete, PAGE_VERSION_AUTOMATIC_CAP, PAGE_VERSION_KEEP_ALL_DAYS } from '@/app-layer/domain/pm/page-version';
import { logEvent } from '@/app-layer/events/audit';
import { PageVersionRepository } from '@/app-layer/repositories/pm/PageVersionRepository';
import type { RequestContext } from '@/app-layer/types';
import { runInPmContext } from '@/lib/pm/db-context';

/** Candidate pages read per call, and the most one run thins per workspace. */
export const PAGE_VERSION_COMPACTION_BATCH = 200;
export const PAGE_VERSION_COMPACTION_PAGES_PER_RUN = 5_000;

export interface PageVersionCompactionResult {
    pages: number;
    versions: number;
}

export async function compactWorkspacePageVersions(ctx: RequestContext, now: Date = new Date()): Promise<PageVersionCompactionResult> {
    const out: PageVersionCompactionResult = { pages: 0, versions: 0 };
    const olderThan = new Date(now.getTime() - PAGE_VERSION_KEEP_ALL_DAYS * 86_400_000);
    let after: string | null = null;
    let seen = 0;
    while (seen < PAGE_VERSION_COMPACTION_PAGES_PER_RUN) {
        const cursor: string | null = after;
        // guardrail-allow: n+1 — a keyset walk: one bounded read of candidate pages per batch.
        const batch: string[] = await runInPmContext(ctx, (db) =>
            PageVersionRepository.compactionCandidates(db, ctx, {
                olderThan,
                cap: PAGE_VERSION_AUTOMATIC_CAP,
                afterPageId: cursor,
                take: Math.min(PAGE_VERSION_COMPACTION_BATCH, PAGE_VERSION_COMPACTION_PAGES_PER_RUN - seen),
            }),
        );
        if (batch.length === 0) break;
        for (const pageId of batch) {
            // guardrail-allow: n+1 — one page per transaction, bounded by the batch.
            const deleted = await runInPmContext(ctx, async (db) => {
                const versions = await PageVersionRepository.automaticOf(db, ctx, pageId);
                return PageVersionRepository.deleteAutomatic(db, ctx, pageId, automaticVersionsToDelete(versions, now));
            });
            if (deleted > 0) {
                out.pages += 1;
                out.versions += deleted;
            }
        }
        seen += batch.length;
        after = batch[batch.length - 1] ?? null;
        if (batch.length < PAGE_VERSION_COMPACTION_BATCH) break;
    }
    if (out.versions > 0) {
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'PAGE_VERSIONS_COMPACTED',
                entityType: 'Tenant',
                entityId: ctx.tenantId,
                details: `Removed ${out.versions} automatic page version(s) from ${out.pages} page(s)`,
                detailsJson: {
                    category: 'data_lifecycle',
                    operation: 'purged',
                    recordCount: out.versions,
                    model: 'PageVersion',
                    reason: 'automatic versions thinned',
                },
                metadata: { ...out },
            }),
        );
    }
    return out;
}
