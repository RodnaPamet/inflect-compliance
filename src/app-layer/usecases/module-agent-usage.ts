/**
 * How agents use each module the workspace holds (Inflect Business P12.3c;
 * U25): a Platform read for the AI features page, so an administrator sees a
 * module's agent work on the one engine the workspace chose, without the
 * agent register.
 *
 * For each module the workspace holds in full or read only, over the last
 * `MODULE_AGENT_USAGE_WINDOW_DAYS` days:
 *
 *   - `toolsOffered`: the module's agent tools in this build, read and
 *     propose (`MCP_MODULE_READ_TOOL_NAMES`, `MCP_MODULE_PROPOSE_TOOL_NAMES`);
 *   - `agentsGranted`: the agents, not retired, granted at least one of them;
 *   - `toolCalls`: the module tool calls an agent or a key made, counted from
 *     the hash-chained `MCP_TOOL_INVOKED` rows the tool funnel writes;
 *   - `proposals`: the agent proposals the module's actions queued
 *     (`AgentProposal.sourceModule`), by status;
 *   - `skills`: what people did with the proposals of each skill, and which one is
 *     paused here for it (`module-skill-brake.ts`).
 *
 * Counts only: no agent, person, tool argument or proposal content leaves
 * this read. A read of agent grants that reaches its cap says `truncated`
 * rather than report a smaller number as the whole.
 *
 * Module code never reads the agentic tables (`module-agent-engine`); this
 * file is the Platform's, so it may.
 */
import type { SuggestionItemStatus } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { MODULE_SKILL_BRAKE } from '@/lib/agentic/module-skill-brake';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import { MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';

import { mayLiftModuleSkill, readModuleSkills, type ModuleSkillRow } from './module-skill-brake';

export const MODULE_AGENT_USAGE_WINDOW_DAYS = 30;

/** The most agent grants of module tools one read takes. */
export const MODULE_AGENT_GRANT_READ_CAP = 5_000;

export interface ModuleAgentProposalCounts {
    readonly pending: number;
    /** Accepted as proposed or with edits. */
    readonly accepted: number;
    readonly rejected: number;
    readonly expired: number;
    readonly quarantined: number;
    /** Made at once, with no person deciding. Never among the accepted. */
    readonly automatic: number;
}

/** A skill as the page reads it: its date as text. */
export type ModuleSkillUsage = Omit<ModuleSkillRow, 'module' | 'paused'> & {
    readonly paused: { readonly at: string; readonly decided: number; readonly refused: number } | null;
};

export interface ModuleAgentUsageRow {
    readonly module: GrantedModuleId;
    readonly access: 'FULL' | 'READ_ONLY';
    readonly toolsOffered: number;
    readonly agentsGranted: number;
    readonly toolCalls: number;
    readonly proposals: ModuleAgentProposalCounts;
    /** Every skill of the module, also one that proposed nothing yet. */
    readonly skills: readonly ModuleSkillUsage[];
}

export interface ModuleAgentUsage {
    readonly windowDays: number;
    readonly since: string;
    readonly modules: readonly ModuleAgentUsageRow[];
    /** The grant read reached its cap: `agentsGranted` may be short. */
    readonly truncated: boolean;
    /** When a skill is paused, for the sentence that says so. */
    readonly skillRule: { readonly windowDays: number; readonly leastDecided: number; readonly refusedPercent: number };
    /** This reader may let a paused skill propose again. */
    readonly mayLiftSkills: boolean;
}

function moduleToolsOf(moduleId: GrantedModuleId): readonly string[] {
    return [...MCP_MODULE_READ_TOOL_NAMES[moduleId], ...MCP_MODULE_PROPOSE_TOOL_NAMES[moduleId]];
}

const NO_PROPOSALS: ModuleAgentProposalCounts = { pending: 0, accepted: 0, rejected: 0, expired: 0, quarantined: 0, automatic: 0 };

function addProposals(
    counts: ModuleAgentProposalCounts,
    status: SuggestionItemStatus,
    n: number,
): ModuleAgentProposalCounts {
    switch (status) {
        case 'PENDING':
            return { ...counts, pending: counts.pending + n };
        case 'ACCEPTED':
        case 'EDITED':
            return { ...counts, accepted: counts.accepted + n };
        case 'REJECTED':
            return { ...counts, rejected: counts.rejected + n };
        case 'EXPIRED':
            return { ...counts, expired: counts.expired + n };
        case 'QUARANTINED':
            return { ...counts, quarantined: counts.quarantined + n };
        case 'AUTOMATIC':
            return { ...counts, automatic: counts.automatic + n };
    }
}

/** The workspace's modules' agent use, for an administrator. */
export async function readModuleAgentUsage(ctx: RequestContext, now: Date = new Date()): Promise<ModuleAgentUsage> {
    if (ctx.appPermissions?.admin?.view !== true) {
        throw forbidden('Only an administrator can see how agents use the modules.', {
            reason: 'MODULE_AGENT_USAGE_NEEDS_ADMIN',
        });
    }
    const since = new Date(now.getTime() - MODULE_AGENT_USAGE_WINDOW_DAYS * 86_400_000);
    const held = new Set<GrantedModuleId>(ctx.heldModules ?? []); // Those it may only read are among them.
    const readOnly = new Set<GrantedModuleId>(ctx.readOnlyModules ?? []);
    const shown = GRANTED_MODULES.filter((m) => held.has(m) || readOnly.has(m));
    const page = {
        windowDays: MODULE_AGENT_USAGE_WINDOW_DAYS,
        since: since.toISOString(),
        skillRule: { windowDays: MODULE_SKILL_BRAKE.windowDays, leastDecided: MODULE_SKILL_BRAKE.leastDecided, refusedPercent: MODULE_SKILL_BRAKE.refusedShare * 100 },
        mayLiftSkills: mayLiftModuleSkill(ctx),
    };
    if (shown.length === 0) return { ...page, modules: [], truncated: false };

    const toolOwner = new Map<string, GrantedModuleId>();
    for (const m of shown) for (const tool of moduleToolsOf(m)) toolOwner.set(tool, m);
    const tools = [...toolOwner.keys()];

    const { calls, grants, proposals } = await runInTenantReadContext(ctx, async (db) => {
        const [callGroups, grantRows, proposalGroups] = await Promise.all([
            tools.length === 0
                ? Promise.resolve([])
                : db.auditLog.groupBy({
                      by: ['entityId'],
                      where: {
                          tenantId: ctx.tenantId,
                          action: 'MCP_TOOL_INVOKED',
                          entity: 'McpTool',
                          entityId: { in: tools },
                          createdAt: { gte: since },
                      },
                      _count: { _all: true },
                      orderBy: { entityId: 'asc' },
                      take: tools.length,
                  }),
            tools.length === 0
                ? Promise.resolve([])
                : db.registeredAgentTool.findMany({
                      where: {
                          tenantId: ctx.tenantId,
                          toolName: { in: tools },
                          agent: { status: { not: 'RETIRED' } },
                      },
                      select: { agentId: true, toolName: true },
                      orderBy: { id: 'asc' },
                      take: MODULE_AGENT_GRANT_READ_CAP + 1,
                  }),
            db.agentProposal.groupBy({
                by: ['sourceModule', 'status'],
                where: { tenantId: ctx.tenantId, sourceModule: { in: shown }, createdAt: { gte: since } },
                _count: { _all: true },
                orderBy: [{ sourceModule: 'asc' }, { status: 'asc' }],
                // One group per module per status.
                take: shown.length * 8,
            }),
        ]);
        return { calls: callGroups, grants: grantRows, proposals: proposalGroups };
    });

    // From the primary: whoever let a skill propose again reads the page at once, and must see it.
    const skills = await runInTenantContext(ctx, (db) => readModuleSkills(db, ctx.tenantId, shown, now));

    const truncated = grants.length > MODULE_AGENT_GRANT_READ_CAP;
    const agentsByModule = new Map<GrantedModuleId, Set<string>>();
    for (const grant of grants.slice(0, MODULE_AGENT_GRANT_READ_CAP)) {
        const m = toolOwner.get(grant.toolName);
        if (!m) continue;
        const agents = agentsByModule.get(m) ?? new Set<string>();
        agents.add(grant.agentId);
        agentsByModule.set(m, agents);
    }
    const callsByModule = new Map<GrantedModuleId, number>();
    for (const group of calls) {
        const m = toolOwner.get(group.entityId);
        if (!m) continue;
        callsByModule.set(m, (callsByModule.get(m) ?? 0) + group._count._all);
    }
    const proposalsByModule = new Map<GrantedModuleId, ModuleAgentProposalCounts>();
    for (const group of proposals) {
        const m = group.sourceModule;
        if (!m) continue;
        proposalsByModule.set(m, addProposals(proposalsByModule.get(m) ?? NO_PROPOSALS, group.status, group._count._all));
    }

    return {
        ...page,
        truncated,
        modules: shown.map((m) => ({
            module: m,
            access: readOnly.has(m) ? 'READ_ONLY' : 'FULL',
            toolsOffered: moduleToolsOf(m).length,
            agentsGranted: agentsByModule.get(m)?.size ?? 0,
            toolCalls: callsByModule.get(m) ?? 0,
            proposals: proposalsByModule.get(m) ?? NO_PROPOSALS,
            skills: skills
                .filter((s) => s.module === m)
                .map(({ module: _module, paused, ...s }) => ({ ...s, paused: paused && { ...paused, at: paused.at.toISOString() } })),
        })),
    };
}
