/**
 * Which deliveries of the workspace's webhooks are about a private project
 * (Islestone module 8.4b; Islestone's roadmap 8.4, same licensor).
 *
 * A webhook of the whole workspace hears no private project, but it heard the
 * project while it was open, and its log keeps what it said for 30 days. A delivery
 * keeps no project of its own, so its payload is asked: the project the event names,
 * and the project the work item it names stands in now, since an item may have moved.
 * A project's own webhook needs none of this: who sees it sees all it carried.
 */
import { seesProjectOrNone, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

import { itemsOutOfSight } from './work-item-shared';

/** What a payload names: its project, and its work item. */
function namedIn(payloadJson: string): { projectId: string | null; workItemId: string | null } {
    const text = (value: unknown) => (typeof value === 'string' ? value : null);
    try {
        const { data } = JSON.parse(payloadJson) as { data?: { projectId?: unknown; workItem?: { id?: unknown } | null } };
        return { projectId: text(data?.projectId), workItemId: text(data?.workItem?.id) };
    } catch {
        return { projectId: null, workItemId: null };
    }
}

/** Of a workspace webhook's deliveries, by their id, those about a project outside `v`. */
export async function deliveriesOutside(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, v: ProjectVisibility, rows: ReadonlyArray<{ id: string; payloadJson: string }>): Promise<Set<string>> {
    if (v.kind === 'ALL' || rows.length === 0) return new Set();
    const named = rows.map((row) => ({ id: row.id, ...namedIn(row.payloadJson) }));
    const outside = await itemsOutOfSight(db, ctx, v, named.flatMap((n) => n.workItemId ?? []));
    return new Set(named.filter((n) => !seesProjectOrNone(v, n.projectId) || (n.workItemId !== null && outside.has(n.workItemId))).map((n) => n.id));
}
