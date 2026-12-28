/**
 * AGENT PROFILES — the vocabulary, the run key and which engines run one
 * (Step 1a of `docs/claude-agent-sdk-design.md`, #4143).
 *
 * A profile is what a registered agent should DO, as its tenant wrote it: the
 * instructions, the tools it uses (a subset of its grants), the skills it
 * mounts, a model tier, an effort, a turn bound, what it may produce and what
 * may start it. A version runs only once a person other than its author has
 * approved it, and a run pins the version and the hash of its instructions.
 *
 * Pure: no Prisma, no server import and no Node built-in, so a client
 * component can hold the vocabularies the builder offers (Step 1b). The
 * instructions hash is computed on the server, in the writer. The writer is
 * `src/app-layer/usecases/agent-profiles.ts`; the resolver that turns an
 * approved version into a run definition is
 * `src/app-layer/usecases/agent-profile-runs.ts`.
 */
import { MCP_PROPOSE_TOOL_NAMES, RECALL_MEMORY_TOOL, RUN_CODE_TOOL, isModuleProposeTool } from '@/lib/mcp/tool-catalogue';

import type { AgentDriver } from './agent-driver';
import type { FlowStepSpec } from './agent-flow';
import { ENGINE_CAPS } from './workflow-types';

/**
 * The model tiers a profile may name. A tier, never a model id: which model a
 * tier means is the deployment's decision, made by the engine's residency
 * resolver, so a tenant cannot name a model the deployment does not offer.
 * Pinned by the CHECK `AgentProfileVersion_model_tier_allowed`.
 */
export const PROFILE_MODEL_TIERS = ['balanced', 'deep'] as const;
export type ProfileModelTier = (typeof PROFILE_MODEL_TIERS)[number];

/** Pinned by the CHECK `AgentProfileVersion_effort_allowed`. */
export const PROFILE_EFFORTS = ['low', 'medium', 'high'] as const;
export type ProfileEffort = (typeof PROFILE_EFFORTS)[number];

/**
 * What may start a run of the profile: the Ask page, an automation rule's
 * `INVOKE_AGENT`, the builder's Test run, a member's message in Teams or
 * Outlook (`MESSAGE`, Agent 365 Step 6; owner decision 2026-12-13: one
 * trigger for both), or a module that hands the agent work about one of its
 * records (`DELEGATION`, Islestone module 6.3c: a work item's delegate).
 * Pinned by the CHECK `AgentProfileVersion_triggers_allowed`.
 * Each trigger site checks its own value against the version it starts (Step
 * 1b and Phase 2).
 *
 * Every READER takes this list; a version holding a value outside it compiles
 * to nothing. What a version may be SAVED with is `WRITABLE_PROFILE_TRIGGERS`.
 */
export const PROFILE_TRIGGERS = ['ASK', 'AUTOMATION', 'TEST_RUN', 'MESSAGE', 'DELEGATION'] as const;
export type ProfileTrigger = (typeof PROFILE_TRIGGERS)[number];

/**
 * The triggers a version may be saved with. A new trigger joins this list one
 * deploy AFTER it joins `PROFILE_TRIGGERS`: readers learn a value before any
 * writer can store it, so a container still running the build before cannot
 * meet a version it would refuse to compile. `MESSAGE` was read in 6a and is
 * written since 6b, which ships the messaging endpoint that starts such a run.
 * `DELEGATION` was read in 6.3c1 of the Islestone module and is written since
 * 6.3c2, which offers it where it can mean something (`./delegation-trigger.ts`).
 */
export const WRITABLE_PROFILE_TRIGGERS = ['ASK', 'AUTOMATION', 'TEST_RUN', 'MESSAGE', 'DELEGATION'] as const satisfies readonly ProfileTrigger[];
export type WritableProfileTrigger = (typeof WRITABLE_PROFILE_TRIGGERS)[number];

export const PROFILE_OUTPUT_KINDS = ['ANSWER_ONLY', 'ANSWER_AND_PROPOSALS'] as const;
export type ProfileOutputKind = (typeof PROFILE_OUTPUT_KINDS)[number];

/**
 * The turn bound. A profile can only narrow the engine's step ceiling, never
 * raise it. Pinned by the CHECK `AgentProfileVersion_max_turns_bounded`.
 */
export const PROFILE_MAX_TURNS: number = ENGINE_CAPS.MAX_STEPS;

/**
 * A version's compaction threshold, in tokens (Step 2g of
 * `docs/claude-tool-runner-design.md`): NULL takes the engine's, `0` turns
 * compaction off, and any other value is this minimum to this maximum, pinned
 * by the CHECK `AgentProfileVersion_compaction_threshold_bounded`. The writer
 * also refuses a value above the TIER's engine threshold
 * (`COMPACTION_THRESHOLD_ABOVE_TIER`): a profile may lower it, never raise it.
 */
export const PROFILE_COMPACTION_THRESHOLD_MIN = 10_000;
export const PROFILE_COMPACTION_THRESHOLD_MAX = 150_000;

/** The instructions' size cap, after sanitising. */
export const PROFILE_INSTRUCTIONS_MAX_CHARS = 16_000;

/** A rejection reason's size cap, after sanitising. */
export const PROFILE_REJECTION_REASON_MAX_CHARS = 1_000;

/** At most this many tools and skills, as the CHECKs hold. */
export const PROFILE_MAX_TOOLS = 128;
export const PROFILE_MAX_SKILLS = 32;

/** A skill the profile mounts: one the product ships, or one of the tenant's own. */
export interface ProfileSkillRef {
    readonly origin: 'repository' | 'tenant';
    readonly name: string;
}

/**
 * A skill the Behaviour tab's picker offers (#4590): the ref, and what its one
 * catalogue line costs on every turn (`catalogBytes` of that skill alone).
 * Lines add, so the editor's running total of the chosen options is exactly
 * what the save prices against `limits.skillCatalogueBudgetBytes`. Never sent
 * back: the save takes `ProfileSkillRef` only.
 */
export interface ProfileSkillOption extends ProfileSkillRef {
    readonly catalogueBytes: number;
}

// ─── The run key ────────────────────────────────────────────────────

/**
 * The workflow key a profile run is started under. The prefix cannot collide
 * with a registered workflow key, which never contains a colon.
 *
 * A TEST RUN carries the suffix `:test-run` (Step 2c). The key is the one thing
 * about a run that every later reader sees, the worker that executes it
 * included, so it is where the run says it is a Test run: the worker rebuilds
 * the definition read-only from it, and the Runs tab can tell one apart.
 * Admission accepts the suffix only from the Test-run usecase.
 */
export const PROFILE_RUN_KEY_PREFIX = 'agent-profile:';

/** The suffix that marks a profile run as a Test run. */
export const PROFILE_TEST_RUN_SUFFIX = ':test-run';

/**
 * The suffix that marks a profile run as started by a message in Teams or
 * Outlook (Agent 365 Step 6b). Like the Test run's, the key is where the run
 * says so: the definition a message run compiles to declares the message as its
 * one input (`PROFILE_MESSAGE_INPUT_KEY`), and the worker rebuilds that same
 * definition from the key. Admission accepts it only from the messaging
 * endpoint's usecase, with the MESSAGE trigger.
 */
export const PROFILE_MESSAGE_SUFFIX = ':message';

/** The run input a message run carries: the person's message, as plain text. */
export const PROFILE_MESSAGE_INPUT_KEY = 'message';

/**
 * The suffix that marks a profile run a module asked for about one of its
 * records (Islestone module 6.3c: a work item handed to its agent). As the
 * message's: the key is where the run says so, the definition declares the
 * task as its one input (`PROFILE_DELEGATION_INPUT_KEY`), and the worker
 * rebuilds that same definition from the key. Admission accepts it only from
 * `startModuleAgentRun` (`usecases/module-agent-runs.ts`), with the
 * DELEGATION trigger.
 */
export const PROFILE_DELEGATION_SUFFIX = ':delegation';

/** The run input a delegation run carries: what the module asks the agent, as plain text. */
export const PROFILE_DELEGATION_INPUT_KEY = 'task';

/**
 * The suffix that marks a profile run as a question a person asked this agent
 * in the assistant or on the Ask page. As the message's: the definition
 * declares the question as its one input (`PROFILE_QUESTION_INPUT_KEY`), and
 * the worker rebuilds that definition from the key. The run is read-only
 * whatever the version's output kind (ADR 0004). Admission accepts it with the
 * ASK trigger alone, which only `startInteractiveRun` names.
 */
export const PROFILE_QUESTION_SUFFIX = ':question';

/** The run input a question run carries: the question, as plain text. */
export const PROFILE_QUESTION_INPUT_KEY = 'question';

const RUN_KEY = /^agent-profile:([a-z0-9]{1,64})@v([1-9][0-9]{0,8})(:test-run|:message|:delegation|:question)?$/;

export function profileRunKey(
    profileId: string,
    version: number,
    opts: { testRun?: boolean; message?: boolean; delegation?: boolean; question?: boolean } = {},
): string {
    const suffixes = [
        ...(opts.testRun ? [PROFILE_TEST_RUN_SUFFIX] : []),
        ...(opts.message ? [PROFILE_MESSAGE_SUFFIX] : []),
        ...(opts.delegation ? [PROFILE_DELEGATION_SUFFIX] : []),
        ...(opts.question ? [PROFILE_QUESTION_SUFFIX] : []),
    ];
    if (suffixes.length > 1) throw new Error('A profile run is a Test run, a message run, a delegation run or a question run, only ever one of them.');
    return `${PROFILE_RUN_KEY_PREFIX}${profileId}@v${version}${suffixes[0] ?? ''}`;
}

/** Does this key ask for a profile, well-formed or not? */
export function isProfileRunKey(key: string): boolean {
    return key.startsWith(PROFILE_RUN_KEY_PREFIX);
}

/**
 * The profile id and version a key names, or null for a key that asks for a
 * profile but is not well formed. A malformed key is REFUSED by the resolver,
 * never treated as a registered workflow key.
 */
export function parseProfileRunKey(
    key: string,
): { profileId: string; version: number; testRun: boolean; message: boolean; delegation: boolean; question: boolean } | null {
    const m = RUN_KEY.exec(key);
    if (!m) return null;
    return {
        profileId: m[1],
        version: Number(m[2]),
        testRun: m[3] === PROFILE_TEST_RUN_SUFFIX,
        message: m[3] === PROFILE_MESSAGE_SUFFIX,
        delegation: m[3] === PROFILE_DELEGATION_SUFFIX,
        question: m[3] === PROFILE_QUESTION_SUFFIX,
    };
}

/**
 * The `agents` message key, and its values, naming a profile run for a person
 * (#5374): "Behaviour v3" or "Behaviour v3 — Test run". Null for a key that is
 * not a well-formed profile run key, which the caller names as it always did.
 *
 * The run lists and the run page name a run by its workflow definition, and a
 * profile key has none, so they used to print the raw key.
 */
export function profileRunLabel(workflowKey: string): {
    key: 'runs.profileRun.run' | 'runs.profileRun.testRun' | 'runs.profileRun.message' | 'runs.profileRun.delegation' | 'runs.profileRun.question';
    values: { version: number };
} | null {
    const parsed = parseProfileRunKey(workflowKey);
    if (!parsed) return null;
    const key = parsed.testRun
        ? 'runs.profileRun.testRun'
        : parsed.message
          ? 'runs.profileRun.message'
          : parsed.delegation
            ? 'runs.profileRun.delegation'
            : parsed.question
              ? 'runs.profileRun.question'
              : 'runs.profileRun.run';
    return { key, values: { version: parsed.version } };
}

// ─── What a Test run can reach ──────────────────────────────────────

/**
 * Does a version name NO tool a read-only run is offered (#5374)?
 *
 * A Test run is read-only: it withholds the propose surface. A version whose
 * tools are all propose tools therefore offers it nothing, and the run would
 * settle `EMPTY_CATALOGUE` having sent nothing. The Test-run start refuses it
 * up front (`TEST_RUN_NO_READ_TOOL`), and the Behaviour tab disables the
 * button with the same reason. Every tool not on a propose catalogue is a
 * read tool, an external tool included, so this asks the propose lists only:
 * the legacy product's and every module's (P11.3c3).
 */
export function profileNamesNoReadTool(toolNames: readonly string[]): boolean {
    const propose: readonly string[] = MCP_PROPOSE_TOOL_NAMES;
    return !toolNames.some((name) => !propose.includes(name) && !isModuleProposeTool(name));
}

// ─── Which engines run a profile ────────────────────────────────────

/**
 * DOES THIS ENGINE RUN AN AGENT PROFILE — render its pinned instructions as the
 * operator's own fenced block, offer only its tools and mount its skills?
 *
 * TRUE FOR THE TOOL RUNNER ONLY (Step 2c). Flue stays false by decision, not
 * gap (owner, 2026-10-26): it builds its prompt from a workflow's description
 * and steps, so it would run a profile while ignoring the instructions.
 * Admission refuses a profile on an engine that cannot run one, before the run
 * row exists. Sending profile instructions to a model is a data category on
 * the Anthropic sub-processor row, recorded with this entry.
 *
 * A `Record<AgentDriver, boolean>`, as `REASONING_ENGINE` is, so a driver added
 * to `AGENT_DRIVERS` without a classification here is a compile error.
 */
const RUNS_PROFILES: Readonly<Record<AgentDriver, boolean>> = {
    static: false,
    flue: false,
    // TRUE since Step 2c (#4150): the driver renders the pinned instructions as
    // the operator's fenced block and offers only `profileTools`, and the
    // Anthropic row of `docs/sub-processors.md` names "tenant-authored agent
    // instructions" in the same diff.
    'tool-runner': true,
    // TRUE since Step 5b (#4165): the driver sends the pinned instructions in
    // the session's `system` override, fenced as the operator's block, and
    // only `profileTools` are dispatched. A profile reaches it from Step 5d
    // (#4167), in a workspace that chose it (`profileEngineRequestFor`).
    'managed-agents': true,
};

export function runsProfiles(driver: AgentDriver): boolean {
    return RUNS_PROFILES[driver];
}

/**
 * WHICH ENGINE A PROFILE'S DEFINITION ASKS FOR (Step 5d of
 * `docs/claude-managed-agents-design.md`, #4167), given the engine mode the
 * workspace chose (at admission) or the run recorded (in the worker).
 *
 * The Managed Agents engine for a workspace that chose it, the Tool Runner for
 * every other. A REQUEST, as every definition's `driver` is: `selectRunDriver`
 * still intersects it with what the deployment and the tenant permit, so a
 * workspace that chose MANAGED_AGENTS on a deployment whose switch is off gets
 * the static engine and admission refuses the profile by name
 * (`PROFILE_NEEDS_REASONING_ENGINE`), exactly as before this engine existed.
 * Every other mode keeps the answer every profile had before Step 5d.
 */
export function profileEngineRequestFor(mode: string | null | undefined): AgentDriver {
    return mode === 'MANAGED_AGENTS' ? 'managed-agents' : 'tool-runner';
}

/**
 * WHICH STEPS OF A DRAWN FLOW DOES THIS ENGINE PERFORM (Phase 5 of
 * `docs/ai-architecture/langflow.md`)?
 *
 * Per engine AND per step kind, because a flow runs only on an engine that
 * performs EVERY step it draws: a step the engine cannot act on would reach the
 * model as a line it cannot follow, and the run would settle COMPLETED with
 * that step recorded as drawn and never performed — a step that looks enforced
 * and is not, the rule `agent-flow.ts` refuses a checkpoint by. So admission
 * refuses a flow carrying any step its engine does not perform
 * (`PROFILE_FLOW_NOT_RUNNABLE`, naming the kinds), before the run row exists.
 *
 *   - READ, PROPOSE and SYNTHESIS on the Tool Runner (5.2, 2026-12-10): a read
 *     or propose step names a tool the version is granted, which the run is
 *     offered and calls through the funnel like any other, and the drawn steps
 *     reach the model inside the operator's block (`operator-instructions.ts`).
 *   - SUBAGENT on the Tool Runner (5.6, 2026-12-10): the step names one of the
 *     version's own inline sub-agents, which the run's `delegate` tool runs
 *     (`RUNS_SUBAGENTS`), and the operator's block names it by the word the
 *     tool takes. A step that still names another profile (the retired
 *     `profileRef`) is never run by any engine, whatever this table says
 *     (`flowStepKindsNotRun`).
 *   - CHECKPOINT on the Tool Runner (5.1, 2026-12-11): the engine holds a later
 *     segment's tools back and parks at the `checkpoint` tool. Every reader of a
 *     parked checkpoint shipped in deploy 1 with this entry false on every
 *     engine; this entry was flipped in a pull request of its own once that
 *     build was in production, so reverting it is the rollback.
 *   - Managed Agents, Flue and the static engine: none. Turning an entry on is
 *     a reviewed diff, beside the engine support that makes the step real.
 *
 * A `Record` over the drivers and the step kinds, so a new driver or a new
 * step kind is a compile error until it is classified here.
 */
const NO_FLOW_STEPS: Readonly<Record<FlowStepSpec['kind'], boolean>> = {
    READ: false,
    PROPOSE: false,
    SYNTHESIS: false,
    SUBAGENT: false,
    CHECKPOINT: false,
};

const RUNS_FLOW_STEPS: Readonly<Record<AgentDriver, Readonly<Record<FlowStepSpec['kind'], boolean>>>> = {
    static: NO_FLOW_STEPS,
    flue: NO_FLOW_STEPS,
    'tool-runner': {
        READ: true,
        PROPOSE: true,
        SYNTHESIS: true,
        SUBAGENT: true,
        CHECKPOINT: true,
    },
    'managed-agents': NO_FLOW_STEPS,
};

/**
 * The step kinds of `flow` this engine does not perform, each named once, in
 * the order they first appear. Empty means the engine runs the whole flow.
 */
export function flowStepKindsNotRun(
    driver: AgentDriver,
    flow: { readonly stepsSpec: readonly Pick<FlowStepSpec, 'kind' | 'subagent'>[] },
): FlowStepSpec['kind'][] {
    const out: FlowStepSpec['kind'][] = [];
    for (const step of flow.stepsSpec) {
        // A SUBAGENT step with no sub-agent of the version's own named the
        // retired other-profile target: no engine hands work to one.
        const runs = RUNS_FLOW_STEPS[driver][step.kind] && (step.kind !== 'SUBAGENT' || step.subagent !== undefined);
        if (!runs && !out.includes(step.kind)) out.push(step.kind);
    }
    return out;
}

/*
 * Whether the profile surface is on for a workspace is no longer read here.
 * Since #4557 an organization can decide it when the deployment leaves
 * `AGENT_PROFILES` unset, so the answer needs a database read:
 * `agentProfilesDecisionFor` in `agent-switches-policy.ts`, over the pure rule
 * in `agent-switches.ts`. A synchronous reader of the environment alone would
 * report a switch an organization turned on as off.
 */

// ─── Inline sub-agents (Step 2e, #4594) ─────────────────────────────

/**
 * At most this many sub-agents per version (Step 2e of
 * `docs/claude-tool-runner-design.md`, "Delegation → 1. The model").
 */
export const PROFILE_MAX_SUBAGENTS = 4;

/**
 * A sub-agent's name: snake case like a tool name, so it sits in a guard
 * source (`tool-runner-subagent.<name>-tool-args:…`), a ledger column and an
 * audit row as an identifier. The pattern admits no `-`, `:` or `.`, so in a
 * guard source the name ends exactly at the first `-tool-`. The CHECK
 * `WorkflowStep_subagent_name_shape` holds the same pattern.
 */
export const SUBAGENT_NAME_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

/**
 * One inline sub-agent of a profile version. It has NO description (owner
 * decision 2, 2026-11-13): the parent chooses by name alone, so nothing of a
 * child's text reaches the parent's context.
 *
 * Its tools and skills are SUBSETS of the version's, and its turn limit is at
 * most the version's: a sub-agent can do less than its parent, never more.
 */
export interface ProfileSubagent {
    readonly name: string;
    /** Sanitised and scanned at the write seam, as the version's are. */
    readonly instructions: string;
    /** Non-empty, deduplicated, sorted; every name one of the version's `toolNames`. */
    readonly toolNames: readonly string[];
    /** Deduplicated, sorted; every ref one of the version's `skillRefs`. */
    readonly skillRefs: readonly ProfileSkillRef[];
    /** 1 to the version's own `maxTurns`. */
    readonly maxTurns: number;
}

/** Why a version's sub-agents are refused. Each is a 400, named, never a silent drop. */
export type ProfileSubagentRefusal =
    | 'SUBAGENTS_TOO_MANY'
    | 'SUBAGENT_NAME_INVALID'
    | 'SUBAGENT_NAME_DUPLICATE'
    | 'SUBAGENT_INSTRUCTIONS_EMPTY'
    | 'SUBAGENT_INSTRUCTIONS_TOO_LONG'
    | 'SUBAGENT_INSTRUCTIONS_REFUSED'
    | 'SUBAGENT_NAMES_NO_TOOL'
    | 'SUBAGENT_TOOL_NOT_IN_VERSION'
    | 'SUBAGENT_SKILL_NOT_IN_VERSION'
    | 'SUBAGENT_MAX_TURNS_ABOVE_VERSION';

/** What a sub-agent's sets are checked against: the version's own. */
export interface SubagentParentSets {
    readonly toolNames: readonly string[];
    readonly skillRefs: readonly ProfileSkillRef[];
    readonly maxTurns: number;
}

export type SubagentCheck =
    | { readonly ok: true; readonly subagents: readonly ProfileSubagent[] }
    | {
          readonly ok: false;
          readonly reason: ProfileSubagentRefusal;
          readonly message: string;
          /** The sub-agent's name and the offending tools or skills, for `details`. */
          readonly details: Readonly<Record<string, unknown>>;
      };

const skillRefKey = (r: ProfileSkillRef): string => `${r.origin}:${r.name}`;

function compareSkillRefs(a: ProfileSkillRef, b: ProfileSkillRef): number {
    const ka = a.origin + a.name;
    const kb = b.origin + b.name;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/**
 * CHECK A VERSION'S SUB-AGENTS against the version's own sets, and put them in
 * canonical form. Pure: the instructions are taken as the caller sanitised
 * them, and the text scan is the caller's (it is a server module).
 *
 * Every rule is a refusal BY NAME, the first one found, naming the sub-agent
 * and what it named that the version does not hold. The canonical form sorts
 * the list by name and each list inside a sub-agent, so the stored string,
 * and therefore the content hash, does not depend on the order the editor sent.
 */
export function checkProfileSubagents(
    raw: ReadonlyArray<{
        readonly name: string;
        readonly instructions: string;
        readonly toolNames: readonly string[];
        readonly skillRefs: readonly ProfileSkillRef[];
        readonly maxTurns: number;
    }>,
    version: SubagentParentSets,
    limits: { readonly instructionsMaxChars: number },
): SubagentCheck {
    const refuse = (reason: ProfileSubagentRefusal, message: string, details: Record<string, unknown>): SubagentCheck => ({
        ok: false,
        reason,
        message,
        details,
    });
    if (raw.length > PROFILE_MAX_SUBAGENTS) {
        return refuse(
            'SUBAGENTS_TOO_MANY',
            `A version has at most ${PROFILE_MAX_SUBAGENTS} sub-agents.`,
            { max: PROFILE_MAX_SUBAGENTS, count: raw.length },
        );
    }
    const versionTools = new Set(version.toolNames);
    const versionSkills = new Set(version.skillRefs.map(skillRefKey));
    const seen = new Set<string>();
    const out: ProfileSubagent[] = [];
    for (const s of raw) {
        const name = s.name.trim();
        if (!SUBAGENT_NAME_PATTERN.test(name)) {
            return refuse(
                'SUBAGENT_NAME_INVALID',
                'A sub-agent\'s name is 2 to 40 lowercase letters, digits and underscores, starting with a letter.',
                { subagent: name },
            );
        }
        if (seen.has(name)) {
            return refuse('SUBAGENT_NAME_DUPLICATE', `Two sub-agents are called ${name}.`, { subagent: name });
        }
        seen.add(name);
        const instructions = s.instructions.trim();
        if (instructions === '') {
            return refuse('SUBAGENT_INSTRUCTIONS_EMPTY', `Sub-agent ${name} has no instructions.`, { subagent: name });
        }
        if (instructions.length > limits.instructionsMaxChars) {
            return refuse(
                'SUBAGENT_INSTRUCTIONS_TOO_LONG',
                `Sub-agent ${name}'s instructions are at most ${limits.instructionsMaxChars} characters.`,
                { subagent: name, maxChars: limits.instructionsMaxChars },
            );
        }
        const toolNames = [...new Set(s.toolNames.map((t) => t.trim()))].sort();
        if (toolNames.length === 0) {
            return refuse('SUBAGENT_NAMES_NO_TOOL', `Sub-agent ${name} names no tool.`, { subagent: name });
        }
        const outsideTools = toolNames.filter((t) => !versionTools.has(t));
        if (outsideTools.length > 0) {
            return refuse(
                'SUBAGENT_TOOL_NOT_IN_VERSION',
                `Sub-agent ${name} names ${outsideTools.join(', ')}, which this version does not. A sub-agent uses a ` +
                    'subset of its version\'s tools.',
                { subagent: name, tools: outsideTools },
            );
        }
        const skillRefs = [
            ...new Map(s.skillRefs.map((r) => ({ origin: r.origin, name: r.name.trim() })).map((r) => [skillRefKey(r), r])).values(),
        ].sort(compareSkillRefs);
        const outsideSkills = skillRefs.filter((r) => !versionSkills.has(skillRefKey(r))).map(skillRefKey);
        if (outsideSkills.length > 0) {
            return refuse(
                'SUBAGENT_SKILL_NOT_IN_VERSION',
                `Sub-agent ${name} names ${outsideSkills.join(', ')}, which this version does not mount. A sub-agent ` +
                    'uses a subset of its version\'s skills.',
                { subagent: name, skills: outsideSkills },
            );
        }
        if (!Number.isInteger(s.maxTurns) || s.maxTurns < 1 || s.maxTurns > version.maxTurns) {
            return refuse(
                'SUBAGENT_MAX_TURNS_ABOVE_VERSION',
                `Sub-agent ${name}'s turn limit is 1 to the version's own (${version.maxTurns}).`,
                { subagent: name, maxTurns: s.maxTurns, versionMaxTurns: version.maxTurns },
            );
        }
        out.push({ name, instructions, toolNames, skillRefs, maxTurns: s.maxTurns });
    }
    out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { ok: true, subagents: out };
}

/**
 * The canonical stored form: JSON of the list sorted by name, each object's
 * keys in a fixed order. NULL for an empty list, never `[]`, so a version with
 * no sub-agents takes the content hash it has always taken.
 */
export function serializeProfileSubagents(subagents: readonly ProfileSubagent[]): string | null {
    if (subagents.length === 0) return null;
    const sorted = [...subagents].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return JSON.stringify(
        sorted.map((s) => ({
            name: s.name,
            instructions: s.instructions,
            toolNames: [...s.toolNames],
            skillRefs: s.skillRefs.map((r) => ({ origin: r.origin, name: r.name })),
            maxTurns: s.maxTurns,
        })),
    );
}

/**
 * A stored list, read back STRICTLY: one this build cannot parse, one that is
 * not canonical, or one whose sets are no longer subsets of the version's own,
 * is `null`, and the resolver compiles it to nothing. A version with
 * sub-agents is never run as though it had none.
 */
export function parseStoredProfileSubagents(json: string, version: SubagentParentSets): readonly ProfileSubagent[] | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(json);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const raw: Array<Parameters<typeof checkProfileSubagents>[0][number]> = [];
    for (const item of parsed) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const keys = Object.keys(item).sort().join(',');
        if (keys !== 'instructions,maxTurns,name,skillRefs,toolNames') return null;
        const { name, instructions, toolNames, skillRefs, maxTurns } = item as Record<string, unknown>;
        if (typeof name !== 'string' || typeof instructions !== 'string' || typeof maxTurns !== 'number') return null;
        if (!Array.isArray(toolNames) || !toolNames.every((t) => typeof t === 'string')) return null;
        if (!Array.isArray(skillRefs)) return null;
        const refs: ProfileSkillRef[] = [];
        for (const r of skillRefs) {
            const { origin, name: refName } = (r ?? {}) as { origin?: unknown; name?: unknown };
            if ((origin !== 'repository' && origin !== 'tenant') || typeof refName !== 'string') return null;
            refs.push({ origin, name: refName });
        }
        raw.push({ name, instructions, toolNames: toolNames as string[], skillRefs: refs, maxTurns });
    }
    const checked = checkProfileSubagents(raw, version, { instructionsMaxChars: PROFILE_INSTRUCTIONS_MAX_CHARS });
    if (!checked.ok) return null;
    // Canonical or nothing: a list this build would have stored differently
    // was not written by this writer.
    if (serializeProfileSubagents(checked.subagents) !== json) return null;
    return checked.subagents;
}

/**
 * The sub-agents as the approver reads them: every field, every word of the
 * instructions, in name order. Text, rendered in a `<pre>` and diffed against
 * the version in force, so the approver approves every word a run can send.
 */
export function describeSubagentsForReview(subagents: readonly ProfileSubagent[]): string {
    return [...subagents]
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((s) =>
            [
                `Sub-agent: ${s.name}`,
                `Tools: ${s.toolNames.join(', ')}`,
                `Skills: ${s.skillRefs.length > 0 ? s.skillRefs.map(skillRefKey).join(', ') : '(none)'}`,
                `Turn limit: ${s.maxTurns}`,
                'Instructions:',
                s.instructions,
            ].join('\n'),
        )
        .join('\n\n');
}

/**
 * DOES THIS ENGINE RUN A VERSION'S INLINE SUB-AGENTS — offer the parent the
 * `delegate` tool and run each delegation as a nested loop under the parent's
 * caps and identity?
 *
 * Admission refuses a version with sub-agents on an engine whose entry is
 * false (`PROFILE_SUBAGENTS_NOT_RUNNABLE`), before the run row exists, so a
 * version with sub-agents is never run as though it had none. Flue's stays
 * false: Flue runs no profile.
 *
 * A `Record<AgentDriver, boolean>`, as `RUNS_PROFILES` is, so a new driver is
 * a compile error until it is classified here.
 */
const RUNS_SUBAGENTS: Readonly<Record<AgentDriver, boolean>> = {
    static: false,
    flue: false,
    // TRUE since Step 2e (#4594), in a commit of its own: reverting it refuses
    // every sub-agent version by name rather than running it without its
    // delegates. The driver offers `delegate` to the parent and runs each
    // delegation through the one loop body, under the parent's identity, caps
    // and latch. A sub-agent's instructions are "tenant-authored agent
    // instructions", which the Anthropic row of `docs/sub-processors.md`
    // already names.
    'tool-runner': true,
    // FALSE (Step 5b): the agent Inflect provisions carries no `multiagent`,
    // and the engine offers no `delegate`. A version with sub-agents is
    // refused by name on it rather than run without its delegates.
    'managed-agents': false,
};

export function runsSubagents(driver: AgentDriver): boolean {
    return RUNS_SUBAGENTS[driver];
}

/**
 * DOES THIS ENGINE RUN A VERSION'S DEFERRED TOOLS (Step 2f of
 * `docs/claude-tool-runner-design.md`, #5530): park the run on its own
 * transcript when it calls one, and continue it once a person decides the
 * proposal in the queue?
 *
 * Admission refuses a version naming deferred tools on an engine whose entry
 * is false (`PROFILE_DEFERRALS_NOT_RUNNABLE`), before the run row exists, so a
 * version is never run as though it had no deferrals: its calls would queue
 * and move on, and the person approving it was told the agent waits.
 *
 * Deploy 1 of Step 2f taught every reader what a parked run means (the
 * refusals, the settlements, the resume branch) with every entry false; deploy
 * 2 added the parking path and turned the Tool Runner's entry on, in a commit
 * of its own.
 *
 * A `Record<AgentDriver, boolean>`, as `RUNS_SUBAGENTS` is, so a new driver is a
 * compile error until it is classified here.
 */
/** Is this tool name one of the propose surface's? The catalogue's own list. */
export function isProfileProposeTool(name: string): boolean {
    return (MCP_PROPOSE_TOOL_NAMES as readonly string[]).includes(name);
}

const RUNS_DEFERRALS: Readonly<Record<AgentDriver, boolean>> = {
    static: false,
    flue: false,
    // TRUE since Step 2f deploy 2 (#5530), in a commit of its own, after every
    // reader shipped in deploy 1: the engine parks a run on a deferred call
    // and resumes it from its transcript once a person decides. Reverting it
    // refuses every version with deferred tools by name rather than running
    // it as though its calls did not wait.
    'tool-runner': true,
    // FALSE (Step 5b): a session cannot be parked on a transcript Inflect
    // holds, so a version with deferred tools is refused by name.
    'managed-agents': false,
};

export function runsDeferrals(driver: AgentDriver): boolean {
    return RUNS_DEFERRALS[driver];
}

/**
 * DOES THIS ENGINE RUN `run_code` (agent code execution, Step 4,
 * `docs/agent-code-execution-design.md`, "Engines"): bind the run's code
 * sandbox to its invocation and offer the tool to a version that names it?
 *
 * Admission refuses a version naming `run_code` on an engine whose entry is
 * false (`PROFILE_CODE_NOT_RUNNABLE`), before the run row exists, so a version
 * is never run as though it had no code tool; a profile save and approval
 * refuse it on the engine the workspace would run it on, and the Behaviour
 * tab does not offer it there.
 *
 * The brake `CODE_EXECUTION_ACTIVE` (`code-execution/brake.ts`) is separate:
 * true here means the engine offers the tool; the brake, released in Step 6,
 * refuses every call again when set back to false.
 *
 * Flue stays false by decision (owner, 2026-12-20): it runs only Inflect's own
 * repository workflows, none of which needs to run code, and it runs no
 * profile. Its own sandbox family stays banned by import as a second door
 * (D-CX-3).
 *
 * A `Record<AgentDriver, boolean>`, as `RUNS_SUBAGENTS` is, so a new driver is a
 * compile error until it is classified here.
 */
const RUNS_CODE: Readonly<Record<AgentDriver, boolean>> = {
    // Neither runs a profile; Flue stays off by decision (above).
    static: false,
    flue: false,
    // The Tool Runner binds the run's sandbox (Step 3) and offers the tool
    // under the four keys (Step 4). Turned on in a commit of its own, so that
    // reverting it refuses every version naming `run_code` by name rather than
    // running it without the tool.
    'tool-runner': true,
    // TRUE since Step 7: approval provisions the agent declaring `run_code`
    // (the same definition the Tool Runner offers), and the driver binds the
    // run's sandbox and offers the tool under the four keys, closing it when
    // the segment settles, parks or is handed on. The program runs on
    // Inflect's gateway, never in Anthropic's container. Turned on in a commit
    // of its own, so that reverting it refuses every version naming
    // `run_code` on this engine by name.
    'managed-agents': true,
};

export function runsCode(driver: AgentDriver): boolean {
    return RUNS_CODE[driver];
}

/**
 * Does this engine bind `recall_memory` to a profile's run (agent memory,
 * Step 5)? Both engines that run profiles do: the Tool Runner, and Managed
 * Agents, whose provisioned agent carries the tool as a custom tool and whose
 * calls come back through the same funnel. A new engine must say.
 */
const RUNS_MEMORY_RECALL: Readonly<Record<AgentDriver, boolean>> = {
    // Neither runs a profile.
    static: false,
    flue: false,
    'tool-runner': true,
    'managed-agents': true,
};

export function runsMemoryRecall(driver: AgentDriver): boolean {
    return RUNS_MEMORY_RECALL[driver];
}

/**
 * WHICH ENGINES REMEMBER (agent memory; owner decisions D-MEM-8 and D-MEM-9 of
 * 2026-12-21). The Tool Runner holds the run's whole conversation at the end
 * and extracts facts with the run's own client and model (Step 6). Managed
 * Agents (Step 7) reads the session's history before the session is settled
 * and makes the two calls through a remember client on the run's workspace,
 * which sends nothing but a Messages call to the run's model. A version that
 * remembers is refused at admission on an engine whose entry is false
 * (`PROFILE_MEMORY_REMEMBER_NOT_RUNNABLE`). Each engine's entry is flipped in a
 * commit of its own, so reverting it is that engine's rollback. A new engine
 * must say.
 */
const RUNS_MEMORY_REMEMBER: Readonly<Record<AgentDriver, boolean>> = {
    static: false,
    flue: false,
    'tool-runner': true,
    'managed-agents': true,
};

export function runsMemoryRemember(driver: AgentDriver): boolean {
    return RUNS_MEMORY_REMEMBER[driver];
}

/** Does this version's memory setting remember? */
export function remembers(memory: { readonly mode: string } | undefined): boolean {
    return memory?.mode === 'RECALL_AND_REMEMBER';
}

/** Does this tool list name `recall_memory`? */
export function namesRecallMemory(toolNames: readonly string[] | undefined): boolean {
    return (toolNames ?? []).includes(RECALL_MEMORY_TOOL);
}

/** Does this tool list name `run_code`? The list a profile version or a flow segment carries. */
export function namesRunCode(toolNames: readonly string[] | undefined): boolean {
    return (toolNames ?? []).some((name) => name === RUN_CODE_TOOL);
}

/** Why a version's deferred tools are refused (Step 2f): each a refusal by name, at save and at approval. */
export type ProfileDeferredToolRefusal =
    | 'DEFERRED_TOOL_NOT_IN_VERSION'
    | 'DEFERRED_TOOL_NOT_A_PROPOSE_TOOL'
    | 'DEFERRED_TOOLS_WITH_FLOW'
    | 'SUBAGENT_TOOL_DEFERRED';

/**
 * THE VERSION'S DEFERRED TOOLS, checked (Step 2f, "1. Which calls can be
 * deferred"): each a tool of the version, each a propose tool, none named by a
 * sub-agent (a child's loop cannot park), and none beside a flow (a flow
 * carries its own checkpoints). Returned sorted and deduplicated, or refused by
 * name, never silently dropped. Pure, so the save and the approval ask the same
 * question.
 */
export function checkProfileDeferredTools(
    names: readonly string[],
    version: {
        readonly toolNames: readonly string[];
        readonly subagents?: readonly ProfileSubagent[];
        readonly hasFlow: boolean;
    },
):
    | { readonly ok: true; readonly deferredToolNames: string[] }
    | { readonly ok: false; readonly reason: ProfileDeferredToolRefusal; readonly message: string; readonly tool?: string } {
    const canonical = [...new Set(names.map((n) => n.trim()))].sort();
    if (canonical.length === 0) return { ok: true, deferredToolNames: [] };
    if (version.hasFlow) {
        return {
            ok: false,
            reason: 'DEFERRED_TOOLS_WITH_FLOW',
            message: 'A version with a drawn flow carries its own checkpoints; it names no deferred tools.',
        };
    }
    for (const tool of canonical) {
        if (!version.toolNames.includes(tool)) {
            return {
                ok: false,
                reason: 'DEFERRED_TOOL_NOT_IN_VERSION',
                message: `${tool} is not one of this version's tools, so a call to it cannot wait for a person.`,
                tool,
            };
        }
        if (!isProfileProposeTool(tool)) {
            return {
                ok: false,
                reason: 'DEFERRED_TOOL_NOT_A_PROPOSE_TOOL',
                message: `${tool} is not a propose tool. Only a call that queues a proposal can wait for a person.`,
                tool,
            };
        }
        const sub = (version.subagents ?? []).find((s) => s.toolNames.includes(tool));
        if (sub) {
            return {
                ok: false,
                reason: 'SUBAGENT_TOOL_DEFERRED',
                message: `Sub-agent ${sub.name} names ${tool}, and a sub-agent cannot wait for a person. Remove it from the sub-agent or stop deferring it.`,
                tool,
            };
        }
    }
    return { ok: true, deferredToolNames: canonical };
}

/**
 * A STORED `deferredToolNames`, read back strictly: a sorted, deduplicated
 * subset of the version's `toolNames`, each a propose tool, none named by a
 * sub-agent. `null` for a list this build would not have written, so a version
 * carrying one compiles to nothing rather than running with different waits.
 * `[]` for a version that defers nothing.
 */
export function parseStoredDeferredToolNames(
    stored: readonly string[],
    version: { readonly toolNames: readonly string[]; readonly subagents?: readonly ProfileSubagent[] },
): readonly string[] | null {
    const canonical = [...new Set(stored)].sort();
    if (canonical.length !== stored.length || canonical.some((n, i) => n !== stored[i])) return null;
    const subagentTools = new Set((version.subagents ?? []).flatMap((s) => s.toolNames));
    for (const name of stored) {
        if (!version.toolNames.includes(name) || !isProfileProposeTool(name) || subagentTools.has(name)) return null;
    }
    return stored;
}
