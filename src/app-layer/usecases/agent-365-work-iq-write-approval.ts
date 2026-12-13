/**
 * Approving a Work IQ write with the approver's own Microsoft sign-in (Agent
 * 365 Step 5b4b, docs/microsoft-agent-365-integration-design.md; owner
 * decisions of 2026-12-13).
 *
 * At PROPOSE_ONLY a Work IQ write is sent when a person approves it, under
 * that person's own fresh Microsoft sign-in and in their name. The approver
 * signs in through the customer's own sign-in app, which asks Entra for Work
 * IQ's scope directly (as a tool reviewer does, 5b2). The callback holds the
 * token to the approver's own account, then approves through the ordinary
 * approval (`approveAgentProposal`, every rule of the queue applies), which
 * makes the drift check, opens the journal row and sends the write on that
 * token (`openApprovedExternalWrite`). The token is used for that one write
 * and kept nowhere.
 *
 * The rules of the member's sign-in apply: a person, never a key, an agent or
 * a job; the account must be the approver's own (their account in the
 * blueprint tenant's Entra directory sync, exact email, one account).
 *
 * @module app-layer/usecases/agent-365-work-iq-write-approval
 */
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest, forbidden } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { logEvent } from '../events/audit';
import { viewerMayApproveProposal } from '@/lib/agentic/proposal-approve-permission';
import { ExternalWriteProposalPayloadSchema } from '@/lib/agentic/external-write-proposal';
import {
    buildWorkIqAuthorizeUrl,
    exchangeWorkIqCode,
} from '../integrations/providers/microsoft-agent-365/work-iq-consent';
import {
    WORK_IQ_AUDIENCES,
    WORK_IQ_SCOPE,
    isWorkIqServerUrl,
} from '../integrations/providers/microsoft-agent-365/work-iq-server';
import { resolveOwnerSponsor } from './agent-entra-identity';
import { EXCHANGE_OUTCOME, SPONSOR_OUTCOME, isPerson, readWorkIqClient, tenantDb } from './agent-365-work-iq';
import { approveAgentProposal, getAgentProposal, wasApplied } from './agent-proposals';

/** Every way an approval sign-in can end, as `?workiqwrite=` on the proposals page. */
export const WORK_IQ_WRITE_APPROVAL_OUTCOMES = [
    'sent',
    'sent_outcome_unknown',
    'not_sent',
    'signature_recorded',
    'approval_refused',
    'record_changed',
    'flow_invalid',
    'declined',
    'not_available',
    'consent_required',
    'exchange_failed',
    'not_your_account',
    'no_directory_match',
] as const;
export type WorkIqWriteApprovalOutcome = (typeof WORK_IQ_WRITE_APPROVAL_OUTCOMES)[number];

/**
 * Whether a stored proposal is a Work IQ write: an external write whose
 * endpoint is Work IQ's. An unreadable payload is not one.
 */
export function isWorkIqWriteProposal(proposal: { kind: string; payloadJson: string }): boolean {
    if (proposal.kind !== 'EXTERNAL_WRITE') return false;
    try {
        const parsed = ExternalWriteProposalPayloadSchema.safeParse(JSON.parse(proposal.payloadJson));
        return parsed.success && isWorkIqServerUrl(parsed.data.endpointUrl);
    } catch {
        return false;
    }
}

function assertPerson(ctx: RequestContext): void {
    if (!isPerson(ctx)) {
        throw forbidden(
            'Approving a Work IQ write is a person\'s act; an API key, an agent or a job cannot perform it.',
            { reason: 'WORK_IQ_NOT_A_PERSON' },
        );
    }
}

/**
 * The Microsoft sign-in URL for approving one Work IQ write. Refuses before
 * Microsoft is asked anything when the proposal is not a pending Work IQ
 * write, or this person could not approve it.
 */
export async function startWorkIqWriteApproval(
    ctx: RequestContext,
    input: { proposalId: string; redirectUri: string; state: string; codeChallenge: string },
): Promise<{ authorizeUrl: string }> {
    assertPerson(ctx);
    const proposal = await getAgentProposal(ctx, input.proposalId);
    if (!isWorkIqWriteProposal(proposal)) {
        throw badRequest('This proposal is not a Work IQ write.', { reason: 'NOT_A_WORK_IQ_WRITE' });
    }
    if (proposal.status !== 'PENDING') {
        throw badRequest('This proposal is no longer pending.', { reason: 'NOT_PENDING' });
    }
    if (!viewerMayApproveProposal(ctx, proposal.kind, proposal.operation)) {
        throw forbidden('You cannot approve this proposal.', { reason: 'MAY_NOT_APPROVE' });
    }
    const client = await readWorkIqClient(tenantDb(ctx), ctx.tenantId);
    if (!client.ok) {
        throw badRequest('Work IQ is not set up on this workspace\'s Microsoft Agent 365 connection.', {
            reason: 'WORK_IQ_NOT_AVAILABLE',
            availability: client.availability,
        });
    }
    return {
        authorizeUrl: buildWorkIqAuthorizeUrl({
            entraTenantId: client.client.entraTenantId,
            clientId: client.client.clientId,
            redirectUri: input.redirectUri,
            scope: WORK_IQ_SCOPE,
            state: input.state,
            codeChallenge: input.codeChallenge,
        }),
    };
}

/** What the journal row says after the approval sent it. */
async function sentOutcome(ctx: RequestContext, journalId: string): Promise<WorkIqWriteApprovalOutcome> {
    const row = await runInTenantContext(ctx, (db) =>
        db.externalWriteJournal.findFirst({
            where: { id: journalId, tenantId: ctx.tenantId },
            select: { outcome: true },
        }),
    );
    if (row?.outcome === 'APPLIED') return 'sent';
    if (row?.outcome === 'INDETERMINATE') return 'sent_outcome_unknown';
    return 'not_sent';
}

/** The approval's refusal reasons that have an outcome of their own. */
function refusalOutcome(err: unknown): WorkIqWriteApprovalOutcome {
    const reason = (err as { details?: { reason?: unknown } } | null)?.details?.reason;
    return reason === 'WORK_IQ_RECORD_CHANGED' ? 'record_changed' : 'approval_refused';
}

/**
 * The callback's work: exchange the code for a Work IQ token, hold it to the
 * approver's own account, and approve the proposal with it. Every failure is
 * audited by code and approves nothing.
 */
export async function completeWorkIqWriteApproval(
    ctx: RequestContext,
    input: { proposalId: string; code: string; codeVerifier: string; redirectUri: string; now?: () => number },
): Promise<WorkIqWriteApprovalOutcome> {
    assertPerson(ctx);
    const client = await readWorkIqClient(tenantDb(ctx), ctx.tenantId);
    if (!client.ok) return recordFailure(ctx, input.proposalId, 'not_available', client.availability);

    const exchanged = await exchangeWorkIqCode({
        entraTenantId: client.client.entraTenantId,
        clientId: client.client.clientId,
        clientSecret: client.client.clientSecret,
        code: input.code,
        redirectUri: input.redirectUri,
        codeVerifier: input.codeVerifier,
        scope: WORK_IQ_SCOPE,
        audiences: WORK_IQ_AUDIENCES,
        now: input.now ?? Date.now,
    });
    if (!exchanged.ok) {
        return recordFailure(ctx, input.proposalId, EXCHANGE_OUTCOME[exchanged.refusal], exchanged.refusal);
    }

    const own = await resolveOwnerSponsor(tenantDb(ctx), ctx.tenantId, ctx.userId, client.client.entraTenantId);
    if (!own.ok) return recordFailure(ctx, input.proposalId, SPONSOR_OUTCOME[own.reason], own.reason);
    if (own.sponsorObjectId.toLowerCase() !== exchanged.objectId) {
        return recordFailure(ctx, input.proposalId, 'not_your_account', 'ACCOUNT_IS_NOT_THE_APPROVERS');
    }

    let outcome;
    try {
        outcome = await approveAgentProposal(ctx, input.proposalId, {
            workIqAuthorization: `Bearer ${exchanged.accessToken}`,
        });
    } catch (err) {
        // The approval's own refusal (four-eyes, the window, the rung, drift)
        // has already handed the claim back and, where it is an authority
        // refusal, written its own row. Named here by code, never quoted.
        logger.warn('work iq write approval refused', {
            component: 'work-iq-write-approval',
            proposalId: input.proposalId,
            error: err instanceof Error ? err.name : 'non-Error thrown',
        });
        const refused = refusalOutcome(err);
        return recordFailure(ctx, input.proposalId, refused, refused === 'record_changed' ? 'WORK_IQ_RECORD_CHANGED' : 'APPROVAL_REFUSED');
    }
    if (!wasApplied(outcome)) return 'signature_recorded';
    return sentOutcome(ctx, outcome.createdEntityId);
}

async function recordFailure(
    ctx: RequestContext,
    proposalId: string,
    outcome: WorkIqWriteApprovalOutcome,
    code: string,
): Promise<WorkIqWriteApprovalOutcome> {
    // Both values are closed codes of ours; nothing Microsoft wrote and no
    // token reaches the row.
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'AGENT365_WORK_IQ_WRITE_APPROVAL_FAILED',
            entityType: 'AgentProposal',
            entityId: proposalId,
            details: 'Approving a Work IQ write with a Microsoft sign-in failed',
            detailsJson: {
                category: 'custom',
                entityName: 'AgentProposal',
                operation: 'work_iq_write_approval_failed',
                after: { outcome, code },
            },
        }),
    );
    return outcome;
}
