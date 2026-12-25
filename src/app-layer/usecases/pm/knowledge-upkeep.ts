/**
 * Keeping the knowledge index whole (Islestone module 6.5b2): the nightly
 * `pm-knowledge-upkeep` job of one workspace. While the deployment's index is
 * closed it reads nothing.
 *
 *   1. Every live text without a row gets one: what was written before the
 *      index was open, or while it was closed (`knowledge-marks.ts`). This is
 *      also the first fill. Ids and times only; nothing is decrypted, and the
 *      index run embeds what it finds due, the newest first. What an older
 *      revision of the text or of the chunker built is due again.
 *   2. A passage whose source has no row goes. None should be there: the purges
 *      remove them in their own transactions (`knowledge-records.ts`). One is
 *      left by a record that was purged by a build before this one.
 *
 * Each step works in bounded pieces of a transaction each, and holds no record
 * somebody is changing.
 */
import { KNOWLEDGE_KINDS, KnowledgeSourceRepository, type KnowledgeKind } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import type { RequestContext } from '@/app-layer/types';
import { deleteModuleSources, listStoredModuleSources } from '@/app-layer/usecases/module-knowledge';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { isPmKnowledgeOpen } from '@/lib/pm/search/knowledge-config';

import { SOURCE_OF_KIND } from './knowledge-records';

/** Texts one page of the walk looks at, and the most rows one transaction writes: some 50 ms, for which a change to one of these texts waits. */
const WALK_PAGE = 1_000;
const STORED_READ = 1_000;

export interface KnowledgeUpkeepResult {
    /** Texts that had no row and are due now. */
    readonly added: number;
    /** Texts an older revision built, due again. */
    readonly outdated: number;
    /** Passages of no record, removed. */
    readonly orphans: number;
}

/** `null` while the deployment's index is closed. */
export async function keepKnowledgeIndex(ctx: RequestContext): Promise<KnowledgeUpkeepResult | null> {
    if (!isPmKnowledgeOpen()) return null;
    let added = 0;
    let outdated = 0;
    let orphans = 0;
    for (const kind of KNOWLEDGE_KINDS) {
        // guardrail-allow: n+1 — four kinds of text, each walked in bounded pages.
        const walked = await walk(ctx, kind);
        added += walked.added;
        outdated += walked.outdated;
        // guardrail-allow: n+1 — as above, over what is stored of the kind.
        orphans += await removeOrphans(ctx, kind);
    }
    return { added, outdated, orphans };
}

/** The live texts of one kind, by id: rows for those that have none, and the ones an older revision built due again. */
async function walk(ctx: RequestContext, kind: KnowledgeKind): Promise<Pick<KnowledgeUpkeepResult, 'added' | 'outdated'>> {
    let added = 0;
    let outdated = 0;
    let after: string | null = '';
    while (after !== null) {
        const from: string = after;
        // guardrail-allow: n+1 — one page of a thousand texts, and one transaction for what it found.
        const page = await runInPmReadContext(ctx, (db) => KnowledgeSourceRepository.behind(db, ctx, kind, from, WALK_PAGE));
        if (page.missing.length + page.outdated.length > 0) {
            await runInPmContext(ctx, async (db) => {
                added += await KnowledgeSourceRepository.add(db, ctx, kind, page.missing);
                outdated += await KnowledgeSourceRepository.markOutdated(db, ctx, page.outdated);
            });
        }
        after = page.next;
    }
    return { added, outdated };
}

async function removeOrphans(ctx: RequestContext, kind: KnowledgeKind): Promise<number> {
    const source = SOURCE_OF_KIND[kind];
    let removed = 0;
    let after = '';
    for (;;) {
        // guardrail-allow: n+1 — one bounded page of the stored sources per pass, compared and cleaned in one transaction.
        const page = await runInPmContext(ctx, async (db) => {
            const stored = await listStoredModuleSources(db, ctx, { module: 'PM', source, after, take: STORED_READ });
            // Read after the passages: a row is written before its first passage and goes with its record.
            const known = await KnowledgeSourceRepository.known(db, ctx, kind, stored);
            const orphans = stored.filter((id) => !known.has(id));
            const gone = orphans.length === 0 ? 0 : await deleteModuleSources(db, ctx, { module: 'PM', source, ids: orphans });
            return { read: stored.length, last: stored.at(-1), gone };
        });
        removed += page.gone;
        if (page.read < STORED_READ || page.last === undefined) return removed;
        after = page.last;
    }
}
