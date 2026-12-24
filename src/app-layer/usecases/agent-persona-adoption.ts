/**
 * START AN AGENT'S PROFILE FROM A PERSONA (agent personas, Step 3;
 * `docs/agent-personas.md`, owner decisions D2 and D4 of 2026-12-21).
 *
 * A persona is a template, so adopting one is an ordinary save with two
 * additions: the version carries the persona's source mark, and the agent's AI
 * system entry gets the persona's purpose if it states none. Everything else is
 * `createAgentProfile`'s: the grants, the skills, the text scan, the budgets and
 * the DRAFT status that a second person must approve.
 *
 *   • ADOPTION GRANTS NOTHING (D2). A tool the version names and the agent is
 *     not granted is refused BY NAME (`TOOL_NOT_GRANTED`), never dropped:
 *     dropping it would save a persona that is not the one the person read. The
 *     options list each persona's missing tools first, for a person to grant on
 *     the Tools tab.
 *   • A PERSON ADOPTS. An API key, an agent and a job are refused.
 *   • THE PERSON SAYS WHICH VERSION THEY READ. The catalogue ships with the
 *     deployment and can move while an editor is open; a mark naming a version
 *     nobody read would be false, so a moved persona is a refusal.
 *   • THE PURPOSE IS NEVER OVERWRITTEN (D4), and lands with the profile or not
 *     at all: one transaction. It is filled only when the version saved IS the
 *     persona: the persona's purpose may not describe a version the person
 *     changed, and nothing in the product edits a purpose once it is stated.
 *   • BEHIND THE BRAKE. While `AGENT_PERSONAS_ACTIVE` is false both functions
 *     refuse before they read anything (`PERSONAS_NOT_AVAILABLE`, 404).
 *   • FIRST VERSION ONLY. An agent that has a profile is edited, and an edit
 *     keeps the source it has (`PROFILE_EXISTS`).
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { AGENT_PERSONAS_ACTIVE } from '@/lib/agentic/personas/brake';
import { AGENT_PERSONAS, personaByKey, personaProfileInput, type AgentPersona } from '@/lib/agentic/personas';
import { readToolMounted } from '@/lib/mcp/mount-gated-tools';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { logEvent } from '../events/audit';
import { AiSystemRepository, purposeIsEmpty } from '../repositories/AiSystemRepository';
import { isPersonContext } from '../request-context-kind';
import type { AdoptAgentPersonaInput, AgentProfileVersionInput } from '../schemas/agent-profile.schemas';
import type { RequestContext } from '../types';
import { assertMayManageProfiles, createAgentProfile, type CreatedAgentProfileVersion } from './agent-profiles';

/** Why this caller cannot adopt a persona for this agent now, or null. */
export type PersonaAdoptionBlock = 'ADOPTER_NOT_A_PERSON' | 'AGENT_RETIRED' | 'PROFILE_EXISTS';

export interface AgentPersonaOption {
    key: string;
    version: number;
    line: AgentPersona['line'];
    domains: AgentPersona['domains'][number][];
    intendedPurpose: string;
    /** The version adopting it unedited would save, for the editor to start from. */
    input: AgentProfileVersionInput;
    /** Tools it names that the agent is not granted: a person grants each on the Tools tab (D2). */
    ungrantedTools: string[];
    /**
     * Tools it names that no agent is offered in this deployment today, because
     * the feature behind them is off or not yet shown to work (`search_knowledge`).
     * A grant does not change that, and the persona is told to use them.
     */
    unavailableTools: string[];
}

export interface AgentPersonaOptions {
    /** Null when the server would take an adoption from this caller, asked as the adoption asks it. */
    blocked: PersonaAdoptionBlock | null;
    /** Whether adopting a persona unedited fills the AI system's purpose, because it states none (D4). */
    fillsPurpose: boolean;
    personas: AgentPersonaOption[];
}

/** The first act of both functions: nothing is offered or adopted while personas are off. */
function assertPersonasActive(): void {
    if (AGENT_PERSONAS_ACTIVE) return;
    throw new NotFoundError('Agent personas are not available.', { reason: 'PERSONAS_NOT_AVAILABLE' });
}

async function findAgent(db: PrismaTx, ctx: RequestContext, agentId: string) {
    const agent = await db.registeredAgent.findFirst({
        where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true, name: true, status: true, aiSystem: { select: { id: true, purpose: true, deletedAt: true } } },
    });
    if (!agent) throw notFound('Agent not found');
    return agent;
}

/** The catalogue as one agent could adopt it. Reads only. */
export async function listPersonasForAgent(ctx: RequestContext, agentId: string): Promise<AgentPersonaOptions> {
    assertPersonasActive();
    await assertMayManageProfiles(ctx);
    return runInTenantContext(ctx, async (db) => {
        const agent = await findAgent(db, ctx, agentId);
        const profile = await db.agentProfile.findFirst({ where: { tenantId: ctx.tenantId, agentId }, select: { id: true } });
        const named = [...new Set(AGENT_PERSONAS.flatMap((p) => [...p.toolNames]))];
        const grants = await db.registeredAgentTool.findMany({
            where: { tenantId: ctx.tenantId, agentId, toolName: { in: named } },
            select: { toolName: true },
            take: named.length,
        });
        const granted = new Set(grants.map((g) => g.toolName));
        return {
            blocked: !isPersonContext(ctx)
                ? 'ADOPTER_NOT_A_PERSON'
                : agent.status === 'RETIRED'
                  ? 'AGENT_RETIRED'
                  : profile
                    ? 'PROFILE_EXISTS'
                    : null,
            fillsPurpose: agent.aiSystem.deletedAt === null && purposeIsEmpty(agent.aiSystem.purpose),
            personas: AGENT_PERSONAS.map((p) => ({
                key: p.key,
                version: p.version,
                line: p.line,
                domains: [...p.domains],
                intendedPurpose: p.intendedPurpose,
                input: personaProfileInput(p),
                ungrantedTools: p.toolNames.filter((t) => !granted.has(t)),
                unavailableTools: p.toolNames.filter((t) => !readToolMounted(t)),
            })),
        };
    });
}

export interface AdoptedPersona extends CreatedAgentProfileVersion {
    persona: { key: string; version: number };
    /** Whether the AI system's purpose was empty and now states the persona's; never for an edited version. */
    purposeFilled: boolean;
}

/** Adopt a persona as an agent's first profile version, at DRAFT. */
export async function adoptPersona(ctx: RequestContext, agentId: string, input: AdoptAgentPersonaInput): Promise<AdoptedPersona> {
    assertPersonasActive();
    await assertMayManageProfiles(ctx);
    if (!isPersonContext(ctx)) {
        throw new ForbiddenError(
            'A persona is adopted by a signed-in person. An API key, an agent and a scheduled job cannot adopt one.',
            { reason: 'ADOPTER_NOT_A_PERSON' },
        );
    }
    const persona = personaByKey(input.personaKey);
    if (!persona) throw new ValidationError('There is no persona of that name in the catalogue.', { reason: 'PERSONA_UNKNOWN' });
    if (persona.version !== input.personaVersion) {
        throw new ConflictError('This persona has changed since you opened it. Open it again and check the new text before you adopt it.', {
            reason: 'PERSONA_VERSION_CHANGED',
            shown: input.personaVersion,
            current: persona.version,
        });
    }

    let purposeFilled = false;
    const created = await createAgentProfile(ctx, agentId, input.edited ?? personaProfileInput(persona), {
        personaKey: persona.key,
        alongside: async (db, { edited }) => {
            if (!edited) purposeFilled = await fillPurpose(db, ctx, agentId, persona);
        },
    });
    return { ...created, persona: { key: persona.key, version: persona.version }, purposeFilled };
}

/** Give the agent's AI system the persona's purpose if it states none, audited by id. */
async function fillPurpose(db: PrismaTx, ctx: RequestContext, agentId: string, persona: AgentPersona): Promise<boolean> {
    const agent = await findAgent(db, ctx, agentId);
    if (!(await AiSystemRepository.fillEmptyPurpose(db, ctx, agent.aiSystem.id, sanitizePlainText(persona.intendedPurpose)))) return false;
    await logEvent(db, ctx, {
        action: 'AI_SYSTEM_PURPOSE_FILLED',
        entityType: 'AiSystem',
        entityId: agent.aiSystem.id,
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'AiSystem',
            operation: 'update',
            changedFields: ['purpose'],
            summary: `Filled the AI system's empty purpose from the persona ${persona.key}, version ${persona.version}`,
            after: { agentId: agent.id, persona: { key: persona.key, version: persona.version } },
        },
    });
    return true;
}
