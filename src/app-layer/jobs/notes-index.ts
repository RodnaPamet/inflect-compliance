/**
 * `notes-index`: keep the search index up to date with one workspace's notes
 * vault (`docs/knowledge-store.md`). Worker only, on demand: queued by
 * `enqueueNotesIndex` (`./knowledge-index-enqueue.ts`) after an import
 * finishes or the vault is deleted, and by itself while notes remain.
 *
 * One job for a workspace rather than one per note: a full vault would
 * otherwise fill the worker's shared rate for twenty minutes.
 *
 * A run takes the next `NOTES_PER_RUN` notes the index does not cover, in id
 * order, and indexes them one after another through the function every other
 * source uses. A note is marked as covered only while its text is still the
 * text the run read. Then:
 *
 *   more notes after these  → the next run goes on from the last one, so notes
 *                             that keep failing never hide the ones after them
 *   the end of the vault    → a new walk from the start, but only when this
 *                             walk indexed something or a note is left that it
 *                             did not try. Otherwise the walk ends here, as a
 *                             failure that says how many notes are not covered
 *   nothing indexed, and    → the run stops as a failure the queue retries a
 *   a service was down        few times: every other note would likely fail too
 *
 * Every run first clears the chunks of notes that are gone, and again at its
 * end: a note deleted while a run was cutting it can leave chunks behind.
 *
 * @module app-layer/jobs/notes-index
 */
import { NotesVaultRepository } from '@/app-layer/repositories/NotesVaultRepository';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { isKnowledgeIndexSuccess, type KnowledgeIndexOutcome } from '@/lib/knowledge/index-outcome';
import { runJob } from '@/lib/observability/job-runner';
import { logger } from '@/lib/observability/logger';
import { indexContext, indexKnowledgeSourceObserved, type KnowledgeIndexDeps } from '../services/knowledge-index';
import { enqueueNotesIndex } from './knowledge-index-enqueue';
import type { NotesIndexPayload } from './types';

/** The most notes one run indexes. */
export const NOTES_PER_RUN = 25;

/** Refusals about the deployment, not the note: every other note would get the same. */
const DEPLOYMENT_REFUSALS = ['VECTOR_STORE_DISABLED', 'EMBEDDING_NOT_CONFIGURED'] as const satisfies readonly KnowledgeIndexOutcome[];
type DeploymentRefusal = (typeof DEPLOYMENT_REFUSALS)[number];

export type NotesIndexOutcome =
    /** The index covers every note of the workspace. */
    | 'COVERED'
    /** Notes remain, and the next run is queued. */
    | 'CONTINUES'
    /** The walk is over and some notes could not be indexed. */
    | 'NOTES_NOT_INDEXED'
    /** Not one note was indexed, and the embedding service or the store did not do its part. */
    | 'NO_PROGRESS'
    /** Notes remain and the next run could not be queued. */
    | 'QUEUE_ERROR'
    | DeploymentRefusal;

export interface NotesIndexResult {
    readonly outcome: NotesIndexOutcome;
    /** Notes this run read. */
    readonly read: number;
    /** Notes this run marked as covered. */
    readonly indexed: number;
    /** Notes this run could not index. */
    readonly failed: number;
    /** Notes the index does not cover after this run. */
    readonly remaining: number;
}

/** Worth the queue's retry: the same run may succeed in a few minutes. */
export function isNotesIndexRetryable(outcome: NotesIndexOutcome): boolean {
    return outcome === 'NO_PROGRESS' || outcome === 'QUEUE_ERROR';
}

export function isNotesIndexSuccess(outcome: NotesIndexOutcome): boolean {
    return outcome === 'COVERED' || outcome === 'CONTINUES';
}

async function indexNotes(payload: NotesIndexPayload, deps: KnowledgeIndexDeps): Promise<NotesIndexResult> {
    const { tenantId } = payload;
    const ctx = indexContext(tenantId);
    const page = await runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.deleteOrphanChunks(db, ctx);
        return NotesVaultRepository.pageUnindexed(db, ctx, { afterId: payload.walk?.afterId, take: NOTES_PER_RUN });
    });

    let indexed = 0;
    let failed = 0;
    let unanswered = false;
    let refusal: DeploymentRefusal | undefined;
    for (const note of page) {
        let covered: boolean;
        try {
            const r = await indexKnowledgeSourceObserved({ tenantId, sourceModel: 'KnowledgeNote', sourceId: note.id }, deps);
            refusal = DEPLOYMENT_REFUSALS.find((o) => o === r.outcome);
            if (refusal) break;
            // SUPERSEDED stored no vector for the text as it is now.
            covered = isKnowledgeIndexSuccess(r.outcome) && r.outcome !== 'SUPERSEDED';
            unanswered ||= r.transient === true || r.outcome === 'STORE_REFUSED';
        } catch (err) {
            // One unreadable note must not hide the others.
            covered = false;
            unanswered = true;
            logger.warn('notes_index.note_failed', {
                component: 'knowledge-index',
                tenantId,
                sourceId: note.id,
                error: err instanceof Error ? err.name : typeof err,
            });
        }
        if (!covered) failed += 1;
        // Not marked: the note changed or went meanwhile. It is counted as
        // left, not as failed, so a later walk reads it again.
        else if (await runInTenantContext(ctx, (db) => NotesVaultRepository.stampIndexed(db, ctx, note.id, note.contentDigest))) indexed += 1;
    }

    const remaining = await runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.deleteOrphanChunks(db, ctx);
        return NotesVaultRepository.countUnindexed(db, ctx);
    });
    const done = (outcome: NotesIndexOutcome): NotesIndexResult => ({ outcome, read: page.length, indexed, failed, remaining });

    if (refusal) return done(refusal);
    if (remaining === 0) return done('COVERED');
    if (indexed === 0 && unanswered) return done('NO_PROGRESS');

    const walk = { indexed: (payload.walk?.indexed ?? 0) + indexed, failed: (payload.walk?.failed ?? 0) + failed };
    const atEnd = page.length < NOTES_PER_RUN;
    if (atEnd && walk.indexed === 0 && remaining <= walk.failed) return done('NOTES_NOT_INDEXED');
    const next = await enqueueNotesIndex(payload, atEnd ? undefined : { afterId: page[page.length - 1]!.id, ...walk });
    if (next.enqueued) return done('CONTINUES');
    return done(next.reason);
}

export async function runNotesIndexJob(payload: NotesIndexPayload, deps: KnowledgeIndexDeps = {}): Promise<NotesIndexResult> {
    return runJob(
        'notes-index',
        async () => {
            const result = await indexNotes(payload, deps);
            logger.info('notes_index.run', { component: 'knowledge-index', tenantId: payload.tenantId, ...result });
            return result;
        },
        { tenantId: payload.tenantId },
    );
}
