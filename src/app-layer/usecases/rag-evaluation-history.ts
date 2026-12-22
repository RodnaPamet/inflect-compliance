/**
 * The Ragas evaluation's figures over time, for the Evaluations tab of
 * `/agents/reports` (Ragas Phase 3.3, `docs/ai-architecture/ragas.md`).
 *
 * The figures are about THIS DEPLOYMENT, not about the workspace: how well its
 * search finds the platform's knowledge, measured on a seeded corpus in CI. So
 * two things are asked, and both refuse:
 *
 *   1. the page's own gate, the agent-inventory read (`mayReadAgentInventory`);
 *   2. that the workspace belongs to an operator organization
 *      (`workspaceIsEvalOperator`), as switching the evaluation does.
 *
 * It reads the records the build carries and nothing else: no database row, no
 * model call, no file of a workspace's.
 */
import type { RequestContext } from '../types';
import { forbidden } from '@/lib/errors/types';
import { mayReadAgentInventory } from '@/lib/permissions';
import { readRagHistory } from '@/lib/ai/evals/rag-history';
import type { RagHistoryView } from '@/lib/ai/evals/rag-history-view';
import { workspaceIsEvalOperator } from '@/lib/evals/eval-operator-workspace';

/** Whether the tab is this caller's to open. The page offers it on this answer, and the read asks it again. */
export async function mayReadRagEvaluationHistory(ctx: RequestContext): Promise<boolean> {
    return mayReadAgentInventory(ctx.appPermissions?.admin) && (await workspaceIsEvalOperator(ctx.tenantId));
}

let cached: RagHistoryView | null = null;

export async function getRagEvaluationHistory(ctx: RequestContext): Promise<RagHistoryView> {
    if (!(await mayReadRagEvaluationHistory(ctx))) {
        throw forbidden('The platform evaluation figures are read by the platform operator.');
    }
    // The records ship in the image, near 1 MB each, and cannot change while
    // the process runs; the view is a few kilobytes.
    cached ??= readRagHistory();
    return cached;
}
