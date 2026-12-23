/**
 * The step-row projection one agent run's timeline reads (#3472, plan point 08).
 *
 * ## Why this is a separate module from the usecase that queries
 *
 * Three surfaces project steps — the server-rendered run page, the bounded
 * feed route, and the SSE tail — and the projection used to live inline in the
 * page as ninety lines of reasoning about which column wins and which rung a
 * tool reached. A second copy in a route would rot against it silently, and
 * the copy nobody opened would be the one under-reporting what an agent
 * touched. So it is ONE function.
 *
 * It sits HERE rather than beside `getRunStepFeed` because that usecase
 * reaches Prisma, and Prisma pulls in `app-layer/jobs/queue` -> `bullmq` ->
 * an ESM-only `msgpackr`. A jsdom test that renders the run PAGE therefore
 * failed to load at all once the page imported the usecase — measured, not
 * predicted. The projection needs no database, so the page imports the pure
 * module and the DB-touching half stays out of the client-side graph.
 *
 * ## What it does NOT do
 *
 * It does not widen what reaches a browser. The fields are NAMED, never
 * spread, so adding a column to `WorkflowStep` cannot publish it by accident
 * — the same discipline `getWorkflowRun` applies to its `proposals` include,
 * and for the same reason: an `AgentProposal` carries `payloadJson`, the
 * column the proposals surface refuses to send.
 *
 * `inputJson`/`outputJson` ARE included, because they are what the timeline's
 * disclosure panel shows and the page has always sent them. They arrive
 * DECRYPTED through the Prisma client extension. That is a pre-existing
 * decision owned by the page, not something this module widens; it is called
 * out so a reader does not have to diff the old page to learn it.
 */
import { stepDataScope, stepDeclaration } from './run-step-view';
import type { WorkflowStepDef } from './workflow-types';

/** One step, exactly as the timeline and the canvas read it. */
export interface RunStepFeedRow {
    id: string;
    seq: number;
    kind: string;
    status: string;
    /** The tool that ran, or — on a failed step, which records none — the one the definition declared. */
    tool: string | null;
    /**
     * The data rung that tool reaches, derived on the server from the tool
     * catalogue. Null when the step names no tool: a synthesis or a checkpoint
     * reaches no tenant data by construction, and a chip there would imply a
     * rung was evaluated when none was.
     */
    scope: string | null;
    /**
     * What the guard said about this step. NULL means no guard ran, which is
     * a different fact from `CLEAN` — only tool calls are scanned.
     */
    guardVerdict: string | null;
    /** Stable rule ids that fired. Empty on a clean verdict. */
    guardRuleIds: readonly string[];
    /** Tokens THIS step spent; null on the kinds that spend none. */
    costTokens: number | null;
    /** From the definition; `WorkflowStep` has no label column. */
    label: string | null;
    at: string;
    actorUserId: string | null;
    inputJson: string | null;
    outputJson: string | null;
    /**
     * The run read a person's own data and this reader is not that person, so
     * this step's arguments and result are kept back (`withholdStepText`). The
     * two fields above then hold only what the timeline is drawn from.
     */
    textWithheld: boolean;
    /**
     * The `(tenantId, inputDigest)` key of this step's EU AI Act Art 12 row,
     * or null when the step produced none.
     */
    decisionDigest: string | null;
    /**
     * TRUE WHEN THIS STEP'S ART 12 ROW IS SPAN-DERIVED (Step 5d of
     * `docs/claude-managed-agents-design.md`, #4167): a MODEL_CALL of the
     * Managed Agents engine, which runs the model loop in the customer's own
     * Anthropic workspace. Inflect saw that the call ended and what it cost, never
     * its prompt, so its decision row (provider
     * `anthropic-managed-agents:span-derived`) digests what Inflect SENT the
     * session (owner decision 3). The engine writes that row and this step in the
     * same handler, and marks the step `spanDerived: true` with
     * `inputBasis: 'INFLECT_SENT'`, which is what this reads. False for every
     * other step, and for a step with no decision row to label.
     */
    spanDerivedDecision: boolean;
    /**
     * WHEN THIS STEP IS A DELEGATION, what it delegated (#3473 part 3).
     *
     * Null for every other step, which is almost all of them — a run that
     * never delegated carries none at all.
     *
     * READ FROM `inputJson`, which is the only place the specialist's name
     * survives: `WorkflowStep` has no label column, `recordStep`'s `label`
     * reaches the audit row's `detailsJson`, and `stepDeclaration` below
     * derives this row's `label` from the workflow DEFINITION, which knows
     * nothing about delegates.
     *
     * `fromSeq` is the span's lower bound and this step's own `seq` is the
     * upper, so the steps the delegate produced are the ones between. Null
     * when the driver supplied no counter — the delegation is still reported,
     * only ungrouped.
     */
    delegation: { agent: string; taskId: string; fromSeq: number | null } | null;
    /**
     * THE INLINE SUB-AGENT THIS STEP BELONGS TO (Step 2e, #4594), read from
     * `WorkflowStep.subagentName`, or null for a parent step and for every step
     * of an engine that does not label them. Read, not inferred: a run killed
     * during a delegation never writes the marker that closes its span, and its
     * child steps still say whose they were.
     */
    subagent: string | null;
    /**
     * WHEN THIS STEP IS A COMPACTION (Step 2g, #5531): the summary call the
     * Tool Runner engine made to shorten a long conversation, with the
     * estimated size of the request before it and, when the summary was used,
     * after it. Null for every other step. Read from `inputJson` /
     * `outputJson`, where the engine records `purpose: 'compaction'`.
     */
    compaction: { estimatedTokensBefore: number | null; estimatedTokensAfter: number | null } | null;
    /**
     * WHICH MODEL CALL ISSUED THIS TOOL CALL (owner decision 2026-11-15), for
     * an engine that records it: Flue, whose one MODEL_CALL step per dispatch
     * cannot say whether two tool calls came from the same reply. `segment` is
     * the seq the dispatch started at and `call` the 1-based ordinal of the
     * model call within it (`FlueModelTurn` in `flue/execute.ts`). Two calls
     * share a turn exactly when both members are equal. Null for every other
     * step, for the Tool Runner (whose MODEL_CALL step precedes the reply's
     * tool calls, so the ledger's order already says it), and for every step
     * written before the turn was recorded: null is "not recorded", never a turn.
     *
     * Lifted OUT of `outputJson`, where the engine stores it: the `outputJson`
     * above is the stored value with this one key removed, so the payload
     * panel and every reader of it see what they saw before it existed.
     */
    modelTurn: { segment: number; call: number } | null;
    /**
     * The proposals this step queued. Possibly several — one `buildItems` can
     * produce many — which is why `AgentProposal.stepSeq` carries no unique
     * constraint.
     */
    proposals: ReadonlyArray<{
        id: string;
        kind: string;
        status: string;
        guardVerdict: string;
    }>;
}

/** The step columns the projection reads. Structural, so both callers fit. */
export interface ProjectableStep {
    id: string;
    seq: number;
    kind: string;
    status: string;
    toolCalled: string | null;
    inputJson: string | null;
    outputJson: string | null;
    guardVerdict: string | null;
    guardRuleIds: string[];
    costTokens: number | null;
    at: Date;
    actorUserId: string | null;
    /** Optional, so a caller selecting columns that predate Step 2e still fits. */
    subagentName?: string | null;
    /** Set by `withholdStepText`; absent means nothing was kept back. */
    textWithheld?: boolean;
}

/**
 * The argument members a withheld step keeps, by tool: what the timeline and
 * the replay are drawn from. A name, a key or a position, never a record's text.
 */
const STRUCTURAL_INPUT: ReadonlyMap<string, readonly string[]> = new Map([
    ['delegate', ['agent', 'taskId', 'fromSeq']],
    ['task', ['agent', 'taskId', 'fromSeq']],
    ['checkpoint', ['checkpoint', 'position', 'of']],
    ['activate_skill', ['name', 'version']],
    // The data rung this tool reached is decided by the argument being present.
    ['get_framework_status', ['frameworkKey']],
]);

/** A name, key, id or version: short, and without the spaces prose needs. */
const STRUCTURAL_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

function structuralMembers(json: string | null, keys: readonly string[]): string | null {
    if (!json || keys.length === 0) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(json);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const kept = keys.flatMap((k): [string, unknown][] => {
        if (!Object.prototype.hasOwnProperty.call(record, k)) return [];
        const v = record[k];
        const structural = typeof v === 'number' || (typeof v === 'string' && STRUCTURAL_VALUE.test(v));
        return structural ? [[k, v]] : [];
    });
    return kept.length > 0 ? JSON.stringify(Object.fromEntries(kept)) : null;
}

/**
 * A step as a reader who may not see the run's text gets it: what ran, when,
 * its verdict and its cost, without what was asked or what came back. A
 * MODEL_CALL step records digests and counts and no text, so it stays whole.
 */
export function withholdStepText<T extends Pick<ProjectableStep, 'kind' | 'toolCalled' | 'inputJson' | 'outputJson'>>(
    step: T,
): T & { textWithheld: boolean } {
    if (step.kind === 'MODEL_CALL') return { ...step, textWithheld: false };
    const { modelTurn } = modelTurnOf(step.kind, step.outputJson);
    return {
        ...step,
        inputJson: structuralMembers(step.inputJson, STRUCTURAL_INPUT.get(step.toolCalled ?? '') ?? []),
        outputJson: modelTurn ? JSON.stringify({ [MODEL_TURN_KEY]: modelTurn }) : null,
        textWithheld: step.inputJson !== null || step.outputJson !== null,
    };
}

/** The proposal columns the projection groups by step. */
export interface ProjectableProposal {
    id: string;
    kind: string;
    status: string;
    guardVerdict: string;
    stepSeq: number | null;
}

/**
 * The Art 12 digest a MODEL_CALL step recorded, or null.
 *
 * `AiDecisionLog` carries no `runId`: it is the regulator's record of a
 * DECISION, not the engine's bookkeeping, and the two are joined on
 * `(tenantId, inputDigest)`. The Flue driver records that digest on the step
 * it produced, so this reads it back.
 *
 * NULL for every step that has none — the static driver's steps, tool calls,
 * and any run that predates the digest being recorded. A link is offered only
 * where there is something to open; an anchor that lands on an empty table
 * would be worse than no anchor.
 */
export function decisionDigestOf(inputJson: string | null): string | null {
    if (!inputJson) return null;
    try {
        const parsed: unknown = JSON.parse(inputJson);
        if (!parsed || typeof parsed !== 'object') return null;
        const d = (parsed as { decisionDigest?: unknown }).decisionDigest;
        // Shape-checked, not merely present. This value goes into a query
        // string, and `sha256:<hex>` is the only thing the decisions page can
        // do anything with.
        return typeof d === 'string' && /^sha256:[0-9a-f]{64}$/.test(d) ? d : null;
    } catch {
        // A malformed blob is a display problem for the payload panel, not a
        // reason to fail the page.
        return null;
    }
}

/**
 * Is this step's decision row SPAN-DERIVED (Step 5d)? Only a MODEL_CALL whose
 * input says `spanDerived: true` AND `inputBasis: 'INFLECT_SENT'`, the pair the
 * Managed Agents engine records beside the row it writes under
 * `anthropic-managed-agents:span-derived`, and only where a decision digest
 * exists to link to. A malformed blob is not span-derived: it costs the label,
 * never the row.
 */
export function spanDerivedDecisionOf(kind: string, inputJson: string | null): boolean {
    if (kind !== 'MODEL_CALL' || !inputJson || decisionDigestOf(inputJson) === null) return false;
    try {
        const parsed: unknown = JSON.parse(inputJson);
        if (!parsed || typeof parsed !== 'object') return false;
        const { spanDerived, inputBasis } = parsed as { spanDerived?: unknown; inputBasis?: unknown };
        return spanDerived === true && inputBasis === 'INFLECT_SENT';
    } catch {
        return false;
    }
}

/**
 * A compaction step's sizes (Step 2g), or null for any step that is not one.
 * A MODEL_CALL whose input says `purpose: 'compaction'`; each figure is a
 * finite number or null, so a malformed blob costs the figure and not the row.
 */
export function compactionOf(
    kind: string,
    inputJson: string | null,
    outputJson: string | null,
): { estimatedTokensBefore: number | null; estimatedTokensAfter: number | null } | null {
    if (kind !== 'MODEL_CALL' || !inputJson) return null;
    const read = (json: string | null): Record<string, unknown> | null => {
        if (!json) return null;
        try {
            const parsed: unknown = JSON.parse(json);
            return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
        } catch {
            return null;
        }
    };
    const input = read(inputJson);
    if (input?.purpose !== 'compaction') return null;
    const output = read(outputJson);
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
        estimatedTokensBefore: num(input.estimatedTokensBefore),
        estimatedTokensAfter: num(output?.estimatedTokensAfter),
    };
}

/** The key the Flue engine records a tool call's issuing model call under. */
const MODEL_TURN_KEY = 'modelTurn';

/**
 * A TOOL_CALL step's issuing model call, and its `outputJson` without it.
 *
 * Only a TOOL_CALL step, only a well-formed pair of non-negative integers
 * (`call` from 1), and only a JSON object output: anything else is returned
 * untouched with no turn, so a malformed blob costs the turn and never the row
 * or its payload. The remaining keys are re-serialised in their stored order,
 * which reproduces the engine's own `JSON.stringify` byte for byte; an output
 * holding nothing but the turn becomes `null`, as it was before the turn was
 * recorded.
 */
export function modelTurnOf(
    kind: string,
    outputJson: string | null,
): { modelTurn: { segment: number; call: number } | null; outputJson: string | null } {
    const untouched = { modelTurn: null, outputJson };
    if (kind !== 'TOOL_CALL' || !outputJson) return untouched;
    let parsed: unknown;
    try {
        parsed = JSON.parse(outputJson);
    } catch {
        return untouched;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return untouched;
    const record = parsed as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, MODEL_TURN_KEY)) return untouched;
    const raw = record[MODEL_TURN_KEY];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return untouched;
    const { segment, call } = raw as { segment?: unknown; call?: unknown };
    const ok =
        Number.isSafeInteger(segment) && (segment as number) >= 0 &&
        Number.isSafeInteger(call) && (call as number) >= 1 &&
        Object.keys(raw).length === 2;
    if (!ok) return untouched;
    const { [MODEL_TURN_KEY]: _turn, ...rest } = record;
    return {
        modelTurn: { segment: segment as number, call: call as number },
        outputJson: Object.keys(rest).length > 0 ? JSON.stringify(rest) : null,
    };
}

/**
 * The tools whose TOOL_CALL step is a delegation marker: Flue's runtime `task`
 * and the Tool Runner's own `delegate` (Step 2e). Both write the marker shape
 * `{ agent, taskId, fromSeq }`, so one grouping reads both.
 */
const DELEGATION_TOOLS: ReadonlySet<string> = new Set(['task', 'delegate']);

/**
 * WHAT A DELEGATION STEP DELEGATED, or null (#3473 part 3).
 *
 * Narrowed by KIND AND TOOL before the parse, not by the parse succeeding. A
 * step whose `inputJson` happens to carry an `agent` field — a tool called
 * with an argument of that name — is not a delegation, and deciding by shape
 * alone would promote one.
 *
 * The parse is guarded for the reason the digest's is: a malformed blob costs
 * this row's grouping, not the page.
 */
export function delegationOf(
    kind: string,
    tool: string | null,
    inputJson: string | null,
): { agent: string; taskId: string; fromSeq: number | null } | null {
    if (kind !== 'TOOL_CALL' || tool === null || !DELEGATION_TOOLS.has(tool) || !inputJson) return null;
    try {
        const parsed: unknown = JSON.parse(inputJson);
        if (!parsed || typeof parsed !== 'object') return null;
        const { agent, taskId, fromSeq } = parsed as {
            agent?: unknown;
            taskId?: unknown;
            fromSeq?: unknown;
        };
        // BOTH REQUIRED. A delegation that cannot name its specialist or its
        // task is not reportable — the driver writes neither without the
        // other, so an absence here means a row this build did not write.
        if (typeof agent !== 'string' || agent === '') return null;
        if (typeof taskId !== 'string' || taskId === '') return null;
        return {
            agent,
            taskId,
            fromSeq: typeof fromSeq === 'number' && Number.isFinite(fromSeq) ? fromSeq : null,
        };
    } catch {
        return null;
    }
}

/**
 * Project raw steps onto what a timeline reads. PURE — no database, no context.
 *
 * `defSteps` is the workflow definition's step array when there is one. It
 * fills the label, and the tool on a FAILED step that recorded none.
 */
export function projectRunSteps(
    defSteps: readonly WorkflowStepDef[] | undefined,
    steps: readonly ProjectableStep[],
    proposals: readonly ProjectableProposal[],
): RunStepFeedRow[] {
    // Proposals, grouped onto the step that produced them. Grouped rather than
    // looked up per step because one step may queue SEVERAL — which is exactly
    // why `stepSeq` carries no unique constraint.
    const bySeq = new Map<number, ProjectableProposal[]>();
    for (const p of proposals) {
        if (p.stepSeq === null) continue;
        const list = bySeq.get(p.stepSeq);
        if (list) list.push(p);
        else bySeq.set(p.stepSeq, [p]);
    }

    return steps.map((s) => {
        // NOT `defSteps[s.seq]`. That indexing is only meaningful for the
        // static engine, whose loop walks the definition's array; a Flue run's
        // `seq` counts steps RECORDED and indexes nothing. `declaredStepFor`
        // carries the rule and is tested on its own.
        //
        // Resolved ONCE, and as ONE call: the tool chip, the label and the
        // data rung below all read it, and the rule must not be evaluated
        // twice and risk answering differently.
        const { tool, label } = stepDeclaration(defSteps, s.seq, s.kind, s.toolCalled);
        // The issuing model call, lifted out of the stored output, so every
        // field below that reads the output reads it as it was before.
        const { modelTurn, outputJson } = modelTurnOf(s.kind, s.outputJson);
        return {
            id: s.id,
            seq: s.seq,
            kind: s.kind,
            status: s.status,
            // The column first — it is what RAN. The definition only fills the
            // hole a failed step leaves.
            tool,
            // THE DATA RUNG THE TOOL REACHED, derived rather than stored, and
            // ARGUMENT-AWARE: `get_framework_status` is READ_METADATA at base
            // and READ_TENANT_DATA when called with `frameworkKey`, so the
            // minimum-only helper told a reviewer a run had read catalogue
            // metadata when it had touched tenant data. On a governance
            // surface, under-reporting what an agent reached is the one error
            // that matters.
            //
            // Still DERIVED: the rung comes from the recorded args plus TODAY's
            // catalogue, so nothing is migrated and nothing can drift from the
            // authority that enforces it.
            scope: stepDataScope(tool, s.inputJson),
            // WHAT THE GUARD SAID, when one ran. Null is not CLEAN: a
            // checkpoint or a synthesis reaches no tenant content and is never
            // scanned, and a chip reading CLEAN there would tell a reviewer
            // the guard looked at a step it never examined.
            guardVerdict: s.guardVerdict,
            guardRuleIds: s.guardRuleIds,
            // What THIS step spent. The run total stays in the header; this is
            // the per-step breakdown, and it is null on the kinds that spend
            // nothing rather than 0, so a read that cost nothing and a model
            // call whose usage went unreported stay different facts.
            costTokens: s.costTokens,
            label,
            at: s.at.toISOString(),
            actorUserId: s.actorUserId,
            // Passed as the raw JSON STRING rather than parsed: the client
            // renders it as text inside a disclosure and never interprets it,
            // and a parse here would only move the failure of a malformed blob
            // from a collapsed panel to the whole page.
            inputJson: s.inputJson,
            outputJson,
            textWithheld: s.textWithheld === true,
            // A GUARDED parse, and only for this one field — so a malformed
            // blob costs the LINK and not the page.
            decisionDigest: decisionDigestOf(s.inputJson),
            // Whether that row is span-derived (Step 5d): the run page says so
            // beside its link, so a reviewer knows the call's prompt was not
            // visible to Inflect.
            spanDerivedDecision: spanDerivedDecisionOf(s.kind, s.inputJson),
            // A SECOND guarded parse of the same column, and kept separate
            // from the digest's rather than folded into one pass. They answer
            // different questions about different step kinds, and a combined
            // reader would have to decide what a blob carrying one and not the
            // other means — which is "both, independently".
            delegation: delegationOf(s.kind, tool, s.inputJson),
            // WHOSE STEP, from its own column (Step 2e). Null for the parent.
            subagent: s.subagentName ?? null,
            // A COMPACTION, labelled as such on the run page (Step 2g).
            compaction: compactionOf(s.kind, s.inputJson, outputJson),
            // WHICH MODEL CALL ISSUED IT, where the engine recorded one.
            modelTurn,
            // WHAT THIS STEP QUEUED. The other half of the backlink: a
            // proposal names its step, and a step names its proposals, so a
            // reviewer can travel either way between the write and the
            // reasoning that produced it.
            proposals: (bySeq.get(s.seq) ?? []).map((p) => ({
                id: p.id,
                kind: p.kind,
                status: p.status,
                guardVerdict: p.guardVerdict,
            })),
        };
    });
}

/**
 * A run whose steps can still change. Anything else replays from the ledger.
 *
 * RE-EXPORTED, NOT RE-DECLARED (#3484). This module had its own copy, and the
 * copy was WRONG: it listed `PENDING`, which sounds like a run status and is
 * not one — `WorkflowRunStatus` is
 * `RUNNING | AWAITING_APPROVAL | PAUSED | COMPLETED | ABORTED | FAILED`. As a
 * plain string Set that typechecked and shipped a claim about a state no row
 * can hold; the concurrent-run cap found it the moment the same list had to be
 * a Prisma `in:` filter, where the enum refuses it.
 *
 * The two readers must agree because they answer the same question — can this
 * run still produce steps? The tail keeps a connection open on it and the cap
 * counts rows by it, so a drift would show up as a stream held for a finished
 * run, or a tenant refused for a run nobody was watching progress. One
 * definition, in `run-concurrency.ts`, with a test asserting it is exactly the
 * non-terminal half of the generated enum.
 */
export { LIVE_RUN_STATUSES, isLiveRunStatus } from './run-concurrency';
