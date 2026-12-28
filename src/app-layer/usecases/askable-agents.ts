/**
 * WHICH AGENTS A PERSON MAY PUT A QUESTION TO, beside the assistant.
 *
 * Two kinds, and nothing else in the register:
 *
 *   · an ACTIVE agent whose profile has an approved version in force that allows
 *     the ASK trigger. Its own instructions answer, and the run carries the
 *     question (`agent-profile:…:question`);
 *   · the workspace's Ask agent (`interactiveAgentId`), which answers with the
 *     built-in question workflow when its profile does not take questions.
 *
 * No new authority, for ADR 0004's reasons: the run is the asker's own context
 * with the agent bound, and read-only. The list names agents to somebody who may
 * not open the register, so it says their name and nothing else about them.
 *
 * The list is not the gate. `askChosenAgent` reads the agent again, then asks
 * the kill switch and the breaker, and admission decides the version, the
 * engine, the budget and the caps.
 */
import { badRequest } from '@/lib/errors/types';
import { readAdHocQuestion } from '@/lib/agentic/ad-hoc-question-input';
import { profileNamesNoReadTool, profileRunKey } from '@/lib/agentic/agent-profile';
import { runInTenantContext } from '@/lib/db-context';

import type { RequestContext } from '../types';
import { AD_HOC_QUESTION_WORKFLOW_KEY } from './ad-hoc-question-result';
import { agentProfilesOn } from './agent-profiles';
import { interactiveRefusal, interactiveRunsRefusal, startRunOfChosenAgent } from './interactive-agent-runs';

/** The most agents read for the list. One more is read, so a list that was cut says so. */
export const ASKABLE_AGENTS_MAX = 100;

export interface AskableAgent {
    readonly id: string;
    readonly name: string;
}

interface AskableRow extends AskableAgent {
    /** The key a question to this agent starts a run under. */
    readonly workflowKey: string;
}

async function readAskable(ctx: RequestContext, agentId?: string): Promise<{ rows: AskableRow[]; truncated: boolean }> {
    const profilesOn = await agentProfilesOn(ctx.tenantSlug);
    return runInTenantContext(ctx, async (db) => {
        const settings = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { interactiveAgentId: true },
        });
        const designated = settings?.interactiveAgentId ?? null;
        const agents = await db.registeredAgent.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                status: 'ACTIVE',
                ...(agentId === undefined ? {} : { id: agentId }),
                OR: [
                    {
                        profile: {
                            is: {
                                currentApprovedVersion: { not: null },
                                versions: { some: { status: 'APPROVED', allowedTriggers: { has: 'ASK' } } },
                            },
                        },
                    },
                    ...(designated === null ? [] : [{ id: designated }]),
                ],
            },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            select: {
                id: true,
                name: true,
                profile: {
                    select: {
                        id: true,
                        currentApprovedVersion: true,
                        versions: {
                            where: { status: 'APPROVED', allowedTriggers: { has: 'ASK' } },
                            orderBy: { version: 'desc' },
                            take: 1,
                            select: { version: true, toolNames: true },
                        },
                    },
                },
            },
            take: ASKABLE_AGENTS_MAX + 1,
        });
        const rows = agents.slice(0, ASKABLE_AGENTS_MAX).flatMap((agent): AskableRow[] => {
            const { id, name, profile } = agent;
            const version = profile?.versions[0];
            // A question is read-only, so a version of propose tools alone
            // would be offered nothing to answer from.
            if (
                profilesOn &&
                profile &&
                version &&
                version.version === profile.currentApprovedVersion &&
                !profileNamesNoReadTool(version.toolNames)
            ) {
                return [{ id, name, workflowKey: profileRunKey(profile.id, version.version, { question: true }) }];
            }
            return id === designated ? [{ id, name, workflowKey: AD_HOC_QUESTION_WORKFLOW_KEY }] : [];
        });
        return { rows, truncated: agents.length > ASKABLE_AGENTS_MAX };
    });
}

/**
 * The agents to offer. Empty where this deployment takes no questions, and for
 * a caller that is not a person: there is then nothing to choose.
 */
export async function listAskableAgents(
    ctx: RequestContext,
): Promise<{ readonly agents: readonly AskableAgent[]; readonly truncated: boolean }> {
    if (interactiveRunsRefusal(ctx)) return { agents: [], truncated: false };
    const { rows, truncated } = await readAskable(ctx);
    return { agents: rows.map(({ id, name }) => ({ id, name })), truncated };
}

/** Put the question to the agent the person chose. The question is read first, as `askAdHocQuestion` does. */
export async function askChosenAgent(
    ctx: RequestContext,
    agentId: string,
    rawQuestion: unknown,
): Promise<{ readonly runId: string }> {
    const reading = readAdHocQuestion(rawQuestion);
    if (!reading.ok) throw badRequest(`${reading.refusal}: ${reading.detail}`);

    const refused = interactiveRunsRefusal(ctx);
    if (refused) throw interactiveRefusal(refused);
    const agent = (await readAskable(ctx, agentId)).rows[0];
    if (!agent) {
        throw interactiveRefusal({
            refusal: 'AGENT_NOT_ASKABLE',
            detail:
                'This agent takes no questions here: it is not active, or its approved version does not allow ' +
                'the Ask page to start it.',
        });
    }
    return startRunOfChosenAgent(ctx, { agentId: agent.id, workflowKey: agent.workflowKey }, { question: reading.question });
}
