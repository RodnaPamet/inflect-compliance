/**
 * The lightweight agent builder (Inflect Business P11.3c; U25).
 *
 * The admin console's way for a workspace to set up an agent over the module
 * tools it holds: choose a template or describe the job, pick tools, set the
 * triggers, test it, and switch it on. It is NOT a second builder and NOT a
 * second register. Every act here is the register's own usecase under the
 * register's own key (`admin.agent_registry`):
 *
 *   - building registers the agent (`registerAgentInTx`, the agent and its EU
 *     AI Act entry in one transaction), grants each tool through
 *     `grantAgentTool` and its checks, writes the profile's first version
 *     (`createAgentProfile`) and submits it;
 *   - a version runs only once a person other than its author approves it
 *     (`approveAgentProfileVersion`), a Test run is the profile's own, the risk
 *     assessment is the register's questionnaire, and switching on is
 *     `activateRegisteredAgent` with every precondition it asks.
 *
 * So an agent built here is an ordinary register agent: the same tool funnel,
 * grants, kill switch and decision log, and its authority only narrows.
 *
 * What makes it the builder's: the tools it offers are the agent tools of the
 * Inflect Business modules the workspace holds: their read tools
 * (`MCP_MODULE_READ_TOOL_NAMES`) and, once module proposals are released
 * (`MODULE_PROPOSALS_IMPLEMENTED`), their propose tools
 * (`MCP_MODULE_PROPOSE_TOOL_NAMES`), which queue a proposal a person decides,
 * and the agents it shows are those whose whole authority is such tools
 * (`isBuilderAgent`): not retired, not an auditor, not a legacy placeholder,
 * and no grant of a legacy or external tool. An agent holding a legacy tool
 * is the full register's, and the builder answers 404 for it.
 *
 * The builder derives what the register asks for, and takes none of it from
 * the caller: the autonomy level is the highest any chosen tool needs, the
 * data scope the widest any of them reaches on every call, the agent is first
 * party, a deployer's, and reversible (it reads and answers, and what it
 * proposes waits in the one proposal queue for a person, who approves it as
 * their own act). The EU AI Act questionnaire is the
 * person's to answer, all four questions.
 *
 * A version may be taught with skills (Islestone module 7.1b): the page offers
 * those of the held modules that a run may mount, a template names its own, and
 * a revision keeps what the version before it had. The person who approves is
 * shown them, and the profile's own checks decide which are accepted.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors/types';
import {
    MCP_MODULE_PROPOSE_TOOL_NAMES,
    MCP_MODULE_READ_TOOL_NAMES,
    MCP_OWN_RECORD_TOOL_NAMES,
    isModuleProposeTool,
    mcpToolCapabilityClass,
    moduleOfMcpTool,
} from '@/lib/mcp/tool-catalogue';
import type { ProfileSkillRef } from '@/lib/agentic/agent-profile';
import { repositorySkillCatalogue } from '@/lib/agentic/flue/skills/resolve';
import { MODULE_PROPOSALS_IMPLEMENTED } from '@/lib/agentic/proposal-kind-rollout';
import { toolMounted } from '@/lib/mcp/mount-gated-tools';
import { baseDataScopeForTool } from '@/lib/mcp/tool-data-scope';
import { AUTONOMY_REQUIRED_BY_CAPABILITY } from '@/lib/agentic/autonomy-ceiling';
import { moduleOfSkill } from '@/lib/modules/agent-skills';
import { agentTemplateFor, agentTemplatesFor } from '@/lib/modules/agent-templates';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { AgentDataAccessScope, AgentProfileVersionStatus, AgentRiskTier, AgentStatus } from '@prisma/client';

import type { RequestContext } from '../types';
import { assertAgentGovernanceWrite } from '../policies/agent-governance.policies';
import {
    BuildAgentSchema,
    BuilderBehaviourSchema,
    type BuilderBehaviourInput,
} from '../schemas/agent-builder.schemas';
import { RegisterAgentSchema } from '../schemas/agent-registry.schemas';
import type { AgentProfileVersionInput } from '../schemas/agent-profile.schemas';
import { activateRegisteredAgent, registerAgentInTx, suspendRegisteredAgent } from './agent-registry';
import { grantAgentTool } from './agent-tool-exposure';
import {
    approveAgentProfileVersion,
    assertMayManageProfiles,
    checkAgentProfileSkills,
    checkAgentProfileVersionInput,
    createAgentProfile,
    createAgentProfileVersion,
    getAgentProfile,
    rejectAgentProfileVersion,
    startAgentProfileTestRun,
    submitAgentProfileVersion,
} from './agent-profiles';
import {
    completeAgentRiskAssessment,
    getAgentRiskAssessmentState,
    saveAgentAssessmentAnswer,
} from './agent-risk-assessment';

/** The settings a builder version takes and the person does not choose. */
export const BUILDER_VERSION_DEFAULTS = {
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 12,
} as const;

/** At most this many agents are listed; one more is read to say there are more. */
export const BUILDER_AGENT_LIST_CAP = 100;

/** The data rungs in order, for the widest a set of tools reaches. */
const DATA_RUNGS: readonly AgentDataAccessScope[] = [
    'NONE',
    'READ_METADATA',
    'READ_TENANT_DATA',
    'WRITE_TENANT_DATA',
    'EXTERNAL_EGRESS',
];

/**
 * The builder's own refusals, each its `details.reason`. Every sentence is a
 * literal at its throw, so the error dictionary carries its Bulgarian.
 */
export type BuilderRefusal = 'NO_MODULE_TOOLS' | 'TOOL_NOT_OFFERED' | 'TEMPLATE_NOT_OFFERED' | 'AGENT_NAME_IN_USE' | 'AGENT_NOT_IN_BUILDER';

// ─── What the builder offers ────────────────────────────────────────

export interface BuilderTool {
    name: string;
    module: GrantedModuleId;
    /** A read answers; a propose tool queues a proposal a person decides. */
    capability: 'read' | 'propose';
}

/**
 * The agent tools of the modules a workspace holds, module by module, reads
 * first. A module's propose tools join only while module proposals are
 * released: the brake that withdraws them from every engine's catalogue
 * withdraws them here too, so the builder never saves a tool no run is offered.
 * For the same reason it leaves out the tools an agent works its own record with
 * (`MCP_OWN_RECORD_TOOL_NAMES`): only an agent calling with its own key has them;
 * and a tool while no evaluation record opens it (`toolMounted`).
 */
export function builderToolsFor(held: readonly GrantedModuleId[] | null | undefined): BuilderTool[] {
    const holds = new Set(held ?? []);
    return (Object.keys(MCP_MODULE_READ_TOOL_NAMES) as GrantedModuleId[])
        .sort()
        .filter((m) => holds.has(m))
        .flatMap((m): BuilderTool[] => [
            ...MCP_MODULE_READ_TOOL_NAMES[m].filter((name) => !MCP_OWN_RECORD_TOOL_NAMES.includes(name) && toolMounted(name)).map((name: string) => ({ name, module: m, capability: 'read' as const })),
            ...(MODULE_PROPOSALS_IMPLEMENTED
                ? MCP_MODULE_PROPOSE_TOOL_NAMES[m].filter(toolMounted).map((name: string) => ({ name, module: m, capability: 'propose' as const }))
                : []),
        ]);
}

/**
 * The skills of the modules a workspace holds that a run may mount, by name.
 * None while no evaluation record passes: the picker offers what a save accepts.
 */
export function builderSkillsFor(held: readonly GrantedModuleId[] | null | undefined): ProfileSkillRef[] {
    if (!held || held.length === 0) return [];
    return [...repositorySkillCatalogue(held).keys()]
        .filter((name) => moduleOfSkill(name) !== null)
        .sort()
        .map((name) => ({ origin: 'repository' as const, name }));
}

/**
 * Whether an agent is the builder's: live, not an auditor or a legacy
 * placeholder, and every tool it is granted a module's. An agent with no grant
 * yet is the builder's too, so one whose first save failed can be finished.
 */
export function isBuilderAgent(agent: {
    status: AgentStatus;
    isAuditor: boolean;
    isLegacyPlaceholder: boolean;
    deletedAt: Date | null;
    toolNames: readonly string[];
}): boolean {
    if (agent.status === 'RETIRED' || agent.deletedAt !== null) return false;
    if (agent.isAuditor || agent.isLegacyPlaceholder) return false;
    return agent.toolNames.every((t) => moduleOfMcpTool(t) !== null);
}

/**
 * What a builder agent needs next, from its live state:
 *
 *   - SET_UP_BEHAVIOUR: no version to run or approve (none yet, or the last
 *     was retired);
 *   - SUBMIT: its newest version is a draft nobody submitted;
 *   - AWAIT_APPROVAL: its newest version waits for a person other than its
 *     author;
 *   - REVISE: its newest version was rejected and none is in force;
 *   - ASSESS_RISK: a version is in force and nobody scored the agent;
 *   - SWITCH_ON: approved and scored, not yet on;
 *   - ON / SUSPENDED: its status, whatever a newer version waits for.
 */
export type BuilderNextStep =
    | 'SET_UP_BEHAVIOUR'
    | 'SUBMIT'
    | 'AWAIT_APPROVAL'
    | 'REVISE'
    | 'ASSESS_RISK'
    | 'SWITCH_ON'
    | 'ON'
    | 'SUSPENDED';

export function builderNextStep(state: {
    status: AgentStatus;
    riskTier: AgentRiskTier | null;
    profile: { currentApprovedVersion: number | null; latestStatus: AgentProfileVersionStatus | null } | null;
}): BuilderNextStep {
    if (state.status === 'ACTIVE') return 'ON';
    if (state.status === 'SUSPENDED') return 'SUSPENDED';
    const p = state.profile;
    if (p === null || p.currentApprovedVersion === null) {
        switch (p?.latestStatus ?? null) {
            case 'DRAFT':
                return 'SUBMIT';
            case 'SUBMITTED':
                return 'AWAIT_APPROVAL';
            case 'REJECTED':
                return 'REVISE';
            default:
                return 'SET_UP_BEHAVIOUR';
        }
    }
    return state.riskTier === null ? 'ASSESS_RISK' : 'SWITCH_ON';
}

/** The highest autonomy any of the tools needs: a read needs 1, a proposal 2. */
export function autonomyForTools(toolNames: readonly string[]): number {
    return Math.max(...toolNames.map((t) => AUTONOMY_REQUIRED_BY_CAPABILITY[mcpToolCapabilityClass(t)]));
}

/** The widest data rung any of the tools reaches on every call. */
export function dataScopeForTools(toolNames: readonly string[]): AgentDataAccessScope {
    const rank = (s: AgentDataAccessScope) => {
        const i = DATA_RUNGS.indexOf(s);
        return i === -1 ? DATA_RUNGS.length : i;
    };
    return toolNames.map(baseDataScopeForTool).reduce((a, b) => (rank(b) > rank(a) ? b : a), 'NONE');
}

/** Refuse any tool that is not an agent tool of a module the workspace holds. */
function assertToolsOffered(ctx: RequestContext, toolNames: readonly string[]): void {
    const offered = new Set(builderToolsFor(ctx.heldModules).map((t) => t.name));
    if (offered.size === 0) {
        throw new ValidationError(
            'This workspace holds no module whose tools the agent builder offers. The full agent register sets up agents over the other tools.',
            { reason: 'NO_MODULE_TOOLS' satisfies BuilderRefusal },
        );
    }
    const outside = [...new Set(toolNames)].filter((t) => !offered.has(t));
    if (outside.length > 0) {
        throw new ValidationError(
            'The agent builder offers only the tools of the modules this workspace holds; one or more tools named are not among them.',
            { reason: 'TOOL_NOT_OFFERED' satisfies BuilderRefusal, tools: outside },
        );
    }
}

/** The profile version a builder behaviour stands for. */
function versionInputOf(behaviour: BuilderBehaviourInput): AgentProfileVersionInput {
    return {
        instructions: behaviour.instructions,
        toolNames: [...new Set(behaviour.toolNames)].sort(),
        skillRefs: behaviour.skillRefs ?? [],
        modelTier: BUILDER_VERSION_DEFAULTS.modelTier,
        effort: BUILDER_VERSION_DEFAULTS.effort,
        maxTurns: behaviour.maxTurns ?? BUILDER_VERSION_DEFAULTS.maxTurns,
        // An answer alone withholds every propose tool from the agent's runs, so
        // a version that is given one says it proposes.
        outputKind: behaviour.toolNames.some(isModuleProposeTool) ? 'ANSWER_AND_PROPOSALS' : 'ANSWER_ONLY',
        allowedTriggers: [...new Set(behaviour.allowedTriggers)].sort(),
    };
}

// ─── Reading ────────────────────────────────────────────────────────

const AGENT_SELECT = {
    id: true,
    name: true,
    description: true,
    status: true,
    riskTier: true,
    ownerUserId: true,
    isAuditor: true,
    isLegacyPlaceholder: true,
    deletedAt: true,
    createdAt: true,
    tools: { select: { toolName: true }, orderBy: { toolName: 'asc' as const }, take: 200 },
    profile: {
        select: {
            currentApprovedVersion: true,
            versions: { select: { version: true, status: true }, orderBy: { version: 'desc' as const }, take: 1 },
        },
    },
} as const;

type AgentRow = {
    id: string;
    name: string;
    description: string | null;
    status: AgentStatus;
    riskTier: AgentRiskTier | null;
    ownerUserId: string;
    isAuditor: boolean;
    isLegacyPlaceholder: boolean;
    deletedAt: Date | null;
    createdAt: Date;
    tools: { toolName: string }[];
    profile: { currentApprovedVersion: number | null; versions: { version: number; status: AgentProfileVersionStatus }[] } | null;
};

export interface BuilderAgentSummary {
    id: string;
    name: string;
    description: string | null;
    status: AgentStatus;
    riskTier: AgentRiskTier | null;
    ownerUserId: string;
    toolNames: string[];
    profile: { currentApprovedVersion: number | null; latestVersion: number | null; latestStatus: AgentProfileVersionStatus | null } | null;
    nextStep: BuilderNextStep;
    createdAt: string;
}

function summaryOf(row: AgentRow): BuilderAgentSummary {
    const latest = row.profile?.versions[0] ?? null;
    const profile = row.profile
        ? {
              currentApprovedVersion: row.profile.currentApprovedVersion,
              latestVersion: latest?.version ?? null,
              latestStatus: latest?.status ?? null,
          }
        : null;
    return {
        id: row.id,
        name: row.name,
        description: row.description,
        status: row.status,
        riskTier: row.riskTier,
        ownerUserId: row.ownerUserId,
        toolNames: row.tools.map((t) => t.toolName),
        profile,
        nextStep: builderNextStep({ status: row.status, riskTier: row.riskTier, profile }),
        createdAt: row.createdAt.toISOString(),
    };
}

function isBuilderRow(row: AgentRow): boolean {
    return isBuilderAgent({ ...row, toolNames: row.tools.map((t) => t.toolName) });
}

/** The builder's agent, or a 404 for anything else, in the caller's transaction. */
async function findBuilderAgent(db: PrismaTx, ctx: RequestContext, agentId: string): Promise<BuilderAgentSummary> {
    const row = (await db.registeredAgent.findFirst({
        where: { id: agentId, tenantId: ctx.tenantId },
        select: AGENT_SELECT,
    })) as AgentRow | null;
    if (!row || !isBuilderRow(row)) {
        throw new NotFoundError('No agent of the agent builder has this id.', {
            reason: 'AGENT_NOT_IN_BUILDER' satisfies BuilderRefusal,
        });
    }
    return summaryOf(row);
}

/**
 * The builder's agent, after the builder's own gate (the profile surface and
 * the register key), so no act reads an agent before it is permitted.
 */
async function assertBuilderAgent(ctx: RequestContext, agentId: string): Promise<BuilderAgentSummary> {
    await assertMayManageProfiles(ctx);
    return runInTenantContext(ctx, (db) => findBuilderAgent(db, ctx, agentId));
}

/**
 * The builder's page: what it offers (the held modules' tools, skills and
 * templates) and the agents it shows, each with what it needs next.
 */
export async function getAgentBuilder(ctx: RequestContext) {
    await assertMayManageProfiles(ctx);
    const tools = builderToolsFor(ctx.heldModules);
    const skills = builderSkillsFor(ctx.heldModules);
    // A template naming a tool that is not offered (the propose tools while
    // their brake is set) or a skill no run may mount could not be built, so it
    // is not shown.
    const offered = new Set([...tools, ...skills].map((t) => t.name));
    const templates = agentTemplatesFor(ctx.heldModules).filter((t) => [...t.toolNames, ...(t.skillNames ?? [])].every((n) => offered.has(n))).map((t) => ({
        key: t.key,
        module: t.module,
        name: t.name,
        instructions: t.instructions,
        toolNames: [...t.toolNames],
        allowedTriggers: [...t.allowedTriggers],
        skillNames: [...(t.skillNames ?? [])],
    }));
    const rows = await runInTenantContext(ctx, (db) =>
        db.registeredAgent.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: null, status: { not: 'RETIRED' }, isAuditor: false, isLegacyPlaceholder: false },
            select: AGENT_SELECT,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: BUILDER_AGENT_LIST_CAP + 1,
        }),
    );
    const read = rows as AgentRow[];
    const truncated = read.length > BUILDER_AGENT_LIST_CAP;
    const agents = read.slice(0, BUILDER_AGENT_LIST_CAP).filter(isBuilderRow).map(summaryOf);
    return { tools, skills, templates, agents, truncated, defaults: BUILDER_VERSION_DEFAULTS };
}

/** One builder agent, with its profile as the Behaviour view reads it. */
export async function getBuilderAgent(ctx: RequestContext, agentId: string) {
    const agent = await assertBuilderAgent(ctx, agentId);
    const profile = await getAgentProfile(ctx, agentId);
    return { agent, profile };
}

// ─── Building and revising ──────────────────────────────────────────

/**
 * Grant the version's tools the agent does not hold yet, each through the
 * register's own grant and its checks, then write the version (the first, or
 * a new one) and submit it for a second person's approval.
 */
async function saveBehaviour(ctx: RequestContext, agentId: string, behaviour: BuilderBehaviourInput) {
    const version = versionInputOf(behaviour);
    const agent = await assertBuilderAgent(ctx, agentId);
    const held = new Set(agent.toolNames);
    for (const toolName of version.toolNames ?? []) {
        if (!held.has(toolName)) await grantAgentTool(ctx, agentId, { toolName });
    }
    const saved =
        agent.profile === null
            ? await createAgentProfile(ctx, agentId, version)
            : await createAgentProfileVersion(ctx, agentId, version);
    await submitAgentProfileVersion(ctx, agentId, saved.version);
    return { version: saved.version, instructionsHash: saved.instructionsHash, status: 'SUBMITTED' as const };
}

/**
 * Build an agent: register it, grant its tools, write and submit its first
 * version. Everything that can be refused without writing is asked first (the
 * tools offered, the template, the version's text, its skills), so a refusal leaves
 * nothing behind; the name is checked under a lock in the registration's own
 * transaction, so a second click makes no second agent. A later failure (a
 * grant or the save racing a change) leaves a builder agent whose next step
 * says what is missing, and saving its behaviour again finishes it.
 */
export async function buildAgent(ctx: RequestContext, input: unknown) {
    assertAgentGovernanceWrite(ctx, 'agent_registry');
    await assertMayManageProfiles(ctx);
    const parsed = BuildAgentSchema.parse(input);
    const version = versionInputOf(parsed.behaviour);
    assertToolsOffered(ctx, version.toolNames ?? []);
    if (parsed.templateKey && !agentTemplateFor(ctx.heldModules, parsed.templateKey)) {
        throw new ValidationError('This template is not one of the modules this workspace holds.', {
            reason: 'TEMPLATE_NOT_OFFERED' satisfies BuilderRefusal,
            templateKey: parsed.templateKey,
        });
    }
    checkAgentProfileVersionInput(version);
    await checkAgentProfileSkills(ctx, version.skillRefs);

    const toolNames = version.toolNames ?? [];
    const registration = RegisterAgentSchema.parse({
        name: parsed.name,
        description: parsed.description ?? null,
        autonomyLevel: autonomyForTools(toolNames),
        dataAccessScope: dataScopeForTools(toolNames),
        reversibility: 'REVERSIBLE',
        provenance: 'FIRST_PARTY',
        ownerUserId: parsed.ownerUserId ?? ctx.userId,
        purpose: parsed.description ?? null,
        deploymentRole: 'DEPLOYER',
        classification: parsed.classification,
    });

    const registered = await runInTenantContext(ctx, async (db) => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent-builder:${ctx.tenantId}`}))`;
        const same = await db.registeredAgent.findFirst({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                status: { not: 'RETIRED' },
                name: { equals: registration.name, mode: 'insensitive' },
            },
            select: { id: true },
        });
        if (same) {
            throw new ConflictError('An agent of this workspace already has this name.', {
                reason: 'AGENT_NAME_IN_USE' satisfies BuilderRefusal,
                agentId: same.id,
            });
        }
        return registerAgentInTx(db, ctx, registration);
    });

    const behaviour = await saveBehaviour(ctx, registered.id, parsed.behaviour);
    return {
        agentId: registered.id,
        status: registered.status,
        aiActRiskTier: registered.aiActRiskTier,
        behaviour,
    };
}

/** Save a builder agent's behaviour again: a new version, submitted. */
export async function saveBuilderBehaviour(ctx: RequestContext, agentId: string, input: unknown) {
    assertAgentGovernanceWrite(ctx, 'agent_registry');
    await assertMayManageProfiles(ctx);
    const behaviour = BuilderBehaviourSchema.parse(input);
    const version = versionInputOf(behaviour);
    assertToolsOffered(ctx, version.toolNames ?? []);
    checkAgentProfileVersionInput(version);
    await checkAgentProfileSkills(ctx, version.skillRefs);
    return saveBehaviour(ctx, agentId, behaviour);
}

// ─── The register's own acts, for a builder agent ───────────────────

export async function approveBuilderAgentVersion(
    ctx: RequestContext,
    agentId: string,
    version: number,
    input: { instructionsHash: string },
) {
    await assertBuilderAgent(ctx, agentId);
    return approveAgentProfileVersion(ctx, agentId, version, input);
}

export async function rejectBuilderAgentVersion(
    ctx: RequestContext,
    agentId: string,
    version: number,
    input: { reason: string },
) {
    await assertBuilderAgent(ctx, agentId);
    return rejectAgentProfileVersion(ctx, agentId, version, input);
}

export async function startBuilderAgentTestRun(ctx: RequestContext, agentId: string, version: number) {
    await assertBuilderAgent(ctx, agentId);
    return startAgentProfileTestRun(ctx, agentId, version);
}

export async function getBuilderAgentRiskAssessment(ctx: RequestContext, agentId: string) {
    await assertBuilderAgent(ctx, agentId);
    return getAgentRiskAssessmentState(ctx, agentId);
}

export async function saveBuilderAgentRiskAnswer(ctx: RequestContext, agentId: string, input: unknown) {
    await assertBuilderAgent(ctx, agentId);
    return saveAgentAssessmentAnswer(ctx, agentId, input);
}

export async function completeBuilderAgentRiskAssessment(ctx: RequestContext, agentId: string) {
    await assertBuilderAgent(ctx, agentId);
    return completeAgentRiskAssessment(ctx, agentId);
}

/** Switch a builder agent on or off: the register's own two moves. */
export async function setBuilderAgentStatus(ctx: RequestContext, agentId: string, status: 'ACTIVE' | 'SUSPENDED') {
    await assertBuilderAgent(ctx, agentId);
    return status === 'ACTIVE' ? activateRegisteredAgent(ctx, agentId) : suspendRegisteredAgent(ctx, agentId);
}
