/**
 * Of the modules' proposals that a person is about to refuse, those that nobody could
 * approve any more: the record had gone, or had changed since. The module says so itself,
 * by the `check` that stands before every approval and whose refusal tells the reviewer to
 * refuse the proposal and ask again.
 *
 * The refusal stands either way. It is told apart (`AgentProposal.overtaken`) because it is
 * no word on what the skill proposed, so the brake on poor skills leaves it out
 * (`./module-skill-brake.ts`). An action whose `check` cannot say so answers apart
 * (`overtaken`): one that the record already shows is no refusal either, and one that the
 * refuser overtook themselves, by doing something else, is.
 */
import { AuditLogRepository } from '@/app-layer/repositories/AuditLogRepository';
import type { RequestContext } from '@/app-layer/types';
import { viewerMayApproveProposal } from '@/lib/agentic/proposal-approve-permission';
import { runInTenantContext } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';

import { readModulePayload } from './agent-proposal-diff';

export interface RefusedProposal {
    readonly id: string;
    readonly kind: string;
    readonly sourceModule: string | null;
    readonly moduleAction: string | null;
    readonly payloadJson: string;
    readonly createdAt: Date;
}

/** How a `check` says that the proposal no longer stands. Anything else says something of the person or of us. */
const NO_LONGER_STANDS: readonly number[] = [400, 404, 409];

/** A check reads the module's records, and a refusal may name a hundred proposals. */
const AT_ONCE = 5;

async function isOvertaken(ctx: RequestContext, row: RefusedProposal): Promise<boolean> {
    // `check` asks as the approver, so somebody who may not approve would be told that, and not how the record stands.
    if (row.kind !== 'MODULE' || !viewerMayApproveProposal(ctx, row.kind, 'CREATE', row)) return false;
    const read = readModulePayload(row);
    if (!read) return false;
    const { action, stored } = read;
    try {
        const by = (await action.overtaken?.(ctx, stored)) ?? null;
        if (by === 'CARRIED_OUT') return true;
        if (by) return !(await runInTenantContext(ctx, (db) => AuditLogRepository.changedByCaller(db, ctx, by.moved, row.createdAt, by.named)));
        await action.check(ctx, stored);
        return false;
    } catch (err) {
        if (err instanceof AppError && NO_LONGER_STANDS.includes(err.status)) return true;
        // Never in the way of the refusal, which then counts as an ordinary one.
        logger.warn('could not say whether a refused proposal still stood', { component: 'agent-proposals', tenantId: ctx.tenantId, proposalId: row.id, error: failureCode(err) });
        return false;
    }
}

export async function overtakenProposals(ctx: RequestContext, rows: readonly RefusedProposal[]): Promise<ReadonlySet<string>> {
    const overtaken = new Set<string>();
    for (let i = 0; i < rows.length; i += AT_ONCE) {
        const some = rows.slice(i, i + AT_ONCE);
        // guardrail-allow: n+1 — each proposal names its own records, a few at a time; the caller's list is bounded.
        const answers = await Promise.all(some.map((row) => isOvertaken(ctx, row)));
        some.forEach((row, n) => answers[n] && overtaken.add(row.id));
    }
    return overtaken;
}
