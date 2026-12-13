/**
 * What APPROVING an external-write proposal actually does (#2861).
 *
 * It opens the journal row, and nothing else. The call itself goes out in the
 * `external-write-dispatch` job, which sweeps journal rows left `PENDING`.
 *
 * ## Why the journal row is opened HERE and not in the job
 *
 * Three reasons, and the first is the one that decides it:
 *
 *   1. `beginWrite` refuses `DRY_RUN` and `DISABLED`, so opening the row at
 *      approval RE-CHECKS THE RUNG at the moment a human commits to the write.
 *      A connection narrowed between proposal and approval must not be written
 *      to, and this is where an operator's withdrawal actually takes effect. Put
 *      the row in the job instead and that check moves hours later, past the
 *      point where the approver was told it succeeded.
 *   2. `AgentProposal.createdEntityId` wants the record the proposal resolved
 *      to. With the row opened here it is the journal id — a real record — so
 *      `ApproveResult.createdEntityId` stays non-null and the route's
 *      distinction between `AWAITING_APPROVAL` (null) and an applied approval
 *      keeps working. Opening it in the job would force that field nullable and
 *      blur exactly the discrimination that route exists to preserve.
 *   3. `beginWrite`'s own contract is that the row is written BEFORE the call,
 *      so a process that dies mid-dispatch still leaves evidence. Approval is
 *      before the call by definition.
 *
 * ## Nothing is sent from here
 *
 * The row lands `PENDING`, which is precisely "journalled; the far end has not
 * reported back". The sweep the journal's own `@@index([tenantId, outcome])`
 * was built for is what picks it up.
 *
 * ## Except a Work IQ write (Agent 365 Step 5b4b)
 *
 * Work IQ answers only a person's delegated token, and the pass holds none, so
 * the owner decided (2026-12-13) that a Work IQ write is sent when a person
 * approves it, on their own fresh Microsoft sign-in and in their name. Such an
 * approval arrives with the approver's token (`completeWorkIqWriteApproval`);
 * this function makes the pass's PROPOSE_ONLY drift check with it, opens the
 * row, and sends it. Without the token a Work IQ write is refused.
 */
import { badRequest, notFound } from '@/lib/errors/types';
import { runInTenantContext } from '@/lib/db-context';
import { coerceStoredMode } from '@/lib/integrations/external-write-ladder';
import { MCP_SERVER_PROVIDER_ID } from '@/app-layer/integrations/providers/mcp-server-provider';
import { A2A_PEER_PROVIDER_ID } from '@/app-layer/integrations/providers/a2a-peer-provider';
import {
    isWorkIqServerUrl,
    workIqNothingToReadPriorState,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { callTool } from '@/app-layer/integrations/mcp/client';
import { parseExternalToolName } from '@/lib/mcp/external-tool-name';
import { ExternalWriteProposalPayloadSchema } from '@/lib/agentic/external-write-proposal';

import type { RequestContext } from '../types';
import { beginWrite } from './external-write-journal';
import { canonical } from './external-write-canonical';
import { sendWorkIqWrite } from './external-write-work-iq';

/**
 * Open the journal row for an approved external write.
 *
 * Returns the journal id, which the caller stores as the proposal's
 * `createdEntityId`.
 */
export async function openApprovedExternalWrite(
    ctx: RequestContext,
    proposal: { id: string; payloadJson: string; agentId: string | null; runId: string | null },
    opts: {
        /**
         * The approver's own Work IQ token, as a bearer header (Step 5b4b).
         * Set only by `completeWorkIqWriteApproval`, after the approver signed
         * in with Microsoft and the token was held to their own account; no
         * route reads it from a request.
         */
        workIqAuthorization?: string;
    } = {},
): Promise<string> {
    const parsed = ExternalWriteProposalPayloadSchema.safeParse(JSON.parse(proposal.payloadJson));
    if (!parsed.success) {
        // A stored payload that no longer satisfies its own schema is not a
        // reviewer error and must not be dispatched on a guess.
        throw badRequest(
            `Proposal ${proposal.id} does not carry a well-formed external write: ${parsed.error.message}`,
        );
    }
    const payload = parsed.data;

    // ── A WORK IQ WRITE IS SENT ON THE APPROVER'S OWN SIGN-IN (Step 5b4) ────
    //
    // Owner decision 2026-12-13: at PROPOSE_ONLY a Work IQ write is sent when
    // a person approves it, under that person's own fresh Microsoft sign-in
    // and in their name. The background dispatch never sends one, so opening
    // a PENDING row here would only leave it to fail an hour later. Until the
    // approval asks for that sign-in, approving one is refused before
    // anything is written, and the claim is handed back so it stays pending.
    const workIq = isWorkIqServerUrl(payload.endpointUrl);
    if (workIq && !opts.workIqAuthorization) {
        throw badRequest(
            'This write goes to Work IQ, which sends it under the approving person\'s own Microsoft '
                + 'sign-in. Approve it from the proposals page, which asks you to sign in with Microsoft. '
                + 'Nothing was approved or sent.',
            { reason: 'WORK_IQ_WRITE_NEEDS_SIGN_IN' },
        );
    }

    const connection = await runInTenantContext(ctx, (db) =>
        db.integrationConnection.findFirst({
            where: {
                id: payload.connectionId,
                tenantId: ctx.tenantId,
                // An A2A peer's outbound connection too (#3679): a task to a
                // peer is approved the way every other external write is.
                provider: { in: [MCP_SERVER_PROVIDER_ID, A2A_PEER_PROVIDER_ID] },
            },
            select: { id: true, externalWriteMode: true, configJson: true },
        }),
    );
    if (!connection) {
        // Deleted between proposal and approval. The payload denormalises the
        // NAME and URL so the row stays readable, but a write still needs a live
        // connection to be sent through.
        throw notFound('The connection this write was proposed against no longer exists');
    }

    // Coerced at the read boundary, before any comparison — an unrecognised
    // stored value fails closed to DISABLED rather than sailing past.
    const rung = coerceStoredMode(connection.externalWriteMode);
    if (rung === 'DISABLED' || rung === 'DRY_RUN') {
        // The authority was withdrawn after the write was proposed. Narrowing is
        // never gated, so this is the expected consequence of an operator using
        // that freedom, and it must be stated plainly rather than deferred to a
        // job that fails later out of the approver's sight.
        throw badRequest(
            `This connection is now at ${rung}, so the write cannot be sent. It was proposed `
                + 'while the connection permitted external writes and that permission has since '
                + 'been narrowed. Nothing was sent.',
        );
    }

    // ── A WORK IQ WRITE IS CHECKED AND SENT HERE, ON THE APPROVER'S TOKEN ──
    //
    // The dispatch pass never sends a Work IQ row, so this approval does what
    // the pass's PROPOSE_ONLY arm would: the record the approver reviewed must
    // still be the record (for an update or a delete), and only then is the
    // row opened and sent (owner decisions 2026-12-13, Step 5b4b). Every
    // refusal throws before the row exists, which hands the approval's claim
    // back, so the proposal stays pending.
    let workIqTransport: { url: string; authorization: string } | null = null;
    if (workIq) {
        const url = (connection.configJson as { url?: unknown } | null)?.url;
        if (typeof url !== 'string' || !isWorkIqServerUrl(url)) {
            throw badRequest(
                'This connection no longer points at Work IQ, so the write was not sent. Nothing was approved or sent.',
                { reason: 'WORK_IQ_CONNECTION_MOVED' },
            );
        }
        workIqTransport = { url: url.trim(), authorization: opts.workIqAuthorization as string };
        if (!workIqNothingToReadPriorState(payload.advertisedToolName)) {
            await assertWorkIqRecordUnchanged(ctx, workIqTransport, payload);
        }
    }

    const handle = await beginWrite(ctx, {
        connectionId: payload.connectionId,
        connectionName: payload.connectionName,
        endpointUrl: payload.endpointUrl,
        toolName: payload.toolName,
        advertisedToolName: payload.advertisedToolName,
        // ── AN APPROVED WRITE CARRIES THE RUNG OF ITS APPROVAL (#3679) ──────
        //
        // `PROPOSE_ONLY`, also when the connection has since widened to
        // `AUTOMATIC`. The authority this row leaves under is a person's
        // approval of one specific change, which is what the dispatch pass's
        // `PROPOSE_ONLY` arm checks for (the drift against the prior state the
        // person read). Stamping it `AUTOMATIC` sent it down the unattended arm,
        // which requires an approved parameter set this row never ran — so a
        // write a person approved on an `AUTOMATIC` connection was refused at
        // send, every time. That made the owner's R17 rule (a run an A2A peer
        // started writes only through a person's approval, even on an
        // `AUTOMATIC` connection) a refusal rather than a review.
        mode: rung === 'AUTOMATIC' ? 'PROPOSE_ONLY' : rung,
        argumentsJson: JSON.stringify(payload.arguments),
        // The state read when the write was PROPOSED. The dispatch re-reads it
        // and refuses on drift, so this is the copy the approver saw and the
        // thing that comparison is against.
        priorStateJson: JSON.stringify(payload.priorState),
        agentId: proposal.agentId,
        runId: proposal.runId,
    });
    if (workIqTransport) {
        // Settled on the row whatever Work IQ answers; the approval stands,
        // because the write was attempted in the approver's name.
        await sendWorkIqWrite(ctx, {
            journalId: handle.journalId,
            transport: workIqTransport,
            advertisedToolName: payload.advertisedToolName,
            args: payload.arguments,
        });
    }
    return handle.journalId;
}

/**
 * The drift check the dispatch pass makes at PROPOSE_ONLY, made with the
 * approver's token: the paired read must still answer what the approver
 * reviewed. Canonical JSON, so key order is not drift.
 */
async function assertWorkIqRecordUnchanged(
    ctx: RequestContext,
    transport: { url: string; authorization: string },
    payload: { toolName: string; arguments: Record<string, unknown>; priorState: unknown },
): Promise<void> {
    // Loaded here, not at the top: the prior-state reader reaches the external
    // tool lister, and `agent-proposals.ts` imports this file, so a static
    // import makes the proposals module load the MCP tool graph (a cycle
    // through the propose tools, which import the proposals module back).
    const { getPriorStateRead } = await import('./external-prior-state-read');
    const pairing = await getPriorStateRead(ctx, payload.toolName);
    const read = pairing ? parseExternalToolName(pairing.readToolName) : null;
    if (!read) {
        throw badRequest(
            'The prior-state read for this Work IQ write was removed after it was proposed, so it was not sent. '
                + 'Nothing was approved or sent.',
            { reason: 'WORK_IQ_PAIRING_REMOVED' },
        );
    }
    let current: unknown;
    try {
        current = await callTool(transport, read.toolName, payload.arguments);
    } catch {
        throw badRequest(
            'Work IQ could not be read for the record this write changes, so it was not sent. Nothing was '
                + 'approved or sent.',
            { reason: 'WORK_IQ_PRIOR_STATE_UNREADABLE' },
        );
    }
    if (canonical(current) !== canonical(payload.priorState)) {
        throw badRequest(
            'The record changed after this write was proposed, so what was reviewed is no longer what would '
                + 'happen. Nothing was approved or sent; re-propose it against the current state.',
            { reason: 'WORK_IQ_RECORD_CHANGED' },
        );
    }
}
