/**
 * Recording mentions in the PM module (Islestone module A12d; Islestone's
 * `usecases/mention.ts` and `planMentionChange` of its `domain/mention.ts`,
 * same licensor; its owner decisions 127 to 130, 340 and 374).
 *
 * `recordMentionsInTx` runs inside the write that stores a person's own text:
 * a comment added or edited, a description edited, or the description a
 * person's own create names. Never an intake accept, a template's projection
 * or a repeat's copy (decision 129): their text records nobody, and its
 * tokens read as text.
 *
 * The text is never the authority. A `personMention` node, or a plain
 * string's `<@userId>` token (which the converter makes a node for a person's
 * own write), names somebody only when its source has a `Mention` row. In the
 * write's transaction, for the people the document's nodes name:
 *
 *   1. those not recorded for this source before are kept only when they are
 *      ACTIVE members whose role in the module sees the project; the others
 *      are dropped silently, and read as text;
 *   2. they are recorded, and the rows of the people the text dropped go;
 *   3. each newly mentioned person but the author watches the item from now
 *      on (decision 128), audited `WORK_ITEM_WATCHER_ADDED` with
 *      `reason: 'mentioned'`;
 *   4. `WORK_ITEM_MENTIONED` and `WORK_ITEM_MENTIONS_REMOVED` are audited with
 *      the people's ids, never the text;
 *   5. the newly mentioned hear of it after the commit (`ringMentioned`),
 *      never the author: an edit rings only the people it added.
 */
import { logEvent } from '@/app-layer/events/audit';
import { MentionRepository } from '@/app-layer/repositories/pm/MentionRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { isTenantSystemUserId } from '@/lib/tenant-system-user';

import { ringMentioned } from './bells';

export interface MentionSource {
    workItemId: string;
    /** The item's project: only who sees it is mentioned. */
    projectId: string;
    /** The item's key, for the audit sentence. */
    key: string;
    /** The comment, or `null` for the item's description. */
    commentId: string | null;
}

/**
 * Is the caller a person writing their own text (decision 129)? A person's own
 * API key of the module is: what it writes through the public API is its
 * person's, audited with the key's id (A37b; Islestone's ADR 0020, rule 7).
 * Never an agent (nor a key bound to one, which holds nothing here), a job or
 * the workspace's system user, and not a person who approves an agent's
 * proposal: the write is theirs, its words are the agent's (6.2b). The less so
 * where nobody approved it (6.3e).
 */
export function writesAsPerson(ctx: RequestContext): boolean {
    if (ctx.pmVia?.via === 'agent-proposal' || ctx.pmVia?.via === 'agent-automatic') return false;
    const ownKey = ctx.apiKeyModuleLimits?.PM !== undefined && ctx.agentId === undefined;
    return (isPersonContext(ctx) || ownKey) && !isTenantSystemUserId(ctx.userId);
}

/**
 * What an edit changes for one source: `recorded` are its rows, `named` the
 * people its document names, `allowed` those of them the server admitted. A
 * recorded person whose mention stays is kept as they are.
 */
export function planMentionChange(recorded: Iterable<string>, named: readonly string[], allowed: ReadonlySet<string>): { add: string[]; remove: string[] } {
    const before = new Set(recorded);
    const now = new Set(named);
    return {
        add: named.filter((id) => allowed.has(id) && !before.has(id)),
        remove: [...before].filter((id) => !now.has(id)),
    };
}

const people = (n: number): string => (n === 1 ? 'a person' : `${n} people`);

/**
 * Record the mentions of one source's new text: `named` are the people its
 * nodes name (`ItemText.mentionIds`), empty for a cleared one. Answers
 * everybody the source mentions after the write, and the people it newly
 * mentioned but the author (whom the same write's watcher bell skips). A
 * caller that is not a person records nothing and keeps what was recorded.
 */
export async function recordMentionsInTx(db: PrismaTx, ctx: RequestContext, source: MentionSource, named: readonly string[]): Promise<{ recorded: string[]; mentioned: string[] }> {
    const ref = { workItemId: source.workItemId, commentId: source.commentId };
    const recorded = await MentionRepository.listForSource(db, ctx, ref);
    if (!writesAsPerson(ctx) || (named.length === 0 && recorded.size === 0)) return { recorded: [...recorded], mentioned: [] };
    // Each membership is read FOR KEY SHARE before the rows that name it, so
    // a member's removal in flight is waited for and its person dropped. The
    // caller already holds the item, the removal's first lock.
    const candidates = named.filter((id) => !recorded.has(id));
    const allowed = candidates.length > 0 ? await PmMemberRepository.lockActiveUserIds(db, ctx, source.projectId, candidates) : new Set<string>();
    const change = planMentionChange(recorded, named, allowed);
    const where = source.commentId ? 'a comment' : 'the description';
    const summary = source.commentId ? 'comment' : 'description';

    if (change.remove.length > 0) {
        await MentionRepository.remove(db, ctx, ref, change.remove);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_MENTIONS_REMOVED',
            entityType: 'WorkItem',
            entityId: source.workItemId,
            details: `Removed the mention of ${people(change.remove.length)} from ${where} on ${source.key}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Mention', operation: 'deleted', summary },
            metadata: { commentId: source.commentId, mentionedUserIds: change.remove },
        });
    }
    const gone = new Set(change.remove);
    const after = [...[...recorded].filter((id) => !gone.has(id)), ...change.add];
    if (change.add.length === 0) return { recorded: after, mentioned: [] };

    await MentionRepository.add(db, ctx, ref, change.add);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_MENTIONED',
        entityType: 'WorkItem',
        entityId: source.workItemId,
        details: `Mentioned ${people(change.add.length)} in ${where} on ${source.key}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Mention', operation: 'created', summary },
        metadata: { commentId: source.commentId, mentionedUserIds: change.add },
    });

    const mentioned = change.add.filter((id) => id !== ctx.userId);
    for (const userId of await WorkItemWatcherRepository.addMany(db, ctx, source.workItemId, mentioned)) {
        // guardrail-allow: n+1 — one audit entry per new watcher (at most MAX_MENTIONS_PER_TEXT, 20), as a watch writes.
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_WATCHER_ADDED',
            entityType: 'WorkItem',
            entityId: source.workItemId,
            details: `Watching ${source.key} (mentioned)`,
            detailsJson: {
                category: 'relationship',
                operation: 'linked',
                sourceEntity: 'WorkItem',
                sourceId: source.workItemId,
                targetEntity: 'TenantMembership',
                targetId: userId,
                relation: 'watcher',
            },
            metadata: { watcherUserId: userId, self: false, reason: 'mentioned' },
        });
    }
    ringMentioned(db, ctx, source.workItemId, source.commentId, mentioned);
    return { recorded: after, mentioned };
}
