/**
 * THE BRAKE ON A POOR SKILL of a module: its numbers, and what every door asks.
 *
 * A skill is one thing of a module that an AI model proposes and a person decides: a
 * proposing action (`AgentProposal.moduleAction`) or a question the module asks. One that
 * people here mostly refuse costs them time and tokens and teaches them to refuse without
 * reading, so the daily pass (`usecases/module-skill-brake.ts`) pauses it in THIS
 * workspace until an Owner or Admin lets it propose again. The evaluation record says
 * that a model can do the work at all; this says that people had use for it here.
 *
 * WHAT A PAUSE CLOSES. The tool is in no list a model is given and a call of it is
 * refused, an agent that is taught the skill behind it starts no new run, and a question
 * answers in words. It takes nothing apart: grants and profiles stay as they are, a run at
 * work goes on without the tool, and what already waits is decided as before.
 *
 * WHICH WAY A FAILED READ FALLS: neither. The read throws, and with it the request that
 * asked, as the reads of an agent's grants and of its policy card beside it do. Read as
 * "not paused" it would let a stopped skill propose; read as "paused" it would tell people
 * that their colleagues had stopped it. The request can be made again.
 */
import type { RequestContext } from '@/app-layer/types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import prisma from '@/lib/prisma';

import { MODULE_PROPOSAL_ACTION_ENTRIES, type ModuleProposalActionEntry } from './module-proposal-catalogue';

/**
 * The numbers, all proposed to the owner and theirs to change:
 *
 *   - 30 days: long enough for a small workspace to decide twenty, short enough that a
 *     skill which was made better is not judged by what it was.
 *   - 20 decided: below that a few refusals of one person on one afternoon would do it.
 *   - more than half refused: people then throw away more of its work than they use.
 */
export const MODULE_SKILL_BRAKE = { windowDays: 30, leastDecided: 20, refusedShare: 0.5 } as const;

/** Whether people refused so much of what they decided that the skill is to be paused. */
export function isPoorSkill({ decided, refused }: { readonly decided: number; readonly refused: number }): boolean {
    return decided >= MODULE_SKILL_BRAKE.leastDecided && refused > decided * MODULE_SKILL_BRAKE.refusedShare;
}

const ACTIONS: readonly ModuleProposalActionEntry[] = MODULE_PROPOSAL_ACTION_ENTRIES;

/** Is this skill of `module` paused here now? One read of a partial index. */
export async function isModuleSkillPaused(tenantId: string, module: GrantedModuleId, skill: string): Promise<boolean> {
    return (await prisma.moduleSkillPause.findFirst({ where: { tenantId, module, skill, liftedAt: null }, select: { id: true } })) !== null;
}

/** The actions of the modules held here that are paused now: one indexed read, and none at all without a module. */
async function pausedActions(ctx: Pick<RequestContext, 'tenantId' | 'heldModules'>): Promise<readonly ModuleProposalActionEntry[]> {
    const held = ctx.heldModules ?? [];
    if (held.length === 0) return [];
    const paused = await prisma.moduleSkillPause.findMany({
        where: { tenantId: ctx.tenantId, liftedAt: null },
        select: { module: true, skill: true },
        // One open row for each skill, and the modules declare a handful.
        take: 100,
    });
    return paused.length === 0 ? [] : ACTIONS.filter((a) => held.includes(a.module) && paused.some((p) => p.module === a.module && p.skill === a.action));
}

/** The proposing tools that are paused here now, by name. */
export async function pausedProposeTools(ctx: Pick<RequestContext, 'tenantId' | 'heldModules'>): Promise<readonly string[]> {
    return (await pausedActions(ctx)).map((a) => a.toolName);
}

/**
 * Of the skills a run would be taught, the first whose proposing tool is paused here, or
 * null. Reads nothing where none of them has such a tool.
 */
export async function pausedSkillAmong(ctx: Pick<RequestContext, 'tenantId' | 'heldModules'>, taught: readonly string[]): Promise<string | null> {
    if (!ACTIONS.some((a) => a.behindSkill !== undefined && taught.includes(a.behindSkill))) return null;
    return (await pausedActions(ctx)).find((a) => a.behindSkill !== undefined && taught.includes(a.behindSkill))?.behindSkill ?? null;
}
