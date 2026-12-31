/**
 * Agentic workflow engine (Epic Agentic 1A) — the orchestration layer over the
 * MCP tools.
 *
 * THE LOAD-BEARING PROPERTY: an agentic workflow does MANY steps, some of which
 * PROPOSE writes. Every write STILL routes through the propose-not-commit
 * approval queue (`runProposeTool` → `createAgentProposal`) — the engine can
 * commit nothing a single MCP tool couldn't. Multi-step ≠ multi-privilege. The
 * engine adds orchestration + checkpoints + guardrails, NOT new authority.
 *
 * Steps execute SYNCHRONOUSLY until the run either completes or hits a
 * HUMAN_CHECKPOINT (→ AWAITING_APPROVAL) — where it PAUSES until a human calls
 * `resumeWorkflowRun`. Every step is an append-only `WorkflowStep` record + a
 * hash-chained audit entry. All tool calls run in the SAME tenant/RLS/permission
 * context as the MCP tools (inherited, not reinvented).
 *
 * "Inherited, not reinvented" is enforced rather than asserted: each execution
 * resolves an `McpInvocation` through `resolveMcpInvocation` — the same builder
 * `/api/mcp` uses — and every step runs on it, so an engine step gets the
 * principal-narrowed context, the per-tool permission check and the
 * deny-by-default tool allowlist that a direct tool call gets. Without that,
 * orchestration would be a way around the allowlist, which is the one thing this
 * engine promises it is not. (A resume re-enters `executeFrom` and therefore
 * re-resolves, so every settled term is re-read across a human checkpoint.)
 *
 * THE CONTEXT IS THE AGENT'S MEMORY, AND IT IS CHAINED. `contextJson`
 * accumulates across steps and every later step reads its instructions out of
 * it, so a value that got in once shapes behaviour long after the interaction
 * that produced it (OWASP ASI06). It is encrypted at rest, which protects
 * confidentiality and says nothing about whether the blob is the one the
 * previous step wrote. So every read validates the envelope against a schema
 * AND verifies a SHA-256 link against `WorkflowRun.contextHash`, and every
 * write re-seals — see `@/lib/agentic/context-integrity`. Any failure HALTS the
 * run (FAILED + the integrity code, an audit row and a metric). Nothing here
 * repairs, coerces or truncates: the executor previously swallowed a JSON parse
 * error and carried on with `{ input: {}, outputs: {} }`, which is a silent
 * memory reset — the worst available outcome and the one this closes.
 *
 * A TOOL RESULT'S PROVENANCE IS READ, NOT DROPPED. `runReadTool` labels every
 * payload with what it is made of and appends that label as a SECOND MCP
 * content block, so `content[0]` stays the exact JSON an external agent parses.
 * This engine used to take `content[0]` and return — so the tagging worked for
 * external clients and did nothing for the surface the product actually runs.
 * `parseToolResult` now returns both halves, the payload still goes into the
 * context unchanged, and the label lands on the step's audit row. It is
 * fail-closed: an absent, unreadable or unrecognised envelope reads as
 * `THIRD_PARTY_INGESTED`.
 *
 * REVOCATION IS CHECKED AT THE TOOL BOUNDARY, NOT AT DISPATCH. `authorizeToolCall`
 * re-reads the credential's live state before EVERY step's tool call, so revoking
 * a key stops a run already in flight at its next step. A status code cannot tell
 * that design from one that checks only at dispatch — both refuse the next
 * request — so the property is tested as "no further tool executed after the
 * revoke", with a spy on the tool itself.
 */
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { tenantRefusesSideDoor } from '@/lib/edition/tenant-edition';
import { createHash } from 'node:crypto';
import { WorkflowRunStatus } from '@prisma/client';

import { runInTenantContext, runInGlobalContext, type PrismaTx } from '@/lib/db/rls-middleware';
import { initiatorAuthority } from '@/app-layer/context-system';
import { keyAuthorityFromScopes } from '@/lib/auth/api-key-auth';
import { resolveApiKeyModuleAuthority } from '@/lib/auth/api-key-modules';
import type { PermissionSet } from '@/lib/permissions';
import {
    intersectPermissionSets,
    intersectPermissions,
    lowerRole,
} from '@/lib/agentic/agent-authority';
import { enqueue } from '@/app-layer/jobs/queue';
import { agentRunExecuteJobId } from '@/app-layer/jobs/agent-run-job-id';
import {
    failRun,
    MODULE_STOP_MESSAGE,
    OPERATOR_ABORT_MESSAGE,
    readRunSettlementState,
} from '@/lib/agentic/drivers/run-settlement';
import { isLiveRunStatus, LIVE_RUN_STATUSES, type ConcurrencyLimit } from '@/lib/agentic/run-concurrency';
import { parseEnumListFilter } from '@/app-layer/domain/list-filter';
import { assertCanRead, assertCanWrite } from '@/app-layer/policies/common';
import { runsWithheldFrom } from '@/app-layer/services/personal-run-text';
import { assertRunShown, isRunHidden, readShownRuns, withoutClosedProposals } from '@/app-layer/usecases/module-record-visibility';
import { withholdStepText } from '@/lib/agentic/run-step-projection';
import { badRequest, notFound, forbidden, staleData } from '@/lib/errors/types';
import { appendAuditEntry, appendAuditEntryOrQueue } from '@/lib/audit';
import { assertRunStartNotByExchangeOnlyKey, enforceMcpCapability } from '@/lib/mcp/auth';
import { runReadTool } from '@/lib/mcp/tools/registry';
import { runProposeTool } from '@/lib/mcp/tools/propose-tools';
import { getWorkflowDefinition } from '@/lib/agentic/workflow-registry';
import { auditNarrativeWorkflow } from '@/lib/agentic/workflows/audit-narrative';
import { assertEngineRunsProfiles, resolvePinnedRunDefinition, resolveRunDefinition } from './agent-profile-runs';
import { isProfileRunKey, type ProfileTrigger } from '@/lib/agentic/agent-profile';
import { isApprovalExpired } from '@/lib/agentic/approval-window';
import { evaluateAgentRegistration } from '@/lib/agentic/agent-registration-gate';
import { agentEntraIdentityRunRefusal, RUN_REFUSAL_MESSAGE } from './agent-entra-identity';
import {
    provenanceOfToolResult,
    UNTRUSTED_PROVENANCE,
    type ContentProvenance,
} from '@/lib/agentic/content-provenance';
import { pinFromCard } from '@/lib/agentic/policy-card-pin';
import { loadPolicyCardInForce } from '@/lib/agentic/policy-card-store';
import {
    RESIDENCY_SELECT,
    residencyTermsFrom,
    flueOpeningModels,
    type FlueOpeningModels,
} from '@/lib/agentic/flue/model-selection';
import { canonicalJson } from '@/lib/canonical-json';
import { SkillLoadError } from '@/lib/agentic/flue/skills';
import { resolveRunSkillMount } from '@/lib/agentic/flue/skills/tenant-mount';
import { pinForRow, type MountedSkillPin } from '@/lib/agentic/flue/skills/mount-gate';
import { resolveDriverForRun } from '@/lib/agentic/agent-driver-policy';
import { pausedSkillAmong } from '@/lib/agentic/module-skill-brake';
import { assertWithinMonthlyBudget } from '@/lib/agentic/monthly-budget-policy';
import { assertWithinAgentBudget, assertWithinWorkspaceBudget, readAgentMonthlyBudget } from '@/lib/agentic/run-budgets-policy';
import {
    assertWithinConcurrencyCap,
    assertConcurrencyUnderLock,
} from '@/lib/agentic/run-concurrency-policy';
import { trackInFlightRun, untrackInFlightRun } from '@/lib/agentic/in-flight-runs';
import {
    claimRunLease,
    keepRunLease,
    releaseRunLease,
    runLeaseLost,
    RunLeaseLostError,
    type RunLeaseTiming,
} from '@/lib/agentic/run-lease';
import {
    recordAgentRunStarted,
    recordAgentRunSettled,
} from '@/lib/observability/metrics';
import { getRunRow } from '@/lib/agentic/drivers/run-store';
import {
    anchorSegment,
    closeCheckpointForRun,
    pauseRetriedSegment,
    segmentMadeCalls,
    settleCheckpointInTx,
} from '@/lib/agentic/drivers/checkpoint-store';
import { PAUSED_SESSION_RESUME_WINDOW_MS } from '@/lib/agentic/managed-agents/session-ledger';
import {
    readWaitingDeferral,
    readWaitingDeferralsForRuns,
    settleOpenDeferrals,
    settleOpenDeferralsInTx,
} from '@/lib/agentic/drivers/deferral-store';
import { decideCheckpointOnResumeInTx } from './workflow-run-deferrals';
import { recordDecisionOutcome, recordRunDecisionsUnreviewed } from '@/app-layer/ai/decision-log';
import { logger } from '@/lib/observability/logger';
import { captureReviewAttributionAfterRun } from './agent-harness-attribution';
import { captureAuditNarrativeAfterRun } from './audit-workpaper-narrative';
import { selectRunDriver, requestedDriver } from '@/lib/agentic/drivers';
import { managedAgentsDecisionFor } from '@/lib/agentic/agent-switches-policy';
import { managedAgentsOffError, managedAgentsOffMessage } from '@/lib/agentic/managed-agents-switch';
import type { RunDriverOutcome } from '@/lib/agentic/drivers';
import { isReasoningEngine, recordedModeOf, segmentRecoveryOf, type AgentDriver } from '@/lib/agentic/agent-driver';
import { readRecordedRunDriver, readRecordedRunDrivers } from '@/lib/agentic/agent-driver-stored-mode';
import {
    estimateTokens,
    type WorkflowContext,
    type WorkflowDefinition,
} from '@/lib/agentic/workflow-types';
import {
    createRunBudget,
    ENGINE_RUN_CAPS,
    resolveRunCaps,
    RUN_CAP_KINDS,
    type RunBudget,
    type RunCapHalt,
} from '@/lib/agentic/run-caps';
import {
    ContextIntegrityError,
    describeContextHalt,
    openSealedContext,
    sealContext,
    type OpenedContext,
} from '@/lib/agentic/context-integrity';
import {
    recordAgenticFanOutHalt,
    recordAgenticMemberFailure,
    recordAgentRunCapHalt,
    recordAgentRunCapUtilisation,
    recordWorkflowContextBytes,
    recordWorkflowContextIntegrityHalt,
} from '@/lib/observability/metrics';
import {
    describeFailure,
    isAgenticFatal,
} from '@/lib/agentic/failure-isolation';
import type { A2aInboundOrigin, RequestContext } from '@/app-layer/types';
import { readHeldModules } from '@/lib/server/module-grants.server';
import { isPersonContext } from '@/app-layer/request-context-kind';
import { claimWorkIqAtAdmission, runMayClaimWorkIq } from '@/app-layer/usecases/agent-365-work-iq';
import { guardUntrustedInput, assertNoReviewRequired } from '@/app-layer/ai/guard';

// ─── Public API ─────────────────────────────────────────────────────

export interface StartWorkflowResult {
    runId: string;
    status: string;
    workflowKey: string;
    /**
     * How many steps FAILED and were isolated (see `continueOnFailure`).
     *
     * On the result rather than left to a query, because a batch that does not
     * say how many members failed is a batch that reports a partial pass as a
     * clean one. Zero is the ordinary answer and the common case; anything else
     * means this run reasoned over less than its definition asked for.
     */
    stepFailures: number;
}

/**
 * Start a workflow run. Run creation requires the `mcp:orchestrate` capability
 * for API-key callers (strictly more privileged than `mcp:propose`); human
 * callers require write permission. Executes synchronously until completion or
 * the first HUMAN_CHECKPOINT.
 */
/**
 * The STRING VALUES of a run input, joined — what an injection scanner should
 * read.
 *
 * Values only. Keys and JSON punctuation are developer-controlled and never
 * reach the model as content, so `JSON.stringify` would hand the scanner
 * material no prompt ever contains and score it as though it did.
 *
 * The same shape as `guardSubject` in `ai/identity-match/match-state-builder`,
 * deliberately NOT imported: that one is typed to `MatchState` and belongs to
 * a different domain, and widening its surface for a second caller is how a
 * helper becomes a shared dependency nobody owns — the argument
 * `entra-id/entitlement.ts` makes about `graphErrorCode` duplicating
 * `provisioner.ts`'s `bodyOf`. If a third caller appears, lift it to the guard
 * module, which is where "flatten a payload for scanning" belongs.
 */
function scannableInput(input: Record<string, unknown>): string {
    const out: string[] = [];
    const walk = (node: unknown): void => {
        if (typeof node === 'string') {
            out.push(node);
            return;
        }
        if (Array.isArray(node)) {
            for (const item of node) walk(item);
            return;
        }
        if (node !== null && typeof node === 'object') {
            for (const value of Object.values(node)) walk(value);
        }
    };
    walk(input);
    return out.join('\n');
}

async function assertEditionAdmitsAgentRuns(ctx: RequestContext): Promise<void> {
    if (await tenantRefusesSideDoor({ tenantId: ctx.tenantId }, 'agent-run')) {
        throw forbidden('Agent runs are not part of Infleqt Audit.', { reason: NOT_IN_EDITION });
    }
}

/**
 * Refuse a run whose definition declares `requiredInput` keys the caller did
 * not supply (#3600).
 *
 * BLANK COUNTS AS MISSING, and that is the point rather than a nicety. The
 * production defect this exists for supplied no key at all; the workflow then
 * substituted `''` to satisfy its own `string` type, and `''` is exactly the
 * value the two downstream tools disagree about — rejected by
 * `find_coverage_gaps`, read as "no key given" by `get_framework_status`, which
 * answers a different question entirely. A check that admitted `''` or `'   '`
 * would let the same wrong-scope read back in through the front door.
 *
 * A NON-STRING is missing too. `{ frameworkKey: 42 }` cannot name a framework,
 * and admitting it would push the type error down to the same tool validator
 * this check exists to stay out of.
 *
 * Reports EVERY missing key, not the first. A caller fixing one at a time
 * learns the shape of the request one round trip at a time.
 */
export function assertRequiredInputPresent(
    def: Pick<WorkflowDefinition, 'key' | 'requiredInput' | 'validateInput'>,
    input: Record<string, unknown>,
): void {
    const missing = (def.requiredInput ?? []).filter((k) => {
        const v = input[k];
        return typeof v !== 'string' || v.trim() === '';
    });
    if (missing.length > 0) {
        throw badRequest(
            `Workflow ${def.key} requires a non-empty ${missing.join(', ')}. ` +
                `Supply ${missing.length === 1 ? 'it' : 'them'} in the run input.`,
        );
    }
    // Present is not readable (#5182): a definition that can tell a malformed
    // value refuses it here, before the row, on every engine.
    const refusal = def.validateInput?.(input) ?? null;
    if (refusal !== null) throw badRequest(`Workflow ${def.key} cannot read its input: ${refusal}`);
}

export async function startWorkflowRun(
    ctx: RequestContext,
    workflowKey: string,
    input: Record<string, unknown> = {},
    opts: {
        /**
         * The `AutomationExecution` that fired the rule that caused this run
         * (#3537). Omitted for a human- or credential-started run, which has
         * no parent — and inventing one would put a fiction in the column.
         *
         * A separate options bag rather than a fourth positional: `input` is
         * already a defaulted object, and a fifth caller passing the cause in
         * the input's place is a mistake the compiler cannot see.
         */
        parentExecutionId?: string | null;
        /**
         * THIS RUN NEEDS ONLY READ AUTHORITY (#3868 step 2, owner decision
         * 2026-10-22).
         *
         * Starting a run normally asserts WRITE, which is right for every
         * caller that existed before: an automation rule, a recertification
         * pass, an audit narrative. It is wrong for a person asking a question,
         * and the contradiction was found by an integration test rather than by
         * reading — five unit suites mock this function, so none of them could
         * see it. A READER could not start a run at all, while ADR 0004 had
         * determined by test that the answer cannot exceed the asker's own
         * reach and both routes were gated reader-level.
         *
         * VERIFIED, NOT TRUSTED. The claim is refused below unless the resolved
         * definition actually declares `readOnly: true` — so a caller cannot
         * claim read authority for a workflow that can propose. That check is
         * the whole safety of this option: without it the flag would be a way
         * to ask for less authority than the work requires.
         */
        readOnlyAuthority?: boolean;
        /**
         * THE TRIGGER a profile run is started by (Step 2c, #4150; #5367). A
         * profile key is admitted only when this names a trigger its version
         * allows (`resolveRunDefinition`): `'TEST_RUN'` from the Test-run
         * usecase (which alone also admits a Test-run key and a SUBMITTED
         * version), `'ASK'` from `startInteractiveRun`, `'AUTOMATION'` from the
         * `agent-invoke` dispatcher, `'MESSAGE'` from the Teams and Outlook
         * endpoint, `'DELEGATION'` from a module's request
         * (`startModuleAgentRun`). Ignored for a registered workflow key
         * but one: the ad-hoc question is refused a start that names no
         * trigger and is no A2A delivery (#5304).
         * The generic start route passes none, so it starts no profile
         * (`PROFILE_TRIGGER_REQUIRED`), no Test-run key and no ad-hoc question
         * (`AD_HOC_QUESTION_USE_QUESTIONS_ROUTE`).
         */
        profileTrigger?: ProfileTrigger;
        /**
         * Runs in the transaction that writes the run's row, right after it.
         * What it writes commits with the run or not at all, and when it throws
         * there is no run: how a module's request is given its run exactly once
         * (`startModuleAgentRun`), with no moment in which one exists that
         * nothing names. It is also where the module's group is held to its
         * budget, over the month `startedAt` lies in.
         */
        withRunRow?: (db: PrismaTx, runId: string, startedAt: Date) => Promise<void>;
    } = {},
): Promise<StartWorkflowResult> {
    // Infleqt Audit has no agents (0H). Every start passes here — a person, a
    // key, an automation rule, a scheduled dispatcher, an A2A delivery — so a
    // workspace switched to that edition with agents already registered starts
    // none of their runs. Before anything else, so nothing is written.
    await assertEditionAdmitsAgentRuns(ctx);
    if (ctx.apiKeyId) {
        enforceMcpCapability(ctx, 'orchestrate');
        // A key that requires the exchange starts no run (#5004): every tool
        // call a run makes carries no audience, so the engine would be the way
        // around the requirement. Before the row exists, so nothing is written.
        await assertRunStartNotByExchangeOnlyKey(ctx, { method: 'POST', path: `agent run ${workflowKey}` });
    } else if (opts.readOnlyAuthority) {
        // The narrowed assert. Its claim is checked against the definition a
        // few lines down, before anything else happens.
        assertCanRead(ctx);
    } else {
        assertCanWrite(ctx);
    }

    // A registered workflow, or an APPROVED agent profile version compiled
    // into one, read inside the caller's tenant (Step 1a, #4143). Any key that
    // does not ask for a profile resolves exactly as the registry lookup did,
    // and is refused as `Unknown workflow` when the registry has nothing.
    const { def } = await resolveRunDefinition(ctx, workflowKey, { trigger: opts.profileTrigger });

    // THE CARVE-OUT, VERIFIED. Deliberately here and not above: keeping the
    // authority check first means an unauthorised caller still cannot learn
    // whether a workflow key exists. Nothing happens between the two but the
    // definition lookup — a registry read, or for a profile key one read
    // inside the caller's own tenant, and no side effect — so a caller that
    // claimed read authority for a propose-capable workflow passes the first
    // check and gains nothing from it.
    if (opts.readOnlyAuthority && def.readOnly !== true) {
        throw forbidden(
            `read_only_authority_requires_a_read_only_workflow: ${workflowKey} does not declare ` +
                'readOnly, so it may be offered the propose surface and starting it needs write ' +
                'authority. A caller cannot ask for less authority than the work requires.',
        );
    }

    // PRE-FLIGHT: the inputs this definition cannot run without (#3600).
    //
    // Here, beside `Unknown workflow` above, because it is the same class of
    // refusal — the request does not make sense against this definition — and
    // because it must cost nothing: a malformed request should not consume the
    // tenant's monthly budget check, a concurrency slot, or a scanner call.
    //
    // It is also ABOVE `createSealedRun` for the reason the budget pre-flight
    // states below: a refusal after the row exists leaves a RUNNING run that
    // nothing will advance. A missing required input used to produce the FAILED
    // variant of the same mistake — a row that burned tokens and died inside a
    // tool validator two steps later. See `WorkflowDefinition.requiredInput`
    // for the 7 production runs that did exactly that.
    assertRequiredInputPresent(def, input);

    // PRE-FLIGHT: the tenant's monthly token budget.
    //
    // Here, and not one line later. Every per-run cap in `run-caps.ts` bounds a
    // SINGLE run and halts it at the boundary; nothing accumulates across runs,
    // so a tenant can stay inside every per-run cap and still spend without
    // limit by starting more of them. This is the only axis that spans runs and
    // it is checked where a run starts and never during one. This is the cheap
    // early refusal; the exact one, which counts what live runs may still use,
    // is `assertWithinWorkspaceBudget` in the transaction that creates the row.
    //
    // It sits ABOVE `createSealedRun` deliberately: a refusal after the row
    // exists leaves a RUNNING run nothing will ever advance, which the
    // `agentic-run-settlement` sweep would later reap as a crashed executor —
    // a refusal wearing the costume of an outage.
    //
    // No-ops for every tenant that has not configured a budget, which is all of
    // them until somebody sets one: a NULL column short-circuits before the
    // aggregate runs.
    const workspaceBudget = (await assertWithinMonthlyBudget(ctx)).budgetTokens;

    // THE SECOND AXIS: how many runs may execute AT ONCE (#3484).
    //
    // The budget above bounds spend over a MONTH, and ten runs at once cost it
    // the same as ten runs over ten hours — so a tenant well inside its budget
    // could start runs until the BullMQ worker pool was the limit, and that
    // pool is shared across tenants. One tenant's burst was everybody else's
    // queue depth.
    //
    // This is the EARLY, cheap refusal; it is not the exact one. Two requests
    // that both read "2 in flight, cap 3" both pass here. The exact gate is
    // `assertConcurrencyUnderLock`, inside the transaction that inserts the
    // run row, where a per-tenant advisory lock serialises concurrent starts.
    //
    // A tenant that has not configured a cap is held to the deployment's
    // (`DEFAULT_CONCURRENT_RUNS`), which is about runs that ask a model.
    const concurrencyLimit = await assertWithinConcurrencyCap(ctx, isReasoningEngine(requestedDriver(def)));

    // PRE-FLIGHT: the run's own input, scanned for prompt injection (#3468).
    //
    // Residual F5 of the Flue integration plan. Point 04 sandwiched every model
    // call — `guardUntrustedInput` on tenant content before prompt assembly,
    // `guardEgress` on model output and on proposed tool args — and the one
    // path it never covered was the input the run is STARTED with, which
    // reaches prompt assembly with nothing between it and the model.
    //
    // ── WHY BOTH ARMS REFUSE HERE, WHERE POINT 04 PARKS ────────────────────
    //
    // Mid-run, `flag` forces AWAITING_APPROVAL: the run exists, so parking it
    // is the natural move and a human decides. At the START there is nothing
    // to park. Creating a RUNNING row for input we have already decided to
    // distrust, purely so it can be parked, would invert this function's own
    // rule — the budget check above says a refusal after the row exists is "a
    // refusal wearing the costume of an outage". So both arms refuse, before
    // the row, and the caller gets a typed `forbidden` naming the rule ids.
    //
    // `assertNoReviewRequired` covers `flag` AND `block` (`reviewRequired` is
    // true for both), which is the same composition `usecases/assistant.ts`
    // applies to a user's question at its own door.
    //
    // ── WHAT THIS DOES NOT PROVE ──────────────────────────────────────────
    //
    // That the scanner catches any particular shape. #3466 measures the
    // injection scanner passing 11 of 13 hostile cases, three of them the
    // corpus's own, and that is the 6d lane's to fix. This is the WIRING: the
    // run's input now reaches the scanner and a non-clean verdict stops the
    // run from being created. A green test here is not evidence the guard is
    // accurate, and the test says so in as many words.
    assertNoReviewRequired(
        await guardUntrustedInput(ctx, scannableInput(input), {
            source: `workflow-run-input:${workflowKey}`,
        }),
    );

    const context: WorkflowContext = { input, outputs: {} };

    // WHICH VERSION of this agent's policy card the run opens under. Resolved
    // BEFORE the row is written, because the pin is write-once at the database
    // and a row inserted without it can only ever be filled in by the one
    // NULL → value transition the trigger still permits — which a later segment
    // would have to remember to make.
    //
    // It is the version at the START. A run re-resolves its invocation after
    // every human checkpoint, so a run spanning a card edit is authorized under
    // the newer card for its later segments, and each call's own audit row
    // carries the version that decided it. This column answers the question
    // those rows cannot once the card has moved on: what did this run open
    // under.
    //
    // The same card says how many tokens the run may use at most, which the row
    // keeps (`tokenCap`): what the monthly budgets of its agent and its module's
    // group count it at while it lives (`run-budgets.ts`).
    const openingCard = ctx.agentId ? await loadPolicyCardInForce(ctx.tenantId, ctx.agentId) : null;
    const policyCardVersion = pinFromCard(openingCard);
    const tokenCap = resolveRunCaps(openingCard?.value ?? null).TOKENS.limit;

    // WHICH ENGINE executes this run. Resolved here, beside the card pin,
    // because both are properties of the run's OPENING — the question is "what
    // did this run start under", and both answers stop being recoverable once
    // the configuration moves on.
    //
    // `DRIVER_IMPLEMENTED.flue` has been TRUE since #2770 flipped it. This
    // comment said it was false — written when it was, and left behind when it
    // stopped being — so a reader checking why every run came out `static` was
    // sent to the wrong term.
    //
    // It then decayed the same way a second time, inside the correction (#3469):
    // it said the answer was `static` because NO registered WorkflowDefinition
    // sets `driver`. Definitions DO set it, and a count of them decays too —
    // this comment said "two" and was wrong again within weeks (residual F12) —
    // so it names the two places to look rather than a number: registered
    // workflows under `src/lib/agentic/workflows/` that ask for `flue`, and
    // every compiled agent profile, which `agent-profile-runs.ts` builds asking
    // for `tool-runner`. `grep "driver: '" ` over those two finds them all.
    //
    // THREE terms decide it, all fail-closed, and the definition's request is
    // only the first: `selectRunDriver` requires the DEFINITION to ask for the
    // engine; `resolveDriverForRun` requires the deployment to permit it (the
    // engine's own env switch, which may leave the Tool Runner to the
    // workspace's organization, AND the per-tenant choice); and for any
    // reasoning engine the register must vouch for the run below. A `static`
    // outcome means one of the three said no, and which one is the question
    // worth asking — `driverDecision.reason` carries the answer for the
    // deployment half.
    //
    // The decision is resolved and recorded regardless, and that is deliberate
    // — a seam whose first exercise is the diff that also makes it
    // load-bearing has never been observed working. This one is observable
    // from the run's audit entry before it can change any behaviour.
    const driverDecision = await resolveDriverForRun(ctx.tenantId, {
        requestId: ctx.requestId,
        workflowKey,
    });

    // WHAT WILL ACTUALLY WALK IT, which is not the same question.
    //
    // `driverDecision.driver` is what the deployment PERMITS. The definition
    // also gets a say, and `selectRunDriver` resolves any disagreement — and
    // any driver with no implementation — back to static. Recording the
    // permitted value as "which engine walked this run" is therefore a claim
    // about a different thing.
    //
    // That used to be harmless "only because both answers are always `static`".
    // They are not: with definitions asking for `flue` and every agent profile
    // asking for `tool-runner`, permitted and chosen can differ on a real run,
    // which is precisely when conflating them would misreport which engine did
    // the work. Both are bound separately below and the audit entry takes the
    // CHOSEN one.
    //
    // Resolved here, before the audit write, because the entry is appended
    // before the walk begins and a hash-chained row cannot be corrected
    // afterwards. `selectRunDriver` is pure, so asking it twice — once here,
    // once inside `executeFrom` — costs nothing and cannot disagree.
    // Both bound to locals rather than called inside the audit payload. The
    // values are the closed `AgentDriver` union either way; what changes is
    // that `no-raw-prompt-logging` can READ an identifier and cannot open a
    // call, so spelling the call at the sink buys four un-analysable holes in a
    // guard whose whole design is that its blind spots are counted.
    const requested: AgentDriver = requestedDriver(def);
    const chosenDriver: AgentDriver = selectRunDriver(def, driverDecision.driver).driver;

    // AN AGENT PROFILE RUNS ONLY ON AN ENGINE THAT RUNS PROFILES (Step 1a,
    // #4143): one that renders the pinned instructions as the operator's own
    // block and offers only the profile's tools. Here, as soon as the engine is
    // known and before the run row exists, so the refusal leaves nothing behind
    // and names its reason. Only the Tool Runner runs a profile (`runsProfiles`,
    // since #4150); Flue stays false by the owner's decision of 2026-10-26, and
    // the static engine cannot. A version carrying a drawn flow runs only on an
    // engine that performs every step it draws (Phase 5 of
    // `docs/ai-architecture/langflow.md`; `PROFILE_FLOW_NOT_RUNNABLE`).
    if (def.profile) assertEngineRunsProfiles(chosenDriver, def.profile);

    // ── A FLUE RUN MUST BE VOUCHED FOR BY THE REGISTER ──────────────────────
    //
    // Plan point 1: "A Flue run must resolve an ACTIVE RegisteredAgent and
    // stamp WorkflowRun.agentId." The stamp was here; the resolve was not, and
    // nothing else on this path supplied it — the route calls getTenantCtx and
    // then this function, and `planFlueRun` refuses only on driver, steps and
    // model. So a key bound to a SUSPENDED or RETIRED agent, or a signed-in
    // human with no binding at all, could start a reasoning loop.
    //
    // The human case is the worse one: with `ctx.agentId` null,
    // `buildMcpInvocation` leaves `grantedTools` null, which is NO ALLOWLIST
    // TERM — the deny-by-default tool list is keyed on the registered agent,
    // so an unbound caller skips it rather than being narrowed by it.
    //
    // UNCONDITIONAL, and deliberately stricter than `assertRegisteredAgent`.
    // That helper honours the tenant's `requireRegisteredAgent` toggle, which
    // is right for an MCP call: an unbound caller there still carries the
    // key's own scopes. A Flue run is an autonomous loop that chooses its own
    // tool calls, so "this tenant has not switched enforcement on" is not a
    // reason to let one start unvouched. `standing === 'vouched'` means
    // resolved AND ACTIVE; every other standing refuses here.
    //
    // ABOVE `createSealedRun`, for the reason the budget check above it is:
    // a refusal after the row exists leaves a RUNNING run nothing will
    // advance, which the reaper later reports as a crashed executor — a
    // refusal wearing the costume of an outage.
    //
    // The agent's own monthly budget comes with the same read; it is held to in
    // the transaction that creates the row. A run of another engine that acts as
    // an agent asks for it alone, and a run of no agent has none.
    let agentBudget: number | null = null;
    if (isReasoningEngine(chosenDriver)) {
        const gate = await evaluateAgentRegistration(ctx);
        agentBudget = gate.monthlyTokenBudget ?? null;
        if (gate.standing !== 'vouched') {
            throw forbidden(
                `flue_requires_registered_agent: a Flue run must be started by an ACTIVE ` +
                    `registered agent (standing: ${gate.standing}). The reasoning loop's tool ` +
                    `allowlist is keyed on the register, so an unvouched run would have none.`,
                { reason: 'AGENT_NOT_VOUCHED' },
            );
        }
    } else if (ctx.agentId) {
        agentBudget = await readAgentMonthlyBudget(ctx.tenantId, ctx.agentId);
    }

    // ── AN AGENT REGISTERED WITH MICROSOFT AGENT 365 ANSWERS TO ENTRA (#6337) ──
    //
    // Owner decision 3 (2026-12-12): an agent whose Entra agent identity the
    // customer's directory reports disabled, deleted or unreadable does not
    // run. An agent nobody registered with Agent 365 is not read at all. Above
    // `createSealedRun`, for the reason the checks above give: a refusal after
    // the row exists leaves a RUNNING run nothing advances.
    {
        const entraRefusal = await agentEntraIdentityRunRefusal(ctx.tenantId, ctx.agentId);
        if (entraRefusal) throw forbidden(RUN_REFUSAL_MESSAGE[entraRefusal], { reason: entraRefusal });
    }

    // ── WHAT THIS RUN WILL BE TAUGHT, PINNED BEFORE ITS ROW EXISTS (#3666) ──
    //
    // A Flue run mounts the skills its definition declares; a static run mounts
    // none, and records the empty list rather than NULL, because "mounted
    // nothing" and "predates the pin" are different facts. Resolving here also
    // applies the mount gate and the text scan: a skill that has no passing
    // evaluation record, or that the scan refused, stops the run BEFORE its row
    // is written — the reason the registration check above sits here too.
    //
    // A Flue run in this tenant also mounts the tenant's OWN approved skills
    // that name this workflow (#3680), through the same gate, and pins them
    // beside the repository's, marked `origin: 'tenant'`.
    const mountedSkills = isReasoningEngine(chosenDriver) ? await pinSkillsOrRefuse(ctx, def) : [];

    // ── WHICH MODELS, BY ROLE, THE RUN OPENS UNDER (D-L3-1) ─────────────────
    //
    // A Flue run's supervisor (the run) and worker (its subagents) may run on
    // different models. Both answers go into the opening entry beside `driver`
    // and `policyCardVersion`, for the same reason: the entry is hash-chained
    // and written before the walk, and "which model reasoned for this run" is
    // asked long after the configuration has moved on. Resolved under the
    // same residency terms the driver then resolves with.
    //
    // A COMPARISON with 'flue', not `isReasoningEngine`: the specifiers are the
    // Flue engine's own (`inflect-external/…`); the Tool Runner names its model
    // by profile tier and has no delegates. Read before the row exists, so a
    // failed read leaves nothing behind. Every other driver's entry records
    // the four keys as null.
    const openingModels = chosenDriver === 'flue' ? await readFlueOpeningModels(ctx) : null;

    // Row + first chain link (seq 0, prev null), one transaction. An `input`
    // already over the size cap fails here and no run is created.
    //
    // The pins are passed IN rather than resolved inside: `createSealedRun` owns
    // the seal, not the authority question, and both pins have to be resolved
    // before the row exists because they are write-once at the database.
    const run = await createSealedRun(
        ctx, workflowKey, context, policyCardVersion, chosenDriver, concurrencyLimit,
        opts.parentExecutionId ?? null, mountedSkills,
        def.profile ? { versionId: def.profile.versionId, instructionsHash: def.profile.instructionsHash } : null,
        runMayClaimWorkIq(ctx, opts),
        { tokenCap, workspaceBudget, agentBudget },
        opts.withRunRow,
    );

    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'WorkflowRun',
        entityId: run.id,
        action: 'WORKFLOW_RUN_STARTED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            workflowKey,
            agentId: ctx.agentId ?? null,
            // The pin, in the trail as well as on the row. The row can be
            // deleted with its tenant; the hash-chained entry is what survives.
            policyCardVersion,
            // …and WHAT IT WAS TAUGHT, as a digest over the row's pin rather
            // than the pin itself. The trail then binds the write-once column:
            // an auditor recomputes SHA-256 over the canonical JSON of
            // `mountedSkills` and compares. A digest also keeps the payload a
            // shape `no-raw-prompt-logging` can read; the list, as an
            // identifier, is a field bag it cannot.
            mountedSkillCount: mountedSkills.length,
            mountedSkillsDigest: createHash('sha256').update(canonicalJson(mountedSkills.map(pinForRow))).digest('hex'),
            // Which engine walked this run, and — when it was not the one
            // configured — why not. In the hash-chained trail rather than only
            // in a log line, because "which engine executed this" is a question
            // an incident review asks about a run that has long since finished,
            // and log retention is not the audit trail's retention.
            // THREE facts, because a single one cannot explain an engine
            // choice, and the gaps between them are what an incident review is
            // actually asking about:
            //
            //   driverRequested — what the DEFINITION asked for
            //   driverAllowed   — what the DEPLOYMENT permits (env ∧ tenant ∧
            //                     implemented), with `driverReason` naming why
            //                     when it is not what was configured
            //   driver          — what actually WALKED the run
            //
            // A definition cannot widen its own authority, so `driver` is the
            // intersection and never more than either. Recording only the
            // permitted value — which is what this entry used to do — answers
            // "what was this tenant allowed" under a key that says "which
            // engine walked this run", and those diverge the moment a
            // definition asks for something it cannot have.
            driverRequested: requested,
            driverAllowed: driverDecision.driver,
            driverReason: driverDecision.reason,
            driver: chosenDriver,
            // Both roles' models (D-L3-1). NULL on an engine that resolves no
            // Flue model (static; the Tool Runner names its own by tier) —
            // the question was asked and the answer is "none", which is
            // written as a value rather than an absent key so every entry has
            // the same shape.
            modelSupervisor: openingModels?.modelSupervisor ?? null,
            modelWorker: openingModels?.modelWorker ?? null,
            modelWorkerBasis: openingModels?.modelWorkerBasis ?? null,
            modelRefusal: openingModels?.modelRefusal ?? null,
        },
        metadataJson: { apiKeyId: ctx.apiKeyId ?? null, agentId: ctx.agentId ?? null },
    }).catch(() => undefined);

    // ── WHERE THE RUN ACTUALLY EXECUTES ─────────────────────────────────────
    //
    // Flue runs go to the WORKER; static runs stay in the request.
    //
    // Not symmetry for its own sake. A static run is a walk over a
    // hand-written step array with no model call in it — bounded by
    // `ENGINE_CAPS.MAX_STEPS`, deterministic, and finished well inside a
    // request. A Flue run is a reasoning loop: it decides for itself how many
    // tools to call and how long to keep going, and the plan is explicit that
    // it belongs in the worker, "never the web tier". The worker also already
    // has the shutdown drain, which is what makes a SIGTERM mid-run survivable.
    //
    // Moving BOTH would change the contract of every existing run — the route
    // returns a terminal status today — for no benefit the static engine needs.
    if (isReasoningEngine(chosenDriver)) {
        // ONE JOB PER SEGMENT (#5854): named by the run and its start, so a
        // second enqueue of this segment is a duplicate BullMQ drops. See
        // `agentRunExecuteJobId`.
        // `segment` names it in the payload too (#5854 item 3), so a retry of
        // it can tell itself from its first attempt.
        await enqueue('agent-run-execute', { tenantId: ctx.tenantId, runId: run.id, segment: run.startedAt.getTime() }, {
            jobId: agentRunExecuteJobId(run.id, run.startedAt),
        });
        // RUNNING is what `createSealedRun` wrote (the column's default), and
        // it is reported rather than a synthesised QUEUED. The reaper already
        // understands a RUNNING row that stops moving; a new enum value would
        // have to be learned by every reader — list page, reaper, breaker —
        // to mean something the existing one already covers.
        return { runId: run.id, status: 'RUNNING', workflowKey, stepFailures: 0 };
    }

    const { status, stepFailures } = await executeFrom(
        ctx,
        run.id,
        def,
        0,
        Date.now(),
        driverDecision.driver,
    );
    return { runId: run.id, status, workflowKey, stepFailures };
}

/** The named refusal a non-person caller gets from `resumeWorkflowRun` (#5368). */
export const RESUME_REQUIRES_PERSON = 'agent_run_resume_human_required';

/**
 * Resume a paused (AWAITING_APPROVAL / PAUSED) run after a human has acted on
 * its checkpoint. A privileged human action. Marks the pending checkpoint DONE
 * and continues from the next step.
 */
export async function resumeWorkflowRun(
    ctx: RequestContext,
    runId: string,
): Promise<{ status: string; stepFailures: number }> {
    // ═══ A CHECKPOINT IS A PERSON'S DECISION. A CREDENTIAL IS NOT A PERSON. ═══
    //
    // Resuming closes the run's PENDING `HUMAN_CHECKPOINT` as DONE — it IS the
    // approval the checkpoint parked for. The route admits `admin.view` or
    // `admin.agent_registry_view`, which a key gets from `admin:read` /
    // `admin:agent_registry_view`, and an `admin:*` key resolves to ADMIN and so
    // passes `assertCanWrite` below. Without this, a key — including the
    // agent's OWN key — approved its own parked run (#5368). Same rule, same
    // shape as `approveAgentProposal`'s `agent_proposal_human_review_required`.
    //
    // `isPersonContext` is the one definition of "a person" (API key, bound
    // agent and JOB are all refused); a SYSTEM context is refused beside it.
    // The route is this function's only caller: no job, worker or A2A path
    // resumes a run through here — the worker continues a queued run through
    // `executeQueuedWorkflowRun`, and a peer's reply never resumes anything
    // (`a2a-reply-delivery.ts`) — so nothing legitimate is refused.
    //
    // FIRST, before the run is read: nothing about the run is disclosed to the
    // caller, and the refusal is the same whatever its tier.
    if (!isPersonContext(ctx) || ctx.actorType === 'SYSTEM') {
        const callerKind = ctx.apiKeyId !== undefined
            ? 'API_KEY'
            : ctx.agentId !== undefined
                ? 'AGENT'
                : (ctx.actorType ?? 'USER');
        await appendAuditEntryOrQueue({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            actorType: ctx.apiKeyId ? 'API_KEY' : (ctx.actorType ?? 'USER'),
            entity: 'WorkflowRun',
            entityId: runId,
            action: 'AUTHZ_DENIED',
            requestId: ctx.requestId,
            detailsJson: {
                category: 'access',
                event: 'authz_denied',
                reason: RESUME_REQUIRES_PERSON,
                callerKind,
            },
            metadataJson: { role: ctx.role, apiKeyId: ctx.apiKeyId ?? null, agentId: ctx.agentId ?? null },
        });
        throw forbidden(
            `${RESUME_REQUIRES_PERSON}: a paused run is resumed by a person, never by an API key, an agent or a job.`,
            { reason: RESUME_REQUIRES_PERSON },
        );
    }
    assertCanWrite(ctx);
    const { run, def } = await loadRunAndDef(ctx, runId);
    if (run.status !== 'AWAITING_APPROVAL' && run.status !== 'PAUSED') {
        throw badRequest(`Run is ${run.status}, cannot resume`);
    }

    // ── THE MANAGED AGENTS SWITCH (#5964) ───────────────────────────────────
    //
    // A run that RECORDED the Managed Agents engine (its pinned definition asks
    // for it) does not resume while the switch is off for the workspace.
    // Refused by name, before anything is claimed or dispatched, and the run is
    // left as it is: turning the switch back on lets the same person resume it.
    if (requestedDriver(def) === 'managed-agents') {
        const managedAgents = await managedAgentsDecisionFor({ tenantId: ctx.tenantId });
        if (!managedAgents.on) throw managedAgentsOffError(managedAgents);
    }

    // ── A RUN THAT WAITS ON A PROPOSAL IS CONTINUED BY ITS DECISION (Step 2f) ──
    //
    // A deferred tool call parks the run at AWAITING_APPROVAL on a WAITING
    // `WorkflowRunDeferral`. What continues it is the decision on that
    // proposal, taken in the proposal queue with the kind's key, the
    // signatures and the window (`settleDeferralForProposal`). The generic
    // Resume would continue it with no decision at all, and the conversation
    // it resumes from would have nothing to tell the model. So it is refused,
    // naming the proposal, before anything is claimed or dispatched.
    //
    // A run stopped at a drawn flow's CHECKPOINT (canvas 5.1) is the opposite
    // case: no proposal decides it, and THIS resume is its approval (owner
    // decision 2026-12-10). It goes on, and the claim below records the
    // decision on its deferral.
    const waitingOn = await readWaitingDeferral(ctx, runId);
    if (waitingOn && waitingOn.kind !== 'CHECKPOINT') {
        throw badRequest(
            `RUN_WAITS_ON_A_PROPOSAL: this run is waiting for a decision on proposal ${waitingOn.proposalId}. ` +
                'Decide the proposal in the proposal queue; the decision continues the run.',
            { reason: 'RUN_WAITS_ON_A_PROPOSAL', proposalId: waitingOn.proposalId },
        );
    }

    // ── THE HUMAN'S WINDOW, CHECKED BEFORE ANYTHING IS DISPATCHED ──────────
    //
    // A checkpoint pins `approvalExpiresAt` when the run parks, from that
    // step's mandatory `approvalWindow`. Past it the decision was not taken in
    // time, and resuming would execute steps a human was supposed to gate on
    // the strength of an approval given outside the window it was given in.
    //
    // REFUSED AT THE DOOR rather than left to the engine, and that is the
    // whole point of the window existing. Before it, the only thing bounding
    // the wait was `WALL_CLOCK_MS` — sixty minutes meant for unattended
    // execution — so a late approval produced a run that dispatched, charged
    // its budget and halted mid-flight with a RUNTIME_MS message naming a cap
    // the reviewer had never heard of. This names what actually happened.
    if (isApprovalExpired(run.approvalExpiresAt, new Date())) {
        throw badRequest(
            `approval_window_closed: this run's approval window closed at `
            + `${run.approvalExpiresAt?.toISOString()}. Start the workflow again — `
            + `a decision taken after the window is not the decision it parked for.`,
        );
    }

    // ── RESOLVED FIRST, BECAUSE THE GATE BELOW NEEDS IT ────────────────────
    //
    // RE-RESOLVED, not inherited from the start. A resume is a fresh
    // authorization moment — the same reason the run re-resolves its
    // invocation and its policy card — and an operator who switched the tenant
    // off a driver between the checkpoint and the approval meant it.
    //
    // Before this, `executeFrom` was called without the argument at all, so a
    // resumed segment took the parameter's `STATIC_DRIVER` default whatever the
    // tenant was configured for, and no audit entry said so either way.
    //
    // HOISTED above the checkpoint close so the register gate can run before
    // anything is mutated: a refusal after the step is DONE and the row is
    // RUNNING leaves a run nothing will advance, which the reaper later reports
    // as a crashed executor — a refusal wearing the costume of an outage. The
    // start path makes the same argument for putting its gate above
    // `createSealedRun`.
    const resumeDecision = await resolveDriverForRun(ctx.tenantId, {
        requestId: ctx.requestId,
        workflowKey: run.workflowKey,
    });
    const resumeRequested: AgentDriver = requestedDriver(def);
    const resumeDriver: AgentDriver = selectRunDriver(def, resumeDecision.driver).driver;

    // ── THE SECOND DOOR INTO THE FLUE ENGINE ───────────────────────────────
    //
    // The start path refuses a Flue run that no ACTIVE `RegisteredAgent`
    // vouches for, and the worker's resume re-checks the agent and rebuilds
    // the run's principal. THIS path did neither. It re-resolved the driver
    // and went straight to `executeFrom` with a signed-in human's context, in
    // which `ctx.agentId` is undefined — `getTenantCtx` sets no `agentId`.
    //
    // What that unbound context does downstream is the whole of the register's
    // authority, silently dropped:
    //
    //   · `grantedTools` resolves null, and `toolIsLoadable` SKIPS the
    //     allowlist term when it is null rather than narrowing by it — the
    //     deny-by-default tool list is keyed on the registered agent;
    //   · both agent-side autonomy terms vanish, so the ceiling is computed
    //     over an empty set and comes back UNCLAMPED — the exact hazard
    //     #2399 closed, where suspending a CRITICAL agent PROMOTED it;
    //   · `settleAtGuard` latches the circuit breaker only when `ctx.agentId`
    //     is set, so a guard block on a resumed segment is never counted;
    //   · the Art 12 row names no AI system.
    //
    // And this is not a rare path — it is the one the guard arms BUILT. A
    // FLAGGED verdict settles the run `AWAITING_APPROVAL` precisely so a human
    // comes here and approves it. Flag, approve, and the continuation ran
    // unvouched, unclamped and unallowlisted.
    //
    // The fix is the worker's, not a new one: re-check the agent is still in
    // service, and restore the binding the run was started under.
    if (isReasoningEngine(resumeDriver) && !(await runAgentStillInService(ctx.tenantId, run.agentId))) {
        throw forbidden(
            'resume_agent_no_longer_in_service: the registered agent this run was started ' +
                'by is no longer ACTIVE, so the run does not resume on its behalf. ' +
                'Re-activate the agent, or abort the run.',
        );
    }

    // THE RUN'S BINDING, not the approver's. The human stays the ACTOR — the
    // audit entry below records them and the checkpoint step takes their
    // `userId` — while the execution carries the agent the run was authorised
    // under, so every register term applies to the continuation exactly as it
    // applied to the first segment. Same shape as `rebuildRunContext`'s
    // `...(row.agentId ? { agentId: row.agentId } : {})` on the worker path.
    const execCtx: RequestContext = {
        ...ctx,
        ...(run.agentId ? { agentId: run.agentId } : {}),
        // THE RUN'S OWN RECURSION DEPTH (#5716), from the row and never from
        // the resumer's context. A resumed segment goes on causing events, so a
        // depth that lived only in the first job's payload would be lost at
        // exactly the hop a human approval introduces.
        ...(run.agentInvokeDepth != null ? { agentInvokeDepth: run.agentInvokeDepth } : {}),
    };

    // Close the pending checkpoint step (the one that paused the run).
    const { resumedFrom, segmentAt } = await runInTenantContext(ctx, async (db) => {
        // CLAIM FIRST (#5119). The status check above is a read; two resumes
        // of one paused run both passed it, both moved it to RUNNING with an
        // unconditional write, and both executed the remaining steps —
        // duplicate tool calls, duplicate proposals. The transition is now
        // conditional on the paused states, so exactly one resume wins, and
        // the loser is refused before it closes the checkpoint or stamps a
        // decision. `updateMany` returns no row, so it needs no
        // `omit: { driver: true }` (#4241).
        const claimed = await db.workflowRun.updateMany({
            where: { id: runId, tenantId: ctx.tenantId, status: { in: ['AWAITING_APPROVAL', 'PAUSED'] } },
            data: { status: 'RUNNING' },
        });
        if (claimed.count === 0) {
            throw staleData('This run was resumed by someone else, or is no longer paused.', {
                reason: 'RUN_ALREADY_RESUMED',
            });
        }
        // THE INSTANT OF THIS CLAIM names the resumed segment's job (#5854):
        // the claim succeeds once per pause, so no two resumes share it.
        const claimedRow = await db.workflowRun.findFirst({
            where: { id: runId, tenantId: ctx.tenantId },
            select: { updatedAt: true },
        });
        const pending = await db.workflowStep.findFirst({
            where: { runId, tenantId: ctx.tenantId, status: 'PENDING' },
            orderBy: { seq: 'desc' },
        });
        // A FLOW CHECKPOINT'S APPROVAL (canvas 5.1): in the claim's own
        // transaction, so the run is RUNNING exactly when its checkpoint is
        // decided, by this person. The resumed segment continues the parked
        // conversation from it and is offered the next segment's tools.
        await decideCheckpointOnResumeInTx(db, ctx, runId, new Date());
        if (pending) {
            await db.workflowStep.update({
                where: { id: pending.id },
                data: { status: 'DONE', actorUserId: ctx.userId },
            });
        }
        // ═══ ART 14: A RESUME IS AN ACCEPTANCE ═══
        //
        // The run is the reviewable event for a model call. A Flue run that the
        // content guard FLAGGED parks at AWAITING_APPROVAL precisely so a human
        // decides whether it may go on, and `resumeWorkflowRun` is that
        // decision — so every decision row the run has written so far is
        // ACCEPTED, keyed on the run id the recorder put in `sessionRef`.
        //
        // NOT the proposal digest, which is what the three existing stampers
        // use: that digest is taken over `{ kind, payload, rationale }` and the
        // model-call row's is taken over the run PROMPT. Same shape, different
        // content, never equal — so a digest-keyed stamp here would report
        // `count: 0` and leave the loop looking closed. See
        // `flue/model-decision.ts` for the full argument.
        //
        // In the SAME transaction as the checkpoint close, for the reason
        // `rejectAgentProposal` gives: a human decision recorded on the run but
        // not on the decision log is a register that says a model call is still
        // awaiting a review that has already happened.
        //
        // A static run matches nothing here and that costs one indexed
        // `updateMany` — the engine that writes no decision rows has none to
        // stamp, and branching on the driver would put the engine's identity in
        // a place that does not otherwise need to know it.
        await recordDecisionOutcome(db, ctx, runId, 'ACCEPTED');
        return { resumedFrom: pending?.seq ?? run.stepCount - 1, segmentAt: claimedRow?.updatedAt ?? new Date() };
    });

    await appendAuditEntry({
        tenantId: ctx.tenantId, userId: ctx.userId, actorType: 'USER',
        entity: 'WorkflowRun', entityId: runId, action: 'WORKFLOW_RUN_RESUMED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            // Which engine walks THIS SEGMENT. `WorkflowRun.driver` records the
            // one the run opened under and deliberately does not move, so the
            // trail is the only place a mid-run change is visible.
            driverRequested: resumeRequested,
            driverAllowed: resumeDecision.driver,
            driverReason: resumeDecision.reason,
            driver: resumeDriver,
        },
    }).catch(() => undefined);

    // THE ENGINE CLOCK RE-BASES ON THIS RESUME, on BOTH branches below — the
    // inline static walk passes `Date.now()`, the reasoning engines carry it
    // to the worker as the job's `clockBase` (#5534). A person's deliberation
    // is bounded by `approvalExpiresAt`, refused above, not by `RUNTIME_MS`;
    // the static call site carries the full argument.
    //
    // ── THE SECOND DOOR INTO THE ENGINE, AND IT WENT TO THE WEB TIER ────────
    //
    // `startWorkflowRun` enqueues a Flue run and says why: a reasoning loop
    // "belongs in the worker, 'never the web tier'", and the worker is where
    // the shutdown drain lives, which is what makes a SIGTERM mid-run
    // survivable. This path branched on the driver for the register gate above
    // and then called `executeFrom` inline regardless — so an approval ran the
    // whole model loop inside a Next.js POST handler, bounded only by
    // `WALL_CLOCK_MS`, with no drain behind it.
    //
    // The resume door is not the lesser one. A guard FLAG parks a Flue run at
    // AWAITING_APPROVAL precisely so a human decides whether it continues, so
    // this is the designed way a flagged run resumes reasoning.
    //
    // The static engine stays inline, for the reason the start path gives: a
    // walk over a hand-written step array with no model call in it is bounded,
    // deterministic and finished well inside a request, and moving it would
    // change the contract of every existing run for no benefit.
    if (isReasoningEngine(resumeDriver)) {
        // THE RESUME POINT, MADE DURABLE FIRST. The worker resumes from
        // `row.stepCount`; this path had computed `resumedFrom + 1` and passed
        // it as an argument, which does not survive the hop. Writing it is what
        // makes the two the same number — without it a run that paused at a
        // checkpoint would resume wherever the engine last persisted, which is
        // not where this transaction just decided it should.
        await runInTenantContext(ctx, (db) =>
            db.workflowRun.update({
                where: { id: runId },
                data: { stepCount: resumedFrom + 1 },
                omit: { driver: true },
            }),
        );
        await enqueue('agent-run-execute', {
            tenantId: ctx.tenantId,
            runId,
            // THE CLOCK RE-BASES ON THIS RESUME, as the inline static path
            // below does and for its reason: `RUNTIME_MS` is read from the
            // clock, so measuring from the run's start charged the run for
            // every minute a person spent deciding, and an approval given more
            // than an hour after the start halted the resumed segment before
            // it executed a step (#5534). `approvalExpiresAt`, refused above,
            // bounds the deliberation instead.
            //
            // IN THE PAYLOAD, taken HERE, rather than `Date.now()` in the
            // worker: a SIGTERM retry re-delivers this same payload, so the
            // retry keeps this base and a wedged segment cannot buy a fresh
            // hour per attempt.
            clockBase: Date.now(),
            // The segment, as the job id names it (#5854 item 3).
            segment: segmentAt.getTime(),
            // A PAUSED run's resume continues the paused segment (#5854, the
            // owner's second decision of 2026-11-25): on Managed Agents it
            // reconnects to the session the SIGTERM drain left open. The pause's
            // instant is the row's `updatedAt` before the claim above (the
            // drain's write moved it, and nothing writes a PAUSED run), so the
            // worker can tell whether this resume came in time for the
            // session. A run resumed from AWAITING_APPROVAL (a checkpoint, a
            // guard hold) does not continue: its session was settled when it
            // parked.
            ...(run.status === 'PAUSED' ? { pausedAt: run.updatedAt.getTime() } : {}),
        }, {
            // ONE JOB PER SEGMENT (#5854), named by the claim above.
            jobId: agentRunExecuteJobId(runId, segmentAt),
        });
        // RUNNING, matching what `startWorkflowRun` returns for the same
        // engine. The transaction above already wrote it; this reports it
        // rather than synthesising a QUEUED the reaper and the list page would
        // both have to learn.
        return { status: 'RUNNING', stepFailures: 0 };
    }

    const { status, stepFailures } = await executeFrom(
        // BOUND, not the bare human context — see the register gate above.
        execCtx,
        runId,
        def,
        resumedFrom + 1,
        // THE ENGINE CLOCK RE-BASES ON RESUME, and only now is that safe.
        //
        // `RUNTIME_MS` is the one cap whose `used` is READ from the clock
        // rather than accumulated, so handing it the run's ORIGINAL start
        // charged the run for every minute a human spent deciding. A
        // five-day approval window is inert against a sixty-minute ceiling
        // measured from a start five days ago: the resume would halt before
        // executing a step.
        //
        // The objection this used to answer — "a workflow with two
        // checkpoints could span three hours with every segment reporting
        // itself well inside an hour" — was correct while NOTHING ELSE
        // bounded the run's calendar life. Something does now, explicitly
        // and per step: `approvalExpiresAt`, refused above. The two caps
        // divide the question they used to share — this one bounds a stretch
        // of UNATTENDED EXECUTION, that one bounds HUMAN DELIBERATION — and
        // the axes that bound total WORK (STEPS, TOKENS, PROPOSALS) still
        // accumulate across resumes untouched, so a resumed run buys itself
        // wall clock and never more work.
        //
        // The reasoning-engine resume above re-bases too, through the job: it
        // puts its own `Date.now()` in the `agent-run-execute` payload as
        // `clockBase` (#5534). What `executeQueuedWorkflowRun` must NOT do is
        // take a fresh `Date.now()` of its own — a job is re-delivered on a
        // SIGTERM retry, where nobody is deliberating, and a base taken per
        // attempt would let a wedged run buy a fresh hour on every retry. A
        // start carries no base, so its clock runs from the run's `startedAt`.
        Date.now(),
        resumeDecision.driver,
    );
    return { status, stepFailures };
}

/** Abort a run (operator kill-switch). No mutation is left half-applied — writes
 *  are proposals, so aborting simply stops the run. */
export async function abortWorkflowRun(ctx: RequestContext, runId: string): Promise<void> {
    assertCanWrite(ctx);
    // Whoever may not see the run is told what they would be told of none. The
    // agent's own stops (its kill switch, a suspension) ask nothing of the kind.
    await assertRunShown(ctx, await getRunRow(ctx, runId));
    await stopLiveRun(ctx, runId, 'OPERATOR');
}

/**
 * Stop a run a module asked for, once the module has authorised the stop
 * (`stopModuleAgentRuns`, the only caller; Islestone module 6.3c). Whoever may
 * stop a work item's agent need not hold the write authority the runs page asks
 * for, so nothing is asked here: the caller's rule stands. The audit entry names
 * whoever asked, and a job's stop is recorded as a job's, never as a person's
 * refusal of what the run decided.
 */
export async function stopRunForModule(ctx: RequestContext, runId: string): Promise<void> {
    await stopLiveRun(ctx, runId, ctx.actorType === 'JOB' || ctx.actorType === 'SYSTEM' ? 'JOB' : 'OPERATOR');
}

/** The stop itself, whoever asked for it. A run that already settled is refused by name. */
async function stopLiveRun(ctx: RequestContext, runId: string, by: 'OPERATOR' | 'JOB'): Promise<void> {
    const run = await getRunRow(ctx, runId);
    // ONLY A RUN THAT CAN STILL PRODUCE STEPS IS ABORTABLE, by the shared
    // allowlist of live statuses. The list this replaced named three terminal
    // statuses and missed EMPTY_CATALOGUE (#5366), so a settled run could be
    // re-stamped ABORTED and its decision rows REJECTED after the fact.
    if (!isLiveRunStatus(run.status)) {
        throw badRequest(`Run is already ${run.status}`);
    }
    try {
        await runInTenantContext(ctx, async (db) => {
            // CONDITIONAL on the run still being live, so an engine that
            // settled between the read above and this write keeps its
            // settlement rather than the abort overwriting a finished run.
            await db.workflowRun.update({
                where: { id: runId, status: { in: [...LIVE_RUN_STATUSES] } },
                // The reason names the operator (#5366). It is what the
                // engines' settlement seam reads to tell this stop from an
                // engine's own ABORTED, and no engine writes over it:
                // `updateRun` lands no settlement on an ABORTED row.
                data: {
                    status: 'ABORTED',
                    completedAt: new Date(),
                    errorMessage: by === 'JOB' ? MODULE_STOP_MESSAGE : OPERATOR_ABORT_MESSAGE,
                },
                // The operator's stop has to work on a run this build cannot
                // name the engine of (#4241) — that is when it is most likely
                // needed.
                omit: { driver: true },
            });
            // ═══ ART 14: AN ABORT IS A REJECTION ═══
            //
            // The other half of the resume above, and the same key. A human
            // stopping a run refuses what it decided, so its model-call decision
            // rows move PENDING → REJECTED rather than sitting at "awaiting review"
            // for ever after the review that killed the run.
            //
            // One-way, so a run aborted after a resume keeps the ACCEPTED the
            // resume wrote: `recordDecisionOutcome` filters `humanOutcome:
            // 'PENDING'` and the DB trigger enforces the same. That is the right
            // reading — the human accepted what the run had done at the checkpoint,
            // and then refused what it did next.
            //
            // A job's stop is nobody's refusal: its rows are settled below.
            if (by === 'OPERATOR') await recordDecisionOutcome(db, ctx, runId, 'REJECTED');
            // A run parked on a deferred call (Step 2f): its deferral settles
            // NOT_RESUMED and its transcript is cleared, in this transaction.
            // The proposal stays in the queue as an ordinary proposal.
            await settleOpenDeferralsInTx(db, ctx, runId);
            // …and its continuation checkpoint settles (#5854 item 3): an
            // aborted run is never continued, and its conversation is cleared.
            await settleCheckpointInTx(db, ctx.tenantId, runId);
        });
    } catch (err) {
        // No row matched: the run settled after the read above. Say which way,
        // as the refusal above does; anything else is not ours to explain.
        const now = await readRunSettlementState(ctx, runId).catch(() => null);
        if (now && !isLiveRunStatus(now.status)) throw badRequest(`Run is already ${now.status}`);
        throw err;
    }
    if (by === 'JOB') await settleRunDecisionLog(ctx, runId, 'ABORTED');
    await appendAuditEntry({
        tenantId: ctx.tenantId, userId: ctx.userId, actorType: by === 'JOB' ? 'JOB' : 'USER',
        entity: 'WorkflowRun', entityId: runId, action: 'WORKFLOW_RUN_ABORTED',
        requestId: ctx.requestId, detailsJson: { category: 'access' },
    }).catch(() => undefined);
    // ── A RUN NO WORKER DRIVES HAS ITS SESSION SETTLED HERE (#5854) ─────────
    //
    // A RUNNING Managed Agents run's engine reads this Abort and deletes its
    // own session. A PAUSED one has no engine: the SIGTERM drain left its
    // session open for a person's resume (the owner's second decision of
    // 2026-11-25), and an Abort means nobody will resume it. So its session
    // is deleted by its recorded id, through the clean-up's own call, AFTER
    // the transaction above has committed (a provider call is never held
    // inside a transaction), and bounded: what it cannot finish is recorded
    // for the reconciliation's retry. Every other engine's run reads one
    // ledger query and sends nothing. Never throws.
    if (run.status !== 'RUNNING') {
        const { settleAbortedRunSessions } = await import('@/app-layer/usecases/managed-agents-cleanup');
        await settleAbortedRunSessions(ctx.tenantId, runId);
    }
}

/**
 * A run's own text columns as this reader may see them: whole, or kept back
 * and said to be (`services/personal-run-text.ts`). The status, the error, the
 * spend and who started it stay, because standing over a run is not standing
 * over the records it read. What the run is about is a module's id, which said
 * whether this reader sees the run at all and goes no further.
 */
function withRunTextFor<T extends { contextJson: string | null; summary: string | null; sourceModule: unknown; moduleScopeId: unknown }>(row: T, withheld: boolean) {
    const { sourceModule: _module, moduleScopeId: _about, ...run } = row;
    return withheld
        ? { ...run, contextJson: null, summary: null, textWithheld: true }
        : { ...run, textWithheld: false };
}

export async function getWorkflowRun(ctx: RequestContext, runId: string) {
    assertCanRead(ctx);
    const run = await runInTenantContext(ctx, async (db) => {
        const row = await db.workflowRun.findFirst({
            where: { id: runId, tenantId: ctx.tenantId },
            // THE ENGINE IS READ SEPARATELY, AS TEXT (#4241). This row is read
            // whole, and a whole row whose `driver` holds a value this build's
            // enum does not know fails the read outright — the run page caught
            // that and answered 404 for a run that exists. So the typed read
            // omits the column, and `readRecordedRunDriver` supplies it coerced:
            // the recorded engine, or `UNRECOGNISED`, never a guess.
            omit: { driver: true },
            include: {
                steps: { orderBy: { seq: 'asc' } },
                // WHAT THIS RUN PROPOSED, by step.
                //
                // An explicit SELECT, never the whole row. This usecase is
                // returned VERBATIM by `GET /agent-runs/:id`, so widening the
                // include widens what that route emits — and an `AgentProposal`
                // carries `payloadJson`, the one column the proposals surface
                // deliberately refuses to send to a browser. Naming the fields
                // keeps a convenience here from becoming a leak there.
                //
                // Ordered by `stepSeq` so the grouping a caller does is over a
                // sorted list; `null` sorts first, which is correct for a
                // proposal that names no step.
                proposals: {
                    where: await withoutClosedProposals(db, ctx),
                    select: {
                        id: true,
                        kind: true,
                        operation: true,
                        status: true,
                        stepSeq: true,
                        guardVerdict: true,
                        createdAt: true,
                    },
                    orderBy: { stepSeq: 'asc' },
                },
            },
        });
        if (!row || (await isRunHidden(db, ctx, row))) return null;
        const withheld = (await runsWithheldFrom(db, ctx, [row.id])).has(row.id);
        return {
            ...withRunTextFor(row, withheld),
            steps: withheld ? row.steps.map(withholdStepText) : row.steps,
            driver: await readRecordedRunDriver(db, ctx.tenantId, row.id),
        };
    });
    if (!run) throw notFound('Workflow run not found');
    return run;
}

export async function listWorkflowRuns(
    ctx: RequestContext,
    opts: {
        status?: string;
        take?: number;
        /**
         * #3472 — narrow to ONE registered agent's runs.
         *
         * `WorkflowRun.agentId` is written at create time and is NULL for a
         * human-started run, so this filter means "the runs this agent
         * authorised" and deliberately cannot match the human ones. That is
         * the question the agent detail page asks: the register should reach
         * the work it admitted, and a list that mixed in runs a person started
         * would be answering a different one.
         */
        agentId?: string;
    } = {},
) {
    assertCanRead(ctx);
    // `opts.status` is a raw `?status=` query-string value — the `as never`
    // this replaces silenced the compiler but not Prisma, which 500'd on a
    // comma-joined multi-select or a status from another entity's enum.
    const status = parseEnumListFilter<WorkflowRunStatus>(
        opts.status,
        Object.values(WorkflowRunStatus),
        'workflow run status',
    );
    return runInTenantContext(ctx, async (db) => {
        const proposals = await withoutClosedProposals(db, ctx);
        const runs = await readShownRuns(db, ctx, (shown) => db.workflowRun.findMany({
            where: {
                tenantId: ctx.tenantId,
                status,
                // Omitted rather than `agentId: undefined` when absent —
                // which Prisma treats the same way, and which a reader has to
                // know to be sure. Spread so the shape says it.
                ...(opts.agentId ? { agentId: opts.agentId } : {}),
                ...shown,
            },
            orderBy: { startedAt: 'desc' },
            take: opts.take ?? 50,
            // WITHOUT THE ENGINE, which is read below as text (#4241) — see
            // `getWorkflowRun`. Here the cost of the typed read was the whole
            // list: one run stamped with an engine this build does not know
            // failed the page for every run the tenant has.
            omit: { driver: true },
            // HOW MANY PROPOSALS ARE ACTUALLY WAITING on this run.
            //
            // A filtered relation count rather than a join, because the list
            // needs the NUMBER and never the rows. It exists because
            // `AWAITING_APPROVAL` does not mean "there are proposals to
            // approve": a HUMAN_CHECKPOINT pauses a run whether or not it
            // queued anything, and a content-guard flag pauses one that
            // queued nothing at all. Without this the list can only guess,
            // and it guessed wrong in one direction for every such run.
            include: {
                _count: { select: { proposals: { where: { status: 'PENDING', ...proposals } } } },
            },
        }));
        // ONE text read for the page, not one per row.
        const driverOf = await readRecordedRunDrivers(db, ctx.tenantId, runs.map((r) => r.id));
        // WHICH PARKED RUNS WAIT ON A PROPOSAL (Step 2f): the list offers "Open
        // proposal" for them in place of Resume, which would be refused. One
        // bounded read for the page, over its parked runs only.
        const waitingOn = await readWaitingDeferralsForRuns(
            db,
            ctx,
            runs.filter((r) => r.status === 'AWAITING_APPROVAL').map((r) => r.id),
        );
        const withheld = await runsWithheldFrom(db, ctx, runs.map((r) => r.id));
        return runs.map((r) => ({
            ...withRunTextFor(r, withheld.has(r.id)),
            driver: driverOf(r.id),
            waitingOnProposalId: waitingOn.get(r.id) ?? null,
        }));
    });
}

// ─── The executor ───────────────────────────────────────────────────


/**
 * Execute a run, and tell this process it is doing so.
 *
 * The tracking lives HERE rather than at the two call sites (`startWorkflowRun`
 * and `resumeWorkflowRun`) so a third caller cannot be added without it. What
 * it buys is at `src/lib/agentic/in-flight-runs.ts`: on SIGTERM the shutdown
 * handler moves exactly these runs to PAUSED, so a rolling deploy leaves them
 * resumable instead of abandoned RUNNING for `agent-run-reaper` to settle to
 * FAILED a wall-clock budget plus ten minutes later.
 *
 * `finally`, not `then` — a run that threw is no longer executing, and leaving
 * it tracked would have the drain pause a row that has already settled.
 */
/**
 * Which third-party principal a run's columns say started it — the whole of the
 * decision, with no database in it.
 *
 * Separated from the read so it can be tested directly, because the thing that
 * matters is not reachable from the start of a run: `withRunOrigin` rebuilds
 * this flag on EVERY later segment — a person's resume and a queued Flue segment
 * alike — and the two narrowings keyed on it (the `PROPOSE_ONLY` clamp, R17, and
 * the refusal of an outbound send, R14) are lost on that segment if this returns
 * undefined. A run that starts clamped and resumes able to write is the failure,
 * and it is invisible to a test that only checks the start.
 *
 * Either pair, never both: a CHECK holds that at the database, and each pair is
 * all-or-nothing there too, because a HALF-written origin would restore nothing
 * at all. Peer is tried first only because it is the older arm — the two are not
 * ordered by precedence and cannot both be present.
 */
export function inboundOriginFromRow(
    row:
        | {
              readonly inboundPeerId: string | null;
              readonly inboundMessageId: string | null;
              readonly inboundHostConsumerId: string | null;
              readonly inboundHostMessageId: string | null;
          }
        | null
        | undefined,
): A2aInboundOrigin | undefined {
    if (!row) return undefined;
    if (row.inboundPeerId && row.inboundMessageId) {
        return { kind: 'PEER', peerId: row.inboundPeerId, messageId: row.inboundMessageId };
    }
    if (row.inboundHostConsumerId && row.inboundHostMessageId) {
        return {
            kind: 'HOST_CONSUMER',
            hostConsumerId: row.inboundHostConsumerId,
            messageId: row.inboundHostMessageId,
        };
    }
    return undefined;
}

/**
 * The context a segment of this run works with: the caller's, narrowed by what the
 * run's own row says of where it came from. A run an A2A peer started keeps that
 * (above); and every run carries which module asked for it and what it is about
 * (`RequestContext.agentRun`, Islestone module 8.4c), nulls included, so that a
 * module can tell a run's reads from those of the person it works for.
 */
async function withRunOrigin(ctx: RequestContext, runId: string): Promise<RequestContext> {
    const row = await runInTenantContext(ctx, (db) =>
        db.workflowRun.findFirst({
            where: { id: runId, tenantId: ctx.tenantId },
            select: {
                inboundPeerId: true,
                inboundMessageId: true,
                inboundHostConsumerId: true,
                inboundHostMessageId: true,
                sourceModule: true,
                moduleScopeId: true,
            },
        }),
    );
    const a2aInbound = inboundOriginFromRow(row) ?? ctx.a2aInbound;
    const agentRun = { sourceModule: row?.sourceModule ?? null, moduleScopeId: row?.moduleScopeId ?? null };
    return { ...ctx, agentRun, ...(a2aInbound ? { a2aInbound } : {}) };
}

async function executeFrom(
    ctx: RequestContext,
    runId: string,
    def: WorkflowDefinition,
    fromSeq: number,
    runStartMs: number,
    // NO DEFAULT, deliberately. It was `= STATIC_DRIVER`, and a default is
    // exactly how the resolved decision came to be computed, audited, and then
    // dropped on the floor: both call sites simply omitted the argument and
    // the fallback made that look intentional. Required, the compiler asks
    // every caller the question rather than answering it for them.
    permittedDriver: AgentDriver,
): Promise<RunDriverOutcome> {
    // WHICH ENGINE, resolved here rather than inside the walk. The definition's
    // request is intersected with what the deployment permits, and any
    // disagreement resolves to static — see `selectRunDriver`.
    // ONE call, both facts. It was two — one for `run` and one for the label —
    // which this file's own comment at the resolution site argues against:
    // `selectRunDriver` is pure, so asking twice cannot disagree, but a reader
    // has to prove that to themselves and the second call is free to drift
    // onto a different argument. It also made
    // `assertion-needle-uniqueness-ratchet` red, correctly: a second
    // occurrence turns any whole-file `toMatch(/selectRunDriver/)` into a
    // needle that two positions satisfy.
    const { run, driver } = selectRunDriver(def, permittedDriver);
    const driverLabel = recordedModeOf(driver);

    // ── A RUN AN A2A PEER STARTED CARRIES THAT ON EVERY SEGMENT (#3679) ──────
    //
    // Restored HERE, from the run's own write-once columns, because this is the
    // one seam a start, a human's resume and a queued Flue segment all pass
    // through. A resume runs on the RESUMING person's context, and a context
    // that forgot where the run came from would lift R17 (no external write
    // above PROPOSE_ONLY) and R14 (no outbound A2A send) for every step after
    // the checkpoint. It only ever narrows: an origin already on the context is
    // kept if the row somehow carried none.
    // Beside it, what the run is about, for a module whose records some people of
    // it may not see: that narrows the segment's reads too.
    const runCtx = await withRunOrigin(ctx, runId);

    // THE ONE SEAM BOTH ENGINES PASS THROUGH (#3484). The static driver and
    // Flue each settle their own runs — four `status: 'COMPLETED'` sites
    // between them, plus the halt paths — so instrumenting the drivers would
    // mean the same counter at six call sites, and the seventh would be the
    // one somebody forgot. This function already brackets the walk for the
    // in-flight registry, which is exactly the lifecycle the counters measure.
    recordAgentRunStarted({ driver: driverLabel });

    trackInFlightRun(runId, runCtx.runLeaseToken);
    try {
        const driven = await run(runCtx, runId, def, fromSeq, runStartMs);
        // A WORKER THAT LOST THE RUN SETTLES NOTHING (#5854). Its engine
        // stopped at the abort check and its writes were fenced; none of the
        // settlement steps below are its to take, because the run is another
        // worker's now (or paused by the SIGTERM drain).
        if (await lostRunLease(runCtx, runId)) throw new RunLeaseLostError(runId);
        // THE OPERATOR'S ABORT IS THE SETTLEMENT (#5366), whatever the engine
        // reports: it may have finished its last call before it next read the
        // row, and its own write did not land on the ABORTED.
        const outcome = await yieldToOperatorAbort(runCtx, runId, driven);
        await recordRunSettlementMetrics(runCtx, runId, driverLabel, outcome.status);
        // A run that ended without resuming from an open deferral (a kill or a
        // suspension found at the resume, a refused transcript, any settlement
        // that is not a park) settles it and clears its transcript (Step 2f).
        await settleDeferralsAfterRun(runCtx, runId, outcome.status);
        // Its continuation checkpoint is kept, cleared or settled by the status
        // the row now holds (#5854 item 3).
        await closeCheckpointAfterRun(runCtx, runId);
        // A FINISHED run's unreviewed model calls are stamped "no human
        // review" here (#4896), at the one seam that sees every settlement.
        await settleRunDecisionLog(runCtx, runId, outcome.status);
        // A COMPLETED discovered-agent review's owner suggestion is parsed and
        // stored here (#3728), at the same one seam for the same reason: both
        // engines settle their own runs, and only this function sees every
        // settlement. A no-op for every other workflow; never throws.
        await captureReviewAttributionAfterRun(runCtx, runId, def.key, outcome.status);
        // …and a COMPLETED audit narrative run's narratives (#3749), held to
        // their workpapers first. The same seam, the same never-throws rule.
        await captureAuditNarrativeAfterRun(runCtx, runId, def.key, outcome.status);
        return outcome;
    } catch (err) {
        // A lost lease is not a failure, and the run is not this worker's to
        // settle: nothing below runs for it (#5854).
        if (err instanceof RunLeaseLostError || (await lostRunLease(runCtx, runId).catch(() => false))) {
            recordAgentRunSettled({ driver: driverLabel, outcome: 'lease_lost' });
            throw err instanceof RunLeaseLostError ? err : new RunLeaseLostError(runId);
        }
        // A THROW IS A FAILED RUN for metric purposes, and it has to be
        // counted here: the settlement path that writes FAILED is reached by
        // `failRun` from the CALLER, so a throw that propagated past this
        // function would otherwise count a start with no settlement — and a
        // started-minus-settled gap is the first thing an operator reads as a
        // leak.
        // An operator's Abort stands over a throw too: the caller's `failRun`
        // does not land on it, and what the run did after the abort is refused
        // rather than stamped unreviewed (#5366).
        const settled = await yieldToOperatorAbort(runCtx, runId, { status: 'FAILED', stepFailures: 0 });
        await settleDeferralsAfterRun(runCtx, runId, 'FAILED');
        // A throw leaves the run RUNNING for BullMQ's retry, which CONTINUES
        // from the checkpoint (#5854 item 3): it is kept unless the row says
        // the run ended (an operator's abort).
        await closeCheckpointAfterRun(runCtx, runId);
        recordAgentRunSettled({ driver: driverLabel, outcome: settled.status === 'ABORTED' ? 'aborted' : 'failed' });
        // The caller fails the run; nobody reviews what it did before the throw.
        await settleRunDecisionLog(runCtx, runId, 'FAILED');
        throw err;
    } finally {
        untrackInFlightRun(runId, runCtx.runLeaseToken);
    }
}

/**
 * Did this execution lose its run lease (#5854)? False, with no query, for a
 * context that holds none: every inline run.
 */
async function lostRunLease(ctx: RequestContext, runId: string): Promise<boolean> {
    if (ctx.runLeaseToken === undefined) return false;
    return runLeaseLost(ctx, await readRunSettlementState(ctx, runId));
}

/** The run statuses that are not a settlement: a run in one still holds its open deferral. */
const NOT_SETTLED_RUN_STATUSES = new Set(['RUNNING', 'AWAITING_APPROVAL', 'PAUSED']);

/**
 * Settle a run's OPEN deferral once the run has ended without resuming from it
 * (Step 2f). A park (AWAITING_APPROVAL) keeps its WAITING row, and a SIGTERM
 * pause (PAUSED) keeps a DECIDED one, so the retry resumes from it; any other
 * outcome settles the row and clears its transcript. NEVER THROWS: the run has
 * settled already, and a row left open is settled by the next touch.
 */
async function settleDeferralsAfterRun(ctx: RequestContext, runId: string, status: string): Promise<void> {
    if (NOT_SETTLED_RUN_STATUSES.has(status)) return;
    await settleOpenDeferrals(ctx, runId).catch(() => {
        logger.warn('workflow run: open deferral not settled after the run ended', {
            component: 'workflow-runs',
            tenantId: ctx.tenantId,
        });
    });
}

/**
 * Keep, clear or settle the run's continuation checkpoint by the status its row
 * now holds (#5854 item 3; `closeCheckpointForRun`). NEVER THROWS, for the
 * reason `settleDeferralsAfterRun` gives: a row left open is closed by the next
 * touch, and the cascade removes it with the run.
 */
async function closeCheckpointAfterRun(ctx: RequestContext, runId: string): Promise<void> {
    await closeCheckpointForRun(ctx, runId).catch(() => {
        logger.warn('workflow run: continuation checkpoint not closed after the run ended', {
            component: 'workflow-runs',
            tenantId: ctx.tenantId,
        });
    });
}

/**
 * Report an operator's Abort as the run's settlement, and REJECT what the run
 * decided after it (#5366).
 *
 * `abortWorkflowRun` writes ABORTED and moves the run's PENDING decision rows
 * to REJECTED while the engine may still be running. An engine reads the row
 * only at its checks, so it can finish a call, or a whole segment, after the
 * abort; `updateRun` keeps its settlement off the ABORTED row, and this keeps
 * its REPORT from contradicting the row. Decision rows written after the abort
 * are still PENDING, and would otherwise be stamped "no human review" by
 * `settleRunDecisionLog` below: a person did review the run, and refused it,
 * so they are REJECTED as the abort's own rows were.
 *
 * An operator's abort is told from an engine's own ABORTED (a kill, a guard
 * block — whose rows nobody reviewed) by the reason the abort writes, which no
 * engine writes over. A row that is ABORTED while the engine reported anything
 * else was aborted by somebody else, which is the operator, so a run aborted
 * by a build that wrote no reason is caught too.
 */
async function yieldToOperatorAbort(
    ctx: RequestContext,
    runId: string,
    outcome: RunDriverOutcome,
): Promise<RunDriverOutcome> {
    try {
        const row = await readRunSettlementState(ctx, runId);
        if (row?.status !== 'ABORTED') return outcome;
        // A module's job stopped it: ABORTED, and nobody reviewed anything.
        if (row.errorMessage === MODULE_STOP_MESSAGE) return { ...outcome, status: 'ABORTED' };
        const byOperator = row.errorMessage === OPERATOR_ABORT_MESSAGE || outcome.status !== 'ABORTED';
        if (!byOperator) return outcome;
        await runInTenantContext(ctx, (db) => recordDecisionOutcome(db, ctx, runId, 'REJECTED'));
        return { ...outcome, status: 'ABORTED' };
    } catch {
        // NEVER THROWS, as the settlement steps below do not: the row is
        // already protected by `updateRun`, and a failed read must not turn a
        // settled run into a thrown one.
        logger.warn('workflow run: operator abort not reconciled', {
            component: 'workflow-runs',
            tenantId: ctx.tenantId,
        });
        return outcome;
    }
}

/**
 * Stamp a FINISHED run's still-pending decision rows "no human review"
 * (#4896, owner decision 2026-11-01), unless it left a proposal for a person
 * to decide — then its rows take that person's decision when it is made
 * (`approveAgentProposal`, `rejectAgentProposal`), or "no human review" if the
 * proposal expires undecided (the expiry sweep).
 *
 * AWAITING_APPROVAL and PAUSED are not settlements: a person is expected, and
 * the approve and abort paths stamp the rows then. NEVER THROWS: the run has
 * settled already, and a failed stamp leaves rows PENDING, which is the state
 * they were in before this existed.
 */
export async function settleRunDecisionLog(ctx: RequestContext, runId: string, status: string): Promise<void> {
    // EMPTY_CATALOGUE is a settlement too (#5366): a Flue run offered no tools
    // makes its one model call and finishes, and its row stayed PENDING for
    // ever. Stamped as a FAILED run's are.
    if (status !== 'COMPLETED' && status !== 'FAILED' && status !== 'ABORTED' && status !== 'EMPTY_CATALOGUE') return;
    try {
        await runInTenantContext(ctx, async (db) => {
            const awaitingPerson = await db.agentProposal.findFirst({
                where: { tenantId: ctx.tenantId, runId, status: 'PENDING' },
                select: { id: true },
            });
            if (awaitingPerson) return;
            await recordRunDecisionsUnreviewed(db, ctx, runId);
        });
    } catch {
        // The tenant only: the failure is the fact worth an alert, and the
        // prompt-logging census vouches for no field bound elsewhere. The rows
        // stay PENDING, which is where they were before this existed.
        logger.warn('workflow run: decision log not settled', {
            component: 'workflow-runs',
            tenantId: ctx.tenantId,
        });
    }
}

/**
 * Record the step and token histograms for a run that reached a terminal
 * status, and nothing for one that merely paused.
 *
 * ONE QUERY, at run end. `RunDriverOutcome` carries `stepFailures` and not the
 * step count or the token total, so the figures come from the row — and a run
 * end is the right place to pay for a read, unlike the per-step path.
 *
 * NEVER THROWS. A metric is not worth failing a settled run over: the run has
 * already completed and the caller is about to return it.
 */
async function recordRunSettlementMetrics(
    ctx: RequestContext,
    runId: string,
    driver: string,
    status: string,
): Promise<void> {
    const outcome =
        status === 'COMPLETED' ? 'completed'
        : status === 'FAILED' ? 'failed'
        : status === 'ABORTED' ? 'aborted'
        // A run that could reach nothing settled without doing its work
        // (#5366): counted with the failures, as its `stepFailures` already
        // says, so it is not left a start with no settlement.
        : status === 'EMPTY_CATALOGUE' ? 'failed'
        : null;
    // AWAITING_APPROVAL and PAUSED are not settlements. Counting them would
    // make "settled" mean "stopped for now", and the started-minus-settled gap
    // — the figure that says how many runs are outstanding — would read zero
    // while a queue of them waited on people.
    if (outcome === null) return;
    try {
        const row = await runInTenantContext(ctx, (db) =>
            db.workflowRun.findFirst({
                where: { id: runId, tenantId: ctx.tenantId },
                select: { stepCount: true, costTokens: true },
            }),
        );
        recordAgentRunSettled({
            driver,
            outcome,
            steps: row?.stepCount ?? null,
            tokens: row?.costTokens ?? null,
        });
    } catch {
        // The read failed. Count the settlement anyway — the outcome is the
        // figure that matters, and dropping it to protect two histograms would
        // leave the counter wrong in the direction that looks like a leak.
        recordAgentRunSettled({ driver, outcome });
    }
}


// ─── Helpers ────────────────────────────────────────────────────────











/**
 * Create the run row and seal its FIRST chain link (seq 0, prev null) in ONE
 * transaction.
 *
 * Two statements rather than one because the link binds the run id and the id
 * does not exist until the row does. Both in the same transaction so a row can
 * never be committed with a context and no head — that state would read as
 * `CONTEXT_UNSEALED` and halt a run that had done nothing wrong.
 *
 * A caller's `input` that is already over the cap therefore fails HERE and the
 * run is never created: the transaction rolls back and the caller gets a 400
 * naming the cap. That is the same halt-and-report the executor does mid-run,
 * moved to the only place a start can report it — there is no run yet to mark
 * FAILED.
 */
/**
 * The skills a Flue run mounts, as pins — its definition's repository skills
 * and this tenant's approved skills on the workflow (#3680) — or a named 400
 * when any of them cannot be mounted (unknown, refused by the text scan,
 * without a passing evaluation record, or, for a tenant skill, not approved or
 * no longer matching its approved hash). The skill loader's own error names the
 * skill and the reason, never the skill's text.
 *
 * A run taught a module's skill whose proposing tool this workspace paused is refused
 * too: it would spend its tokens on work that it cannot hand in. Asked at the start
 * alone, so a run that waits on a proposal goes on once a person decides it, and not of a
 * run that proposes nothing.
 */
async function pinSkillsOrRefuse(ctx: RequestContext, def: WorkflowDefinition): Promise<MountedSkillPin[]> {
    let pins: MountedSkillPin[];
    try {
        pins = (await resolveRunSkillMount(ctx, def, 'admission')).pins;
    } catch (err) {
        if (err instanceof SkillLoadError) throw badRequest(`skill_not_mountable: ${err.message}`, { reason: 'SKILL_NOT_MOUNTABLE' });
        throw err;
    }
    const paused = def.readOnly ? null : await pausedSkillAmong(ctx, pins.map((p) => p.name));
    if (paused !== null) {
        throw badRequest(`People in this workspace refused most of what was proposed by the skill ${paused}, so it is paused here. An owner or administrator can let it propose again under Admin, AI features.`, { reason: 'SKILL_PAUSED' });
    }
    return pins;
}

/** The tenant's residency, read once, answered as both roles' models. */
async function readFlueOpeningModels(ctx: RequestContext): Promise<FlueOpeningModels> {
    const settings = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: RESIDENCY_SELECT }),
    );
    return flueOpeningModels(residencyTermsFrom(settings));
}

async function createSealedRun(
    ctx: RequestContext,
    workflowKey: string,
    context: WorkflowContext,
    policyCardVersion: number,
    driver: AgentDriver,
    /**
     * What holds the tenant's runs at once, already read by the early check at
     * the top of `startWorkflowRun`. Passed in rather than re-read: a second
     * settings query on the hot path buys nothing. The exact check below always
     * takes the workspace's start lock, which its budget relies on.
     */
    concurrencyLimit: ConcurrencyLimit,
    /**
     * WHAT CAUSED THIS RUN (#3537), or null when nothing did.
     *
     * Written in the CREATE rather than updated afterwards, for the reason the
     * two columns beside it give: a run that crashes mid-step still has to be
     * able to say what caused it, and an UPDATE after the walk is a write that
     * a crash skips.
     */
    parentExecutionId: string | null,
    /**
     * WHAT THE RUN WILL BE TAUGHT (#3666): each mounted skill's name, version
     * and content hash. Written in the CREATE because the column is write-once
     * at the database from the moment the row exists.
     */
    mountedSkills: readonly MountedSkillPin[],
    /**
     * The agent profile version the run executes and the hash of its
     * instructions, or null for a registered workflow. Written in the CREATE
     * and never after: a trigger refuses any later change (Step 1a, #4143).
     */
    profilePin: { versionId: string; instructionsHash: string } | null,
    /**
     * Whether this run may claim its starter's Work IQ sign-in (Agent 365
     * Step 5b3, `runMayClaimWorkIq`). Claimed in THIS transaction, so the run
     * and the claim commit together or not at all.
     */
    claimsWorkIq: boolean,
    /**
     * The most tokens the run may use, written in the CREATE because the
     * budgets count the row at it from the moment it is committed; and the
     * monthly budgets of its workspace (gate H7) and of its agent (Islestone
     * module 6.3f), `null` for none.
     */
    { tokenCap, workspaceBudget, agentBudget }: { tokenCap: number; workspaceBudget: number | null; agentBudget: number | null },
    /** `startWorkflowRun`'s own option: the caller's write beside the run's row. */
    withRunRow?: (db: PrismaTx, runId: string, startedAt: Date) => Promise<void>,
): Promise<{ id: string; startedAt: Date }> {
    try {
        return await runInTenantContext(ctx, async (db) => {
            // THE EXACT CONCURRENCY GATE, inside this transaction and BEFORE
            // the insert (#3484). A refusal therefore rolls back and leaves no
            // row — which is the same rule this function's own header states
            // about the budget: a refusal after the row exists leaves a
            // RUNNING run nothing will ever advance, and the settlement sweep
            // later reaps it as a crashed executor.
            await assertConcurrencyUnderLock(db, ctx, concurrencyLimit, isReasoningEngine(driver));
            const created = await db.workflowRun.create({
                data: {
                    tenantId: ctx.tenantId,
                    workflowKey,
                    status: 'RUNNING',
                    startedByUserId: ctx.userId,
                    triggeredViaKeyId: ctx.apiKeyId ?? null,
                    // WHICH registered agent this run belongs to. `null` for a
                    // human-started run — a person is not an agent, and inventing
                    // one to satisfy the column would put a fiction in the
                    // register's own attribution. Written explicitly either way;
                    // `local/require-agent-attribution` refuses a write site that
                    // leaves the field out.
                    agentId: ctx.agentId ?? null,
                    // THE RECURSION DEPTH A RULE INVOKED THIS RUN AT (#5716),
                    // NULL for every run no rule invoked. Written in the CREATE
                    // because it is write-once at the database: the counter a
                    // cycle is bounded by must not be resettable.
                    agentInvokeDepth: ctx.agentInvokeDepth ?? null,
                    // It has read nothing yet. The read funnel turns this true
                    // (`lib/mcp/personal-reads.ts`); NULL is an older row's
                    // "not recorded".
                    readPersonalData: false,
                    // …and under WHICH VERSION of that agent's declared policy.
                    // `NO_POLICY_CARD` (0) for a human-started run — the question
                    // was asked and the answer was "none", which is a different
                    // fact from the NULL a pre-pinning row carries. Written in
                    // the CREATE, not the seal update below: the pin is
                    // write-once at the database, so the row must arrive
                    // carrying it.
                    policyCardVersion,
                // CAUSE, beside the authority. `startedByUserId` above is the
                // rule OWNER on an automation-started run, which is correct
                // attribution and not causation — see the column's docstring.
                parentExecutionId,
                    // …and on WHICH ENGINE. Written in the CREATE rather than
                    // updated after the walk: a run that crashes mid-step still
                    // has to be able to say what was executing it.
                    driver: recordedModeOf(driver),
                    // …and, for a run an A2A peer's task started, WHICH peer
                    // and WHICH verified message (#3679). Write-once at the
                    // database; R17 and R14 are keyed on it.
                    // …and, for a run a third party's request started, WHICH
                    // principal and WHICH record (#3679 for a peer, #3861 for a
                    // host consumer). Write-once at the database; R17 and R14
                    // are keyed on these columns, and `withRunOrigin` reads
                    // them back on every later segment — which is why a host
                    // consumer has its OWN pair rather than borrowing
                    // `inboundPeerId`.
                    inboundPeerId: ctx.a2aInbound?.kind === 'PEER' ? ctx.a2aInbound.peerId : null,
                    // Guarded on `kind` too, not just taken from the union: a
                    // bare `?.messageId` would write the host consumer's id
                    // into the PEER column as well, and `WorkflowRun_one_inbound_origin`
                    // refuses a row with both pairs set — so every
                    // host-consumer run would have failed at insert.
                    inboundMessageId: ctx.a2aInbound?.kind === 'PEER' ? ctx.a2aInbound.messageId : null,
                    inboundHostConsumerId:
                        ctx.a2aInbound?.kind === 'HOST_CONSUMER' ? ctx.a2aInbound.hostConsumerId : null,
                    inboundHostMessageId:
                        ctx.a2aInbound?.kind === 'HOST_CONSUMER' ? ctx.a2aInbound.messageId : null,
                    // …and what it was TAUGHT. `[]` for a run that mounts no
                    // skill, never NULL: NULL means the row predates the pin.
                    mountedSkills: mountedSkills.map(pinForRow),
                    profileVersionId: profilePin?.versionId ?? null,
                    profileInstructionsHash: profilePin?.instructionsHash ?? null,
                    tokenCap,
                },
                // `startedAt` names the run's first segment's job (#5854).
                select: { id: true, startedAt: true },
            });
            // The workspace's budget, under the lock taken above, then the
            // agent's, each over its runs of the month WITH this one: a refusal
            // rolls the row back, so it too leaves none.
            await assertWithinWorkspaceBudget(db, ctx, workspaceBudget, { tokenCap, startedAt: created.startedAt });
            if (ctx.agentId) await assertWithinAgentBudget(db, ctx, ctx.agentId, agentBudget, created.startedAt);
            if (withRunRow) await withRunRow(db, created.id, created.startedAt);
            // THE WORK IQ CLAIM (Agent 365 Step 5b3): a person-started run of
            // an agent that holds a Work IQ grant takes its starter's staged
            // sign-in here, beside the row it is claimed for. The run starts
            // whatever the answer; without one it is offered no Work IQ tool.
            if (claimsWorkIq) {
                const workIq = await claimWorkIqAtAdmission(db, ctx, created.id);
                if (workIq !== 'NO_WORK_IQ_GRANT') {
                    logger.info('workflow.run_work_iq_claim', { runId: created.id, outcome: workIq });
                }
            }
            const sealed = sealContext({
                tenantId: ctx.tenantId,
                runId: created.id,
                seq: 0,
                previousHash: null,
                context,
            });
            await db.workflowRun.update({
                where: { id: created.id },
                data: { contextJson: sealed.json, contextHash: sealed.hash },
                // This build just wrote the engine, so it knows it; omitted
                // anyway so every record-returning write reads one way (#4241).
                omit: { driver: true },
            });
            recordWorkflowContextBytes(sealed.bytes);
            return created;
        });
    } catch (err) {
        if (err instanceof ContextIntegrityError) {
            recordWorkflowContextIntegrityHalt({ code: err.code });
            throw badRequest(describeContextHalt(err));
        }
        throw err;
    }
}





/**
 * What the worker did with a queued run.
 *
 * A union rather than an optional field: "it executed and here is the status"
 * and "it correctly declined, for this reason" are different outcomes, and a
 * caller that has to check whether `status` happens to be set will eventually
 * forget to.
 */
export type QueuedRunOutcome =
    | { status: string; stepFailures: number }
    | { skipped: string };

/**
 * EXECUTE A RUN THAT WAS ENQUEUED — the worker's entry point.
 *
 * ── WHY THE PRINCIPAL IS REBUILT, NOT SUBSTITUTED ───────────────────────────
 *
 * The obvious shape, and the one several jobs in this repo already use, is
 * `buildCtx(tenantId)` — find the first active OWNER/ADMIN and run as them.
 * That is right for a sweep that belongs to the platform. It is wrong here,
 * and not by a little: a run's authority is the intersection of the agent's
 * registration, the key's scopes, the autonomy ceiling and the policy card of
 * the principal who STARTED it. Executing it as an admin would hand the run a
 * different — almost certainly wider — authority than the one it was
 * authorised under, in a subsystem whose entire claim is that multi-step does
 * not mean multi-privilege.
 *
 * So the principal comes off the run row, which already records every term:
 * `startedByUserId`, `triggeredViaKeyId`, `agentId`, `policyCardVersion`.
 *
 * ── WHAT IS RE-READ RATHER THAN PINNED, AND WHY ─────────────────────────────
 *
 * The ROLE and the key's SCOPES are read at execution time, not carried from
 * the enqueue. Authority is current: a principal whose membership was revoked
 * between enqueue and execution must not have a queued job act for them, and
 * a key whose scopes were narrowed must not widen again by having been used
 * earlier. The policy card is the deliberate exception — `policyCardVersion`
 * is pinned on the row precisely so a run is judged by the rules in force when
 * it started.
 *
 * FAIL CLOSED: no active membership, no execution. The run is settled FAILED
 * with a message naming the reason rather than left RUNNING for the reaper,
 * because "the person who started this lost access" is an answer an operator
 * wants, and a wedged row is not.
 *
 * ── WHY `fromSeq` COMES FROM THE LEDGER ─────────────────────────────────────
 *
 * Not from the payload. A SIGTERM mid-run leaves the committed steps in place
 * and the row RUNNING; BullMQ retries; this reads how many steps actually
 * landed and resumes after them. A payload-carried index would re-execute a
 * step the run had already committed — and the steps that call tools are not
 * idempotent.
 *
 * ── AND WHY IT READS BOTH THE LEDGER AND THE COUNTER (#3602) ────────────────
 *
 * This used to read `row.stepCount` alone, under that same comment. The column
 * is NOT the ledger: it is a denormalised counter written by the engine, and
 * every path that dies before its writer leaves it behind the committed rows.
 * Measured in production — a `posture-review` run on 2026-09-24 carried
 * `stepCount 0` with FOUR committed `TOOL_CALL` rows, because the segment was
 * killed mid-dispatch before `settleTurns` ran. Had the retry arrived inside
 * the wall-clock hour instead of 3h34m later, this function would have resumed
 * that run at seq 0 and re-executed all four tool calls — the precise outcome
 * the paragraph above promises cannot happen.
 *
 * So the resume point is the GREATER of the two, which is the only combination
 * that is safe in both directions. The ledger stops a stale counter resuming
 * behind committed work. The counter is still consulted because the human
 * resume path writes it deliberately — `resumeWorkflowRun` stores
 * `resumedFrom + 1` precisely because an argument "does not survive the hop" —
 * and a run released from a checkpoint must not resume behind the point that
 * transaction chose.
 */
/**
 * WHERE A QUEUED RUN RESUMES, given the ledger's high-water mark and the run
 * row's counter (#3602).
 *
 * `ledgerMaxSeq` is `max(WorkflowStep.seq)` for the run, or `-1` when it has
 * committed nothing. `stepCount` is the denormalised counter on the run row.
 *
 * THE GREATER OF THE TWO, because neither is safe alone and they fail in
 * opposite directions:
 *
 *   • The COUNTER can sit behind the ledger. It has a single writer by design —
 *     see `settleTurns` in `flue/execute.ts`, where a second writer for the same
 *     number was rejected as the way the two drift — so any path that dies
 *     before that writer leaves it stale. Measured in production: a
 *     `posture-review` run carried `stepCount 0` with FOUR committed TOOL_CALL
 *     rows after its segment was killed mid-dispatch. Resuming at 0 would have
 *     re-executed four non-idempotent tool calls, which is exactly what the
 *     caller's own header says cannot happen.
 *   • The LEDGER can sit behind the counter. `resumeWorkflowRun` writes
 *     `resumedFrom + 1` deliberately when releasing a run from a human
 *     checkpoint, because an argument "does not survive the hop" to the worker.
 *     A run released past a checkpoint must not resume before the point that
 *     transaction chose.
 *
 * So the max is not a hedge between two guesses. Each input is authoritative
 * about a different thing — what HAS run, and what a human decided should run
 * next — and the resume point must respect both.
 *
 * Extracted and exported because nothing exercised this arithmetic:
 * `executeQueuedWorkflowRun` needs Prisma, a registered agent and a dispatch to
 * reach, which is why reading a stale counter survived in it unnoticed.
 */
export function resumePositionOf(ledgerMaxSeq: number, stepCount: number): number {
    return Math.max(ledgerMaxSeq + 1, stepCount);
}

/**
 * How far a payload's clock base may sit ahead of the worker's clock and still
 * be read as "now". The web tier that stamps it and the worker that reads it
 * are different processes, possibly on different hosts.
 */
export const QUEUED_CLOCK_BASE_MAX_SKEW_MS = 5 * 60 * 1000;

/**
 * THE INSTANT A QUEUED SEGMENT'S `RUNTIME_MS` CLOCK RUNS FROM (#5534).
 *
 * The payload's `clockBase` when a person's resume put one there, the run's
 * own `startedAt` otherwise. Only server code enqueues this job, but the value
 * still crosses a queue, so it is checked rather than trusted: anything that
 * is not a finite time no earlier than the run's start and no later than now
 * (plus `QUEUED_CLOCK_BASE_MAX_SKEW_MS`) is ignored, and the clock falls back
 * to `startedAt` — the stricter reading, never a longer one. A base inside the
 * skew is clamped to now, so skew never buys time either.
 *
 * Exported for its unit test.
 */
export function queuedRunClockBase(
    clockBase: unknown,
    startedAtMs: number,
    nowMs: number,
): { baseMs: number; source: 'RESUME' | 'RUN_START'; ignored?: 'NOT_A_TIME' | 'BEFORE_RUN_START' | 'IN_THE_FUTURE' } {
    if (clockBase === undefined || clockBase === null) return { baseMs: startedAtMs, source: 'RUN_START' };
    if (typeof clockBase !== 'number' || !Number.isFinite(clockBase)) {
        return { baseMs: startedAtMs, source: 'RUN_START', ignored: 'NOT_A_TIME' };
    }
    if (clockBase < startedAtMs) return { baseMs: startedAtMs, source: 'RUN_START', ignored: 'BEFORE_RUN_START' };
    if (clockBase > nowMs + QUEUED_CLOCK_BASE_MAX_SKEW_MS) {
        return { baseMs: startedAtMs, source: 'RUN_START', ignored: 'IN_THE_FUTURE' };
    }
    return { baseMs: Math.min(clockBase, nowMs), source: 'RESUME' };
}

export async function executeQueuedWorkflowRun(
    tenantId: string,
    runId: string,
    opts: {
        clockBase?: number;
        /**
         * The segment this job executes: the epoch milliseconds of the
         * transition that authorised it, as its job id names it (#5854 item 3).
         * Absent on a job enqueued by a build that sent none: then a retry
         * cannot be told from a first attempt, and nothing pauses.
         */
        segment?: number;
        /**
         * When the run was PAUSED, set by a person's resume of a paused run
         * (#5854, the owner's second decision of 2026-11-25). On a `SESSION`
         * engine the segment continues the paused one (see `anchorSegment`),
         * in time or too late by `PAUSED_SESSION_RESUME_WINDOW_MS` from this to
         * `segment`.
         */
        pausedAt?: number;
        /** The lease's TTL and renewal interval. Tests shorten them; the job never passes them. */
        leaseTiming?: RunLeaseTiming;
    } = {},
): Promise<QueuedRunOutcome> {
    // Read the row BEFORE there is a context to read it with — the one place
    // that is unavoidable, and scoped by BOTH ids so a wrong tenant cannot
    // reach another's run even here.
    const row = await runInGlobalContext((db) =>
        db.workflowRun.findFirst({
            where: { id: runId, tenantId },
            select: {
                id: true, tenantId: true, workflowKey: true, status: true,
                startedByUserId: true, triggeredViaKeyId: true, agentId: true,
                agentInvokeDepth: true, inboundPeerId: true, inboundHostConsumerId: true,
                stepCount: true, startedAt: true,
                profileVersionId: true, profileInstructionsHash: true,
            },
        }),
    );
    if (!row) return { skipped: 'NOT_FOUND' };

    // IDEMPOTENT. A retry that arrives after the run already settled — or
    // after a human aborted it — must not restart it. Only a RUNNING row has
    // work left, and BullMQ can deliver a job more than once.
    if (row.status !== 'RUNNING') return { skipped: `NOT_RUNNING:${row.status}` };

    // ═══ CLAIM THE RUN BEFORE EXECUTING ANY OF IT (#5854 finding 2) ═══
    //
    // `status === 'RUNNING'` cannot tell a run that waits for a worker from one
    // a worker is executing right now, and BullMQ can hand one job to two
    // workers (a stalled-job redelivery, a retry while the first attempt still
    // runs). Before this, both executed it: two model loops, two Managed Agents
    // sessions, tools run twice. The claim is one conditional UPDATE only one
    // worker can win; a worker that cannot claim does nothing, and that is a
    // correct refusal rather than an error. See `src/lib/agentic/run-lease.ts`.
    //
    // FIRST, before anything below can settle the run: the refusals that
    // follow (`failRun`) are writes, and two workers must not both make them.
    const claim = await claimRunLease(tenantId, runId, { timing: opts.leaseTiming });
    if ('refused' in claim) return { skipped: claim.refused };
    const keeper = keepRunLease(tenantId, runId, claim.token, opts.leaseTiming);
    try {
        // A profile run's definition is read from the version it PINNED, inside
        // the tenant, once there is a context to read it with (below). A
        // registered workflow resolves from the registry here, as it always has.
        const profileRun = isProfileRunKey(row.workflowKey);
        let def = profileRun ? undefined : getWorkflowDefinition(row.workflowKey);
        if (!profileRun && !def) {
            await failRun(
                { tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext,
                runId,
                'workflow_definition_missing: the workflow this run was started from no longer exists.',
            );
            await closeCheckpointAfterRun({ tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext, runId);
            return { skipped: 'NO_DEFINITION' };
        }

        if (!(await runAgentStillInService(tenantId, row.agentId))) {
            await failRun(
                { tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext,
                runId,
                'run_agent_no_longer_in_service: the registered agent this run was started by ' +
                    'is no longer ACTIVE, so the run does not resume on its behalf.',
            );
            await settleDeferralsAfterRun({ tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext, runId, 'FAILED');
            await closeCheckpointAfterRun({ tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext, runId);
            return { skipped: 'AGENT_NOT_ACTIVE' };
        }

        // The same Entra read at every queued segment (#6337): a customer who
        // disables the identity mid-run stops the run at its next segment.
        const entraRefusal = await agentEntraIdentityRunRefusal(tenantId, row.agentId);
        if (entraRefusal) {
            await failRun(
                { tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext,
                runId,
                RUN_REFUSAL_MESSAGE[entraRefusal],
            );
            await settleDeferralsAfterRun({ tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext, runId, 'FAILED');
            await closeCheckpointAfterRun({ tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext, runId);
            return { skipped: 'AGENT_ENTRA_IDENTITY_REFUSED' };
        }

        const rebuilt = await rebuildRunContext(row);
        if (!rebuilt) {
            await failRun(
                { tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext,
                runId,
                'run_principal_no_longer_authorised: the principal that started this run ' +
                    'no longer holds an active membership in this workspace.',
            );
            await settleDeferralsAfterRun({ tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext, runId, 'FAILED');
            await closeCheckpointAfterRun({ tenantId, userId: row.startedByUserId ?? 'system', runLeaseToken: claim.token } as RequestContext, runId);
            return { skipped: 'PRINCIPAL_REVOKED' };
        }
        // THE LEASE RIDES ON THE CONTEXT (#5854): every write the engine makes
        // through `updateRun` and `recordStep` is fenced on it, and its abort check
        // reads a run somebody else now holds as stopped.
        const ctx: RequestContext = { ...rebuilt, runLeaseToken: claim.token };

        if (profileRun) {
            def = await resolvePinnedRunDefinition(ctx, row);
            if (!def) {
                await failRun(
                    ctx,
                    runId,
                    'profile_version_unavailable: the agent profile version this run pinned can no longer be ' +
                        'read as it was pinned, so the run does not continue.',
                );
                await settleDeferralsAfterRun(ctx, runId, 'FAILED');
                await closeCheckpointAfterRun(ctx, runId);
                return { skipped: 'NO_DEFINITION' };
            }
        }
        // Both arms above have already failed and returned a run with no
        // definition; this only tells the compiler so.
        if (!def) return { skipped: 'NO_DEFINITION' };

        // ═══ THE MANAGED AGENTS SWITCH (#5964) ═══
        //
        // A run whose pinned definition asks for the Managed Agents engine (it
        // RECORDED that engine at admission) does not continue while the
        // switch is off for its workspace: the owner turned the engine off, or
        // the operator vetoed it, after the run was queued. FAILED by name
        // rather than continued, because a queued segment has nobody to wait
        // for, and rather than moved to the built-in engine, which would settle
        // a profile run with an answer it never produced. A session an earlier
        // segment left open is settled by the session reconciliation, which
        // never asks the switch.
        if (requestedDriver(def) === 'managed-agents') {
            const managedAgents = await managedAgentsDecisionFor({ tenantId: ctx.tenantId });
            if (!managedAgents.on) {
                await failRun(
                    ctx,
                    runId,
                    `managed_agents_off: ${managedAgentsOffMessage(managedAgents.basis)} The run does not continue.`,
                );
                await settleDeferralsAfterRun(ctx, runId, 'FAILED');
                await closeCheckpointAfterRun(ctx, runId);
                return { skipped: 'MANAGED_AGENTS_OFF' };
            }
        }

        const permitted = (
            await resolveDriverForRun(ctx.tenantId, {
                requestId: ctx.requestId,
                workflowKey: row.workflowKey,
            })
        ).driver;
        // `max(seq) + 1` rather than `count(*)`: a gap in the sequence must not pull
        // the resume point back on top of a step that already committed.
        const ledger = await runInTenantContext(ctx, (db) =>
            db.workflowStep.aggregate({
                where: { runId, tenantId: ctx.tenantId },
                _max: { seq: true },
            }),
        );

        // THE CLOCK: the person's resume when one enqueued this job, the run's
        // start otherwise — never this attempt's, so a retry re-delivering the
        // same payload halts at the wall clock rather than buying a fresh hour.
        // See `queuedRunClockBase` and the payload's `clockBase` (#5534).
        const clock = queuedRunClockBase(opts.clockBase, row.startedAt.getTime(), Date.now());
        if (clock.ignored) {
            logger.warn('workflow run: queued clock base ignored, measuring from the run start', {
                component: 'workflow-runs',
                tenantId: ctx.tenantId,
                runId: row.id,
                reason: clock.ignored,
            });
        }

        // The ledger's answer OR the counter's, whichever is further on — see
        // `resumePositionOf` for why neither alone is safe. Read AFTER the
        // claim, so a predecessor's last step is in it.
        const fromSeq = resumePositionOf(ledger._max.seq ?? -1, row.stepCount);

        // ═══ A RETRY ON AN ENGINE THAT CANNOT CONTINUE ITS CONVERSATION ═══
        // (#5854 item 3, owner decision 2026-11-24)
        //
        // The Tool Runner continues a retried segment from its checkpoint, and
        // the static engine from its ledger. Flue cannot (see
        // `segmentRecoveryOf`), and before this a retry started it again from
        // the opening message, so a call the dead attempt made was made again.
        // Now the first attempt of a segment anchors it (`segment` names it, as
        // its job id does), and a LATER attempt of the same segment that finds
        // a call in its own part of the ledger PAUSES the run for a person, at
        // a `retry-paused` checkpoint, instead of restarting. A retry that
        // finds no call restarts, as nothing was done twice.
        //
        // ═══ A RETRY ON AN ENGINE WHOSE CONVERSATION IS A SESSION ═══
        // (#5854, owner decision 2026-11-25)
        //
        // Managed Agents is anchored the same way and is never paused: the
        // engine RECONNECTS to the session its segment recorded and continues
        // there. It learns where its segment began from the context
        // (`runSegmentFromSeq`): a first attempt's own `fromSeq`, under which
        // the ledger holds nothing of its own, or the first attempt's on a
        // retry or a takeover. A job naming no segment (an older build's)
        // carries none, and the engine creates its session as before.
        const segmentDriver = selectRunDriver(def, permitted).driver;
        const recovery = segmentRecoveryOf(segmentDriver);
        let execCtx: RequestContext = ctx;
        if (
            (recovery === 'PAUSE_ON_RETRY' || recovery === 'SESSION') &&
            typeof opts.segment === 'number' &&
            Number.isSafeInteger(opts.segment) &&
            opts.segment >= 0
        ) {
            // A PERSON'S RESUME OF A PAUSED RUN continues the paused segment
            // on a `SESSION` engine (#5854, the owner's second decision of
            // 2026-11-25): it takes over that segment's start, so the engine
            // finds the session the SIGTERM drain left open and reconnects to
            // it, as a retry does, instead of starting a new session.
            const continuePaused =
                recovery === 'SESSION' &&
                typeof opts.pausedAt === 'number' &&
                Number.isSafeInteger(opts.pausedAt) &&
                opts.pausedAt >= 0 &&
                opts.pausedAt <= opts.segment;
            const anchor = await anchorSegment(ctx, runId, String(opts.segment), fromSeq, { continuePaused });
            if (anchor === 'LEASE_LOST') return { skipped: 'LEASE_LOST' };
            if (recovery === 'SESSION') {
                const segmentFromSeq = anchor.retry ? anchor.segmentFromSeq : (anchor.continuesFromSeq ?? fromSeq);
                // IN TIME OR TOO LATE, from the payload alone (the pause and
                // the claim), so every attempt of the segment decides alike.
                const pausedFor = opts.segment - (opts.pausedAt ?? opts.segment);
                execCtx = {
                    ...ctx,
                    runSegmentFromSeq: segmentFromSeq,
                    // A retry of the resumed segment continues the pause too:
                    // it carries the resume's payload.
                    ...(continuePaused && (anchor.retry || anchor.continuesFromSeq !== null)
                        ? { runSegmentContinuesPause: pausedFor < PAUSED_SESSION_RESUME_WINDOW_MS ? ('IN_TIME' as const) : ('TOO_LATE' as const) }
                        : {}),
                };
            } else if (anchor.retry && (await segmentMadeCalls(ctx, runId, anchor.segmentFromSeq))) {
                const paused = await pauseRetriedSegment(ctx, runId, {
                    checkpointSeq: fromSeq,
                    segmentFromSeq: anchor.segmentFromSeq,
                    engine: recordedModeOf(segmentDriver),
                });
                logger.warn('workflow run: a retried segment had already made calls; paused for a person', {
                    component: 'workflow-runs',
                    tenantId: ctx.tenantId,
                    runId,
                    engine: segmentDriver,
                    outcome: paused,
                });
                if (paused === 'LEASE_LOST') return { skipped: 'LEASE_LOST' };
                if (paused === 'NOT_RUNNING') {
                    const now = await readRunSettlementState(ctx, runId);
                    return { skipped: `NOT_RUNNING:${now?.status ?? 'UNKNOWN'}` };
                }
                return { status: 'PAUSED', stepFailures: 0 };
            }
        }

        let driven: RunDriverOutcome;
        try {
            driven = await executeFrom(
                execCtx,
                runId,
                def,
                fromSeq,
                clock.baseMs,
                permitted,
            );
        } catch (err) {
            // A WORKER THAT LOST THE RUN declined, it did not fail: the run is
            // another worker's now (or the SIGTERM drain paused it), and BullMQ
            // must not retry this attempt into a third executor.
            if (err instanceof RunLeaseLostError) return { skipped: 'LEASE_LOST' };
            throw err;
        }
        const { status, stepFailures } = driven;
        return { status, stepFailures };
    } finally {
        keeper.stop();
        // Released whatever happened, so a paused or parked run can be claimed
        // by the job that resumes it. Matches only this token, so a worker that
        // lost the run never releases its successor's lease. A release that
        // fails leaves a lease that lapses on its own.
        await releaseRunLease(tenantId, runId, claim.token).catch(() => {
            logger.warn('workflow run: lease not released; it lapses on its own', {
                component: 'workflow-runs',
                tenantId,
                runId,
            });
        });
    }
}


/**
 * Rebuild the principal who started a run, from the row that recorded them.
 *
 * Returns `null` when that principal can no longer act — which is the whole
 * point of the function. A queued job must not be a way for authority to
 * outlive the grant that created it.
 *
 * The API key is re-read for the same reason: `triggeredViaKeyId` says which
 * key started the run, and the SCOPES it carries now are the ones it may use
 * now. A key that was narrowed, or revoked, between enqueue and execution
 * narrows the run with it.
 *
 * Exported for its unit test (`agent-run-principal-custom-role.test.ts`):
 * `executeQueuedWorkflowRun` needs a registered agent and a dispatch to reach.
 */
export async function rebuildRunContext(row: {
    /** The run's id: the rebuilt context's requestId names it. */
    id: string;
    /** Required: it names the one workflow a scheduled job starts as a member. */
    workflowKey: string;
    tenantId: string;
    startedByUserId: string | null;
    triggeredViaKeyId: string | null;
    agentId: string | null;
    /**
     * The run's `INVOKE_AGENT` depth (#5716). The worker rebuilds a
     * continuation's authority from the row, so the counter has to come from
     * here too — otherwise a run resumed by a later job emits events carrying
     * no depth and the next lap of a cycle restarts at 1.
     */
    agentInvokeDepth: number | null;
    /**
     * Who set the run off, when it was an agent of another organisation or an
     * agent host over A2A. Required, like the depth, so a caller cannot leave
     * out what decides whether the run holds the workspace's modules.
     */
    inboundPeerId: string | null;
    inboundHostConsumerId: string | null;
}): Promise<RequestContext | null> {
    if (!row.startedByUserId) return null;

    const membership = await runInGlobalContext((db) =>
        db.tenantMembership.findFirst({
            where: { tenantId: row.tenantId, userId: row.startedByUserId as string, status: 'ACTIVE' },
            // The custom role too: a request from this principal is built from
            // it, so the run that request started is (#4362).
            select: {
                role: true,
                customRole: { select: { baseRole: true, permissionsJson: true } },
                restrictedAccess: true,
                // The member's role in a role-layered module (PM's, owner
                // decision 802): its keys and its project visibility come from it.
                moduleRoles: { select: { module: true, role: true } },
                tenant: { select: { slug: true, organizationId: true } },
            },
        }),
    );
    // FAIL CLOSED. No active membership, no context, no execution.
    if (!membership) return null;

    // The modules the workspace holds NOW, for a run whose starting request
    // held them: one a person or a key started. Without them every module key
    // is off here, so a run on an engine that executes in the worker lost the
    // module tools the same agent has when it runs inline. Read as the starter,
    // so a module bought by the seat is held only while they hold one.
    //
    // A run an automation rule or an A2A caller set off holds none, as its
    // starting context held none. Its `startedByUserId` is the rule's author or
    // the receiving agent's owner, who is not there, and with a module comes
    // that person's own restricted grant (ERP's bank key, owner decision U20).
    // The audit narrative is the same: a scheduled job starts it in the name of
    // the auditor's owner, and the row does not say so.
    const startedByPersonOrKey =
        row.agentInvokeDepth == null
        && !row.inboundPeerId
        && !row.inboundHostConsumerId
        && row.workflowKey !== auditNarrativeWorkflow.key;
    const heldModules = startedByPersonOrKey && membership.tenant
        ? await readHeldModules(
              { id: row.tenantId, slug: membership.tenant.slug, organizationId: membership.tenant.organizationId },
              { userId: row.startedByUserId },
          )
        : [];

    let apiKeyScopes: string[] | undefined;
    let keyAuthority: ReturnType<typeof keyAuthorityFromScopes> | undefined;
    if (row.triggeredViaKeyId) {
        const now = new Date();
        const key = await runInGlobalContext((db) =>
            db.tenantApiKey.findFirst({
                where: {
                    id: row.triggeredViaKeyId as string,
                    tenantId: row.tenantId,
                    revokedAt: null,
                    // The TENANT too. `deleteTenantUnderOrg` soft-deletes a
                    // tenant and does NOT revoke its keys, so without this an
                    // offboarded customer's queued run resumes on a credential
                    // no live request could use — the gap `resolveApiKeyForJob`
                    // closes with its own `tenant_deleted` refusal (#4386).
                    tenant: { deletedAt: null },
                    // EXPIRY COUNTS TOO. A key that lapsed while the job sat in
                    // the queue is as gone as a revoked one; only `revokedAt`
                    // would let a run continue on a credential that no live
                    // request could use.
                    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
                },
                select: { scopes: true },
            }),
        );
        // A revoked or lapsed key is the same answer as a revoked membership:
        // the grant that authorised this run is gone, so the run does not
        // continue on it.
        if (!key) return null;
        // `scopes` is a Json column holding an array of strings. Narrowed
        // rather than asserted: a malformed value yields NO scopes, which
        // fails closed, where a cast would hand the run whatever was there.
        apiKeyScopes = Array.isArray(key.scopes)
            ? key.scopes.filter((v): v is string => typeof v === 'string')
            : [];
        // The scopes are AUTHORITY, not just a list to check tools against.
        //
        // They were carried on the context and nothing else: the run's role,
        // coarse flags and granular set came from the membership alone, so a
        // step calling a usecase directly ran with everything the member may do
        // and the key bound only where something happened to read
        // `apiKeyScopes`. A key scoped `risks:read` could have its run edit a
        // control because its creator could (#4386).
        keyAuthority = keyAuthorityFromScopes(apiKeyScopes);
    }

    const member = initiatorAuthority(membership, heldModules);
    // What the key holds in a role-layered module, and the module's own limit on
    // it (PM's projects), read as a request with the key reads them: its scopes
    // alone say neither, and a run must not see a project its key may not.
    const inModules = apiKeyScopes
        ? await resolveApiKeyModuleAuthority(
              {
                  requestId: `agent-run-${row.id}`,
                  userId: row.startedByUserId,
                  tenantId: row.tenantId,
                  role: member.role,
                  permissions: member.permissions,
                  appPermissions: member.appPermissions,
                  apiKeyId: row.triggeredViaKeyId as string,
                  heldModules,
                  ...(row.agentId ? { agentId: row.agentId } : {}),
              },
              apiKeyScopes,
          )
        : null;
    // key now ∧ the principal's membership now — the conjunction
    // `resolveKeyInitiatorContext` applies to a job a key queued, applied here
    // to a run a key started. Never more than either term.
    const authority = keyAuthority
        ? {
              role: lowerRole(member.role, keyAuthority.role),
              permissions: intersectPermissions(member.permissions, keyAuthority.permissions),
              appPermissions: intersectPermissionSets(member.appPermissions, {
                  ...keyAuthority.appPermissions,
                  ...inModules?.domains,
              } as PermissionSet),
              moduleRoles: inModules?.moduleRoles,
              apiKeyModuleLimits: inModules?.limits,
          }
        : member;

    return {
        // Correlates every log line and audit row of this attempt back to the
        // run, which is what an operator has when they open the page.
        // The run's OWN id (#5318). It was tenant + starter, which every run
        // that person started shared, so searching by it returned all of them.
        requestId: `agent-run-${row.id}`,
        userId: row.startedByUserId,
        tenantId: row.tenantId,
        // As a request's context names it. Every module's data gate asks the
        // release flag by the slug first (`assertTenantHoldsModule`), so without
        // it a module's tools found nothing in a run a worker executes.
        ...(membership.tenant ? { tenantSlug: membership.tenant.slug } : {}),
        // The principal's authority exactly as a request resolves it, custom
        // role and coarse flags included (`initiatorAuthority`, #4362) —
        // intersected with the key's when a key started the run (#4386).
        ...authority,
        ...(heldModules.length > 0 ? { heldModules } : {}),
        // NOT `actorType: 'JOB'`. The worker is only where this runs; the run
        // was asked for by a person or a key, and the audit trail must keep
        // saying so or a review cannot tell an agent's work from a sweep's.
        ...(row.triggeredViaKeyId ? { apiKeyId: row.triggeredViaKeyId, apiKeyScopes } : {}),
        ...(row.agentId ? { agentId: row.agentId } : {}),
        ...(row.agentInvokeDepth != null ? { agentInvokeDepth: row.agentInvokeDepth } : {}),
    } as RequestContext;
}

/**
 * Is the agent this run was started by STILL in service?
 *
 * The gap this closes, found by an adversarial review of point 1: the worker
 * re-read the membership and failed closed on revocation, re-read the key and
 * failed closed on revoke or expiry — and then restored `ctx.agentId` with no
 * check of the agent at all. The one principal that IS an agent was the one
 * principal not re-validated.
 *
 * Authority is current, exactly as it is for the membership and the key. An
 * agent suspended or retired while its run sat in the queue must not have that
 * run resume on its behalf — suspension is an operator stopping an agent, and
 * a queue is not a way around it.
 *
 * Returns true when there is no agent to check. A run with no `agentId` cannot
 * be a Flue run (the start path now refuses those), so this is the static
 * engine's row and the register has nothing to say about it.
 */
async function runAgentStillInService(tenantId: string, agentId: string | null): Promise<boolean> {
    if (!agentId) return true;
    const agent = await runInGlobalContext((db) =>
        db.registeredAgent.findFirst({
            where: { id: agentId, tenantId, status: 'ACTIVE' },
            select: { id: true },
        }),
    );
    return Boolean(agent);
}

async function loadRunAndDef(ctx: RequestContext, runId: string) {
    const run = await getRunRow(ctx, runId);
    await assertRunShown(ctx, run);
    // The registry for a registered workflow, the PINNED version for a profile
    // run (Step 2c): a resume continues what admission admitted.
    const def = await resolvePinnedRunDefinition(ctx, run);
    if (!def) throw forbidden('Workflow definition no longer exists');
    return { run, def };
}


