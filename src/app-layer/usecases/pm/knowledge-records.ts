/**
 * The module's records and their passages in the Platform's knowledge store
 * (Islestone module 6.5b2). The store names a passage's source by a text and an
 * id and has no key to the module's rows, so what moves a record or removes it
 * for good says so here, in its own transaction, AFTER it locked the records
 * `FOR UPDATE` (a run that is indexing one holds it until its passages stand).
 *
 * Every passage of the module has a row of its source in `KnowledgeSource`, so
 * the rows on the records name what to move or remove, comments included. A
 * workspace whose index was never open has none, and the store is not asked.
 *
 * Neither asks the index's switch: a deployment that closes it keeps its
 * passages, and what is purged meanwhile must not leave one behind. Both run
 * only for a workspace that holds the module, as the moves and the nightly
 * purges do: one that lost it keeps its records and their passages together,
 * hidden by the same policy, until it holds the module again or is purged
 * itself.
 */
import { KnowledgeSourceRepository, type KnowledgeKind, type KnowledgeRecords, type KnowledgeSourceKeys } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import type { RequestContext } from '@/app-layer/types';
import { deleteModuleSources, moveModuleSources, type ModuleSourceRef } from '@/app-layer/usecases/module-knowledge';
import type { PrismaTx } from '@/lib/db-context';

/** Each kind's name in the store: that of its declaration (`knowledge-sources.ts`). */
export const SOURCE_OF_KIND: Readonly<Record<KnowledgeKind, string>> = {
    item: 'WorkItem',
    itemComment: 'WorkItemComment',
    page: 'Page',
    pageComment: 'PageComment',
};

function kindOf(row: KnowledgeSourceKeys): KnowledgeKind {
    if (row.workItemId !== null) return row.commentId === null ? 'item' : 'itemComment';
    return row.commentId === null ? 'page' : 'pageComment';
}

/** What the store calls a row's source. */
export function moduleSourceOf(row: KnowledgeSourceKeys): ModuleSourceRef {
    // A row names an item or a page, exactly one (a CHECK).
    return { source: SOURCE_OF_KIND[kindOf(row)], id: row.commentId ?? row.workItemId ?? row.pageId! };
}

/** The rows' ids, by the source they are of. */
function bySource(rows: readonly KnowledgeSourceKeys[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const row of rows) {
        const { source, id } = moduleSourceOf(row);
        const ids = out.get(source);
        if (ids) ids.push(id);
        else out.set(source, [id]);
    }
    return out;
}

/**
 * These records moved to `projectId` (null: to the workspace's pages): their
 * passages follow, so a search narrowed to that project finds them at once. Too
 * many to take along (the store says how many) stay for the next run, which the
 * mark of the move asks for either way (`WorkItemRepository.moveRow`,
 * `PageRepository.setTree`).
 */
export async function moveKnowledgeOf(db: PrismaTx, ctx: RequestContext, records: KnowledgeRecords, projectId: string | null): Promise<void> {
    for (const [source, ids] of bySource(await KnowledgeSourceRepository.knownOn(db, ctx, records))) {
        // guardrail-allow: n+1 — one statement per kind of text, two at most, whatever the number of records.
        const { left } = await moveModuleSources(db, ctx, { module: 'PM', source, ids, moduleScopeId: projectId });
        // The run brings the rest; what a second kind would cost comes on top of what this act may take.
        if (left) return;
    }
}

async function deleteStored(db: PrismaTx, ctx: RequestContext, rows: readonly KnowledgeSourceKeys[]): Promise<number> {
    let removed = 0;
    for (const [source, ids] of bySource(rows)) {
        // guardrail-allow: n+1 — one statement per kind of text, four at most.
        removed += await deleteModuleSources(db, ctx, { module: 'PM', source, ids });
    }
    return removed;
}

/** These records are being purged: their passages and their comments' go first, while the rows that name them stand. */
export async function deleteKnowledgeOf(db: PrismaTx, ctx: RequestContext, records: KnowledgeRecords): Promise<number> {
    return deleteStored(db, ctx, await KnowledgeSourceRepository.knownOn(db, ctx, records));
}

/**
 * Purge a project with `purge`, which deletes its row and by the cascades its
 * pages (its items went before), and every passage of them. By the pages'
 * names, for a passage a move left in another scope, and by the project's own
 * scope, for one whose record is gone or was moved out: that record is due and
 * its next run files it where it is. `purge` answers how many projects went:
 * none, for one that was restored meanwhile, and its passages stay.
 */
export async function purgeProjectKnowledge(db: PrismaTx, ctx: RequestContext, projectId: string, purge: () => Promise<number>): Promise<number> {
    const pages = await KnowledgeSourceRepository.knownOnPagesOf(db, ctx, projectId);
    const removed = await purge();
    if (removed === 0) return 0;
    await deleteStored(db, ctx, pages);
    await deleteModuleSources(db, ctx, { module: 'PM', moduleScopeId: projectId });
    return removed;
}
