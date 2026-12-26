/**
 * Resolving the PM module's recipient lists to people when something is sent
 * (Islestone module A12g; Islestone's `notifications/recipient-list.ts`,
 * sub-phase 2.7e, same licensor; its owner decisions 79, 139 and 142).
 *
 * The one reader every feature that names a list calls: an item's watchers
 * and a project's intake bell, submitted timesheets (A20a), review steps
 * (A13e), checklists, automations, reports and minutes with their own areas. A list's stored membership is never "may
 * receive". Each call asks again, for every person:
 *
 *   - the list is not archived, and is the workspace's or the named project's
 *     (another project's list names nobody here; with no project named, only
 *     the workspace's lists do);
 *   - the person is an ACTIVE member who sees the named project (8.4a) and whose
 *     role in the module holds what the caller needs (`may`). A Guest holds no
 *     key, so none is ever named.
 *
 * Each person is counted once across the lists and `alsoUserIds`. Their own
 * preference is asked by the bell writer, as for every bell (A12e).
 */
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { RecipientListRepository } from '@/app-layer/repositories/pm/RecipientListRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { PmPermissionSet } from '@/lib/modules/pm/contract/roles';

export interface ResolvedListRecipients {
    /** The people to notify, each once, in the order they were first named. */
    userIds: string[];
    /** Everybody the live lists and `alsoUserIds` named, each once, before the checks. */
    named: string[];
    /** The live list each person came from, the first of `listIds` that holds them; `null` when `alsoUserIds` names them. */
    via: Map<string, string | null>;
}

export async function resolveListRecipients(
    db: PrismaTx,
    ctx: RequestContext,
    input: { listIds: readonly string[]; projectId: string | null; alsoUserIds?: readonly string[]; may: (p: PmPermissionSet) => boolean },
): Promise<ResolvedListRecipients> {
    const listIds = [...new Set(input.listIds)];
    const listed = await RecipientListRepository.listLiveMembers(db, ctx, listIds, input.projectId);
    const named = [...new Set([...(input.alsoUserIds ?? []), ...listed.map((m) => m.userId)])];
    const via = new Map<string, string | null>((input.alsoUserIds ?? []).map((id) => [id, null]));
    for (const listId of listIds) for (const m of listed) if (m.listId === listId && !via.has(m.userId)) via.set(m.userId, listId);
    const allowed = await PmMemberRepository.activeUserIdsWho(db, ctx, input.projectId, named, input.may);
    return { userIds: named.filter((id) => allowed.has(id)), named, via };
}
