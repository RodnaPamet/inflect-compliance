/**
 * Bringing the knowledge index up to date with one workspace's texts (Islestone
 * module 6.5b2): the `pm-knowledge-index` job. Queued every quarter of an hour
 * for each workspace that holds the module, while the deployment opens the index
 * (`PM_KNOWLEDGE`), and by the run before it (`../../../lib/pm/search/knowledge-turn.ts`).
 *
 * A run takes what is due, newest change first, a few sources at a time, has the
 * Platform index them, and settles those the index now has. One that could not
 * be indexed is put off (`KnowledgeSourceRepository.putOff`), so every pass
 * moves on to others. It ends when nothing is due, when it embedded its
 * budget or used its time, or when the embedding service or the store failed
 * three times in a row. By day it does one budget a quarter of an hour; by
 * night a workspace with more to do goes to the end of the line and on until
 * nothing is due.
 *
 * What it did is kept source by source, so a run that dies resumes where it was.
 */
import { env } from '@/env';
import { KnowledgeSourceRepository } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import type { RequestContext } from '@/app-layer/types';
import { indexModuleSources, type KnowledgeIndexDeps, type ModuleKnowledgeRefusal } from '@/app-layer/usecases/module-knowledge';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { isIndexingNight } from '@/lib/pm/search/knowledge';
import { isPmKnowledgeOpen } from '@/lib/pm/search/knowledge-config';
import { callNextInLine, takeKnowledgeTurn, type WakeRun } from '@/lib/pm/search/knowledge-turn';

import { moduleSourceOf } from './knowledge-records';

/** Passages one run embeds: 16 to 140 seconds of the embedding service. The last source may go past it. */
export const PASSAGES_PER_RUN = 200;
/** Sources read, indexed and settled at a time. */
export const SOURCES_PER_PASS = 50;
/** A run stops taking more after this long, whatever is left: most sources of a first fill are read and embed little. */
export const RUN_MS = 4 * 60_000;

export type KnowledgeRunOutcome =
    /** Nothing of the workspace is due. */
    | 'COVERED'
    /** The budget or the time is used and more is due: the next quarter hour's, or by night the line's. */
    | 'MORE_DUE'
    /** Another run has the turn; this workspace stands in line. */
    | 'IN_LINE'
    /** The embedding service or the store failed three times in a row. */
    | 'FAILING'
    | ModuleKnowledgeRefusal;

export interface KnowledgeRunResult {
    readonly outcome: KnowledgeRunOutcome;
    /** Sources the index has now as they are. */
    readonly indexed: number;
    /** Sources to try again later. */
    readonly putOff: number;
    readonly embedded: number;
}

export interface KnowledgeRunOptions {
    readonly deps?: KnowledgeIndexDeps;
    readonly wake?: WakeRun;
    readonly passages?: number;
    readonly clock?: () => Date;
}

/** Queue one workspace's run now. No id of its own: whoever calls it took the workspace out of the line, or never put it there. */
const wakeRun: WakeRun = async (tenantId) => {
    const { enqueue } = await import('@/app-layer/jobs/queue');
    await enqueue('pm-knowledge-index', { tenantId });
};

const idle = (outcome: KnowledgeRunOutcome): KnowledgeRunResult => ({ outcome, indexed: 0, putOff: 0, embedded: 0 });

export async function runKnowledgeIndex(ctx: RequestContext, { deps = {}, wake = wakeRun, passages = PASSAGES_PER_RUN, clock = () => new Date() }: KnowledgeRunOptions = {}): Promise<KnowledgeRunResult> {
    // The quarter hour asked already; a run the line queued before the switch was closed has not.
    if (!isPmKnowledgeOpen()) return idle('MODULE_KNOWLEDGE_OFF');
    if ((await due(ctx, 1, clock())).length === 0) {
        await callNextInLine(wake);
        return idle('COVERED');
    }
    const turn = await takeKnowledgeTurn(ctx.tenantId, wake);
    if (!turn) return idle('IN_LINE');
    let again = false;
    try {
        const result = await drain(ctx, deps, passages, clock);
        // Something was done, or by night a workspace that cannot go on would call itself for ever.
        again = result.outcome === 'MORE_DUE' && result.indexed > 0 && isIndexingNight(clock(), env.NOTIFICATIONS_TZ);
        return result;
    } finally {
        await turn.end(again);
    }
}

const due = (ctx: RequestContext, take: number, now: Date) => runInPmReadContext(ctx, (db) => KnowledgeSourceRepository.listDue(db, ctx, { take, now }));

async function drain(ctx: RequestContext, deps: KnowledgeIndexDeps, passages: number, clock: () => Date): Promise<KnowledgeRunResult> {
    const { tenantId } = ctx;
    const until = clock().getTime() + RUN_MS;
    let indexed = 0;
    let putOff = 0;
    let embedded = 0;
    const done = (outcome: KnowledgeRunOutcome): KnowledgeRunResult => ({ outcome, indexed, putOff, embedded });
    for (;;) {
        // guardrail-allow: n+1 — one bounded read, one pass of the index and one write per pass of the drain.
        const read = await due(ctx, SOURCES_PER_PASS, clock());
        if (read.length === 0) return done('COVERED');
        if (embedded >= passages || clock().getTime() >= until) return done('MORE_DUE');
        const run = await indexModuleSources({ tenantId, module: 'PM', sources: read.map(moduleSourceOf), passages: passages - embedded }, deps);
        if (run.refused) return done(run.refused);
        // In the order given; what a stopped run did not try has no entry and stays due.
        const settled = read.filter((_, i) => run.sources[i]?.covered === true);
        const failed = read.filter((_, i) => run.sources[i]?.covered === false);
        const kept = await runInPmContext(ctx, async (db) => ({
            settled: await KnowledgeSourceRepository.settle(db, ctx, settled, clock()),
            putOff: await KnowledgeSourceRepository.putOff(db, ctx, failed, clock()),
        }));
        indexed += kept.settled;
        putOff += kept.putOff;
        embedded += run.embedded;
        if (run.stopped === 'FAILING') return done('FAILING');
    }
}
