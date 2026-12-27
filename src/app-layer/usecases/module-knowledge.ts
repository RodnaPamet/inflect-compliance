/**
 * A module's texts in the Platform's knowledge store (Islestone module 6.5b1):
 * index them, move them to another of the module's scopes, delete them, and
 * name those that are stored. What a module's texts are, and who may see them,
 * is its declaration (`src/lib/modules/knowledge-sources.ts`); how a text is
 * cut, embedded and kept is the index's own (`../services/knowledge-index.ts`).
 * A module calls these and touches no table of the store.
 *
 * ── Which switch each obeys ─────────────────────────────────────────────
 *
 * INDEXING needs all four: the deployment opened the module's sources
 * (`openWith`), the workspace holds the module now, and the store and an
 * embedding service are on. Each missing one is a named refusal, before
 * anything of the module's is read.
 *
 * MOVING and DELETING ask no switch. They keep what is already stored true: a
 * deployment that closes the index keeps its passages, and a record moved or
 * purged while it is closed must not leave one behind.
 *
 * ── What a caller has to hold ───────────────────────────────────────────
 *
 * `moveModuleSources` and `deleteModuleSources` run in the caller's transaction,
 * with the act that moves or removes the records, and AFTER it locked those
 * records `FOR UPDATE` or deleted them. A run that is indexing one of them holds
 * it (`read` with `hold`), so it has either committed its passages, and they are
 * moved or deleted here, or it waits and reads the record as this transaction
 * leaves it.
 */
import { env } from '@/env';
import { KnowledgeChunkRepository } from '@/app-layer/repositories/KnowledgeChunkRepository';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import type { KnowledgeIndexOutcome } from '@/lib/knowledge/index-outcome';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_KNOWLEDGE, moduleKnowledgeSource } from '@/lib/modules/knowledge-sources';
import { logger } from '@/lib/observability/logger';
import { readHeldModulesById } from '@/lib/server/module-grants.server';

import { indexModuleSourceObserved, moveStoredSources, openIndex, type KnowledgeIndexDeps } from '../services/knowledge-index';
import type { RequestContext } from '../types';

/** What a run may be given in place of the deployment's store and service: a module's own tests. */
export type { KnowledgeIndexDeps };

/** Why a run indexed nothing. Each is a state of the deployment or of the workspace, not a fault. */
export type ModuleKnowledgeRefusal = 'MODULE_KNOWLEDGE_OFF' | 'MODULE_NOT_HELD' | 'VECTOR_STORE_DISABLED' | 'EMBEDDING_NOT_CONFIGURED';

/** One record of the module, by the name its source is declared under. */
export interface ModuleSourceRef {
    readonly source: string;
    readonly id: string;
}

export interface ModuleSourceRun extends ModuleSourceRef {
    /** `ERROR`: this source threw; the others were still tried. */
    readonly outcome: KnowledgeIndexOutcome | 'ERROR';
    /**
     * The index has the record as it was when this run read it, and asking
     * again would change nothing. False: it is still to be done.
     */
    readonly covered: boolean;
}

export interface ModuleIndexRun {
    readonly refused: ModuleKnowledgeRefusal | null;
    /** What became of each source that was tried, in the order given. One that is absent was not. */
    readonly sources: readonly ModuleSourceRun[];
    /** Passages embedded, over all of them. */
    readonly embedded: number;
    /** Why sources were left: the budget was spent, or the embedder or the store kept failing. */
    readonly stopped: 'BUDGET' | 'FAILING' | null;
}

/** Outcomes after which the index is right until the record changes again. */
const COVERED: ReadonlySet<string> = new Set<KnowledgeIndexOutcome>(['INDEXED', 'UNCHANGED', 'SOURCE_NOT_INDEXABLE', 'SOURCE_TOO_LARGE']);

/** Outcomes that say something of the services, not of the record. */
const SERVICE_FAILED: ReadonlySet<string> = new Set<KnowledgeIndexOutcome | 'ERROR'>(['EMBED_FAILED', 'STORE_REFUSED', 'ERROR']);

/** This many such outcomes in a row and a run stops: the next record would wait out the same dead service. */
export const FAILURES_BEFORE_STOP = 3;

/**
 * The most passages a move takes with it. Changing the scope of one vector
 * writes every index of the table again, the HNSW graph included: about 4 ms
 * where it was measured (500 vectors, 2.1 s), in a transaction that may take
 * five seconds and holds the moved records' locks meanwhile.
 */
export const MOVE_NOW_MAX_PASSAGES = 50;

/** Whether the deployment opened this module's sources to the index. Closed: nothing of them is read or embedded. */
export function moduleKnowledgeOpen(module: GrantedModuleId): boolean {
    const declared = MODULE_KNOWLEDGE[module];
    return declared !== null && env[declared.openWith] === '1';
}

/**
 * Index these records of the module, one after the other: each is read as it is
 * now, only the passages whose text changed are embedded, and one that is gone
 * or offers no text loses its passages. For the module's own job, which decides
 * what is due and what to do about a record that is not `covered`.
 *
 * `passages`: stop before the next record once this many were embedded. A
 * record is never indexed in part, so the last one may go past it. An unknown
 * source name throws, before anything is done.
 */
export async function indexModuleSources(
    input: { readonly tenantId: string; readonly module: GrantedModuleId; readonly sources: readonly ModuleSourceRef[]; readonly passages?: number },
    deps: KnowledgeIndexDeps = {},
): Promise<ModuleIndexRun> {
    const { tenantId, module, passages = Infinity } = input;
    const refuse = (refused: ModuleKnowledgeRefusal): ModuleIndexRun => ({ refused, sources: [], embedded: 0, stopped: null });
    const wanted = input.sources.map(({ source, id }) => ({ declared: moduleKnowledgeSource(module, source), id }));

    if (!moduleKnowledgeOpen(module)) return refuse('MODULE_KNOWLEDGE_OFF');
    if (!(await readHeldModulesById(tenantId)).includes(module)) return refuse('MODULE_NOT_HELD');
    const opened = await openIndex(tenantId, module, deps);
    if (!opened.open) return refuse(opened.outcome);

    const sources: ModuleSourceRun[] = [];
    let embedded = 0;
    let failures = 0;
    let stopped: ModuleIndexRun['stopped'] = null;
    for (const { declared, id } of wanted) {
        if (embedded >= passages) stopped = 'BUDGET';
        else if (failures >= FAILURES_BEFORE_STOP) stopped = 'FAILING';
        if (stopped) break;
        let outcome: ModuleSourceRun['outcome'];
        try {
            // guardrail-allow: n+1 — one record a pass, each its own transactions and embedding calls, bounded by the caller's list and `passages`.
            const run = await indexModuleSourceObserved(opened.index, module, declared, id);
            outcome = run.outcome;
            embedded += run.embedded;
        } catch (err) {
            // The one record's fault must not hold back the rest; ids and the error's name only.
            outcome = 'ERROR';
            logger.warn('module_knowledge.source_failed', {
                component: 'module-knowledge', tenantId, module, source: declared.name, sourceId: id, error: err instanceof Error ? err.name : 'unknown',
            });
        }
        failures = SERVICE_FAILED.has(outcome) ? failures + 1 : 0;
        sources.push({ source: declared.name, id, outcome, covered: COVERED.has(outcome) });
    }
    return { refused: null, sources, embedded, stopped };
}

/**
 * These records of one source moved to `moduleScopeId` (null: to none): take their
 * passages after them, in the transaction that moves the records, so a search
 * narrowed to the new scope finds them at once. Nothing is embedded.
 *
 * More than `MOVE_NOW_MAX_PASSAGES` are left where they are (`left`), and the
 * next index run of each record brings its own. Until then a search narrowed to
 * either scope misses them; none shows a passage to somebody who may not see
 * its record, which the module's `cite` decides from the live row. So the
 * caller marks the records due whatever this answers.
 */
export async function moveModuleSources(
    db: PrismaTx,
    ctx: RequestContext,
    input: { readonly module: GrantedModuleId; readonly source: string; readonly ids: readonly string[]; readonly moduleScopeId: string | null },
): Promise<{ readonly moved: number; readonly left: boolean }> {
    const { module, source, ids, moduleScopeId } = input;
    const of = { module, sourceModel: moduleKnowledgeSource(module, source).name, sourceIds: ids };
    assertHolds(ctx, module);
    const away = await KnowledgeChunkRepository.countOutOfScope(db, ctx, of, moduleScopeId, MOVE_NOW_MAX_PASSAGES + 1);
    if (away === 0) return { moved: 0, left: false };
    if (away > MOVE_NOW_MAX_PASSAGES) return { moved: 0, left: true };
    return { moved: await moveStoredSources(db, ctx, of, moduleScopeId), left: false };
}

/**
 * Delete the passages of records that are being purged, and their vectors, in
 * the purge's own transaction: these records of one source, or everything the
 * module has in one scope, for the purge of what the scope stands for. The
 * store has no key to a module's rows, so nothing goes by itself. Answers how
 * many passages went.
 */
export async function deleteModuleSources(
    db: PrismaTx,
    ctx: RequestContext,
    input: { readonly module: GrantedModuleId; readonly source: string; readonly ids: readonly string[] } | { readonly module: GrantedModuleId; readonly moduleScopeId: string },
): Promise<number> {
    assertHolds(ctx, input.module);
    if ('moduleScopeId' in input) return KnowledgeChunkRepository.deleteForScope(db, ctx, input.module, input.moduleScopeId);
    const sourceModel = moduleKnowledgeSource(input.module, input.source).name;
    return KnowledgeChunkRepository.deleteForSources(db, ctx, { module: input.module, sourceModel, sourceIds: input.ids });
}

/**
 * The records of one source that have a passage now, by id, each once, in id
 * order after `after` ('' = from the first), at most `take`. For the module's own
 * upkeep, which knows which of them it still has: the store has no key to a
 * module's rows and cannot tell.
 */
export async function listStoredModuleSources(
    db: PrismaTx,
    ctx: RequestContext,
    input: { readonly module: GrantedModuleId; readonly source: string; readonly after: string; readonly take: number },
): Promise<string[]> {
    assertHolds(ctx, input.module);
    const sourceModel = moduleKnowledgeSource(input.module, input.source).name;
    return KnowledgeChunkRepository.listSourceIds(db, ctx, { module: input.module, sourceModel }, { after: input.after, take: input.take });
}

/**
 * The transaction must hold the module: without it the row policy hides the
 * module's passages, and a move or a delete that finds none would read as done.
 */
function assertHolds(ctx: RequestContext, module: GrantedModuleId): void {
    if (!ctx.heldModules?.includes(module)) throw internal(`the context does not hold the ${module} module: its passages would not be seen`);
}
