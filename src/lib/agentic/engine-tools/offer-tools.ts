/**
 * WHAT AN AGENT IS OFFERED: the read surface and the propose surface, narrowed
 * to what this invocation will actually be permitted, for every engine Inflect
 * runs.
 *
 * Engine-neutral: no import of `@flue/*`, `valibot` or any ESM-only package
 * (enforced in `eslint.config.mjs`). Moved out of `flue/tools-adapter.ts` in
 * Step 0a of `docs/claude-agent-sdk-design.md`. What differs between engines is
 * only the SHAPE a tool is handed over in — Flue wants a valibot schema, another
 * engine a JSON schema — so that is the one thing an engine supplies, as a
 * `ToolBuilder`. The narrowing, the latch and the guarded call are shared.
 *
 * Why the advertised set is narrower than MCP's `tools/list`, and why the
 * narrowing is an advertising probe rather than an enforcement, is recorded in
 * the header of `flue/tools-adapter.ts`.
 */
import type { RequestContext } from '@/app-layer/types';
import { enforceApiKeyScope } from '@/lib/auth/api-key-auth';
import {
    requiredAutonomyFor,
    withinCeiling,
    type McpCapabilityClass,
} from '@/lib/agentic/autonomy-ceiling';
import type { McpInvocation } from '@/lib/mcp/authorize';
import { loadableReadTools } from '@/lib/mcp/tools/registry';
import { unmountedTools, withheldToolNames } from '@/lib/mcp/mount-gated-tools';
import { loadableProposeTools } from '@/lib/mcp/tools/propose-tools';
import type { ExternalConnectionFacts, McpReadTool } from '@/lib/mcp/tools/types';

import { ReviewLatch, type GuardObserver } from './review-latch';
import { runGuardedTool } from './run-guarded-tool';

/**
 * The autonomy class each surface sits in — a fact about which REGISTRY a tool
 * came out of, not per-tool data. Reading a tenant is rung 1; drafting into the
 * approval queue is rung 2, because putting words in front of an approver is a
 * different act. Both numbers live in `AUTONOMY_REQUIRED_BY_CAPABILITY`, and
 * `requiredAutonomyFor` is what turns a class into a rung here exactly as it
 * does at the two enforcement seams.
 */
const READ_CAPABILITY: McpCapabilityClass = 'read';
const PROPOSE_CAPABILITY: McpCapabilityClass = 'propose';

/**
 * Narrow the runtime's `unknown` arguments to the object shape the funnel takes.
 *
 * A non-object — which the runtime should never produce for an object schema —
 * becomes `{}` rather than throwing. The funnel then validates `{}` against the
 * tool's Zod schema and refuses it if arguments were required, which is a
 * better-reported failure than a `TypeError` thrown inside someone else's event
 * loop.
 */
export function asToolArgs(data: unknown): Record<string, unknown> {
    return typeof data === 'object' && data !== null && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {};
}

/**
 * Why a tool was not advertised. Diagnostic only — never a refusal.
 * `READ_ONLY_WORKFLOW` is a tool withheld because the run's workflow declares
 * `readOnly`: every propose tool (#3749), and every EXTERNAL tool that is a
 * write — a write-classified external tool or an A2A send (#5365). `PROFILE_TOOL_NOT_GRANTED` is a tool an agent
 * profile names that the agent's current grants no longer reach, typically a
 * grant revoked after the profile version was approved (#4143).
 * `CONNECTION_READ_ONLY` is an EXTERNAL write-classified tool whose connection
 * sits at the ladder's `DISABLED` rung, where the dispatch would refuse it with
 * nothing sent (#3872). `RETRIEVER_NOT_EVALUATED` is a read tool behind a
 * mount gate that is closed: `search_knowledge` with no passing RAG evaluation
 * record for the deployment's retriever revision (vector store Phase 3.5).
 * `SKILL_NOT_EVALUATED` is the same of a module's proposing tool: the skill it
 * stands behind has no passing evaluation record (Islestone module 6.6e).
 * `SKILL_PAUSED` is a module's proposing tool that this workspace paused, because
 * people here refused most of what it proposed (`agentic/module-skill-brake.ts`).
 * `CODE_EXECUTION_OFF` is `run_code`, named by the run's profile, which the
 * engine kept out of the manifest because the deployment or the workspace has
 * turned agent code execution off (agent code execution, Step 4).
 * `MEMORY_OFF` is `recall_memory`, named by the run's profile, which the
 * engine kept out of the manifest because the workspace's memory switch is off
 * (agent memory, Step 5).
 */
export type ToolOmissionReason =
    | 'SCOPE'
    | 'AUTONOMY'
    | 'UNCONVERTIBLE_SCHEMA'
    | 'READ_ONLY_WORKFLOW'
    | 'PROFILE_TOOL_NOT_GRANTED'
    | 'CONNECTION_READ_ONLY'
    | 'RETRIEVER_NOT_EVALUATED'
    | 'SKILL_NOT_EVALUATED'
    | 'SKILL_PAUSED'
    | 'CODE_EXECUTION_OFF'
    | 'MEMORY_OFF';

/**
 * One tool that survived the narrowing, handed to the engine to put in its own
 * shape.
 *
 * `run` is the ONLY way the engine's tool may execute: it is `runGuardedTool`
 * already bound to this invocation, this run's latch, the engine's guard source
 * prefix and, on the propose surface, the run's origin. An engine passes it the
 * arguments exactly as the model sent them — `unknown`, narrowed by `asToolArgs`
 * here — and the runtime's own call id.
 */
export interface OfferedTool {
    readonly tool: OfferableTool;
    readonly capability: McpCapabilityClass;
    readonly run: (data: unknown, toolCallId: string) => Promise<string>;
}

/**
 * The engine's half: put one offered tool in the engine's shape, or return
 * `null` when this engine cannot express the tool's input schema.
 *
 * A `null` drops the tool and records `UNCONVERTIBLE_SCHEMA`, rather than
 * offering it without a schema: a tool the model cannot call correctly, with
 * no signal that anything was wrong, is worse than a visible omission.
 */
export type ToolBuilder<T> = (offered: OfferedTool) => T | null;

export interface OfferedToolSet<T> {
    tools: T[];
    /**
     * What was dropped and why, for the operator surface and the tests.
     *
     * Returned rather than logged-and-forgotten because "the model was offered
     * six tools" and "the model was offered six of ten tools" are different
     * facts, and only the second one explains a run that failed to get
     * anywhere. A silent narrowing is the shape that makes an agent look
     * incapable when it is actually under-provisioned.
     */
    omitted: Array<{ name: string; reason: ToolOmissionReason }>;
    /**
     * The connection facts of every EXTERNAL tool that survived the narrowing
     * (#3872), in offer order.
     *
     * Returned because a gate above the engine has to reason about what the
     * model can actually reach, and the engine's own tool shape does not carry
     * these through its `build` mapping. The OFFERED set is the right
     * population: a tool withheld above transfers nothing, because the model
     * never sees it and cannot call it.
     *
     * Empty for an invocation with no external tools, which is most of them.
     */
    externalConnections: ExternalConnectionFacts[];
    /**
     * ONE latch for the whole tool set, shared by every `run` closure below.
     *
     * Per-tool latches would let a flagged `list_risks` be followed by a clean
     * `list_controls`, which is the routing-around this is here to stop.
     */
    review: ReviewLatch;
}

/**
 * Does the invocation's credential hold the tool's resource scope?
 *
 * Implemented by CALLING the funnel's own `enforceApiKeyScope` and catching,
 * rather than re-reading `ctx.apiKeyScopes` here. The scope vocabulary has
 * wildcard forms (`*`, `resource:*`) and a session-auth no-op case, and a
 * second reading of those rules is precisely the four-verbatim-copies failure
 * this repo has already paid for. The function is pure — it either returns or
 * throws — so using it as a predicate is sound.
 */
function holdsScope(ctx: RequestContext, tool: OfferableTool): boolean {
    try {
        enforceApiKeyScope(ctx, tool.resourceScope.resource, tool.resourceScope.action);
        return true;
    } catch {
        return false;
    }
}

/**
 * What the advertising probe reads off a tool.
 *
 * A read tool and a propose tool differ in how they RUN and agree on every
 * field this probe looks at, so the probe is written once against what they
 * share. Two near-identical loops is how the card term went missing from one
 * copy of the MCP listing and not the other.
 */
/**
 * WHICH STEP OF WHICH RUN a call belongs to, resolved at call time.
 *
 * A resolver rather than a value because the tool set is built once per run and
 * a step seq is allocated per call — and keyed by `toolCallId` rather than held
 * in a field because the runtime may have more than one call in flight, which
 * is the same reason the guard observations are keyed that way. Returning
 * `undefined` is a real answer: a caller with no run (the direct MCP route)
 * supplies no resolver at all, and `runProposeTool`'s own signature makes
 * absence an answer rather than an omission.
 */
export type OriginResolver = (toolCallId: string) => { runId: string; stepSeq: number } | undefined;

export type OfferableTool = Pick<
    McpReadTool<unknown>,
    'name' | 'description' | 'inputSchema' | 'resourceScope' | 'authorize' | 'externalConnection'
>;


/**
 * Narrow one surface's loadable set to what this invocation will actually be
 * permitted, and wrap each survivor's `run` in the guard sandwich.
 *
 * The candidate list is already the exposure ∩ register-grant ∩ policy-card
 * intersection its own registry computed; this adds the two call-time terms a
 * listing may not claim — the credential's resource scope and the autonomy
 * ceiling — by calling the very functions the funnel calls.
 */
function offerTools<T>(
    inv: McpInvocation,
    candidates: readonly OfferableTool[],
    capability: McpCapabilityClass,
    review: ReviewLatch,
    build: ToolBuilder<T>,
    sourcePrefix: string,
    originFor?: OriginResolver,
): Pick<OfferedToolSet<T>, 'tools' | 'omitted' | 'externalConnections'> {
    const tools: T[] = [];
    const omitted: OfferedToolSet<T>['omitted'] = [];
    const externalConnections: ExternalConnectionFacts[] = [];

    for (const tool of candidates) {
        if (!holdsScope(inv.ctx, tool)) {
            omitted.push({ name: tool.name, reason: 'SCOPE' });
            continue;
        }

        // BOTH arguments, as both enforcement seams in `authorize.ts` pass
        // them. The class supplies the rung its surface sits on, and a tool's
        // own declared override replaces it. Passing only the class would
        // advertise a tool that declares a higher rung and then watch the
        // funnel refuse every call to it — the exact mismatch this probe is
        // here to prevent.
        const required = requiredAutonomyFor(capability, tool.authorize.autonomy);
        if (!withinCeiling(required, inv.autonomyCeiling)) {
            omitted.push({ name: tool.name, reason: 'AUTONOMY' });
            continue;
        }

        // ── READ-ONLY STAYS READ-ONLY (#3872) ───────────────────────────────
        //
        // The same argument as the AUTONOMY probe directly above, one axis
        // over: there, a tool whose required rung exceeds the AGENT's ceiling;
        // here, a write-classified tool whose CONNECTION sits at the ladder's
        // `DISABLED` rung. `dispatchWrite` handles `DRY_RUN`, `PROPOSE_ONLY`
        // and `AUTOMATIC` and falls through to a refusal that sends nothing, so
        // offering it advertises a tool every call to which is refused.
        //
        // Both terms were read at invocation-build time from the same values
        // the dispatch branches on (`external-tools.ts::adapterFor`), so the
        // offer cannot form a different opinion about whether a tool is a write
        // or whether its connection takes one. Internal tools carry no
        // `externalConnection` at all, which is why absence skips this entirely
        // rather than defaulting either way.
        if (tool.externalConnection?.declaresWrite && tool.externalConnection.connectionRefusesWrites) {
            omitted.push({ name: tool.name, reason: 'CONNECTION_READ_ONLY' });
            continue;
        }

        const built = build({
            tool,
            capability,
            run: (data, toolCallId) => {
                const guarded = () =>
                    runGuardedTool(inv, tool.name, asToolArgs(data), {
                        sourcePrefix,
                        toolCallId,
                        review,
                        origin: capability === PROPOSE_CAPABILITY ? originFor?.(toolCallId) : undefined,
                    });
                // A run that may use `run_code` (agent code execution, Step 3)
                // keeps each result the guard let through, so a later program
                // may name it as an input (D-CX-6), and tells `run_code` which
                // step it is. Absent on every other run: the call is unchanged.
                // Built only for a run that carries a binding: asking the
                // engine for the call's step is not free, and a run with
                // neither binding never needed it.
                const scopeOf = () => ({ toolCallId, stepSeq: originFor?.(toolCallId)?.stepSeq, toolName: tool.name });
                // `recall_memory` (agent memory, Step 5) runs in its call's
                // scope, so what the guard lets through counts against the
                // run's limit and reaches its ledger step.
                const memory = inv.memoryRecall;
                const call =
                    memory && tool.name === memory.tool.name ? () => memory.aroundCall(scopeOf(), guarded) : guarded;
                const code = inv.codeExecution;
                if (!code) return call();
                return code.aroundCall(scopeOf(), call);
            },
        });
        if (built === null) {
            omitted.push({ name: tool.name, reason: 'UNCONVERTIBLE_SCHEMA' });
            continue;
        }
        tools.push(built);
        // AFTER the build, so a tool dropped for an unconvertible schema does
        // not count as offered. The gate above reasons about what the model can
        // reach, and a tool that was never handed over cannot be reached.
        if (tool.externalConnection) externalConnections.push(tool.externalConnection);
    }

    return { tools, omitted, externalConnections };
}

/**
 * Build the tool set for one invocation: the read surface and the propose
 * surface, each narrowed by the same two call-time terms.
 *
 * Pure apart from the schema conversion; performs no authorization and writes
 * no audit row. The returned `run` closures are where anything happens.
 */
export function offerToolSet<T>(
    inv: McpInvocation,
    build: ToolBuilder<T>,
    opts: {
        /** The engine's guard source prefix; see `runGuardedTool`. */
        readonly sourcePrefix: string;
        readonly observe?: GuardObserver;
        readonly originFor?: OriginResolver;
        /**
         * The run's workflow declares `readOnly` (#3749): offer the read
         * surface alone, without its external writes (#5365). Every propose
         * tool, write-classified external tool and A2A send the registry would
         * have offered is listed as omitted, so "offered no write" is a fact
         * the run records rather than one inferred from an empty list. The
         * offered closures also run on a context carrying `readOnlyRun`, which
         * the external write dispatch and the A2A send refuse.
         */
        readonly readOnly?: boolean;
        /**
         * The run executes an agent profile (#4143): offer only the tools it
         * names. The candidates are still the registry's loadable set (the
         * agent's current grants, its policy card and the exposure), so this
         * only NARROWS: a tool the profile names that the agent no longer
         * reaches is not offered and is listed as `PROFILE_TOOL_NOT_GRANTED`,
         * never failed open. An empty list offers nothing. Absent means the
         * engine's usual offer.
         */
        readonly profileTools?: readonly string[];
        /**
         * The run's EXISTING latch, for a second tool set built inside the same
         * run (Step 2e: a sub-agent's set, built over the parent's). Two
         * latches in one run is the routing-around the latch exists to stop: a
         * flag a child's tool raised must refuse the parent's next call, and
         * the reverse. When given, `observe` is ignored, because the latch
         * already reports to the run's observer. Absent means a new latch.
         */
        readonly review?: ReviewLatch;
    },
): OfferedToolSet<T> {
    // One latch for the RUN — review, once required, stays required across
    // every subsequent tool, on EITHER surface. The observer is per-run too;
    // observations carry their own `toolCallId` so concurrent calls cannot
    // cross. A second latch for the propose tools would let a flagged read be
    // followed by a clean proposal, which is the routing-around it exists to
    // stop, and on the surface where it would matter most.
    const review = opts.review ?? new ReviewLatch(opts.observe);

    const profileTools = opts.profileTools === undefined ? null : new Set(opts.profileTools);
    const inProfile = (t: OfferableTool): boolean => profileTools === null || profileTools.has(t.name);
    const readCandidates = loadableReadTools(inv);
    const proposeCandidates = loadableProposeTools(inv);
    // Tools the invocation would load but for a closed mount gate. Not
    // candidates — nothing that has not shown it works is offered — but named,
    // so the run records why a granted tool is missing.
    const unmountedOmitted: OfferedToolSet<T>['omitted'] = unmountedTools(inv).filter((t) => profileTools === null || profileTools.has(t.name));
    const withheld = profileTools === null ? [] : withheldToolNames(inv);

    // ── A READ-ONLY RUN IS OFFERED NO EXTERNAL WRITE EITHER (#5365) ─────────
    //
    // External tools ride the READ surface (`allReadTools` appends
    // `inv.externalTools`), so withholding the propose list alone left every
    // write-classified external tool and every A2A send offered to a run that
    // declares it writes nothing — and their dispatch opens a proposal, or at
    // AUTOMATIC a journal row the dispatch pass sends with no approval. So
    // under `readOnly` an external candidate the dispatch would treat as a
    // write is withheld here too. `declaresWrite` is read off the same facts
    // the dispatch branches on (`adapterFor` sets it `true` for every A2A
    // send), and an external READ stays offered: access-posture still reaches
    // the directory.
    const withheldAsWrite = (t: OfferableTool): boolean =>
        opts.readOnly === true && t.externalConnection?.declaresWrite === true;
    const readOffered = readCandidates.filter(inProfile);

    // AND THE BACKSTOP: every closure this set hands out runs on a context that
    // says the run is read-only, so the external write dispatch and the A2A
    // send refuse even a call that reached them some other way than this
    // offer. The flag only narrows.
    const runInv: McpInvocation = opts.readOnly ? { ...inv, ctx: { ...inv.ctx, readOnlyRun: true } } : inv;

    const read = offerTools(
        runInv,
        readOffered.filter((t) => !withheldAsWrite(t)),
        READ_CAPABILITY,
        review,
        build,
        opts.sourcePrefix,
        // The read surface is given the resolver too, but only so a run that
        // may use `run_code` can tell which ledger step a kept result is; it
        // is never forwarded to a read as an origin (`offerTools` passes an
        // origin on the propose surface alone).
        opts.originFor,
    );
    const readWithheld: OfferedToolSet<T>['omitted'] = readOffered
        .filter(withheldAsWrite)
        .map((t) => ({ name: t.name, reason: 'READ_ONLY_WORKFLOW' as const }));
    // Only a propose call is GIVEN an origin, because only it writes a row
    // that can carry one (`offerTools` forwards it on that surface alone); the
    // read surface above is handed the resolver for `run_code`'s kept results.
    const propose: Pick<OfferedToolSet<T>, 'tools' | 'omitted' | 'externalConnections'> = opts.readOnly
        ? {
              tools: [],
              omitted: proposeCandidates.filter(inProfile).map((t) => ({ name: t.name, reason: 'READ_ONLY_WORKFLOW' as const })),
              // Nothing was offered on this surface, so none of its connections
              // is reachable. Deliberately NOT the withheld candidates' facts.
              externalConnections: [],
          }
        : offerTools(
              inv,
              proposeCandidates.filter(inProfile),
              PROPOSE_CAPABILITY,
              review,
              build,
              opts.sourcePrefix,
              opts.originFor,
          );

    // A tool the profile names that neither registry would load for this
    // agent now: the grant was revoked, the card narrowed or the tool left the
    // exposure. Recorded, so a profile run that cannot do what its author
    // chose says why rather than looking incapable.
    // `run_code` the ENGINE kept out of the manifest (Step 4: the switch is
    // off) is withheld for that reason, never "not granted".
    const codeWithheld = inv.codeExecution?.withheld;
    const memoryWithheld = inv.memoryRecall?.withheld;
    const lost: OfferedToolSet<T>['omitted'] =
        profileTools === null
            ? []
            : [...profileTools]
                  .filter(
                      (name) =>
                          !readCandidates.some((t) => t.name === name) &&
                          !proposeCandidates.some((t) => t.name === name) &&
                          // A gated tool that is not offered is not an
                          // ungranted one: UNMOUNTED is named above, and an
                          // ABSENT feature names nothing.
                          !withheld.includes(name),
                  )
                  .sort()
                  .map((name) =>
                      codeWithheld !== undefined && name === inv.codeExecution?.tool.name
                          ? { name, reason: codeWithheld }
                          : memoryWithheld !== undefined && name === inv.memoryRecall?.tool.name
                            ? { name, reason: memoryWithheld }
                            : { name, reason: 'PROFILE_TOOL_NOT_GRANTED' as const },
                  );

    return {
        tools: [...read.tools, ...propose.tools],
        omitted: [...read.omitted, ...readWithheld, ...unmountedOmitted, ...propose.omitted, ...lost],
        // External tools ride the READ surface (`allReadTools` appends
        // `inv.externalTools` to the internal set), so in practice this comes
        // from `read`. Both are concatenated anyway rather than assuming that:
        // if a future surface offers an external tool, the gate must see it.
        externalConnections: [...read.externalConnections, ...propose.externalConnections],
        review,
    };
}
