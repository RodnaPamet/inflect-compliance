/**
 * WHERE AN AGENT PROFILE'S FLOW BOXES SIT (Phase 3.2 of
 * `docs/ai-architecture/langflow.md`; owner decisions 2026-12-10).
 *
 * The ONLY writer of `AgentProfileFlowLayout`. A layout is LAYOUT, never
 * logic: it is not part of any version and not hashed, so saving one creates
 * no version and changes nothing an approver approved. The flow itself is
 * written only by `createAgentProfileVersion`, as a DRAFT a second person
 * approves. Nothing here reads or writes a version, and nothing a layout
 * carries can reach one: the value is a map of step key to `{ x, y }`, and the
 * schema below refuses anything else.
 *
 * ── THE DECISIONS ────────────────────────────────────────────────────────────
 *
 *   • ONE RECORD PER PROFILE, keyed by step key, so the boxes stay where they
 *     were left as new versions are drafted. A step the record does not name is
 *     placed by the auto-layout; a stored key the flow no longer has places
 *     nothing (the editor reads only the keys of the flow it opened).
 *   • THE EDITOR'S KEY: `assertMayManageProfiles`, the same gate (the profile
 *     switch first, then `admin.agent_registry`) the editor's page and its one
 *     governed write take. A person who cannot edit the flow cannot arrange it.
 *   • AUDITED: each save that changes the record writes one row naming the
 *     profile and how many boxes it holds, never a position. A save identical
 *     to the stored layout writes nothing, so a repeated autosave is not a
 *     trail of no-op rows.
 */
import { z } from 'zod';

import type { RequestContext } from '@/app-layer/types';
import { assertMayManageProfiles } from '@/app-layer/usecases/agent-profiles';
import { FLOW_MAX_NODES, FLOW_NODE_KEY_PATTERN } from '@/lib/agentic/agent-flow';
import { canonicalJson } from '@/lib/canonical-json';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { logEvent } from '../events/audit';

/** How far from the origin a box may be placed. Generous; a bound, so a value is a position. */
export const FLOW_LAYOUT_COORDINATE_LIMIT = 100_000;

const coordinate = z.number().finite().min(-FLOW_LAYOUT_COORDINATE_LIMIT).max(FLOW_LAYOUT_COORDINATE_LIMIT);

/**
 * A layout: step key to position, and nothing else. A key is a flow step key
 * (the flow's own pattern), a position has exactly `x` and `y`, and there are
 * at most as many entries as a flow may have steps.
 */
export const AgentFlowLayoutSchema = z
    .record(z.string().regex(FLOW_NODE_KEY_PATTERN), z.object({ x: coordinate, y: coordinate }).strict())
    .refine((layout) => Object.keys(layout).length <= FLOW_MAX_NODES, {
        message: `A layout places at most ${FLOW_MAX_NODES} boxes.`,
    });

export type AgentFlowLayout = z.infer<typeof AgentFlowLayoutSchema>;

/** The request body of the layout route. */
export const SaveAgentFlowLayoutSchema = z.object({ layout: AgentFlowLayoutSchema }).strict();

function refuse(reason: 'AGENT_NOT_FOUND' | 'PROFILE_NOT_FOUND' | 'AGENT_RETIRED', message: string): AppError {
    const status = reason === 'AGENT_RETIRED' ? 409 : 404;
    return new AppError(message, status === 404 ? 'NOT_FOUND' : 'CONFLICT', status, true, { reason });
}

async function findProfile(db: PrismaTx, ctx: RequestContext, agentId: string) {
    const agent = await db.registeredAgent.findFirst({
        where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true, status: true },
    });
    if (!agent) throw refuse('AGENT_NOT_FOUND', 'Agent not found.');
    const profile = await db.agentProfile.findFirst({
        where: { tenantId: ctx.tenantId, agentId },
        select: { id: true },
    });
    if (!profile) throw refuse('PROFILE_NOT_FOUND', 'This agent has no profile.');
    return { agent, profile };
}

/**
 * A stored value read back. The column is written only through the schema
 * above, but a stored value is re-read rather than trusted: one that no longer
 * parses places nothing, and the editor falls back to the auto-layout.
 */
export function readStoredFlowLayout(value: unknown): AgentFlowLayout {
    const parsed = AgentFlowLayoutSchema.safeParse(value);
    return parsed.success ? parsed.data : {};
}

/** The saved layout of an agent's profile, or `{}` when none is saved. */
export async function getAgentFlowLayout(ctx: RequestContext, agentId: string): Promise<AgentFlowLayout> {
    await assertMayManageProfiles(ctx);
    return runInTenantContext(ctx, async (db) => {
        const { profile } = await findProfile(db, ctx, agentId);
        const row = await db.agentProfileFlowLayout.findUnique({
            where: { tenantId_profileId: { tenantId: ctx.tenantId, profileId: profile.id } },
            select: { layoutJson: true },
        });
        return row ? readStoredFlowLayout(row.layoutJson) : {};
    });
}

export interface SavedAgentFlowLayout {
    /** False when the layout was already stored as sent: nothing was written. */
    changed: boolean;
    boxes: number;
}

/**
 * Save where the boxes sit. Replaces the profile's layout whole: the editor
 * sends every box it placed. A retired agent's layout is not changed, as its
 * profile is not.
 */
export async function saveAgentFlowLayout(
    ctx: RequestContext,
    agentId: string,
    input: unknown,
): Promise<SavedAgentFlowLayout> {
    await assertMayManageProfiles(ctx);
    const layout = AgentFlowLayoutSchema.parse(input);
    const boxes = Object.keys(layout).length;
    return runInTenantContext(ctx, async (db) => {
        const { agent, profile } = await findProfile(db, ctx, agentId);
        if (agent.status === 'RETIRED') {
            throw refuse('AGENT_RETIRED', 'A retired agent runs nothing, so its flow is not rearranged.');
        }
        const where = { tenantId_profileId: { tenantId: ctx.tenantId, profileId: profile.id } };
        const stored = await db.agentProfileFlowLayout.findUnique({ where, select: { layoutJson: true } });
        if (stored && canonicalJson(readStoredFlowLayout(stored.layoutJson)) === canonicalJson(layout)) {
            return { changed: false, boxes };
        }
        const row = await db.agentProfileFlowLayout.upsert({
            where,
            create: { tenantId: ctx.tenantId, profileId: profile.id, layoutJson: layout },
            update: { layoutJson: layout },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'AGENT_PROFILE_FLOW_LAYOUT_SAVED',
            entityType: 'AgentProfileFlowLayout',
            entityId: row.id,
            // The count is written at the sink (`.length`, a count by name), so
            // the no-raw-prompt-logging rule reads this row instead of counting
            // a local it cannot resolve.
            details: `Saved where the ${Object.keys(layout).length} box(es) of an agent's flow sit on the canvas`,
            detailsJson: {
                category: 'access',
                entityName: 'AgentProfileFlowLayout',
                operation: stored ? 'updated' : 'created',
                // The count, never a position: a layout decides nothing.
                after: { agentId: agent.id, profileId: profile.id, boxes: Object.keys(layout).length },
            },
        });
        return { changed: true, boxes };
    });
}
