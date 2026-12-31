/**
 * Person mentions in a PM page's body (Islestone module A26a; Islestone's
 * `usecases/page-mention.ts`, sub-phase 4.1c, same licensor; its owner
 * decisions 129, 130, 354 and 364).
 *
 * `recordPageMentionsInTx` runs inside the collaboration server's store
 * (`storePageContent`), in its transaction. The server says whom the page's
 * mention nodes name now and, for each node new since the last store, the
 * person whose Yjs client inserted it (`src/lib/pm/collab/attribution.ts`).
 *
 *   - A node is recorded as THAT person's write (decision 129): they resolve
 *     as an ACTIVE member who edits pages and reads this one, in a project that
 *     takes writes; otherwise their new nodes record nothing.
 *   - The people they name are recorded only when each is an ACTIVE member with
 *     `pm_pages.view` who may read the page; the rest stay unrecorded, and read
 *     as text.
 *   - The rows of people the page no longer names go. A removal has no author
 *     the server can prove, so it is audited as the workspace's system user.
 *   - Whoever is newly mentioned, but the author, watches the page, and hears
 *     of it after the commit (`ringPageMentioned`), never with the text.
 */
import { logEvent } from '@/app-layer/events/audit';
import { mayEditPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { MentionRepository } from '@/app-layer/repositories/pm/MentionRepository';
import { PageWatcherRepository } from '@/app-layer/repositories/pm/PageWatcherRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { NotFoundError } from '@/lib/errors/types';

import { auditWords } from './audit-words';
import { ringPageMentioned } from './bells';
import { writesAsPerson } from './mention';
import { loadReadablePage, logPageWatch } from './page';

/** What the collaboration server says about a store's person mentions. */
export interface PageMentionInput {
    /** Everybody the page's mention nodes name now. */
    named: readonly string[];
    /** Each node new since the last store: whom it names and whose client inserted it. */
    added: ReadonlyArray<{ userId: string; authorUserId: string }>;
}

/** The page a mention is on, as its audit entries name it. */
export interface PageRef {
    id: string;
    projectId: string | null;
    title: string;
}

const people = (n: number): string => (n === 1 ? 'a person' : `${n} people`);

/** May this author's write record mentions on the page: a person who edits pages and reads this one, in a tree that takes writes? */
async function authorMayRecord(db: PrismaTx, author: RequestContext, pageId: string): Promise<boolean> {
    if (!writesAsPerson(author) || !mayEditPages(author)) return false;
    try {
        const { scope } = await loadReadablePage(db, author, await visibleProjects(author, db), pageId);
        return !(scope.kind === 'project' && scope.archived);
    } catch (err) {
        if (err instanceof NotFoundError) return false;
        throw err;
    }
}

/**
 * Bring the page's `Mention` rows to what its body names, the new ones as
 * their authors' writes. `authors` maps each author's id to their resolved
 * context (`null`: no longer a member, and records nothing). `sys` is the
 * store's system context.
 */
export async function recordPageMentionsInTx(
    db: PrismaTx,
    sys: RequestContext,
    page: PageRef,
    input: PageMentionInput,
    authors: ReadonlyMap<string, RequestContext | null>,
): Promise<void> {
    const named = new Set(input.named);
    const recorded = await MentionRepository.listForPage(db, sys, page.id);
    const remove = [...recorded].filter((id) => !named.has(id));
    if (remove.length > 0) {
        await MentionRepository.removeForPage(db, sys, page.id, remove);
        const say = await auditWords(db, sys, page.projectId);
        await logEvent(db, sys, {
            action: 'PAGE_MENTIONS_REMOVED',
            entityType: 'Page',
            entityId: page.id,
            details: `Removed the mention of ${people(remove.length)} from the page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Mention', operation: 'deleted', summary: 'page' },
            metadata: { mentionedUserIds: remove },
        });
    }

    const byAuthor = new Map<string, Set<string>>();
    for (const { userId, authorUserId } of input.added) {
        if (!named.has(userId) || recorded.has(userId)) continue;
        byAuthor.set(authorUserId, (byAuthor.get(authorUserId) ?? new Set()).add(userId));
    }
    const taken = new Set<string>();
    for (const [authorUserId, candidates] of [...byAuthor].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const author = authors.get(authorUserId);
        const fresh = [...candidates].filter((id) => !taken.has(id));
        // guardrail-allow: n+1 — one check per author of this store (the people who typed since the last one).
        if (!author || fresh.length === 0 || !(await authorMayRecord(db, author, page.id))) continue;
        // Each membership is read FOR KEY SHARE before the rows that name it.
        // guardrail-allow: n+1 — per author, as above.
        const allowed = [...(await PmMemberRepository.pageReadersAmong(db, author, page.projectId, fresh, true))].sort();
        if (allowed.length === 0) continue;
        for (const id of allowed) taken.add(id);
        // guardrail-allow: n+1 — per author, as above.
        await MentionRepository.addForPage(db, author, page.id, allowed);
        // guardrail-allow: n+1 — per author, as above.
        const say = await auditWords(db, author, page.projectId);
        // guardrail-allow: n+1 — per author, as above.
        await logEvent(db, author, {
            action: 'PAGE_MENTIONED',
            entityType: 'Page',
            entityId: page.id,
            details: `Mentioned ${people(allowed.length)} on the page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Mention', operation: 'created', summary: 'page' },
            metadata: { mentionedUserIds: allowed },
        });
        const mentioned = allowed.filter((id) => id !== author.userId);
        // guardrail-allow: n+1 — per author, as above.
        for (const userId of await PageWatcherRepository.addMany(db, author, page.id, mentioned)) {
            // guardrail-allow: n+1 — one audit entry per new watcher, as a watch writes.
            await logPageWatch(db, author, page, userId, { watching: true, reason: 'mentioned' });
        }
        ringPageMentioned(db, author, page.id, mentioned);
    }
}
