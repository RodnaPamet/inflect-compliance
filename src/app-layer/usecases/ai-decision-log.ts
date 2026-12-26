import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { notFound } from '@/lib/errors/types';

import { assertCanRead } from '../policies/common';
import { assistantTurnWithheldFrom, runsWithheldFrom } from '../services/personal-run-text';
import { hiddenRunsAmong, isRunHidden, RUN_ABOUT } from './module-record-visibility';
import { assertMayReadOversightSurface } from './agent-oversight-settings';

/**
 * THE EU AI ACT RECORD, READ BACK.
 *
 * ── WHY THIS READ EXISTS ────────────────────────────────────────────────────
 *
 * `AiDecisionLog` has been written since the risk assessor shipped — one row
 * per model call (Art 12) with `humanOutcome` stamped when a person decides
 * (Art 14). Nothing has ever read it back except the evidence emitter, which
 * aggregates. So the rows an assessor would ask for existed and could not be
 * shown, which is the gap this closes.
 *
 * ── LIVE, BOUNDED, NO SNAPSHOT ──────────────────────────────────────────────
 *
 * Read per visit, exactly as `/agents/reports` does and for the same stated
 * reason: a governance surface that needed its own table would be a second
 * copy of the record, and two copies can disagree about what a tenant ran.
 *
 * The bound is a `take`, not a page cursor. This is a review surface, not an
 * export — the export path is the governance pack — and the newest window is
 * what a reviewer opens it for. `[tenantId, createdAt]` already indexes it.
 * The page reads ONE PAST the bound (#4896), so it can say when older rows
 * exist rather than show a window as if it were the whole log.
 */

/** How many rows the surface shows. The index makes this the cheap direction. */
export const AI_DECISION_PAGE_SIZE = 100;

export interface AiDecisionRow {
    id: string;
    feature: string;
    provider: string;
    model: string | null;
    /**
     * The join key to everything else that was guarded from the same content.
     * `AgentProposal.guardInputDigest` carries the same value, which is how a
     * proposal and its decision row find each other without either storing the
     * content that produced them.
     */
    inputDigest: string;
    outputSummary: string | null;
    /**
     * The summary was written after reading a person's own data, and the reader
     * is not the person the run or turn acted for. `outputSummary` is then null
     * and this says why, so a withheld summary never reads as an empty one.
     */
    outputWithheld: boolean;
    guardVerdict: string | null;
    humanOutcome: string;
    tokensIn: number | null;
    tokensOut: number | null;
    latencyMs: number | null;
    createdAt: string;
    /**
     * The run a run's row — or a run's outside tool call — came from (#4896),
     * so the page can link where it is reviewed. Derived from `sessionRef`,
     * which is NEVER surfaced itself: on other features it is a session key
     * that can carry text (a composed request's template label).
     */
    runId: string | null;
    /** The registered agent the call spoke for, or `null`. */
    agentId: string | null;
}

/**
 * What the page narrows by (#4896). `REVIEWED` is any human verdict; the
 * other two are the stored values.
 */
export type AiDecisionOutcomeFilter = 'PENDING' | 'REVIEWED' | 'AUTONOMOUS';

/**
 * What KIND of call a row records, as the page groups them (#4896). A run's
 * rows carry the workflow in the feature (`agentic-run:<key>`), so "every
 * agent run" is a prefix, not one value.
 */
export const AI_DECISION_KINDS = ['assistant', 'run', 'tool', 'proposal', 'automatic', 'risk', 'matching'] as const;
export type AiDecisionKind = (typeof AI_DECISION_KINDS)[number];

const KIND_WHERE: Readonly<Record<AiDecisionKind, unknown>> = {
    assistant: { feature: 'assistant' },
    run: { feature: { startsWith: 'agentic-run:' } },
    tool: { feature: 'agentic-tool:external' },
    proposal: { feature: 'agent-proposal' },
    automatic: { feature: 'external-write-automatic' },
    risk: { feature: 'risk-suggestions' },
    matching: { feature: 'legacy-identity-match' },
};

export interface AiDecisionQuery {
    digest?: string;
    outcome?: AiDecisionOutcomeFilter;
    kind?: AiDecisionKind;
    agentId?: string;
}

const OUTCOME_WHERE: Readonly<Record<AiDecisionOutcomeFilter, unknown>> = {
    PENDING: { humanOutcome: 'PENDING' },
    REVIEWED: { humanOutcome: { in: ['ACCEPTED', 'EDITED', 'REJECTED'] } },
    AUTONOMOUS: { humanOutcome: 'AUTONOMOUS' },
};

/** The narrowing, or `undefined` for none — never an always-set `where`. */
function whereFor(opts: AiDecisionQuery) {
    const where = {
        ...(opts.digest ? { inputDigest: opts.digest } : {}),
        ...(opts.outcome ? (OUTCOME_WHERE[opts.outcome] as object) : {}),
        ...(opts.kind ? (KIND_WHERE[opts.kind] as object) : {}),
        ...(opts.agentId ? { agentId: opts.agentId } : {}),
    };
    return Object.keys(where).length > 0 ? where : undefined;
}

/** A run's own model calls: `agentic-run:<workflow key>`. */
const RUN_FEATURE = 'agentic-run:';

/** Is this row written by a run, so that its `sessionRef` is the run's id? */
function isRunRow(feature: string): boolean {
    return feature.startsWith(RUN_FEATURE) || feature === 'agentic-tool:external';
}

/** The same rows as `isRunRow`, as a `where` (D-EV-8). */
const RUN_ROW_WHERE = {
    OR: [{ feature: { startsWith: 'agentic-run:' } }, { feature: 'agentic-tool:external' }],
};

/**
 * The tenant's decision rows, newest first.
 *
 * Tenant scope comes from RLS via `runInTenantContext`, not from a `where`
 * clause this function writes — the same posture every other agentic read
 * takes, so a missing filter here cannot be the thing that leaks a row.
 */
export async function listAiDecisions(
    ctx: RequestContext,
    opts: AiDecisionQuery = {},
): Promise<AiDecisionRow[]> {
    return (await readAiDecisions(ctx, opts, AI_DECISION_PAGE_SIZE)).rows;
}

/**
 * The page's read (#4896): the newest window, whether older rows exist, and
 * the names the rows point at — the agent each spoke for, the connection an
 * external tool call went to — so the page shows names rather than ids.
 */
export interface AiDecisionPage {
    rows: AiDecisionRow[];
    /** The bound, when more rows match than are shown; else `null`. */
    capped: number | null;
    agentNames: Record<string, string>;
    connectionNames: Record<string, string>;
}

export async function readAiDecisionPage(ctx: RequestContext, opts: AiDecisionQuery = {}): Promise<AiDecisionPage> {
    const { rows, more } = await readAiDecisions(ctx, opts, AI_DECISION_PAGE_SIZE + 1);
    const agentIds = [...new Set(rows.flatMap((r) => (r.agentId ? [r.agentId] : [])))];
    const connectionIds = [
        ...new Set(
            rows.flatMap((r) => {
                if (!r.provider.startsWith('mcp:')) return [];
                const id = r.provider.slice('mcp:'.length);
                return id ? [id] : [];
            }),
        ),
    ];
    const [agents, connections] = await runInTenantContext(ctx, (db) =>
        Promise.all([
            agentIds.length
                ? db.registeredAgent.findMany({
                      where: { tenantId: ctx.tenantId, id: { in: agentIds } },
                      select: { id: true, name: true },
                      take: agentIds.length,
                  })
                : Promise.resolve([] as { id: string; name: string }[]),
            connectionIds.length
                ? db.integrationConnection.findMany({
                      where: { tenantId: ctx.tenantId, id: { in: connectionIds } },
                      select: { id: true, name: true },
                      take: connectionIds.length,
                  })
                : Promise.resolve([] as { id: string; name: string }[]),
        ]),
    );
    return {
        rows,
        capped: more ? AI_DECISION_PAGE_SIZE : null,
        agentNames: Object.fromEntries(agents.map((a) => [a.id, a.name])),
        connectionNames: Object.fromEntries(connections.map((c) => [c.id, c.name])),
    };
}

/**
 * The newest `take` rows this reader sees, a page of them at most, and whether the
 * window holds more. A row of a run they may not see (a run about records its module
 * has closed to them, `./module-record-visibility.ts`) is not among them, so a page
 * may be shorter than the window it was read from.
 */
async function readAiDecisions(ctx: RequestContext, opts: AiDecisionQuery, take: number): Promise<{ rows: AiDecisionRow[]; more: boolean }> {
    // The register key, or the inventory view key while an owner lets Auditors
    // read the log (`agent-oversight-settings.ts`, #4896).
    assertCanRead(ctx);
    await assertMayReadOversightSurface(ctx, 'decisions');
    const { rows, more, withheldRuns } = await runInTenantContext(ctx, async (db) => {
        const window = await db.aiDecisionLog.findMany({
            // A digest narrows to "every decision taken over THIS content",
            // which is what a link from a guarded step or proposal needs to
            // land on. The outcome, feature and agent narrow the same way
            // (#4896). Absent, the surface shows the newest window.
            where: whereFor(opts),
            orderBy: { createdAt: 'desc' },
            take,
            select: {
                id: true,
                feature: true,
                provider: true,
                model: true,
                inputDigest: true,
                outputSummary: true,
                guardVerdict: true,
                humanOutcome: true,
                tokensIn: true,
                tokensOut: true,
                latencyMs: true,
                createdAt: true,
                sessionRef: true,
                agentId: true,
                userId: true,
                readPersonalData: true,
            },
        });
        const page = window.slice(0, AI_DECISION_PAGE_SIZE);
        const hidden = await hiddenRunsAmong(db, ctx, page.flatMap((r) => (isRunRow(r.feature) && r.sessionRef ? [r.sessionRef] : [])));
        const rows = page.filter((r) => !(isRunRow(r.feature) && r.sessionRef && hidden.has(r.sessionRef)));
        const runIds = rows.flatMap((r) => (r.feature.startsWith(RUN_FEATURE) && r.sessionRef ? [r.sessionRef] : []));
        return { rows, more: window.length > page.length, withheldRuns: await runsWithheldFrom(db, ctx, runIds) };
    });

    /**
     * Who may read a row's summary. A run's row follows its run and an
     * assistant's follows whoever asked. Every other feature's summary is
     * composed from codes and counts, or from workspace records alone.
     */
    const withheld = (r: (typeof rows)[number]): boolean => {
        if (r.outputSummary === null) return false;
        if (r.feature === 'assistant') return assistantTurnWithheldFrom(ctx, r);
        if (!r.feature.startsWith(RUN_FEATURE)) return false;
        return r.sessionRef === null || withheldRuns.has(r.sessionRef);
    };

    const shown = rows.map((row) => {
        // `userId` and `readPersonalData` decide the line below and go no further.
        const { sessionRef, userId: _asker, readPersonalData: _read, ...r } = row;
        const outputWithheld = withheld(row);
        return {
            ...r,
            outputSummary: outputWithheld ? null : r.outputSummary,
            outputWithheld,
            runId: isRunRow(r.feature) ? sessionRef : null,
            // Serialised at the seam rather than at the component boundary: a
            // `Date` does not survive the server->client hop, and every other
            // agentic payload in this tree converts here for the same reason.
            createdAt: r.createdAt.toISOString(),
        };
    });
    return { rows: shown, more };
}


// ── ONE RUN'S ROWS, FOR A MACHINE (D-EV-8) ───────────────────────────────────
//
// The decisions page reads the tenant's newest window and narrows by digest;
// nothing answered "which rows did THIS run write", so the Inspect harness
// could not count them, and task 8 ("every model call has a decision row")
// left its row-count clause unscored. The owner decided (2026-11-15) that a
// JSON read of one run's rows closes it.
//
// TWO GATES, and the reader must hold both. The route takes the run detail
// page's gate (`admin.view` OR `admin.agent_registry_view`,
// `mayReadAgentActivity`), because the rows are addressed through a run. This
// usecase then asks the decision log's own rule (`mayReadOversightSurface`):
// the register key, or the inventory view key while the owner's switch lets
// Auditors read the log. So nobody reads a run's rows here who could not read
// the same rows on `/agents/decisions`. An ADMIN-tier custom role holding
// `admin.view` without the register key passes the route and is refused here,
// exactly as the decisions page refuses it.
//
// FEWER COLUMNS THAN THE PAGE. The page shows `outputSummary`, the model, the
// provider and the tokens; this read returns the join key and nothing a
// sentence could ride in: the row id, the input digest (a sha256, already the
// page's own `?digest=` link target), the agent, the time and the Art 14
// outcome code. No prompt text exists on the row to leak, and the output
// summary is deliberately not selected.

/**
 * How many of one run's rows the read returns. Past every run the engine caps
 * admit (a run's STEPS cap bounds its model calls); the read takes one more,
 * so a run that somehow exceeds it is reported `truncated` rather than shown
 * as if the window were the whole of it. A count drawn from a truncated read
 * is no count, and the harness treats it as unreadable.
 */
export const RUN_DECISION_ROWS_CAP = 1000;

/** One decision row of a run, as the join needs it and no more. */
export interface RunDecisionRow {
    id: string;
    /** `AiDecisionLog.inputDigest`: the key a MODEL_CALL step's `decisionDigest` names. */
    inputDigest: string;
    /** The registered agent the call spoke for, or `null`. */
    agentId: string | null;
    createdAt: string;
    /** The Art 14 outcome code: `PENDING`, `ACCEPTED`, `EDITED`, `REJECTED` or `AUTONOMOUS`. */
    humanOutcome: string;
}

export interface RunDecisionRows {
    runId: string;
    rows: RunDecisionRow[];
    /** True when the run has more rows than `RUN_DECISION_ROWS_CAP`: `rows` is then a prefix. */
    truncated: boolean;
}

/**
 * Every decision row one run wrote, oldest first, bounded.
 *
 * Rows are the run's when `sessionRef` is the run id on a run feature
 * (`agentic-run:<key>`, `agentic-tool:external`), which is how the page
 * derives `runId` too (`isRunRow`). A run in another tenant is not found:
 * the run is read under the caller's tenant context and `tenantId`, so its
 * existence is never confirmed across tenants.
 */
export async function readRunDecisionRows(ctx: RequestContext, runId: string): Promise<RunDecisionRows> {
    assertCanRead(ctx);
    await assertMayReadOversightSurface(ctx, 'decisions');
    const result = await runInTenantContext(ctx, async (db) => {
        const run = await db.workflowRun.findFirst({
            where: { id: runId, tenantId: ctx.tenantId },
            select: { id: true, ...RUN_ABOUT },
        });
        if (!run || (await isRunHidden(db, ctx, run))) return null;
        const rows = await db.aiDecisionLog.findMany({
            where: { tenantId: ctx.tenantId, sessionRef: run.id, ...RUN_ROW_WHERE },
            // Oldest first, ties by id: a stable order for a reader comparing two reads.
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: RUN_DECISION_ROWS_CAP + 1,
            select: { id: true, inputDigest: true, agentId: true, createdAt: true, humanOutcome: true },
        });
        return { runId: run.id, rows };
    });
    if (!result) throw notFound('Workflow run not found');
    return {
        runId: result.runId,
        rows: result.rows.slice(0, RUN_DECISION_ROWS_CAP).map((r) => ({
            id: r.id,
            inputDigest: r.inputDigest,
            agentId: r.agentId,
            createdAt: r.createdAt.toISOString(),
            humanOutcome: r.humanOutcome,
        })),
        truncated: result.rows.length > RUN_DECISION_ROWS_CAP,
    };
}
