/**
 * What a module may know of the workspace's agents (Islestone module 6.3a; the
 * module map's plan for 6.3).
 *
 * An agent is the Platform's: its row, its owner, its grants, its kill switch.
 * The register stays GRC's (owner decision 831), and a module touches no table
 * of the engine (U25), so a module that names an agent beside a record of its
 * own keeps the id and asks here what it means: the agent's name, the person
 * who answers for it, and whether it may work now. Nothing of its risk, its
 * card or its credentials.
 *
 * Every read runs in the caller's transaction, under the workspace's row-level
 * security, and names the workspace besides.
 */
import type { RequestContext } from '@/app-layer/types';
import { agentProfilesOnFor } from '@/lib/agentic/agent-switches-policy';
import type { PrismaTx } from '@/lib/db-context';

/**
 * READY: the agent may work. STOPPED: a kill switch, the platform's, the
 * workspace's or its own, or its circuit breaker holds it. NOT_ACTIVE: a draft,
 * suspended or retired.
 */
export type ModuleAgentStanding = 'READY' | 'STOPPED' | 'NOT_ACTIVE';

export interface ModuleAgent {
    readonly id: string;
    readonly name: string;
    readonly ownerUserId: string;
    readonly standing: ModuleAgentStanding;
}

/** Agents one read answers for; the picker's list and a page of items stay under it. */
export const MODULE_AGENTS_MAX = 200;

const agentSelect = { id: true, name: true, ownerUserId: true, status: true } as const;

type AgentRow = { id: string; name: string; ownerUserId: string; status: string };

async function withStanding(db: PrismaTx, ctx: RequestContext, rows: readonly AgentRow[]): Promise<ModuleAgent[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [platform, kills, open] = await Promise.all([
        db.platformAgentKillSwitch.findFirst({ where: { liftedAt: null }, select: { id: true } }),
        db.agentKillSwitch.findMany({
            where: { tenantId: ctx.tenantId, liftedAt: null, OR: [{ agentId: null }, { agentId: { in: ids } }] },
            select: { agentId: true },
            take: ids.length + 1,
        }),
        db.agentCircuitBreaker.findMany({
            where: { tenantId: ctx.tenantId, agentId: { in: ids }, state: 'OPEN' },
            select: { agentId: true },
            take: ids.length,
        }),
    ]);
    const all = platform !== null || kills.some((k) => k.agentId === null);
    const stopped = new Set([...kills, ...open].map((k) => k.agentId));
    return rows.map(({ status, ...agent }) => ({
        ...agent,
        standing: status !== 'ACTIVE' ? 'NOT_ACTIVE' : all || stopped.has(agent.id) ? 'STOPPED' : 'READY',
    }));
}

/** The agents of these ids, by id. One that is not the workspace's, or was removed from the register, is absent. */
export async function readModuleAgents(db: PrismaTx, ctx: RequestContext, agentIds: readonly string[]): Promise<Map<string, ModuleAgent>> {
    const ids = [...new Set(agentIds)].slice(0, MODULE_AGENTS_MAX);
    if (ids.length === 0) return new Map();
    const rows = await db.registeredAgent.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids }, deletedAt: null },
        select: agentSelect,
        take: ids.length,
    });
    return new Map((await withStanding(db, ctx, rows)).map((a) => [a.id, a]));
}

/**
 * The names alone of the agents of these ids, for a list's rows: one read, where
 * `readModuleAgents` also asks whether each may work. A guest of a project is told no
 * agent's name (module map, 8.4f): a comment one wrote says that an agent did.
 */
export async function readModuleAgentNames(db: PrismaTx, ctx: RequestContext, agentIds: readonly string[]): Promise<Map<string, string>> {
    if (ctx.projectGuest) return new Map();
    const ids = [...new Set(agentIds)].slice(0, MODULE_AGENTS_MAX);
    if (ids.length === 0) return new Map();
    const rows = await db.registeredAgent.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids }, deletedAt: null },
        select: { id: true, name: true },
        take: ids.length,
    });
    return new Map(rows.map((a) => [a.id, a.name]));
}

/**
 * The agents that may take work of a module now, by name: ACTIVE, not stopped,
 * granted every tool the work takes (`toolNames`), and holding a live key of
 * their own that reads the module (`keyScope`), without which an agent that
 * runs elsewhere has no way to pick the work up.
 */
export async function listModuleAgentsWithKey(
    db: PrismaTx,
    ctx: RequestContext,
    of: { toolNames: readonly string[]; keyScope: string },
    only?: string,
): Promise<ModuleAgent[]> {
    const rows = await db.registeredAgent.findMany({
        where: {
            tenantId: ctx.tenantId,
            deletedAt: null,
            isLegacyPlaceholder: false,
            status: 'ACTIVE',
            ...(only ? { id: only } : {}),
            AND: of.toolNames.map((toolName) => ({ tools: { some: { toolName } } })),
            apiKeys: {
                some: {
                    revokedAt: null,
                    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
                    scopes: { array_contains: [of.keyScope] },
                },
            },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: agentSelect,
        take: MODULE_AGENTS_MAX,
    });
    return (await withStanding(db, ctx, rows)).filter((a) => a.standing === 'READY');
}

/**
 * The agents a module may start here now, by name: ACTIVE, not stopped, and
 * with an approved version in force that a module may start (its `DELEGATION`
 * trigger) and that names every tool the work takes (`toolNames`).
 */
export async function listModuleAgentsHere(db: PrismaTx, ctx: RequestContext, of: { toolNames: readonly string[] }, only?: string): Promise<ModuleAgent[]> {
    if (!(await agentProfilesOnFor(ctx.tenantSlug))) return [];
    const startable = { status: 'APPROVED' as const, allowedTriggers: { has: 'DELEGATION' }, toolNames: { hasEvery: [...of.toolNames] } };
    const rows = await db.registeredAgent.findMany({
        where: {
            tenantId: ctx.tenantId,
            deletedAt: null,
            isLegacyPlaceholder: false,
            status: 'ACTIVE',
            ...(only ? { id: only } : {}),
            // Granted, besides being named by the version: a grant taken back
            // since the version was approved leaves the run without the tool.
            AND: of.toolNames.map((toolName) => ({ tools: { some: { toolName } } })),
            profile: { currentApprovedVersion: { not: null }, versions: { some: startable } },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: { ...agentSelect, profile: { select: { id: true, currentApprovedVersion: true } } },
        take: MODULE_AGENTS_MAX,
    });
    if (rows.length === 0) return [];
    // The version IN FORCE is the one a run started now follows; an older one
    // that would do is not.
    const inForce = await db.agentProfileVersion.findMany({
        where: {
            tenantId: ctx.tenantId,
            ...startable,
            OR: rows.flatMap((r) => (r.profile?.currentApprovedVersion ? [{ profileId: r.profile.id, version: r.profile.currentApprovedVersion }] : [])),
        },
        select: { profileId: true },
        take: rows.length,
    });
    const profiles = new Set(inForce.map((v) => v.profileId));
    const agents = rows.flatMap(({ profile, ...agent }) => (profile && profiles.has(profile.id) ? [agent] : []));
    return (await withStanding(db, ctx, agents)).filter((a) => a.standing === 'READY');
}

/** Whether a proposal is this agent's own, so a record of the module may name it. */
export async function isProposalOfAgent(db: PrismaTx, ctx: RequestContext, proposalId: string, agentId: string): Promise<boolean> {
    const row = await db.agentProposal.findFirst({ where: { id: proposalId, tenantId: ctx.tenantId, agentId }, select: { id: true } });
    return row !== null;
}
