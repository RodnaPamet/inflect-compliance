/**
 * WHICH DEFINITION A RUN EXECUTES — a registered workflow, or an agent profile
 * version compiled into one (Step 1a of `docs/claude-agent-sdk-design.md`,
 * #4143; the Test run and the Tool Runner, Step 2c, #4150).
 *
 * `startWorkflowRun` asks `resolveRunDefinition` instead of reading the
 * registry directly, so admission, caps, budget, concurrency, the ledger and
 * the runs tab apply to a profile without a parallel path.
 *
 *   • Any key that does not ask for a profile behaves exactly as before: the
 *     registry's definition, or `Unknown workflow`.
 *   • `agent-profile:<profileId>@v<n>` is read INSIDE THE CALLER'S TENANT (the
 *     tenant filter and RLS both), and only an APPROVED version that is the
 *     profile's version in force resolves.
 *   • A profile key resolves only for a caller that names the TRIGGER starting
 *     it (#5367), and only when the version allows that trigger: `ASK` from
 *     `startInteractiveRun`, `AUTOMATION` from the `agent-invoke` dispatcher,
 *     `TEST_RUN` from the Test-run usecase. A start that names none — the
 *     generic `POST /agent-runs`, a person or a key alike — is refused
 *     `PROFILE_TRIGGER_REQUIRED`: it is none of the triggers a version can
 *     allow, so `allowedTriggers` could not decide it.
 *   • `agent-profile:<profileId>@v<n>:test-run` is a TEST RUN, admitted only
 *     when the caller says so (`trigger: 'TEST_RUN'`, which only the Test-run
 *     usecase passes). It may name the SUBMITTED version too, so a reviewer can
 *     try what they are asked to approve; the version must allow the
 *     `TEST_RUN` trigger; and the definition is READ-ONLY whatever the
 *     profile's output kind.
 *   • `…:message` and `…:delegation` are the runs a Teams or Outlook message
 *     and a module's request start. Each is admitted with its own trigger
 *     alone, and its definition declares the text it was started with.
 *   • `…:question` is a question a person asked this agent, in the assistant or
 *     on the Ask page. Admitted with the ASK trigger alone; its definition
 *     declares the question, and is READ-ONLY whatever the output kind.
 *
 * Anything else is refused with a named reason, so a key naming another
 * tenant's profile is indistinguishable from one naming no profile at all.
 *
 * ONE registered workflow is held to its start paths the same way: the ad-hoc
 * question resolves for the `ASK` trigger, which only `startInteractiveRun`
 * (the questions route, through `askAdHocQuestion`) names, and for the two
 * other paths that already started it, and is refused
 * `AD_HOC_QUESTION_USE_QUESTIONS_ROUTE` from the generic start route and any
 * path added later (#5304, owner decision 2026-11-14). The questions route is
 * where the question is sanitised and the asker rate-limited; the generic
 * start route does neither.
 *
 * A resolved profile asks for the Tool Runner engine, the one engine that runs
 * a profile (`runsProfiles`). Admission refuses it on any other engine before
 * the run row exists.
 *
 * A version carrying a FLOW (Phase 1 of `docs/ai-architecture/langflow.md`) is
 * compiled with it: the content hash recomputed covers the flow, a stored flow
 * this build cannot read or whose tools disagree with `toolNames` resolves to
 * nothing, and a flow with no propose node makes the definition read-only.
 * It RUNS only on an engine that performs every step it draws
 * (`flowStepKindsNotRun`): admission refuses any other with
 * `PROFILE_FLOW_NOT_RUNNABLE`, naming the step kinds. Since Phase 5.2 the Tool
 * Runner performs read, propose and synthesis steps; a `subagent` step runs on
 * no engine until 5.6.
 *
 * A version carrying SUB-AGENTS (Step 2e) is compiled with them, read back
 * strictly, and its content hash covers them. Admission and resume refuse it
 * on an engine whose `runsSubagents` entry is false
 * (`PROFILE_SUBAGENTS_NOT_RUNNABLE`): never run as though it had none. The
 * preview asks admission, so it shows no run message for a version every
 * engine refuses.
 *
 * A version naming DEFERRED TOOLS (Step 2f) is compiled with them, read back
 * strictly, and refused the same way on an engine whose `runsDeferrals` entry
 * is false (`PROFILE_DEFERRALS_NOT_RUNNABLE`): never run as though its calls
 * did not wait for a person.
 *
 * A version naming `run_code` (agent code execution, Step 4) is refused on an
 * engine whose `runsCode` entry is false (`PROFILE_CODE_NOT_RUNNABLE`), and
 * while the code-execution switch is off for the workspace
 * (`CODE_EXECUTION_OFF`), both before the run row exists.
 *
 * THE WORKER does not resolve by approval: it executes what admission PINNED.
 * `resolvePinnedRunDefinition` rebuilds the definition from the run's own
 * `profileVersionId` and checks the instructions still hash to
 * `profileInstructionsHash`, so a version approved, rejected or superseded
 * after the run started changes nothing about the run.
 */
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { AppError, ValidationError, badRequest } from '@/lib/errors/types';
import { getWorkflowDefinition } from '@/lib/agentic/workflow-registry';
import { adHocQuestionWorkflow } from '@/lib/agentic/workflows/ad-hoc-question';
import type { ProfileRunSpec, WorkflowDefinition } from '@/lib/agentic/workflow-types';
import { AGENT_DRIVERS, isReasoningEngine, type AgentDriver } from '@/lib/agentic/agent-driver';
import {
    isProfileRunKey,
    parseProfileRunKey,
    PROFILE_DELEGATION_INPUT_KEY,
    PROFILE_MESSAGE_INPUT_KEY,
    PROFILE_QUESTION_INPUT_KEY,
    profileRunKey,
    PROFILE_EFFORTS,
    PROFILE_MODEL_TIERS,
    PROFILE_OUTPUT_KINDS,
    PROFILE_TRIGGERS,
    parseStoredDeferredToolNames,
    parseStoredProfileSubagents,
    profileEngineRequestFor,
    runsDeferrals,
    flowStepKindsNotRun,
    namesRecallMemory,
    namesRunCode,
    remembers,
    runsMemoryRecall,
    runsMemoryRemember,
    runsCode,
    runsProfiles,
    runsSubagents,
    type ProfileSkillRef,
    type ProfileSubagent,
    type ProfileTrigger,
} from '@/lib/agentic/agent-profile';
import {
    checkFlowSubagentMatch,
    compileFlow,
    flowToolsAgree,
    parseStoredAgentFlow,
    type AgentFlow,
    type CompiledFlow,
} from '@/lib/agentic/agent-flow';
import { operatorInstructionsLines } from '@/lib/agentic/operator-instructions';
import { runMessage } from '@/lib/agentic/flue/run-message';
import { readRecordedRunDriver, readStoredDriverMode } from '@/lib/agentic/agent-driver-stored-mode';
import { assertManagedAgentsOn } from '@/lib/agentic/managed-agents-switch';
import { assertCodeExecutionOn } from '@/lib/agentic/code-execution/switch';
import { agentProfilesOn, assertMayManageProfiles, profileContentHash } from './agent-profiles';
import { profileIdOfRuleTarget } from '@/lib/agentic/profile-rule-target';
import { parseStoredProfileMemory } from '@/lib/agentic/memory/profile-memory';

export type ProfileRunRefusal =
    | 'PROFILES_DISABLED'
    | 'PROFILE_KEY_INVALID'
    | 'PROFILE_NOT_FOUND'
    | 'PROFILE_VERSION_NOT_APPROVED'
    | 'PROFILE_AGENT_MISMATCH'
    | 'PROFILE_HASH_MISMATCH'
    | 'PROFILE_NEEDS_REASONING_ENGINE'
    | 'PROFILE_ENGINE_CANNOT_RUN_PROFILES'
    | 'PROFILE_FLOW_NOT_RUNNABLE'
    | 'PROFILE_SUBAGENTS_NOT_RUNNABLE'
    | 'PROFILE_DEFERRALS_NOT_RUNNABLE'
    | 'PROFILE_CODE_NOT_RUNNABLE'
    | 'PROFILE_MEMORY_NOT_RUNNABLE'
    | 'PROFILE_MEMORY_REMEMBER_NOT_RUNNABLE'
    | 'PROFILE_TEST_RUN_KEY'
    | 'PROFILE_MESSAGE_KEY'
    | 'PROFILE_DELEGATION_KEY'
    | 'PROFILE_QUESTION_KEY'
    | 'PROFILE_TRIGGER_REQUIRED'
    | 'PROFILE_TRIGGER_NOT_ALLOWED'
    | 'PROFILE_NO_VERSION_IN_FORCE'
    | 'AD_HOC_QUESTION_USE_QUESTIONS_ROUTE';

function refuse(reason: ProfileRunRefusal, message: string, extra: Record<string, unknown> = {}): AppError {
    if (reason === 'PROFILE_AGENT_MISMATCH') {
        return new AppError(`${reason}: ${message}`, 'FORBIDDEN', 403, true, { reason, ...extra });
    }
    return new ValidationError(`${reason}: ${message}`, { reason, ...extra });
}

/**
 * The definition's description, which the engine shows the model as the run's
 * task. The operator's instructions travel separately, in their own fenced
 * block, so this stays one fixed sentence.
 */
const PROFILE_RUN_DESCRIPTION =
    'Run an agent profile: follow the operator instructions pinned to this run, using only the tools ' +
    'the profile names and the agent is granted.';

export interface ResolvedRunDefinition {
    readonly def: WorkflowDefinition;
}

function oneOf<T extends string>(value: string, allowed: readonly T[]): T | null {
    return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function readSkillRefs(raw: unknown): ProfileSkillRef[] | null {
    if (!Array.isArray(raw)) return null;
    const out: ProfileSkillRef[] = [];
    for (const r of raw) {
        if (!r || typeof r !== 'object') return null;
        const { origin, name } = r as { origin?: unknown; name?: unknown };
        if ((origin !== 'repository' && origin !== 'tenant') || typeof name !== 'string') return null;
        out.push({ origin, name });
    }
    return out;
}

/** The columns both resolvers read, and nothing else. */
const VERSION_SELECT = {
    id: true,
    version: true,
    status: true,
    instructions: true,
    instructionsHash: true,
    toolNames: true,
    flowJson: true,
    subagentsJson: true,
    skillRefs: true,
    modelTier: true,
    effort: true,
    maxTurns: true,
    compactionThresholdTokens: true,
    deferredToolNames: true,
    memoryMode: true,
    memoryRetentionDays: true,
    memoryCategories: true,
    outputKind: true,
    allowedTriggers: true,
    profile: { select: { id: true, agentId: true, currentApprovedVersion: true } },
} as const;

interface VersionRow {
    id: string;
    version: number;
    status: string;
    instructions: string;
    instructionsHash: string;
    toolNames: string[];
    flowJson: string | null;
    subagentsJson: string | null;
    skillRefs: unknown;
    modelTier: string;
    effort: string;
    maxTurns: number;
    compactionThresholdTokens: number | null;
    deferredToolNames: string[];
    memoryMode: string;
    memoryRetentionDays: number | null;
    memoryCategories: string[];
    outputKind: string;
    allowedTriggers: string[];
    profile: { id: string; agentId: string; currentApprovedVersion: number | null };
}

/**
 * Compile a version into the definition a run executes. `null` for a row
 * carrying a setting this build does not recognise: the CHECKs hold every one
 * of them, so such a row was written by a build whose vocabulary this one does
 * not share, and a run must execute what was approved or nothing.
 */
function compileProfileDefinition(
    workflowKey: string,
    row: VersionRow,
    opts: {
        testRun: boolean;
        /**
         * A run started by a message in Teams or Outlook (Agent 365 Step 6b),
         * read off the key's `:message` suffix: the definition declares the
         * message as its one input, so the person's words reach the model as
         * labelled run input and nowhere else.
         */
        message: boolean;
        /**
         * A run a module asked for about one of its records (Islestone module
         * 6.3c), read off the key's `:delegation` suffix: the definition
         * declares what the module asks as its one input, as a message's does.
         */
        delegation: boolean;
        /**
         * A question a person asked this agent, read off the key's `:question`
         * suffix: the question is the one input, and the run is read-only.
         */
        question: boolean;
        /**
         * The engine the definition asks for (Step 5d): `profileEngineRequestFor`
         * over the workspace's chosen mode at admission, or the run's recorded
         * one in the worker. Required, so no caller defaults it.
         */
        engine: AgentDriver;
    },
): WorkflowDefinition | null {
    const modelTier = oneOf(row.modelTier, PROFILE_MODEL_TIERS);
    const effort = oneOf(row.effort, PROFILE_EFFORTS);
    const outputKind = oneOf(row.outputKind, PROFILE_OUTPUT_KINDS);
    const triggers = row.allowedTriggers.map((t) => oneOf(t, PROFILE_TRIGGERS));
    const skillRefs = readSkillRefs(row.skillRefs);
    if (!modelTier || !effort || !outputKind || triggers.some((t) => t === null) || !skillRefs) return null;
    // A stored flow is read back strictly: one this build cannot read, or whose
    // tools are not the version's tools, runs nothing rather than running as a
    // version with no flow.
    let flow: CompiledFlow | undefined;
    let parsedFlow: AgentFlow | null = null;
    if (row.flowJson !== null) {
        parsedFlow = parseStoredAgentFlow(row.flowJson);
        if (!parsedFlow || !flowToolsAgree(parsedFlow, row.toolNames)) return null;
        flow = compileFlow(parsedFlow);
    }
    // The sub-agents, read back as strictly (Step 2e): a list this build
    // cannot parse, or one whose sets are no longer subsets of the version's
    // own, compiles to nothing. A version with sub-agents is never run as
    // though it had none.
    let subagents: readonly ProfileSubagent[] | undefined;
    if (row.subagentsJson !== null) {
        const parsed = parseStoredProfileSubagents(row.subagentsJson, {
            toolNames: row.toolNames,
            skillRefs,
            maxTurns: row.maxTurns,
        });
        if (!parsed) return null;
        subagents = parsed;
    }
    // Beside a flow, the exact match (Phase 5.6): every sub-agent named by a
    // step, every step naming one. A row that breaks it was not written by the
    // writer and runs nothing. The one mismatch let through is a step naming
    // another profile (stored before 5.6): it compiles, and admission refuses
    // it BY NAME through `flowStepKindsNotRun`, which no engine runs.
    if (parsedFlow) {
        const match = checkFlowSubagentMatch(parsedFlow, (subagents ?? []).map((s) => s.name));
        if (!match.ok && match.reason !== 'FLOW_SUBAGENT_PROFILE_RETIRED') return null;
    }
    // The deferred tools (Step 2f), read back as strictly: a list this build
    // would not have written (unsorted, a tool the version lacks, a read tool,
    // one a sub-agent names) compiles to nothing, never to different waits.
    const deferredToolNames = parseStoredDeferredToolNames(row.deferredToolNames, {
        toolNames: row.toolNames,
        ...(subagents ? { subagents } : {}),
    });
    if (!deferredToolNames) return null;
    // The memory settings (agent memory, Step 2), read back as strictly: a
    // setting this build would not have written compiles to nothing, never to
    // a version with memory off or with different memory.
    const memory = parseStoredProfileMemory(row);
    if (!memory) return null;

    const profile: ProfileRunSpec = {
        profileId: row.profile.id,
        agentId: row.profile.agentId,
        versionId: row.id,
        version: row.version,
        instructions: row.instructions,
        instructionsHash: row.instructionsHash,
        toolNames: row.toolNames,
        skillRefs,
        modelTier,
        effort,
        maxTurns: row.maxTurns,
        outputKind,
        allowedTriggers: triggers.filter((t): t is NonNullable<typeof t> => t !== null),
        ...(flow ? { flow } : {}),
        ...(subagents ? { subagents } : {}),
        // The version's compaction threshold (Step 2g): absent takes the
        // engine's, 0 turns it off. The engine takes the lowest, so a value
        // here can only lower the engine's threshold.
        ...(row.compactionThresholdTokens !== null ? { compactionThresholdTokens: row.compactionThresholdTokens } : {}),
        // The calls that wait for a person (Step 2f): absent for a version that
        // defers nothing, so such a version compiles exactly as it did before.
        ...(deferredToolNames.length > 0 ? { deferredToolNames } : {}),
        // What the version asks of memory: absent for OFF, so every version
        // written before Step 2 compiles exactly as it did.
        // `memoryRecallForRun` and `rememberAfterRun` read it, through
        // `effectiveProfileMemory`.
        ...(memory.mode !== 'OFF' ? { memory } : {}),
    };

    const [textInput, startedAs] = opts.message
        ? [PROFILE_MESSAGE_INPUT_KEY, ' (message)']
        : opts.delegation
          ? [PROFILE_DELEGATION_INPUT_KEY, ' (delegation)']
          : opts.question
            ? [PROFILE_QUESTION_INPUT_KEY, ' (question)']
            : [null, opts.testRun ? ' (Test run)' : ''];

    return {
        key: workflowKey,
        name: `Agent profile, version ${row.version}${startedAs}`,
        description: PROFILE_RUN_DESCRIPTION,
        // The message, the question and the task a module hands over are text a person
        // wrote, so they are held to the long-text bound (4,000), not the
        // identifier bound (#6341, owner decision).
        ...(textInput !== null ? { requiredInput: [textInput], longTextInput: [textInput] } : {}),
        // A REQUEST for an engine that runs a profile: the Tool Runner (Step
        // 2c), or Managed Agents in a workspace that chose it (Step 5d).
        // Intersected by `selectRunDriver` with what the deployment and the
        // tenant permit, as for any definition.
        driver: opts.engine,
        // A Test run is read-only whatever the profile would do in force: it
        // is how a person tries a version, and a try must not queue proposals.
        // So is a flow with no propose node: what the person drew proposes
        // nothing, so the run is offered the read surface only. And so is a
        // question: asking is not a write (ADR 0004).
        ...(opts.testRun || opts.question || outputKind === 'ANSWER_ONLY' || flow?.readOnly ? { readOnly: true as const } : {}),
        steps: [
            {
                kind: 'SYNTHESIS',
                label: 'answer',
                // Never reached: admission refuses a profile on the static
                // engine before the run row exists. Kept honest anyway, the way
                // `ad-hoc-question` says what the static engine cannot do.
                synthesize: () => ({
                    text: 'No answer was produced: an agent profile runs on a reasoning engine.',
                    data: { answered: false, reason: 'PROFILE_NEEDS_REASONING_ENGINE' },
                }),
            },
        ],
        profile,
    };
}

export async function resolveRunDefinition(
    ctx: RequestContext,
    workflowKey: string,
    opts: { trigger?: ProfileTrigger } = {},
): Promise<ResolvedRunDefinition> {
    if (!isProfileRunKey(workflowKey)) {
        const def = getWorkflowDefinition(workflowKey);
        if (!def) throw badRequest(`Unknown workflow: ${workflowKey}`);
        // THE GENERIC START ROUTE STARTS NO AD-HOC QUESTION (#5304, owner
        // decision 2026-11-14). The questions route sanitises the question and
        // rate-limits the asker; `POST /agent-runs` does neither, so a question
        // started there skipped both. Held the way a profile's Test-run key is,
        // by the start path rather than its URL: the generic route names no
        // trigger and is no A2A delivery, and that is the start refused.
        //
        // Written as an ALLOWLIST of the paths that may start it, so a path
        // added later is refused until somebody decides otherwise:
        //   · ASK — `startInteractiveRun`, the questions route's own door;
        //   · AUTOMATION — an `INVOKE_AGENT` rule, which already started it
        //     and was not the subject of the decision;
        //   · an A2A delivery (`ctx.a2aInbound`), whose task is fenced, scanned
        //     and capped by the A2A door, and which the host-consumer pilot
        //     runbook allowlists this key for.
        // Before anything else is read: the refusal is about the request.
        const adHocQuestionStartAllowed =
            opts.trigger === 'ASK' || opts.trigger === 'AUTOMATION' || ctx.a2aInbound !== undefined;
        if (def.key === adHocQuestionWorkflow.key && !adHocQuestionStartAllowed) {
            throw refuse(
                'AD_HOC_QUESTION_USE_QUESTIONS_ROUTE',
                'An ad-hoc question is asked on the Ask page, through POST /agents/questions, which ' +
                    'sanitises it and rate-limits the asker. This start is not that route.',
            );
        }
        return { def };
    }

    if (!(await agentProfilesOn(ctx.tenantSlug))) {
        throw refuse('PROFILES_DISABLED', 'Agent profiles are not enabled for this workspace.');
    }
    const parsed = parseProfileRunKey(workflowKey);
    if (!parsed) {
        throw refuse('PROFILE_KEY_INVALID', 'An agent profile run key reads agent-profile:<profileId>@v<version>.');
    }
    // A Test-run key is accepted only from the Test-run usecase, and that
    // usecase only ever starts one: the two must agree.
    const testRun = opts.trigger === 'TEST_RUN';
    if (parsed.testRun !== testRun) {
        throw refuse(
            'PROFILE_TEST_RUN_KEY',
            'A Test run of an agent profile starts from the agent\'s Behaviour tab, and only a Test run uses its key.',
        );
    }
    // A message key likewise (Agent 365 Step 6b): only the messaging endpoint
    // starts one, and it starts nothing else. The key is what makes the
    // definition carry the message, so a MESSAGE start on a plain key would run
    // without the person's words, and a plain start on a message key would run
    // without a message to read.
    if (parsed.message !== (opts.trigger === 'MESSAGE')) {
        throw refuse(
            'PROFILE_MESSAGE_KEY',
            'A message run of an agent profile starts from a message in Teams or Outlook, and only a message run uses its key.',
        );
    }
    // And a delegation key (Islestone module 6.3c): only the module seam starts
    // one, for the same reason. Without the key the run would not be told its
    // task, and without the trigger it would have none to read.
    if (parsed.delegation !== (opts.trigger === 'DELEGATION')) {
        throw refuse(
            'PROFILE_DELEGATION_KEY',
            'A delegation run of an agent profile starts when a module hands the agent work, and only such a run uses its key.',
        );
    }
    // A question key starts from the Ask path alone, which is where the question
    // is cleaned, the asker counted and the kill switch asked. One way only: an
    // ASK start on a plain key runs the profile on its instructions.
    if (parsed.question && opts.trigger !== 'ASK') {
        throw refuse(
            'PROFILE_QUESTION_KEY',
            'A question run of an agent profile starts when a person asks that agent, and only such a run uses its key.',
        );
    }
    // A PROFILE KEY NAMES ITS TRIGGER (#5367). `allowedTriggers` is the
    // version's own statement of what may start it, and it can only be held
    // where the start says which trigger it is. A start that names none was
    // admitted unchecked, so a version allowing only TEST_RUN ran from an
    // automation rule or the generic start route. Before the version read:
    // the refusal is about the request, and costs nothing.
    if (!opts.trigger) {
        throw refuse(
            'PROFILE_TRIGGER_REQUIRED',
            'An agent profile runs from the Ask page, an automation rule or the Behaviour tab\'s Test run, as ' +
                'its version allows. This start is none of them.',
        );
    }

    const row = await runInTenantContext(ctx, (db) =>
        db.agentProfileVersion.findFirst({
            where: { tenantId: ctx.tenantId, profileId: parsed.profileId, version: parsed.version },
            select: VERSION_SELECT,
        }),
    );
    if (!row) throw refuse('PROFILE_NOT_FOUND', 'No agent profile version answers to this key in this workspace.');
    const inForce = row.status === 'APPROVED' && row.profile.currentApprovedVersion === row.version;
    if (!inForce && !(testRun && row.status === 'SUBMITTED')) {
        throw refuse(
            'PROFILE_VERSION_NOT_APPROVED',
            testRun
                ? 'A Test run tries the approved version in force or the version submitted for review.'
                : 'Only the approved version in force of an agent profile runs. Approve a version, then start it.',
        );
    }
    if (ctx.agentId && ctx.agentId !== row.profile.agentId) {
        throw refuse('PROFILE_AGENT_MISMATCH', "A profile runs as its own agent, and this caller speaks for another.");
    }
    if (profileContentHash(row.instructions, row.flowJson, row.subagentsJson) !== row.instructionsHash) {
        throw refuse(
            'PROFILE_HASH_MISMATCH',
            'The stored instructions or flow no longer match the hash their approval pinned. The version cannot run.',
        );
    }
    if (!row.allowedTriggers.includes(opts.trigger)) {
        throw refuse(
            'PROFILE_TRIGGER_NOT_ALLOWED',
            `This version does not allow the ${opts.trigger} trigger. Edit the profile to allow it.`,
        );
    }

    // The engine the workspace chose decides which reasoning engine the
    // profile asks for (Step 5d). Read as TEXT, through the reader the gate
    // uses, so a value this build does not know asks for the Tool Runner.
    const storedMode = await runInTenantContext(ctx, (db) => readStoredDriverMode(db, ctx.tenantId));
    const engine = profileEngineRequestFor(storedMode);
    // THE MANAGED AGENTS SWITCH (#5964): a workspace that chose the engine and
    // whose switch is off starts no run on it, refused by name before the run
    // row exists (`MANAGED_AGENTS_OFF`), rather than moved to the built-in
    // engine and refused there under a name that says nothing about why. The
    // choice, the connection and the provisioned agent are kept, so turning
    // the switch back on starts runs again.
    if (engine === 'managed-agents') await assertManagedAgentsOn({ tenantId: ctx.tenantId });
    // THE CODE-EXECUTION SWITCH (agent code execution, Step 4): a version that
    // names `run_code` starts only while the deployment and this workspace let
    // its agents run code, refused by name before the run row exists
    // (`CODE_EXECUTION_OFF`) rather than started without the tool. Whether the
    // chosen engine runs it is asked with the engine (`PROFILE_CODE_NOT_RUNNABLE`).
    if (namesRunCode(row.toolNames)) await assertCodeExecutionOn({ tenantId: ctx.tenantId });
    const def = compileProfileDefinition(workflowKey, row, {
        testRun,
        message: parsed.message,
        delegation: parsed.delegation,
        question: parsed.question,
        engine,
    });
    if (!def) {
        throw refuse('PROFILE_VERSION_NOT_APPROVED', 'This version carries a setting this build does not recognise.');
    }
    return { def };
}

/**
 * The run key an automation rule's target starts NOW (langflow 5.3, owner
 * decision 2026-12-11): a rule FOLLOWS its profile's version in force.
 *
 * A rule names `agent-profile:<profileId>` (or, saved before 5.3, a versioned
 * key); either becomes the run key of the version approved and in force at
 * this moment, which the resolver then admits with every check it makes of any
 * profile key (approval, hash, trigger, engine). Anything that is not a
 * profile target (a registered workflow, a malformed or Test-run key) is
 * returned unchanged, for the resolver to start or refuse by name. A profile
 * with no version in force is refused here by name, before a run row exists.
 */
export async function profileRunKeyInForce(ctx: RequestContext, ruleTarget: string): Promise<string> {
    if (!isProfileRunKey(ruleTarget)) return ruleTarget;
    const profileId = profileIdOfRuleTarget(ruleTarget);
    if (profileId === null) return ruleTarget;
    const profile = await runInTenantContext(ctx, (db) =>
        db.agentProfile.findFirst({
            where: { id: profileId, tenantId: ctx.tenantId },
            select: { currentApprovedVersion: true },
        }),
    );
    if (!profile) throw refuse('PROFILE_NOT_FOUND', 'No agent profile answers to this key in this workspace.');
    if (profile.currentApprovedVersion === null) {
        throw refuse(
            'PROFILE_NO_VERSION_IN_FORCE',
            'The rule follows this profile\'s approved version in force, and no version is in force. Approve one.',
        );
    }
    return profileRunKey(profileId, profile.currentApprovedVersion);
}

/**
 * The definition a STARTED run executes, rebuilt from what admission pinned.
 *
 * Read by the worker and by resume. A registered workflow key resolves from the
 * registry, as it always has. A profile key resolves from the run's own
 * `profileVersionId`, whatever that version's status is now, and only while
 * its instructions still hash to the run's `profileInstructionsHash`: the run
 * executes what it was admitted with, or nothing. `undefined` means the run
 * cannot continue, and the caller fails it.
 */
export async function resolvePinnedRunDefinition(
    ctx: RequestContext,
    run: { id: string; workflowKey: string; profileVersionId: string | null; profileInstructionsHash: string | null },
): Promise<WorkflowDefinition | undefined> {
    if (!isProfileRunKey(run.workflowKey)) return getWorkflowDefinition(run.workflowKey);
    const parsed = parseProfileRunKey(run.workflowKey);
    if (!parsed || !run.profileVersionId || !run.profileInstructionsHash) return undefined;
    const row = await runInTenantContext(ctx, (db) =>
        db.agentProfileVersion.findFirst({
            where: { id: run.profileVersionId!, tenantId: ctx.tenantId },
            select: VERSION_SELECT,
        }),
    );
    if (!row || row.profile.id !== parsed.profileId || row.version !== parsed.version) return undefined;
    if (profileContentHash(row.instructions, row.flowJson, row.subagentsJson) !== run.profileInstructionsHash) return undefined;
    // The engine the run RECORDED at admission (Step 5d), not the workspace's
    // choice now: the worker executes what admission pinned. Read as text
    // (#4241), so a value this build does not know asks for the Tool Runner.
    const recorded = await runInTenantContext(ctx, (db) => readRecordedRunDriver(db, ctx.tenantId, run.id));
    const def = compileProfileDefinition(run.workflowKey, row, {
        testRun: parsed.testRun,
        message: parsed.message,
        delegation: parsed.delegation,
        question: parsed.question,
        engine: profileEngineRequestFor(recorded),
    });
    // A flow whose steps this engine does not all perform: a run carrying one
    // was not admitted by this build, so it continues as nothing rather than
    // with a step drawn and never performed.
    if (!def || (def.profile?.flow && flowStepKindsNotRun(def.driver ?? 'static', def.profile.flow).length > 0)) {
        return undefined;
    }
    // Nor a version with sub-agents on an engine that does not run them: a run
    // admitted by a build that did, resumed by one that does not, continues as
    // nothing rather than half-delegated.
    if (def.profile?.subagents && !runsSubagents(def.driver ?? 'static')) return undefined;
    // Nor a version with deferred tools on an engine that does not park on
    // them (Step 2f): a run admitted by a build that did continues as nothing
    // rather than as though its calls did not wait.
    if (def.profile?.deferredToolNames && !runsDeferrals(def.driver ?? 'static')) return undefined;
    // Nor a version naming `run_code` on an engine that does not run it
    // (agent code execution, Step 4): it continues as nothing rather than
    // without the code tool its author chose.
    if (namesRunCode(def.profile?.toolNames) && !runsCode(def.driver ?? 'static')) return undefined;
    // Nor a version naming `recall_memory` on an engine that does not bind it
    // (agent memory, Step 5).
    if (namesRecallMemory(def.profile?.toolNames) && !runsMemoryRecall(def.driver ?? 'static')) return undefined;
    // Nor a version that remembers on an engine that does not (agent memory,
    // Step 6): it continues as nothing rather than forgetting what it was
    // approved to remember.
    if (remembers(def.profile?.memory) && !runsMemoryRemember(def.driver ?? 'static')) return undefined;
    return def;
}

/**
 * Admission's check that the chosen engine can run THIS profile version. Called
 * after the engine is chosen and before the run row exists, so a refusal leaves
 * nothing behind. It takes the profile, not only the engine, so a caller cannot
 * ask whether an engine runs profiles and forget to ask whether it runs the
 * version's flow.
 */
export function assertEngineRunsProfiles(driver: AgentDriver, profile: ProfileRunSpec): void {
    if (!isReasoningEngine(driver)) {
        throw refuse(
            'PROFILE_NEEDS_REASONING_ENGINE',
            'An agent profile runs on a reasoning engine, and this workspace runs the built-in engine.',
        );
    }
    if (!runsProfiles(driver)) {
        throw refuse(
            'PROFILE_ENGINE_CANNOT_RUN_PROFILES',
            `The ${driver} engine does not run agent profiles. A profile runs once an engine that renders its ` +
                'instructions is available.',
        );
    }
    // A drawn flow runs only on an engine that performs EVERY step it draws:
    // a step the engine cannot act on would be a line the model cannot follow,
    // recorded as drawn and never performed. The kinds it does not perform
    // are named.
    const notRun = profile.flow ? flowStepKindsNotRun(driver, profile.flow) : [];
    if (notRun.length > 0) {
        throw refuse(
            'PROFILE_FLOW_NOT_RUNNABLE',
            `This version's flow draws ${notRun.join(', ')} step(s), which the ${driver} engine does not perform. ` +
                'It is refused rather than run with a step drawn and never performed.',
            { stepKinds: notRun },
        );
    }
    // A version with sub-agents runs only on an engine that runs them (Step 2e):
    // never as though it had none.
    if (profile.subagents && profile.subagents.length > 0 && !runsSubagents(driver)) {
        throw refuse(
            'PROFILE_SUBAGENTS_NOT_RUNNABLE',
            `This version defines sub-agents, and the ${driver} engine does not run them. It is refused rather ` +
                'than run without its sub-agents.',
        );
    }
    // A version naming deferred tools runs only on an engine that parks on
    // them (Step 2f): never as though its calls did not wait for a person.
    if (profile.deferredToolNames && profile.deferredToolNames.length > 0 && !runsDeferrals(driver)) {
        throw refuse(
            'PROFILE_DEFERRALS_NOT_RUNNABLE',
            `This version waits for a person on ${profile.deferredToolNames.join(', ')}, and the ${driver} engine ` +
                'does not park a run on a deferred call. It is refused rather than run without the wait.',
        );
    }
    // A version naming `run_code` runs only on an engine that binds the run's
    // code sandbox (agent code execution, Step 4): never as though it had no
    // code tool.
    if (namesRunCode(profile.toolNames) && !runsCode(driver)) {
        throw refuse(
            'PROFILE_CODE_NOT_RUNNABLE',
            `This version names run_code, and the ${driver} engine does not run agent code. It is refused rather ` +
                'than run without the code tool.',
        );
    }
    // A version naming `recall_memory` runs only on an engine that binds the
    // agent's memory to its run (agent memory, Step 5).
    if (namesRecallMemory(profile.toolNames) && !runsMemoryRecall(driver)) {
        throw refuse(
            'PROFILE_MEMORY_NOT_RUNNABLE',
            `This version names recall_memory, and the ${driver} engine does not recall an agent's memories. ` +
                'It is refused rather than run without its memory.',
        );
    }
    // A version that remembers runs only on an engine that extracts its
    // memories after the run (agent memory, Steps 6 and 7, owner decisions
    // D-MEM-8 and D-MEM-9: `RUNS_MEMORY_REMEMBER`).
    if (remembers(profile.memory) && !runsMemoryRemember(driver)) {
        throw refuse(
            'PROFILE_MEMORY_REMEMBER_NOT_RUNNABLE',
            `This version remembers what its runs learn, and the ${driver} engine does not write an agent's ` +
                'memories. It is refused rather than run without remembering.',
        );
    }
}

// ─── The preview (Phase 4 of `docs/ai-architecture/langflow.md`) ────

/** What an engine would be handed for one stored version, as the approver reads it. */
export type ProfileRunPreview =
    | {
          readonly state: 'SHOWN';
          readonly version: number;
          /** The run this version can have: itself in force, a Test run under review, or none. */
          readonly runAs: 'RUN' | 'TEST_RUN' | null;
          /**
           * Set when admission would refuse this version on EVERY engine, so no
           * run — whatever `runAs` says it would be — receives the message.
           * `PROFILE_FLOW_NOT_RUNNABLE` for a flow drawing a step no engine
           * performs (a `subagent` step, until 5.6).
           */
          readonly runRefused: ProfileRunRefusedOnEveryEngine | null;
          /**
           * The operator's block, from `operatorInstructionsLines`, the
           * function both profile engines put in the system prompt: the
           * instructions and, for a flow version, its drawn steps (5.2).
           */
          readonly operatorBlock: string;
          /** The run message, from `runMessage`, the function the engines call. */
          readonly message: string;
          /** The run is offered the read surface only. */
          readonly readOnly: boolean;
      }
    /** No such version on this agent's profile. */
    | { readonly state: 'NOT_FOUND' }
    /** The stored content no longer verifies, or carries a setting this build cannot read: no run has a message. */
    | { readonly state: 'UNRUNNABLE' };

/**
 * THE EXACT RUN MESSAGE a stored version would give an engine (Phase 4.1).
 *
 * Built by the run path's own two functions and nothing else:
 * `compileProfileDefinition`, which the resolver and the worker call, and
 * `runMessage`, which the Tool Runner and Flue call, at the first step with no
 * declared input (a profile declares none). So the panel cannot show a message
 * the engine would not send. The content hash is recomputed first, as the
 * resolver does: a version whose content no longer verifies has no message.
 *
 * Read under the profile surface's own gate (`admin.agent_registry`, 404 when
 * profiles are off). Writes nothing.
 */
export async function previewProfileRunMessage(
    ctx: RequestContext,
    agentId: string,
    version: number,
): Promise<ProfileRunPreview> {
    await assertMayManageProfiles(ctx);
    const row = await runInTenantContext(ctx, (db) =>
        db.agentProfileVersion.findFirst({
            where: { tenantId: ctx.tenantId, version, profile: { agentId } },
            select: VERSION_SELECT,
        }),
    );
    if (!row || row.profile.agentId !== agentId) return { state: 'NOT_FOUND' };
    if (profileContentHash(row.instructions, row.flowJson, row.subagentsJson) !== row.instructionsHash) return { state: 'UNRUNNABLE' };
    const inForce = row.status === 'APPROVED' && row.profile.currentApprovedVersion === row.version;
    const runAs = inForce ? 'RUN' : row.status === 'SUBMITTED' ? 'TEST_RUN' : null;
    const testRun = runAs === 'TEST_RUN';
    // The engine does not change what the panel shows (the message and
    // whether the run is read-only), and the refusal below asks every engine.
    const def = compileProfileDefinition(profileRunKey(row.profile.id, row.version, { testRun }), row, {
        testRun,
        message: false,
        delegation: false,
        question: false,
        engine: 'tool-runner',
    });
    if (!def || !def.profile) return { state: 'UNRUNNABLE' };
    return {
        state: 'SHOWN',
        version: row.version,
        runAs,
        runRefused: refusedOnEveryEngine(def.profile),
        operatorBlock: operatorInstructionsLines(def.profile).join('\n'),
        message: runMessage(def),
        readOnly: def.readOnly === true,
    };
}

/** What the preview names when admission would refuse a version on every engine. */
export type ProfileRunRefusedOnEveryEngine = 'PROFILE_FLOW_NOT_RUNNABLE' | 'PROFILE_ENGINE_CANNOT_RUN_PROFILES';

/**
 * Would admission refuse this version on every engine there is? Asked through
 * `assertEngineRunsProfiles` itself, once per driver, so the panel cannot say
 * "a run receives this message" for a version admission refuses — which,
 * since Phase 5.2, is a version whose flow draws a step no engine performs.
 *
 * Sub-agents and deferred tools are not named here (#5764): the Tool Runner
 * runs both, so neither refuses a version on every engine. Should a brake on
 * `RUNS_SUBAGENTS` or `RUNS_DEFERRALS` be pulled, admission still refuses such
 * a version by name, and this answers the general
 * `PROFILE_ENGINE_CANNOT_RUN_PROFILES`, which is then true.
 */
export function refusedOnEveryEngine(profile: ProfileRunSpec): ProfileRunRefusedOnEveryEngine | null {
    const someEngineRuns = AGENT_DRIVERS.some((driver) => {
        try {
            assertEngineRunsProfiles(driver, profile);
            return true;
        } catch (err) {
            if (err instanceof AppError) return false;
            throw err;
        }
    });
    if (someEngineRuns) return null;
    if (profile.flow) return 'PROFILE_FLOW_NOT_RUNNABLE';
    return 'PROFILE_ENGINE_CANNOT_RUN_PROFILES';
}
