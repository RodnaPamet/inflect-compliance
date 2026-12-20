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
import type { ProfileMemory } from '@/lib/agentic/memory/profile-memory';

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
