/**
 * SEND A WORK IQ WRITE INSIDE ITS RUN (Agent 365 Step 5b4).
 *
 * Every other external write is sent by the `external-write-dispatch` pass,
 * which holds the connection's stored credential. A Work IQ server takes no
 * stored credential: it answers only a person's delegated token, and the only
 * such token a run holds is the member's, exchanged through the agent identity
 * for this one segment and never stored (5b1, 5b3). By the time the pass runs
 * that token is gone. So the owner decided (2026-12-13) that at AUTOMATIC a
 * Work IQ write is sent inside the run, as the member, and that the pass never
 * sends one.
 *
 * Everything the AUTOMATIC rung requires has already happened by the time this
 * is called: the approved parameter set, its bounds and the target population
 * (the adapter), the prior state or the record that there was nothing to read
 * (`dispatchWrite`), the clamp, the rolling-window cap, the journal row and the
 * Art 12 decision (`openAutomaticExternalWrite`). This module only claims the
 * row, sends it, and settles it, with the dispatch pass's own rules:
 *
 *   - the claim is the conditional `updateMany` the pass uses, so the pass and
 *     this send can never both send one row;
 *   - the agent's stops are asked again before the claim
 *     (`agentStopRefusalAtSend`), and a stopped row is settled FAILED unsent;
 *   - a send that threw, or an MCP error result, is INDETERMINATE, never
 *     FAILED, because the request may have been applied;
 *   - a row this run could not claim was not sent by it, and says so.
 *
 * @module app-layer/usecases/external-write-work-iq
 */
import { callTool } from '@/app-layer/integrations/mcp/client';
import { isWorkIqServerUrl } from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';

import type { RequestContext } from '../types';
import { agentStopRefusalAtSend } from './external-write-agent-stop';
import { settleWrite } from './external-write-journal';

/**
 * How long the dispatch pass leaves an unclaimed Work IQ row alone before it
 * settles it FAILED. A run opens the row and claims it a moment later; a row
 * still unclaimed after this was never sent (the claim comes before the call),
 * because its run died in between. Sixty minutes, the pass's own stale-claim
 * window, so the two clocks read alike.
 */
export const WORK_IQ_UNSENT_ROW_GRACE_MS = 60 * 60 * 1000;

/** Did the far end answer with an MCP error result? Only an explicit `true` counts. */
export function isErrorResult(result: unknown): boolean {
    return !!result && typeof result === 'object' && (result as { isError?: unknown }).isError === true;
}

/** The first text part of an error result, bounded. */
export function errorResultText(result: unknown): string {
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
        for (const part of content) {
            const text = (part as { text?: unknown } | null)?.text;
            if (typeof text === 'string' && text.trim() !== '') return text.slice(0, 500);
        }
    }
    return 'no reason was given';
}

export type WorkIqSendOutcome =
    | { readonly outcome: 'APPLIED' }
    | { readonly outcome: 'INDETERMINATE'; readonly detail: string }
    | { readonly outcome: 'NOT_SENT' };

/**
 * Claim one journalled Work IQ write, send it on the run's own transport, and
 * settle it. Never throws for the far end's answer: the caller tells the model
 * what happened.
 */
export async function sendWorkIqWrite(
    ctx: RequestContext,
    input: {
        journalId: string;
        transport: { url: string; authorization?: string };
        advertisedToolName: string;
        args: Record<string, unknown>;
    },
): Promise<WorkIqSendOutcome> {
    // Work IQ's own address, or nothing leaves. This module is the one sender
    // besides the dispatch pass, and only for Work IQ; asked before the claim,
    // so any other row is left whole for the pass.
    if (!isWorkIqServerUrl(input.transport.url)) {
        logger.warn('external write: in-run send refused for a non-Work IQ address; not sent', {
            component: 'external-write-work-iq',
            journalId: input.journalId,
        });
        return { outcome: 'NOT_SENT' };
    }

    const row = await runInTenantContext(ctx, (db) =>
        db.externalWriteJournal.findFirst({
            where: { id: input.journalId, tenantId: ctx.tenantId, outcome: 'PENDING', claimedAt: null },
            select: { agentId: true, mode: true, advertisedToolName: true },
        }),
    );
    const stopped = row ? await agentStopRefusalAtSend(ctx, row) : null;
    if (stopped) {
        await settleWrite(ctx, input.journalId, 'FAILED', stopped.detail);
        logger.warn('external write: Work IQ write held by an agent stop; not sent', {
            component: 'external-write-work-iq',
            journalId: input.journalId,
            reason: stopped.code,
        });
        return { outcome: 'NOT_SENT' };
    }

    const claim = row
        ? await runInTenantContext(ctx, (db) =>
            db.externalWriteJournal.updateMany({
                where: { id: input.journalId, tenantId: ctx.tenantId, outcome: 'PENDING', claimedAt: null },
                data: { claimedAt: new Date() },
            }),
        )
        : { count: 0 };
    if (claim.count === 0) {
        logger.warn('external write: Work IQ row could not be claimed; not sent', {
            component: 'external-write-work-iq',
            journalId: input.journalId,
        });
        return { outcome: 'NOT_SENT' };
    }

    let sent: unknown;
    try {
        sent = await callTool(input.transport, input.advertisedToolName, input.args);
    } catch (err) {
        const detail = `The write was sent and no answer came back: ${(err as Error).message}`;
        await settleWrite(ctx, input.journalId, 'INDETERMINATE', detail);
        return { outcome: 'INDETERMINATE', detail };
    }

    if (isErrorResult(sent)) {
        const detail =
            'Work IQ answered the write with an error result, so it is not known whether anything '
            + `changed: ${errorResultText(sent)}`;
        await settleWrite(ctx, input.journalId, 'INDETERMINATE', detail);
        return { outcome: 'INDETERMINATE', detail };
    }

    await settleWrite(ctx, input.journalId, 'APPLIED', null);
    return { outcome: 'APPLIED' };
}
