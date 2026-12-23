/**
 * The Behaviour tab's view of an agent profile, as
 * `GET /api/t/:slug/admin/agents/:agentId/profile` returns it (Step 1b,
 * #4144). A client copy of `AgentProfileView` in
 * `usecases/agent-profiles.ts`, because a client component does not import a
 * usecase module.
 */
import type { AgentFlow } from '@/lib/agentic/agent-flow';
import type {
    ProfileEffort,
    ProfileModelTier,
    ProfileOutputKind,
    ProfileSkillOption,
    ProfileSkillRef,
    ProfileSubagent,
    ProfileTrigger,
} from '@/lib/agentic/agent-profile';
import { isProfileProposeTool } from '@/lib/agentic/agent-profile';
import { PROFILE_MEMORY_OFF, type ProfileMemory } from '@/lib/agentic/memory/profile-memory';
import type { PersonaDomain, PersonaLine } from '@/lib/agentic/personas/types';
import { RECALL_MEMORY_TOOL } from '@/lib/mcp/tool-catalogue';

export type ProfileVersionStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'RETIRED';

export interface ProfilePerson {
    label: string | null;
    isViewer: boolean;
}

export interface ProfileVersionView {
    id: string;
    version: number;
    status: ProfileVersionStatus;
    instructions: string;
    instructionsHash: string;
    toolNames: string[];
    /**
     * The drawn flow (Phase 1 of `docs/ai-architecture/langflow.md`), or null.
     * The content hash the approver sends covers it, so the tab renders it and
     * diffs it beside the instructions.
     */
    flow: AgentFlow | null;
    /** The flow's step kinds this workspace's engine does not perform (Phase 5.2); `[]` with no flow. */
    flowStepsNotRun: string[];
    /**
     * The inline sub-agents (Step 2e), in name order, instructions included, or
     * `[]` for a version with none. The content hash covers them, so the tab
     * renders and diffs them beside the instructions.
     */
    subagents: ProfileSubagent[];
    skillRefs: ProfileSkillRef[];
    modelTier: ProfileModelTier;
    effort: ProfileEffort;
    maxTurns: number;
    /**
     * The version's compaction threshold (Step 2g): null takes the engine's,
     * 0 turns compaction off, any other number lowers it.
     */
    compactionThresholdTokens: number | null;
    /**
     * The propose tools whose calls wait for a person (Step 2f). Absent reads
     * as none, for a view built before the field existed.
     */
    deferredToolNames?: string[];
    /**
     * The version's memory settings (agent memory, Step 2). Absent reads as
     * Off, for a view built before the field existed.
     */
    memory?: ProfileMemory;
    outputKind: ProfileOutputKind;
    allowedTriggers: ProfileTrigger[];
    author: ProfilePerson;
    submittedAt: string | null;
    decidedBy: ProfilePerson | null;
    decidedAt: string | null;
    rejectionReason: string | null;
    retiredAt: string | null;
    createdAt: string;
    canDecide: boolean;
    /**
     * The persona the profile started from (agent personas, Step 2), whether
     * this version differs from it, and the persona's version today. Absent or
     * null for a profile written from nothing.
     */
    persona?: { key: string; version: number; edited: boolean; catalogueVersion: number | null } | null;
}

/** What the editor starts from: a version, or a persona in a version's shape. */
export type ProfileDraftSource = Pick<
    ProfileVersionView,
    | 'instructions'
    | 'toolNames'
    | 'flow'
    | 'subagents'
    | 'skillRefs'
    | 'modelTier'
    | 'effort'
    | 'maxTurns'
    | 'compactionThresholdTokens'
    | 'deferredToolNames'
    | 'memory'
    | 'outputKind'
    | 'allowedTriggers'
>;

/** One persona as `GET …/profile/personas` lists it for this agent (Step 3). */
export interface PersonaOption {
    key: string;
    version: number;
    line: PersonaLine;
    domains: PersonaDomain[];
    /** The persona's own sentence, in English: what an unedited adoption files as the AI system's purpose. */
    intendedPurpose: string;
    input: Omit<ProfileDraftSource, 'flow' | 'subagents' | 'compactionThresholdTokens' | 'deferredToolNames'>;
    ungrantedTools: string[];
    /** Tools it names that no agent is offered in this deployment today, granted or not. */
    unavailableTools: string[];
}

export interface PersonaOptions {
    blocked: string | null;
    fillsPurpose: boolean;
    personas: PersonaOption[];
}

/**
 * A persona as the editor's starting point. The tools stay as the persona names
 * them, so the editor leaves the ungranted ones out BY NAME. What depends on a
 * tool the agent lacks is turned down with it: recall without the recall tool,
 * which the save refuses, and proposals with no propose tool, which the save
 * takes although such a version could propose nothing.
 *
 * `grantedTools` is the list the editor picks from, never the persona list's own
 * `ungrantedTools`: the two are read at different times, and a tool granted in
 * between would be selected with its memory or its proposals switched off.
 */
export function draftFromPersona(persona: PersonaOption, grantedTools: readonly string[]): ProfileDraftSource {
    const granted = persona.input.toolNames.filter((name) => grantedTools.includes(name));
    return {
        ...persona.input,
        flow: null,
        subagents: [],
        compactionThresholdTokens: null,
        memory: granted.includes(RECALL_MEMORY_TOOL) ? persona.input.memory : PROFILE_MEMORY_OFF,
        outputKind: granted.some(isProfileProposeTool) ? persona.input.outputKind : 'ANSWER_ONLY',
    };
}

export interface ProfileView {
    profile: { profileId: string; currentApprovedVersion: number | null; runKey: string | null; followKey: string } | null;
    versions: ProfileVersionView[];
    options: {
        tools: string[];
        skills: ProfileSkillOption[];
        /**
         * The server's `ProfileCodeToolStanding` (agent code execution, Step 4),
         * when the agent holds `run_code`; `null` when it does not. Not offered,
         * the tool is not in `tools`, and `reason` says why.
         */
        codeExecution?:
            | { offered: true; reason: null }
            | { offered: false; reason: 'CODE_EXECUTION_OFF' | 'PROFILE_CODE_NOT_RUNNABLE' }
            | null;
    };
    /** The server's `ProfileTestRunState` (Step 2c): available, or why not. */
    testRun:
        | { available: true; approvedVersionOnly?: true }
        | { available: false; reason: 'ENGINE_DOES_NOT_RUN_PROFILES'; engine: 'STATIC' | 'FLUE' }
        | { available: false; reason: 'ENGINE_NOT_IN_FORCE' }
        | { available: false; reason: 'MANAGED_AGENTS_NOT_IN_FORCE' }
        | { available: false; reason: 'AGENT_NOT_READY' };
    /**
     * Whether the workspace lets agents use memory (the owner's switch, agent
     * memory Step 2). Absent reads as on, so an older view shows no notice.
     */
    workspaceMemoryEnabled?: boolean;
    /** Whether this viewer may start the profile from a persona now (agent personas, Step 4). */
    personasOffered?: boolean;
    limits: {
        instructionsMaxChars: number;
        maxTurns: number;
        rejectionReasonMaxChars: number;
        skillCatalogueBudgetBytes: number;
        /** What a version's compaction threshold may be (Step 2g). */
        compactionThreshold: {
            min: number;
            maxByTier: Record<ProfileModelTier, number>;
            engineDefaultByTier: Record<ProfileModelTier, number>;
        };
    };
}

/** The refusal reason a profile route's error body carries, if any. */
export function refusalReason(body: unknown): string | null {
    const reason = (body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details?.reason;
    return typeof reason === 'string' ? reason : null;
}

/**
 * The figures of a `SKILL_CATALOGUE_OVER_BUDGET` refusal (the 409 the save and
 * the approval answer, #4589: `details.bytes` and `details.budget`), or null
 * for any other body. The tab words the refusal itself, in the reader's
 * language, from these figures; both are the server's.
 */
export function catalogueOverBudget(body: unknown): { bytes: number; budget: number } | null {
    if (refusalReason(body) !== 'SKILL_CATALOGUE_OVER_BUDGET') return null;
    const { bytes, budget } = (body as { error: { details: { bytes?: unknown; budget?: unknown } } }).error.details;
    return typeof bytes === 'number' && typeof budget === 'number' ? { bytes, budget } : null;
}
