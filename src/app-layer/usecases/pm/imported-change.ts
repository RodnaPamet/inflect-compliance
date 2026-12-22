/**
 * An item's imported changes: what its source recorded, shown as history and
 * never replayed (Islestone module A39d; Islestone's `listImportedChanges` and
 * `importedSourceOfItem` in `usecases/import/work-import.ts`, sub-phases 5.5a
 * and 5.5b, same licensor; its owner decision 730). Read with the item's own
 * visibility, 100 a page, oldest first.
 */
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ImportedChangeRepository, ImportedEntityRepository } from '@/app-layer/repositories/pm/ImportRepository';
import type { RequestContext } from '@/app-layer/types';
import { badRequest } from '@/lib/errors/types';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { ImportedChangeDto } from '@/lib/pm/import/types';

import { loadVisibleItem } from './work-item-shared';

const PAGE = 100;

/** `<instant>|<id>` of the last change read. */
function afterOf(raw: string | undefined): { occurredAt: Date; id: string } | null {
    if (!raw) return null;
    const [at, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
    const occurredAt = new Date(at ?? '');
    if (!id || Number.isNaN(occurredAt.getTime())) throw badRequest('Invalid cursor.');
    return { occurredAt, id };
}

export async function listImportedChanges(
    ctx: RequestContext,
    workItemId: string,
    query: { after?: string } = {},
): Promise<{ changes: ImportedChangeDto[]; next: string | null; source: Awaited<ReturnType<typeof ImportedEntityRepository.sourceOfItem>> }> {
    await assertCanReadWorkItems(ctx, workItemId);
    const after = afterOf(query.after);
    return runInPmReadContext(ctx, async (db) => {
        await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const rows = await ImportedChangeRepository.forItem(db, ctx, workItemId, after, PAGE + 1);
        const source = await ImportedEntityRepository.sourceOfItem(db, ctx, workItemId);
        const changes = rows.slice(0, PAGE).map((r) => {
            const c = JSON.parse(r.changeEncrypted) as { who?: string | null; field?: string; from?: string | null; to?: string | null };
            return {
                id: r.id,
                occurredAt: r.occurredAt.toISOString(),
                who: c.who ?? null,
                field: c.field ?? '',
                from: c.from ?? null,
                to: c.to ?? null,
                sourceKind: source?.sourceKind ?? null,
            };
        });
        const last = rows.length > PAGE ? rows[PAGE - 1]! : null;
        return { changes, next: last ? Buffer.from(`${last.occurredAt.toISOString()}|${last.id}`, 'utf8').toString('base64url') : null, source };
    });
}
