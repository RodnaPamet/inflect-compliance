/**
 * A2A PUSH NOTIFICATIONS (#6123, PR 2; owner decisions 2026-12-06).
 *
 * A pinned peer may ask to be told when a task it started here changes state,
 * instead of polling `tasks/get` or holding a stream open.
 *
 * ## Where a push goes is ours to say
 *
 * Every peer has at most ONE push URL, `PeerAgent.pushUrl`, set by a person
 * holding the register key, https only, checked by `checkWebhookUrl` when it is
 * saved. A peer's push configuration is accepted only when its URL equals that
 * one exactly (the inbound handler checks it before anything is written), and
 * a push is sent only while it still does. So a peer can never name where
 * Inflect dials. A host consumer gets no push.
 *
 * ## When a push is due is the database's to say
 *
 * A trigger on `WorkflowRun` writes an `A2aPushDelivery` row whenever a run
 * with a subscription changes status, whichever code wrote the status (owner
 * decision: no writer can miss one). Setting a subscription writes one more
 * row for the status the run is in at that moment, so a run that already ended
 * still reports how.
 *
 * ## What a push says, and how it is signed
 *
 * The task as `tasks/get` would answer it, at the status the delivery records,
 * through the same egress guard (`guardedTask`). Signed with the workspace's
 * Ed25519 A2A key: a RESULT receipt over the exact body bytes, answering the
 * TASK that set the subscription, in `x-inflect-a2a-receipt`, and kept as an
 * OUTBOUND `PeerAgentMessage` like every answer. The peer's own token, if it
 * gave one, is echoed in `X-A2A-Notification-Token`.
 *
 * ## Delivery
 *
 * `deliverDueA2aPushes`, every minute: through `wirePost` (https only,
 * `safeFetch`, the secret egress scan), three attempts, then FAILED. A push that
 * is no longer allowed — the peer killed, retired, its card no longer admitted,
 * its push URL changed or cleared — is given up with its reason, unsent.
 * `tasks/get` answers whatever happens here.
 */
import { randomUUID } from 'node:crypto';

import type { RequestContext } from '../types';
import { runInGlobalContext } from '@/lib/db/rls-middleware';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { recordA2aMessage as recordA2aMetric } from '@/lib/observability/integration-metrics';
import type { WireFetch } from '@/lib/mcp/wire-transport';
import { encodeA2aReceiptHeader } from '@/lib/agentic/a2a/receipt';
import { sendA2aPushNotification } from '@/lib/agentic/a2a/client';
import type { A2aPushConfig } from '@/lib/agentic/a2a/protocol';
import { inflectA2aIdentity } from '@/lib/agentic/a2a/own-card';
import { inflectA2aOrigin } from '@/lib/agentic/a2a/origin';
import type { RecentCardOptions } from '@/lib/agentic/a2a/card-cache';

import { buildSystemContext } from '../context-system';
import { admitPeerMessage } from './peer-agents';
import { resolvePeerKill } from './a2a-peer-kill';
import { resolveTenantA2aSigningKey } from './a2a-signing-key';
import { guardedTask, keepResultReceipt, taskFor } from './a2a-inbound';

/** Attempts per push, then it is given up. */
export const A2A_PUSH_MAX_ATTEMPTS = 3;
/** Wait before attempt 2 and attempt 3. */
export const A2A_PUSH_BACKOFF_MS: readonly number[] = [60_000, 5 * 60_000];
/** Pushes one sweep sends at most. The rest wait for the next minute. */
export const A2A_PUSH_SWEEP_BATCH = 200;
/** Settled delivery rows older than this are removed by the sweep. */
export const A2A_PUSH_DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** What a peer is told about a task's push configuration. The token is never echoed back. */
export interface A2aPushConfigView {
    readonly taskId: string;
    readonly pushNotificationConfig: { readonly id: string; readonly url: string };
}

function viewOf(row: { runId: string; configId: string; url: string }): A2aPushConfigView {
    return { taskId: row.runId, pushNotificationConfig: { id: row.configId, url: row.url } };
}

/**
 * Set (or replace) the push subscription on a run the peer started, then queue
 * one push for the status the run is in now. The CALLER has checked that the
 * run is the peer's and that `config.url` equals the peer's push URL.
 *
 * The subscription is committed BEFORE the status is read: a change after the
 * commit fires the trigger, a change before it is what the read sees. A change
 * in between can be reported twice, never not at all.
 */
export async function setA2aPushSubscription(
    sys: RequestContext,
    input: { readonly peerId: string; readonly runId: string; readonly config: A2aPushConfig; readonly setByMessageId: string },
): Promise<A2aPushConfigView> {
    const sub = await runInTenantContext(sys, (db) =>
        db.a2aPushSubscription.upsert({
            where: { tenantId_runId: { tenantId: sys.tenantId, runId: input.runId } },
            create: {
                tenantId: sys.tenantId,
                peerId: input.peerId,
                runId: input.runId,
                configId: input.config.id ?? `push-${randomUUID()}`,
                url: input.config.url,
                notificationToken: input.config.token,
                setByMessageId: input.setByMessageId,
            },
            update: {
                configId: input.config.id ?? `push-${randomUUID()}`,
                url: input.config.url,
                notificationToken: input.config.token,
                setByMessageId: input.setByMessageId,
            },
            select: { id: true, runId: true, configId: true, url: true },
        }),
    );
    await runInTenantContext(sys, async (db) => {
        const run = await db.workflowRun.findFirst({
            where: { id: input.runId, tenantId: sys.tenantId },
            select: { status: true },
        });
        if (!run) return;
        await db.a2aPushDelivery.create({
            data: { tenantId: sys.tenantId, subscriptionId: sub.id, runStatus: run.status },
        });
    });
    return viewOf(sub);
}

/** The push configuration on a run the peer started: zero or one. */
export async function listA2aPushConfigs(sys: RequestContext, peerId: string, runId: string): Promise<A2aPushConfigView[]> {
    const rows = await runInTenantContext(sys, (db) =>
        db.a2aPushSubscription.findMany({
            where: { tenantId: sys.tenantId, peerId, runId },
            select: { runId: true, configId: true, url: true },
            take: 1,
        }),
    );
    return rows.map(viewOf);
}

/** Remove a run's push configuration by its id. `false` when there is none by that id. */
export async function deleteA2aPushConfig(
    sys: RequestContext,
    peerId: string,
    runId: string,
    configId: string,
): Promise<boolean> {
    const removed = await runInTenantContext(sys, (db) =>
        db.a2aPushSubscription.deleteMany({ where: { tenantId: sys.tenantId, peerId, runId, configId } }),
    );
    return removed.count > 0;
}

export interface A2aPushSweepResult {
    readonly due: number;
    readonly delivered: number;
    readonly retrying: number;
    readonly failed: number;
    readonly removed: number;
}

export interface A2aPushSweepOptions {
    readonly now?: Date;
    readonly tenantId?: string;
    /** Test seams. No file under src/ passes either. */
    readonly fetchImpl?: WireFetch;
    readonly card?: RecentCardOptions;
}

type Outcome = 'DELIVERED' | 'RETRYING' | 'FAILED';

/**
 * Send every push that is due, oldest first, up to `A2A_PUSH_SWEEP_BATCH`, and
 * remove settled rows past their retention. One push's failure never stops the
 * others.
 */
export async function deliverDueA2aPushes(opts: A2aPushSweepOptions = {}): Promise<A2aPushSweepResult> {
    const now = opts.now ?? new Date();
    const due = await runInGlobalContext((db) =>
        db.a2aPushDelivery.findMany({
            where: {
                deliveredAt: null,
                failedAt: null,
                nextAttemptAt: { lte: now },
                ...(opts.tenantId ? { tenantId: opts.tenantId } : {}),
            },
            orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
            take: A2A_PUSH_SWEEP_BATCH,
            select: { id: true, tenantId: true, tenant: { select: { slug: true } } },
        }),
    );
    const tally = { delivered: 0, retrying: 0, failed: 0 };
    for (const row of due) {
        const sys = buildSystemContext({
            tenantId: row.tenantId,
            tenantSlug: row.tenant.slug,
            job: 'a2a-push-delivery',
            discriminator: row.id,
        });
        let outcome: Outcome;
        try {
            outcome = await deliverOne(sys, row.id, now, opts);
        } catch (err) {
            logger.warn('a2a push: a delivery threw', {
                component: 'a2a-push',
                tenantId: row.tenantId,
                deliveryId: row.id,
                error: err instanceof Error ? err.message : 'non-Error thrown',
            });
            outcome = await settleAttempt(sys, row.id, now, 'ERROR');
        }
        if (outcome === 'DELIVERED') tally.delivered++;
        else if (outcome === 'RETRYING') tally.retrying++;
        else tally.failed++;
    }
    const removed = await removeSettled(now, opts.tenantId);
    return { due: due.length, ...tally, removed };
}

/** Give a push up without sending it: it is no longer allowed. */
async function giveUp(sys: RequestContext, deliveryId: string, now: Date, reason: string): Promise<Outcome> {
    await runInTenantContext(sys, (db) =>
        db.a2aPushDelivery.updateMany({
            where: { id: deliveryId, tenantId: sys.tenantId, deliveredAt: null, failedAt: null },
            data: { failedAt: now, failReason: reason },
        }),
    );
    recordA2aMetric({ direction: 'OUTBOUND', outcome: `PUSH_GIVEN_UP_${reason}` });
    return 'FAILED';
}

/** Count an attempt that did not land: retry later, or give up after the last. */
async function settleAttempt(sys: RequestContext, deliveryId: string, now: Date, reason: string): Promise<Outcome> {
    return runInTenantContext(sys, async (db) => {
        const row = await db.a2aPushDelivery.findFirst({
            where: { id: deliveryId, tenantId: sys.tenantId, deliveredAt: null, failedAt: null },
            select: { attempts: true },
        });
        if (!row) return 'FAILED' as const;
        const attempts = row.attempts + 1;
        if (attempts >= A2A_PUSH_MAX_ATTEMPTS) {
            await db.a2aPushDelivery.update({
                where: { id: deliveryId },
                data: { attempts, failedAt: now, failReason: reason },
            });
            recordA2aMetric({ direction: 'OUTBOUND', outcome: `PUSH_FAILED_${reason}` });
            return 'FAILED' as const;
        }
        const wait = A2A_PUSH_BACKOFF_MS[Math.min(attempts - 1, A2A_PUSH_BACKOFF_MS.length - 1)];
        await db.a2aPushDelivery.update({
            where: { id: deliveryId },
            data: { attempts, nextAttemptAt: new Date(now.getTime() + wait) },
        });
        recordA2aMetric({ direction: 'OUTBOUND', outcome: `PUSH_RETRY_${reason}` });
        return 'RETRYING' as const;
    });
}

async function deliverOne(sys: RequestContext, deliveryId: string, now: Date, opts: A2aPushSweepOptions): Promise<Outcome> {
    const row = await runInTenantContext(sys, (db) =>
        db.a2aPushDelivery.findFirst({
            where: { id: deliveryId, tenantId: sys.tenantId, deliveredAt: null, failedAt: null },
            select: {
                runStatus: true,
                subscription: {
                    select: {
                        runId: true,
                        url: true,
                        notificationToken: true,
                        setByMessageId: true,
                        peer: { select: { id: true, cardUrl: true, pushUrl: true } },
                        run: { select: { agentId: true, inboundPeerId: true } },
                    },
                },
            },
        }),
    );
    if (!row) return 'FAILED';
    const sub = row.subscription;
    const peer = sub.peer;

    // Still allowed? Each refusal gives the push up, unsent, with its reason.
    if (sub.run.inboundPeerId !== peer.id) return giveUp(sys, deliveryId, now, 'NOT_THE_PEERS_TASK');
    if (peer.pushUrl === null || peer.pushUrl !== sub.url) return giveUp(sys, deliveryId, now, 'PUSH_URL_CHANGED');
    if (await resolvePeerKill(sys, peer.id)) return giveUp(sys, deliveryId, now, 'PEER_KILLED');
    const admitted = await admitPeerMessage(sys, peer.id, opts.card);
    if (!admitted.admission.admitted) return giveUp(sys, deliveryId, now, 'PEER_NOT_ADMITTED');
    const origin = inflectA2aOrigin();
    if (!origin) return giveUp(sys, deliveryId, now, 'NO_PUBLIC_ORIGIN');
    const key = await resolveTenantA2aSigningKey(sys);
    if (!key) return giveUp(sys, deliveryId, now, 'NO_SIGNING_KEY');

    // What `tasks/get` would say at this status, through the same guard.
    const body = JSON.stringify(await guardedTask(sys, await taskFor(sys, sub.runId, row.runStatus, null)));
    const receipt = await keepResultReceipt(
        sys,
        key,
        peer.id,
        inflectA2aIdentity(origin, sys.tenantSlug ?? ''),
        peer.cardUrl,
        sub.setByMessageId,
        body,
        sub.run.agentId,
        sub.runId,
    );
    const sent = await sendA2aPushNotification({
        url: sub.url,
        body,
        receiptHeader: encodeA2aReceiptHeader(receipt),
        token: sub.notificationToken,
        fetchImpl: opts.fetchImpl,
    });
    if (!sent.ok && (sent.reason === 'SECRET_IN_BODY' || sent.reason === 'SCHEME_REFUSED')) {
        return giveUp(sys, deliveryId, now, sent.reason);
    }
    const ok = sent.ok;
    if (!ok) return settleAttempt(sys, deliveryId, now, 'DELIVERY_FAILED');

    await runInTenantContext(sys, (db) =>
        db.a2aPushDelivery.updateMany({
            where: { id: deliveryId, tenantId: sys.tenantId, deliveredAt: null, failedAt: null },
            data: { deliveredAt: now, attempts: { increment: 1 } },
        }),
    );
    recordA2aMetric({ direction: 'OUTBOUND', outcome: 'PUSH_DELIVERED' });
    return 'DELIVERED';
}

/** Remove settled delivery rows past their retention, a bounded batch per sweep. */
async function removeSettled(now: Date, tenantId: string | undefined): Promise<number> {
    const before = new Date(now.getTime() - A2A_PUSH_DELIVERY_RETENTION_MS);
    return runInGlobalContext(async (db) => {
        const old = await db.a2aPushDelivery.findMany({
            where: {
                createdAt: { lt: before },
                OR: [{ deliveredAt: { not: null } }, { failedAt: { not: null } }],
                ...(tenantId ? { tenantId } : {}),
            },
            select: { id: true },
            take: 1000,
        });
        if (old.length === 0) return 0;
        const res = await db.a2aPushDelivery.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
        return res.count;
    });
}
