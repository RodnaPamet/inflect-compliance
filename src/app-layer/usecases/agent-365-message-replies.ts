/**
 * Send the replies Teams and Outlook messages are owed (Agent 365 Step 6c,
 * #6341; owner decisions 2026-12-13).
 *
 * The triggers of migration `20261213230000_agent365_message_reply` queue one
 * PENDING `Agent365MessageReply` per message: a REFUSAL the moment a message is
 * refused, an ANSWER the moment a message's run settles. This sweep, run every
 * minute by `agent-365-message-reply`, takes a bounded batch of due rows and,
 * for each:
 *
 *   1. CLAIMS it: a conditional update that moves `nextAttemptAt` forward by a
 *      lease and counts the attempt, so two workers never send one reply twice.
 *   2. HOLDS it while `AGENT365_REPLIES_ACTIVE` is false (`HELD`,
 *      `REPLIES_NOT_ACTIVE`): no token is asked for and no socket opened.
 *   3. EXPIRES it when it is older than `REPLY_MAX_AGE_MS`: an answer arriving
 *      hours later, in a conversation that has moved on, is worse than none.
 *   4. RE-CHECKS what it would speak for: the identity still ACTIVE and its
 *      connection still the same directory and blueprint, or it is CANCELLED.
 *   5. Checks WHERE it would go: the service URL the signed token named, on a
 *      host of `REPLY_SERVICE_HOSTS`. Off the list is REFUSED, and only the
 *      host's name is logged.
 *   6. COMPOSES the text from stored rows, in the workspace's language: a fixed
 *      sentence for a refusal; for an answer, the run's answer passed through
 *      the egress scan (a flagged one is replaced by a sentence saying so), a
 *      note of the run's proposals still waiting, and a link to the run.
 *   7. Gets the agent identity's Bot Framework token and POSTs the reply.
 *
 * A transient failure (429, 5xx, a network error) is retried with back-off
 * until `MAX_ATTEMPTS`. Every write of a row is conditional on
 * `status = 'PENDING'`. The text is never stored and never logged.
 *
 * @module app-layer/usecases/agent-365-message-replies
 */
import { env } from '@/env';
import { runInGlobalContext } from '@/lib/db/rls-middleware';
import { runInTenantContext } from '@/lib/db-context';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { logger } from '@/lib/observability/logger';
import { recordAgent365MessageReply } from '@/lib/observability/integration-metrics';
import { guardEgress } from '../ai/guard';
import { buildSystemContext } from '../context-system';
import type { RequestContext } from '../types';
import {
    checkReplyServiceUrl,
    postReplyActivity,
    requestAgentBotFrameworkToken,
    type TransientFailure,
} from '../integrations/providers/microsoft-agent-365/bot-framework-reply';
import { AGENT365_REPLIES_ACTIVE } from '../integrations/providers/microsoft-agent-365/reply-activation';
import { settledRunAnswerText } from './a2a-run-answer';
import { readAgent365Connection, type WithDb } from './agent-entra-identity';

/** Rows taken per sweep. The next sweep carries on. */
export const REPLY_SWEEP_BATCH = 50;
/** Attempts before a transient failure settles FAILED. */
export const MAX_ATTEMPTS = 5;
/** The wait after each failed attempt; the last value repeats. */
export const BACKOFF_MS: readonly number[] = [30_000, 2 * 60_000, 5 * 60_000, 15 * 60_000];
/** How long a claim holds a row before another sweep may take it. */
export const CLAIM_LEASE_MS = 5 * 60_000;
/** A reply older than this is not sent. */
export const REPLY_MAX_AGE_MS = 60 * 60_000;

export type ReplyStatus = 'SENT' | 'HELD' | 'EXPIRED' | 'REFUSED' | 'REJECTED' | 'FAILED' | 'CANCELLED';
type SweepOutcome = ReplyStatus | 'RETRYING' | 'SKIPPED';

export interface Agent365ReplySweepResult {
    due: number;
    sent: number;
    retrying: number;
    settledOther: number;
}

export interface Agent365ReplySweepOptions {
    now?: Date;
    tenantId?: string;
}

/** The run statuses an answer is written for, and how each reads. */
const FINISHED_RUN_STATUS = 'COMPLETED';

export async function sendDueAgent365Replies(opts: Agent365ReplySweepOptions = {}): Promise<Agent365ReplySweepResult> {
    const now = opts.now ?? new Date();
    const where = opts.tenantId
        ? { status: 'PENDING', nextAttemptAt: { lte: now }, tenantId: opts.tenantId }
        : { status: 'PENDING', nextAttemptAt: { lte: now } };
    const due = await runInGlobalContext((db) =>
        db.agent365MessageReply.findMany({
            where,
            orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
            take: REPLY_SWEEP_BATCH,
            select: { id: true, tenantId: true, kind: true, tenant: { select: { slug: true } } },
        }),
    );
    const tally = { sent: 0, retrying: 0, settledOther: 0 };
    for (const row of due) {
        const sys = buildSystemContext({
            tenantId: row.tenantId,
            tenantSlug: row.tenant.slug,
            job: 'agent-365-message-reply',
            discriminator: row.id,
        });
        let outcome: SweepOutcome;
        try {
            outcome = await replyOne(sys, row.id, row.kind, now);
        } catch (err) {
            logger.warn('agent365 reply: a reply threw', {
                component: 'agent365-replies',
                tenantId: row.tenantId,
                replyId: row.id,
                error: err instanceof Error ? err.message : 'non-Error thrown',
            });
            outcome = await retryOrFail(sys, row.id, row.kind, now, 'ERROR');
        }
        if (outcome === 'SENT') tally.sent++;
        else if (outcome === 'RETRYING') tally.retrying++;
        else if (outcome !== 'SKIPPED') tally.settledOther++;
    }
    return { due: due.length, ...tally };
}

async function replyOne(sys: RequestContext, replyId: string, kind: string, now: Date): Promise<SweepOutcome> {
    // 1. The claim.
    const claimed = await runInTenantContext(sys, (db) =>
        db.agent365MessageReply.updateMany({
            where: { id: replyId, tenantId: sys.tenantId, status: 'PENDING', nextAttemptAt: { lte: now } },
            data: { attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + CLAIM_LEASE_MS) },
        }),
    );
    if (claimed.count === 0) return 'SKIPPED';

    // 2. Switched off: nothing leaves.
    if (!AGENT365_REPLIES_ACTIVE) return settle(sys, replyId, kind, now, 'HELD', 'REPLIES_NOT_ACTIVE');

    const row = await runInTenantContext(sys, (db) =>
        db.agent365MessageReply.findFirst({
            where: { id: replyId, tenantId: sys.tenantId },
            select: {
                createdAt: true,
                message: {
                    select: {
                        outcome: true,
                        activityId: true,
                        conversationId: true,
                        serviceUrl: true,
                        runId: true,
                        identity: {
                            select: { state: true, connectionId: true, entraTenantId: true, blueprintAppId: true, entraAppId: true },
                        },
                    },
                },
            },
        }),
    );
    if (!row) return 'SKIPPED';

    // 3. Too late to be useful.
    if (now.getTime() - row.createdAt.getTime() > REPLY_MAX_AGE_MS) {
        return settle(sys, replyId, kind, now, 'EXPIRED', 'TOO_LATE');
    }

    // 4. What it would speak for.
    const message = row.message;
    const identity = message.identity;
    if (identity.state !== 'ACTIVE' || !identity.entraAppId) {
        return settle(sys, replyId, kind, now, 'CANCELLED', 'IDENTITY_NOT_ACTIVE');
    }
    const withDb: WithDb = (fn) => runInTenantContext(sys, fn);
    const conn = await readAgent365Connection(withDb, sys.tenantId, { connectionId: identity.connectionId });
    if (!conn.ok) return retryOrFail(sys, replyId, kind, now, `CONNECTION_${conn.reason}`);
    if (
        conn.connection.entraTenantId.toLowerCase() !== identity.entraTenantId.toLowerCase()
        || conn.connection.blueprintAppId.toLowerCase() !== identity.blueprintAppId.toLowerCase()
    ) {
        return settle(sys, replyId, kind, now, 'CANCELLED', 'CONNECTION_NOT_THE_IDENTITYS');
    }

    // 5. Where it would go.
    const where = checkReplyServiceUrl(message.serviceUrl);
    if (!where.ok) {
        logger.warn('agent365 reply: service URL refused', {
            component: 'agent365-replies',
            tenantId: sys.tenantId,
            replyId,
            reason: where.refusal,
            host: where.host,
        });
        return settle(sys, replyId, kind, now, 'REFUSED', where.refusal);
    }

    // 6. The text.
    const text = await composeReplyText(sys, { kind, outcome: message.outcome, runId: message.runId });
    if (!text) return settle(sys, replyId, kind, now, 'CANCELLED', 'NOTHING_TO_SAY');

    // 7. The token, and the reply.
    const issued = await requestAgentBotFrameworkToken({
        entraTenantId: conn.connection.entraTenantId,
        blueprintAppId: conn.connection.blueprintAppId,
        clientSecret: conn.connection.clientSecret,
        agentAppId: identity.entraAppId,
    });
    if (!issued.ok) {
        return 'transient' in issued
            ? retryOrFail(sys, replyId, kind, now, issued.transient)
            : settle(sys, replyId, kind, now, 'REFUSED', issued.refusal);
    }
    const posted = await postReplyActivity({
        base: where.base,
        conversationId: message.conversationId,
        activityId: message.activityId,
        token: issued.token,
        text,
    });
    if (posted.ok) return settle(sys, replyId, kind, now, 'SENT', null);
    if ('transient' in posted) return retryOrFail(sys, replyId, kind, now, posted.transient);
    if ('refused' in posted) return settle(sys, replyId, kind, now, 'REFUSED', posted.refused);
    return settle(sys, replyId, kind, now, 'REJECTED', posted.rejected);
}

/**
 * The reply's words, in the workspace's language. A refusal is one fixed
 * sentence for its outcome and names nothing about the workspace. An answer is
 * the run's answer, scanned first, then the proposals still waiting and the
 * run's link. Null when there is nothing to say (an unknown kind).
 */
export async function composeReplyText(
    sys: RequestContext,
    message: { kind: string; outcome: string; runId: string | null },
): Promise<string | null> {
    const locale = await runInTenantContext(sys, (db) => readWorkspaceLocale(db, sys.tenantId));
    const t = await workspaceTranslator(locale, 'agent365Reply');

    if (message.kind === 'REFUSAL') {
        return t(refusalKeyOf(message.outcome));
    }
    if (message.kind !== 'ANSWER' || !message.runId) return null;
    const runId = message.runId;

    const run = await runInTenantContext(sys, (db) =>
        db.workflowRun.findFirst({ where: { id: runId, tenantId: sys.tenantId }, select: { status: true } }),
    );
    if (!run) return null;

    const parts: string[] = [];
    if (String(run.status) === FINISHED_RUN_STATUS) {
        const answer = await scannedAnswer(sys, await settledRunAnswerText(sys, runId));
        parts.push(answer.kind === 'TEXT' ? answer.text : t(answer.kind === 'WITHHELD' ? 'answerWithheld' : 'answerMissing'));
    } else {
        parts.push(t('runDidNotFinish'));
    }

    const waiting = await runInTenantContext(sys, (db) =>
        db.agentProposal.count({ where: { tenantId: sys.tenantId, runId, status: 'PENDING' } }),
    );
    if (waiting > 0) parts.push(t('proposalsWaiting', { count: waiting }));

    const link = runLink(sys.tenantSlug, runId);
    if (link) parts.push(t('openRun', { url: link }));
    return parts.join('\n\n');
}

type ScannedAnswer = { kind: 'TEXT'; text: string } | { kind: 'WITHHELD' } | { kind: 'NONE' };

/** The one path from a run's answer to a reply: through the egress scan. */
async function scannedAnswer(sys: RequestContext, text: string | null): Promise<ScannedAnswer> {
    if (!text) return { kind: 'NONE' };
    const outcome = await guardEgress(sys, text, { source: 'agent365-reply:answer' });
    if (outcome.blocked || outcome.reviewRequired) return { kind: 'WITHHELD' };
    return { kind: 'TEXT', text };
}

const REFUSAL_KEYS: Readonly<Record<string, string>> = {
    REFUSED_NOT_A_MEMBER: 'refused.notAMember',
    REFUSED_AGENT_UNAVAILABLE: 'refused.agentUnavailable',
    REFUSED_NO_PROFILE: 'refused.profileMissing',
    REFUSED_TRIGGER_NOT_ALLOWED: 'refused.triggerNotAllowed',
    REFUSED_EMPTY: 'refused.empty',
    REFUSED_TOO_LONG: 'refused.tooLong',
    REFUSED_RUN: 'refused.run',
};

/** Unknown outcomes read as the run refusal: it says nothing a stranger may not hear. */
function refusalKeyOf(outcome: string): string {
    return REFUSAL_KEYS[outcome] ?? 'refused.run';
}

function runLink(tenantSlug: string | undefined, runId: string): string | null {
    const base = (env.APP_URL ?? '').trim().replace(/\/+$/, '');
    if (!base || !tenantSlug) return null;
    return `${base}/t/${encodeURIComponent(tenantSlug)}/agents/runs/${encodeURIComponent(runId)}`;
}

async function settle(
    sys: RequestContext,
    replyId: string,
    kind: string,
    now: Date,
    status: ReplyStatus,
    reason: string | null,
): Promise<SweepOutcome> {
    const done = await runInTenantContext(sys, (db) =>
        db.agent365MessageReply.updateMany({
            where: { id: replyId, tenantId: sys.tenantId, status: 'PENDING' },
            data: { status, outcomeReason: reason, settledAt: now },
        }),
    );
    if (done.count === 0) return 'SKIPPED';
    recordAgent365MessageReply({ outcome: status, kind, reason: reason ?? 'NONE' });
    return status;
}

async function retryOrFail(
    sys: RequestContext,
    replyId: string,
    kind: string,
    now: Date,
    reason: TransientFailure | string,
): Promise<SweepOutcome> {
    const row = await runInTenantContext(sys, (db) =>
        db.agent365MessageReply.findFirst({
            where: { id: replyId, tenantId: sys.tenantId, status: 'PENDING' },
            select: { attempts: true },
        }),
    );
    if (!row) return 'SKIPPED';
    if (row.attempts >= MAX_ATTEMPTS) return settle(sys, replyId, kind, now, 'FAILED', reason);
    const wait = BACKOFF_MS[Math.min(row.attempts - 1, BACKOFF_MS.length - 1)] ?? BACKOFF_MS[0];
    const moved = await runInTenantContext(sys, (db) =>
        db.agent365MessageReply.updateMany({
            where: { id: replyId, tenantId: sys.tenantId, status: 'PENDING' },
            data: { nextAttemptAt: new Date(now.getTime() + wait), outcomeReason: reason },
        }),
    );
    if (moved.count === 0) return 'SKIPPED';
    recordAgent365MessageReply({ outcome: 'RETRYING', kind, reason });
    return 'RETRYING';
}
