/**
 * The Inspect record an agent's Coverage tab cites (Inspect Phase 2.1,
 * `docs/ai-architecture/inspect.md`; owner decisions 2026-12-18).
 *
 * Served beside the coverage report on the same route, so it is read under
 * the same `admin.agent_registry` gate and no other surface shows it. It
 * names the engine the WORKSPACE runs now, as a run would resolve it
 * (`resolveDriverForTenant`), and the committed record for that engine
 * (`services/inspect-evidence.ts`). It is the same for every agent in the
 * workspace, because the engine is the workspace's.
 *
 * @module app-layer/usecases/agent-inspect-evidence
 */
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { resolveDriverForTenant } from '@/lib/agentic/agent-driver-policy';
import {
    inspectCitationFor,
    readCommittedInspectEvidence,
    type AgentInspectCitation,
} from '../services/inspect-evidence';

export async function getAgentInspectCitation(ctx: RequestContext): Promise<AgentInspectCitation> {
    assertCanRead(ctx);
    const decision = await resolveDriverForTenant(ctx.tenantId);
    return inspectCitationFor(decision.driver, readCommittedInspectEvidence());
}
