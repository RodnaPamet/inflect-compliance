/**
 * The webhook delivery engine (Islestone modules A37c and A36b; Islestone's
 * `usecases/webhook-delivery.ts`, same licensor; its owner decisions 654 to 657
 * and 688 to 694). Every write here is the workspace's system user's.
 *
 *   - **Queued from a committed event** (`queueWebhookDeliveriesForEvent`): the
 *     webhooks that are On and listen to it, of its scope (a project's hears
 *     only its project's, the workspace's every project but a private one),
 *     one row each on a deterministic id, so an event handled twice queues
 *     nothing twice. A held webhook's is counted, not
 *     queued. The event is a row of the automation outbox (A35), whose handler
 *     (`handleAutomationEvent`) calls this.
 *   - **What it says**: the event's ids, enum values and field names, and for one
 *     about a work item the item's key, title, status and project, read once an
 *     event and stored only in the encrypted payload.
 *   - **An attempt** (`attemptWebhookDelivery`): the row claimed under a lease,
 *     at most four in flight a webhook, posted through the outbound guard, then
 *     settled: received, waiting for its next attempt, or failed.
 *   - **Holds**: only failing for 3 days, with at least 20 deliveries, puts a
 *     webhook on hold; a refused URL at once; an archived project's webhook at
 *     its next event. Those who manage webhooks are told in the bell, and a
 *     person turns it On again.
 *   - **The upkeep** (`maintainWebhookDeliveries`), every quarter of an hour:
 *     lapsed leases are taken back, due deliveries whose job was lost are queued
 *     again and due holds put on. **The purge** (`purgeWebhookDeliveries`),
 *     nightly: deliveries past the log's 30 days are deleted.
 *
 * A delivery records no event of its own. No order is promised: each payload
 * carries the item's version and `occurredAt`. Logs carry ids, codes, hosts and
 * statuses only.
 */
import type { WebhookDeliveryCause, WebhookDeliveryFailure, WebhookHold } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { buildDeliveryHeaders, computeDeliveryId } from '@/app-layer/events/webhook-headers';
import { enqueue } from '@/app-layer/jobs/queue';
import { withoutUnseen } from '@/app-layer/domain/pm/unseen-projects';
import { isOpenProject, openProjects, unseenProjects } from '@/app-layer/policies/pm/project-visibility';
import { WebhookRepository, type DeliveryInsert } from '@/app-layer/repositories/pm/WebhookRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { runInPmContext } from '@/lib/pm/db-context';
import { isWebhookEvent, publicEventName } from '@/lib/pm/webhooks/events';
import { serializeWebhookPayload, webhookActorOf, type WebhookActor, type WebhookWorkItemNames } from '@/lib/pm/webhooks/payload';
import { retryDelayMs, verdictOfFailure, verdictOfStatus, WEBHOOK_MAX_ATTEMPTS, type AttemptVerdict } from '@/lib/pm/webhooks/retry';
import { sendWebhookRequest, type WebhookSendResult } from '@/lib/pm/webhooks/send';
import { signatureHeader } from '@/lib/pm/webhooks/signature';
import { WEBHOOK_LIMITS } from '@/lib/pm/webhooks/types';
import { isTenantSystemUserId } from '@/lib/tenant-system-user';

import { auditWords } from './audit-words';
import { ringWebhookHeld } from './bells';

/** A claimed attempt's lease: the ten seconds, and room for the settle. */
export const WEBHOOK_LEASE_MS = 2 * 60_000;
/** A delivery held back by the four-in-flight rule waits this long. */
const IN_FLIGHT_WAIT_MS = 30_000;
/** The upkeep leaves a due delivery this long to its own job first. */
const DUE_GRACE_MS = 60_000;
/** Deliveries the upkeep takes of each kind in one pass. */
const UPKEEP_PAGE = 500;
const PURGE_PAGE = 1_000;
const PURGE_PAGES_PER_RUN = 100;
const DAY_MS = 86_400_000;

/** What a delivery is made from: a committed row of the module's automation outbox. */
export interface WebhookSourceEvent {
    event: string;
    entityType: string;
    entityId: string;
    projectId: string | null;
    stableKey: string;
    actorUserId: string | null;
    actorType: string;
    /** Ids, enum values, field names and counts: the outbox's contract. */
    data: Readonly<Record<string, unknown>>;
    occurredAt: Date;
}

function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return 'unknown';
    }
}

/** One attempt's job id: no colon, which BullMQ refuses. `pass` tells the upkeep's from the delivery's own. */
function attemptJobId(deliveryId: string, at: Date, pass: string): string {
    return `pm-webhook-delivery-${deliveryId}-${at.getTime()}${pass}`;
}

/** Queue the attempt job of each delivery at its time, after the commit. Never throws: the upkeep queues what is missing. */
export async function enqueueDeliveryAttempts(tenantId: string, rows: ReadonlyArray<{ id: string; nextAttemptAt: Date | null }>, now: Date = new Date(), pass = ''): Promise<void> {
    for (const row of rows) {
        const at = row.nextAttemptAt ?? now;
        try {
            // guardrail-allow: n+1 — one enqueue a delivery: at most 25 an event (the webhook cap), 1,000 a "Send again".
            await enqueue('pm-webhook-delivery', { tenantId, deliveryId: row.id }, { jobId: attemptJobId(row.id, at, pass), delay: Math.max(0, at.getTime() - now.getTime()) });
        } catch (err) {
            logger.warn('webhook delivery enqueue failed', { component: 'pm-webhooks', deliveryId: row.id, error: err instanceof Error ? err.message : String(err) });
        }
    }
}

/** The work item an event is about: the entity itself, or the one a comment or a review round is on. */
function itemIdOf(event: Pick<WebhookSourceEvent, 'entityType' | 'entityId' | 'data'>): string | null {
    if (event.entityType === 'WorkItem') return event.entityId;
    if (event.entityType !== 'Comment' && event.entityType !== 'WorkItemReviewRound') return null;
    return typeof event.data.workItemId === 'string' ? event.data.workItemId : null;
}

/** One item's names, read once for every webhook an event reaches; all null for a purged one. */
async function readItemNames(db: PrismaTx, ctx: RequestContext, itemId: string): Promise<WebhookWorkItemNames> {
    const row = await WebhookRepository.itemNamesIncludingDeleted(db, ctx.tenantId, itemId);
    if (!row) return { id: itemId, key: null, version: null, title: null, statusName: null, projectKey: null };
    return {
        id: row.id,
        key: `${row.project.keyPrefix}-${row.number}`,
        version: row.version,
        title: row.title,
        statusName: row.state?.name ?? null,
        projectKey: row.project.keyPrefix,
    };
}

/**
 * The event's data as it may leave: an item or a page moved here from a private
 * project names that project too, and whoever reads the webhook may not see it
 * (8.4b). The event's own project stays named: only its own webhook hears it.
 */
async function dataToSend(db: PrismaTx, ctx: RequestContext, projectId: string | null, data: WebhookSourceEvent['data']): Promise<WebhookSourceEvent['data']> {
    const closed = await unseenProjects(ctx, db, await openProjects(db, ctx.tenantId));
    return withoutUnseen(data, new Set([...closed].filter((id) => id !== projectId)));
}

/** The body of one delivery, as it is stored and sent. */
function deliveryBody(input: Omit<Parameters<typeof serializeWebhookPayload>[0], 'type'> & { eventName: string }): string {
    const { eventName, ...rest } = input;
    return JSON.stringify(serializeWebhookPayload({ ...rest, type: publicEventName(eventName) }));
}

// ─── Holds ───────────────────────────────────────────────────────────

/** Put one webhook on hold, audited as the system user and told to those who manage webhooks; whether this call did. */
async function holdInTx(db: PrismaTx, ctx: RequestContext, webhookId: string, reason: WebhookHold, now: Date): Promise<boolean> {
    if (!(await WebhookRepository.hold(db, ctx.tenantId, webhookId, reason, now))) return false;
    const row = await WebhookRepository.getById(db, ctx.tenantId, webhookId);
    const say = await auditWords(db, ctx, row?.projectId ?? null);
    await logEvent(db, ctx, {
        action: 'WEBHOOK_HELD',
        entityType: 'Webhook',
        entityId: webhookId,
        details: `A webhook was put on hold (${reason})`,
        detailsJson: { category: 'status_change', entityName: 'Webhook', fromStatus: 'ENABLED', toStatus: 'HELD', reason },
        metadata: { reason, host: say(row?.urlHost), consecutiveFailures: row?.consecutiveFailures },
    });
    if (row) ringWebhookHeld(db, ctx, row, reason, now);
    logger.info('webhook put on hold', { component: 'pm-webhooks', webhookId, host: row?.urlHost, reason });
    return true;
}

// ─── An event's deliveries ───────────────────────────────────────────

export interface WebhookQueueResult {
    queued: number;
    /** Webhooks on hold that heard the event: counted, not queued. */
    heldCounted: number;
}

/**
 * Queue one committed event's deliveries. `ctx` is the workspace's system
 * context. `again`: the event was begun before, so a webhook on hold has
 * counted it; a delivery's own key already makes it one.
 */
export async function queueWebhookDeliveriesForEvent(ctx: RequestContext, event: WebhookSourceEvent, now: Date = new Date(), { again = false }: { again?: boolean } = {}): Promise<WebhookQueueResult> {
    if (!isWebhookEvent(event.event)) return { queued: 0, heldCounted: 0 };
    const out = await runInPmContext(ctx, async (db) => {
        const listening = await WebhookRepository.listListening(db, ctx.tenantId, event.event, { projectId: event.projectId, heardByAll: await isOpenProject(db, ctx.tenantId, event.projectId) });
        const held: string[] = [];
        const live: typeof listening = [];
        for (const w of listening) {
            const projectGone = w.projectId !== null && (!w.project || w.project.archivedAt !== null || w.project.deletedAt !== null);
            // guardrail-allow: n+1 — at most the workspace's 25 webhooks, each held once.
            if (!w.heldAt && projectGone) await holdInTx(db, ctx, w.id, 'PROJECT_ARCHIVED', now);
            if (w.heldAt || projectGone) held.push(w.id);
            else live.push(w);
        }
        if (!again) await WebhookRepository.countHeldEvents(db, ctx.tenantId, held);
        if (live.length === 0) return { inserted: [], heldCounted: held.length };
        const itemId = itemIdOf(event);
        const workItem = itemId ? await readItemNames(db, ctx, itemId) : undefined;
        const workspaceSlug = await WebhookRepository.workspaceSlug(db, ctx.tenantId);
        const actor = webhookActorOf(event.actorType, event.actorUserId, isTenantSystemUserId, event.data.viaAgentId);
        const data = await dataToSend(db, ctx, event.projectId, event.data);
        const rows = live.map((w): DeliveryInsert => {
            const deliveryKey = computeDeliveryId({ tenantId: ctx.tenantId, webhookId: w.id, eventKey: `${event.event}:${event.stableKey}` });
            return {
                webhookId: w.id,
                cause: 'EVENT',
                eventName: event.event,
                entityType: event.entityType,
                entityId: event.entityId,
                executionId: null,
                idempotencyKey: deliveryKey,
                payloadJson: deliveryBody({ deliveryKey, eventName: event.event, occurredAt: event.occurredAt, workspaceSlug, actor, data, workItem }),
                occurredAt: event.occurredAt,
                nextAttemptAt: now,
            };
        });
        return { inserted: await WebhookRepository.insertDeliveries(db, ctx.tenantId, rows), heldCounted: held.length };
    });
    await enqueueDeliveryAttempts(ctx.tenantId, out.inserted, now);
    return { queued: out.inserted.length, heldCounted: out.heldCounted };
}

/** A delivery to one named webhook: "Send test", or a rule's "Call webhook". */
export interface NamedDelivery {
    cause: Extract<WebhookDeliveryCause, 'TEST' | 'AUTOMATION'>;
    eventName: string;
    /** Unique for this delivery's cause. */
    eventKey: string;
    entityType: string | null;
    entityId: string | null;
    executionId: string | null;
    actor: WebhookActor;
    data: Readonly<Record<string, unknown>>;
    /** The item the event is about: its names are read for the payload, as an event's own delivery has them. */
    workItemId?: string | null;
}

/** Queue one delivery to one webhook in the caller's transaction: the row to enqueue after the commit, or null when it was already queued. */
export async function insertNamedDeliveryInTx(db: PrismaTx, ctx: RequestContext, webhookId: string, spec: NamedDelivery, now: Date): Promise<{ id: string; nextAttemptAt: Date | null } | null> {
    const deliveryKey = computeDeliveryId({ tenantId: ctx.tenantId, webhookId, eventKey: `${spec.cause}:${spec.eventKey}` });
    const workspaceSlug = await WebhookRepository.workspaceSlug(db, ctx.tenantId);
    const { eventKey: _eventKey, actor, data, workItemId, ...row } = spec;
    void _eventKey;
    const workItem = workItemId ? await readItemNames(db, ctx, workItemId) : undefined;
    const [inserted] = await WebhookRepository.insertDeliveries(db, ctx.tenantId, [
        { ...row, webhookId, idempotencyKey: deliveryKey, payloadJson: deliveryBody({ deliveryKey, eventName: spec.eventName, occurredAt: now, workspaceSlug, actor, data, workItem }), occurredAt: now, nextAttemptAt: now },
    ]);
    return inserted ?? null;
}

/** Why a rule's delivery was not queued: its webhook is gone, off, on hold, or another project's by now, or the whole workspace's while the rule's project is private. */
export type WebhookRefusal = 'WEBHOOK_NOT_FOUND' | 'WEBHOOK_OFF' | 'WEBHOOK_HELD' | 'WEBHOOK_OUT_OF_SCOPE' | 'WEBHOOK_OF_WORKSPACE';

/**
 * Queue one delivery to a webhook a rule names (A36b, "Call webhook"), in a
 * transaction of its own. A project's webhook takes its own project's events
 * alone, so one moved to another project after the rule named it hears nothing of
 * this one; the workspace's hears nothing of a private project (8.4b). `deliveryId` is `null` when this delivery was queued before.
 */
export async function queueDeliveryToWebhook(ctx: RequestContext, webhookId: string, projectId: string | null, spec: NamedDelivery, now: Date = new Date()): Promise<{ refused: WebhookRefusal } | { refused: null; deliveryId: string | null }> {
    const out = await runInPmContext(ctx, async (db) => {
        const w = await WebhookRepository.getById(db, ctx.tenantId, webhookId);
        let refused: WebhookRefusal | null =
            !w || w.deletedAt ? 'WEBHOOK_NOT_FOUND' : w.status !== 'ENABLED' ? 'WEBHOOK_OFF' : w.heldAt ? 'WEBHOOK_HELD' : w.projectId && w.projectId !== projectId ? 'WEBHOOK_OUT_OF_SCOPE' : null;
        if (!refused && !w!.projectId && !(await isOpenProject(db, ctx.tenantId, projectId))) refused = 'WEBHOOK_OF_WORKSPACE';
        if (refused) return { refused };
        const data = await dataToSend(db, ctx, projectId, spec.data);
        return { refused, row: await insertNamedDeliveryInTx(db, ctx, webhookId, { ...spec, data }, now) };
    });
    if (out.refused !== null) return { refused: out.refused };
    if (out.row) await enqueueDeliveryAttempts(ctx.tenantId, [out.row], now);
    return { refused: null, deliveryId: out.row?.id ?? null };
}

// ─── One attempt ─────────────────────────────────────────────────────

export type AttemptOutcome =
    | { kind: 'gone' }
    | { kind: 'not-due'; status: string }
    | { kind: 'cancelled'; code: WebhookDeliveryFailure }
    | { kind: 'deferred'; at: Date }
    | { kind: 'settled'; status: 'SUCCEEDED' | 'FAILED' | 'PENDING'; attempt: number; httpStatus: number | null; failureCode: WebhookDeliveryFailure | null; nextAttemptAt: Date | null; held: WebhookHold | null }
    | { kind: 'lost' };

export interface AttemptDeps {
    now?: () => Date;
    random?: () => number;
}

/** What a settle writes for an attempt's verdict. */
interface SettlePlan {
    status: 'SUCCEEDED' | 'FAILED' | 'PENDING';
    failureCode: WebhookDeliveryFailure | null;
    nextAttemptAt: Date | null;
}

export function planSettle(verdict: AttemptVerdict, attempt: number, now: Date, random: number, retryAfterMs: number | null): SettlePlan {
    if (verdict.kind === 'SUCCEEDED') return { status: 'SUCCEEDED', failureCode: null, nextAttemptAt: null };
    if (verdict.kind === 'FINAL') return { status: 'FAILED', failureCode: verdict.failure, nextAttemptAt: null };
    const delay = retryDelayMs(attempt, random, retryAfterMs);
    if (delay === null) return { status: 'FAILED', failureCode: attempt >= WEBHOOK_MAX_ATTEMPTS ? 'ATTEMPTS_EXHAUSTED' : verdict.failure, nextAttemptAt: null };
    return { status: 'PENDING', failureCode: null, nextAttemptAt: new Date(now.getTime() + delay) };
}

/**
 * Settle a claimed attempt: its row, the delivery, the webhook's counters and
 * any hold. `null` when the delivery moved meanwhile.
 */
async function settleInTx(
    db: PrismaTx,
    ctx: RequestContext,
    d: { id: string; webhookId: string; cause: WebhookDeliveryCause },
    attempt: number,
    plan: SettlePlan,
    attemptRow: { httpStatus: number | null; elapsedMs: number | null; failureCode: WebhookDeliveryFailure | null },
    now: Date,
): Promise<{ held: WebhookHold | null } | null> {
    await WebhookRepository.finishAttempt(db, ctx.tenantId, d.id, attempt, { finishedAt: now, ...attemptRow });
    const settled = await WebhookRepository.settle(db, ctx.tenantId, d.id, attempt, {
        status: plan.status,
        httpStatus: attemptRow.httpStatus,
        failureCode: plan.failureCode,
        nextAttemptAt: plan.nextAttemptAt,
        finishedAt: plan.status === 'PENDING' ? null : now,
    });
    if (!settled) return null;
    if (plan.status === 'SUCCEEDED') {
        await WebhookRepository.recordSuccess(db, ctx.tenantId, d.webhookId, now);
        return { held: null };
    }
    if (plan.status === 'PENDING') return { held: null };
    // A refused URL holds the webhook at once, a test's included: it holds until the URL changes.
    if (plan.failureCode === 'URL_REFUSED') return { held: (await holdInTx(db, ctx, d.webhookId, 'URL_REFUSED', now)) ? 'URL_REFUSED' : null };
    // "Send test" is never counted toward a hold.
    if (d.cause === 'TEST') return { held: null };
    const counters = await WebhookRepository.recordFailure(db, ctx.tenantId, d.webhookId, now);
    if (
        counters &&
        counters.consecutiveFailures >= WEBHOOK_LIMITS.holdAfterFailures &&
        counters.failingSince &&
        now.getTime() - counters.failingSince.getTime() >= WEBHOOK_LIMITS.holdAfterDays * DAY_MS
    ) {
        return { held: (await holdInTx(db, ctx, d.webhookId, 'REPEATED_FAILURES', now)) ? 'REPEATED_FAILURES' : null };
    }
    return { held: null };
}

/** One attempt of one delivery (the `pm-webhook-delivery` job). `ctx` is the workspace's system context. */
export async function attemptWebhookDelivery(ctx: RequestContext, deliveryId: string, deps: AttemptDeps = {}): Promise<AttemptOutcome> {
    const clock = deps.now ?? (() => new Date());
    const random = deps.random ?? Math.random;
    const startAt = clock();
    const claim = await runInPmContext(ctx, async (db) => {
        const d = await WebhookRepository.getForSend(db, ctx.tenantId, deliveryId);
        if (!d) return { kind: 'gone' as const };
        if (d.status !== 'PENDING') return { kind: 'not-due' as const, status: d.status };
        // A job early for its row (a duplicate, or the row deferred since) leaves it to its own time.
        if (d.nextAttemptAt && d.nextAttemptAt.getTime() > startAt.getTime() + 1_000) return { kind: 'not-due' as const, status: 'WAITING' };
        const w = d.webhook;
        const cancelCode: WebhookDeliveryFailure | null = w.deletedAt ? 'WEBHOOK_DELETED' : w.status !== 'ENABLED' ? 'WEBHOOK_OFF' : w.heldAt ? 'WEBHOOK_HELD' : null;
        if (cancelCode) {
            await WebhookRepository.cancel(db, ctx.tenantId, d.id, cancelCode, startAt);
            return { kind: 'cancelled' as const, code: cancelCode };
        }
        await WebhookRepository.lockForSend(db, ctx.tenantId, w.id);
        if ((await WebhookRepository.countSending(db, ctx.tenantId, w.id, startAt)) >= WEBHOOK_LIMITS.inFlightPerWebhook) {
            const at = new Date(startAt.getTime() + IN_FLIGHT_WAIT_MS);
            await WebhookRepository.defer(db, ctx.tenantId, d.id, at);
            return { kind: 'deferred' as const, at };
        }
        const attempt = d.attemptCount + 1;
        if (!(await WebhookRepository.claim(db, ctx.tenantId, d.id, attempt, new Date(startAt.getTime() + WEBHOOK_LEASE_MS)))) return { kind: 'lost' as const };
        await WebhookRepository.insertAttempt(db, ctx.tenantId, d.id, attempt, startAt);
        const secrets = [w.signingSecretEncrypted];
        if (w.previousSigningSecretEncrypted && w.previousSigningSecretEndsAt && w.previousSigningSecretEndsAt > startAt) secrets.push(w.previousSigningSecretEncrypted);
        return { kind: 'claimed' as const, attempt, delivery: { id: d.id, webhookId: w.id, cause: d.cause }, key: d.idempotencyKey, url: w.urlEncrypted, secrets, body: d.payloadJson };
    });
    if (claim.kind === 'gone' || claim.kind === 'not-due' || claim.kind === 'lost') return claim;
    if (claim.kind === 'cancelled') return claim;
    if (claim.kind === 'deferred') {
        await enqueueDeliveryAttempts(ctx.tenantId, [{ id: deliveryId, nextAttemptAt: claim.at }], startAt);
        return claim;
    }

    // A fresh timestamp and signature on every attempt.
    const sentAt = clock();
    const timestamp = String(Math.floor(sentAt.getTime() / 1000));
    const headers = buildDeliveryHeaders({ deliveryId: claim.key, timestamp, signature: signatureHeader(claim.secrets, claim.key, timestamp, claim.body) });
    const started = performance.now();
    const result: WebhookSendResult = await sendWebhookRequest(claim.url, headers, claim.body, sentAt);
    const elapsedMs = Math.max(0, Math.round(performance.now() - started));
    const doneAt = clock();
    const verdict = result.kind === 'answered' ? verdictOfStatus(result.status) : verdictOfFailure(result.failure);
    const plan = planSettle(verdict, claim.attempt, doneAt, random(), result.kind === 'answered' ? result.retryAfterMs : null);
    const httpStatus = result.kind === 'answered' ? result.status : null;
    const attemptFailure: WebhookDeliveryFailure | null = verdict.kind === 'SUCCEEDED' ? null : verdict.failure;
    const settled = await runInPmContext(ctx, (db) => settleInTx(db, ctx, claim.delivery, claim.attempt, plan, { httpStatus, elapsedMs, failureCode: attemptFailure }, doneAt));
    logger.info('webhook delivery attempt', {
        component: 'pm-webhooks',
        deliveryId: deliveryId,
        webhookId: claim.delivery.webhookId,
        host: hostOf(claim.url),
        attempt: claim.attempt,
        httpStatus,
        failureCode: attemptFailure,
        outcome: plan.status,
        elapsedMs,
    });
    if (!settled) return { kind: 'lost' };
    if (plan.status === 'PENDING') await enqueueDeliveryAttempts(ctx.tenantId, [{ id: deliveryId, nextAttemptAt: plan.nextAttemptAt }], doneAt);
    return { kind: 'settled', status: plan.status, attempt: claim.attempt, httpStatus, failureCode: plan.failureCode, nextAttemptAt: plan.nextAttemptAt, held: settled.held };
}

// ─── The upkeep ──────────────────────────────────────────────────────

export interface WebhookUpkeepResult {
    leasesTakenBack: number;
    requeued: number;
    held: number;
}

/** One workspace's upkeep (the `pm-webhook-upkeep` job). `ctx` is its system context. */
export async function maintainWebhookDeliveries(ctx: RequestContext, deps: AttemptDeps = {}): Promise<WebhookUpkeepResult> {
    const now = (deps.now ?? (() => new Date()))();
    const random = deps.random ?? Math.random;
    const { tenantId } = ctx;
    const result: WebhookUpkeepResult = { leasesTakenBack: 0, requeued: 0, held: 0 };

    const requeue: Array<{ id: string; nextAttemptAt: Date | null }> = [];
    for (const row of await runInPmContext(ctx, (db) => WebhookRepository.lapsedSending(db, tenantId, now, UPKEEP_PAGE))) {
        // guardrail-allow: n+1 — one lapsed lease at a time, at most UPKEEP_PAGE, each its own settle.
        const taken = await runInPmContext(ctx, async (db) => {
            const full = await WebhookRepository.getForSend(db, tenantId, row.id);
            if (!full || full.status !== 'SENDING' || full.attemptCount !== row.attemptCount) return null;
            const plan = planSettle({ kind: 'RETRY', failure: 'TIMED_OUT' }, row.attemptCount, now, random(), null);
            const settled = await settleInTx(db, ctx, { id: row.id, webhookId: row.webhookId, cause: full.cause }, row.attemptCount, plan, { httpStatus: null, elapsedMs: null, failureCode: 'TIMED_OUT' }, now);
            return settled ? { plan, held: settled.held } : null;
        });
        if (!taken) continue;
        result.leasesTakenBack += 1;
        if (taken.held) result.held += 1;
        if (taken.plan.status === 'PENDING') requeue.push({ id: row.id, nextAttemptAt: taken.plan.nextAttemptAt });
    }
    const due = await runInPmContext(ctx, (db) => WebhookRepository.dueBefore(db, tenantId, new Date(now.getTime() - DUE_GRACE_MS), UPKEEP_PAGE));
    // A job id of this pass's own: a job that ended keeps its id, and the first one would hold this one back.
    await enqueueDeliveryAttempts(tenantId, [...requeue, ...due.map((d) => ({ id: d.id, nextAttemptAt: now }))], now, '-upkeep');
    result.requeued = requeue.length + due.length;

    const failingBefore = new Date(now.getTime() - WEBHOOK_LIMITS.holdAfterDays * DAY_MS);
    result.held += await runInPmContext(ctx, async (db) => {
        let held = 0;
        for (const w of await WebhookRepository.holdCandidates(db, tenantId, failingBefore, WEBHOOK_LIMITS.holdAfterFailures)) {
            // guardrail-allow: n+1 — at most the workspace's 25 webhooks, each held once.
            if (await holdInTx(db, ctx, w.id, 'REPEATED_FAILURES', now)) held += 1;
        }
        return held;
    });
    return result;
}

/** One workspace's delivery log past its 30 days, in bounded pages, with one counts-only audit entry (the `pm-webhook-purge` job). */
export async function purgeWebhookDeliveries(ctx: RequestContext, now: Date = new Date()): Promise<{ purged: number }> {
    const { tenantId } = ctx;
    let purged = 0;
    const logEnds = new Date(now.getTime() - WEBHOOK_LIMITS.logDays * DAY_MS);
    for (let page = 0; page < PURGE_PAGES_PER_RUN; page += 1) {
        // guardrail-allow: n+1 — a bounded drain, one committed page at a time.
        const n = await runInPmContext(ctx, (db) => WebhookRepository.purgePage(db, tenantId, logEnds, PURGE_PAGE));
        purged += n;
        if (n < PURGE_PAGE) break;
    }
    if (purged > 0) {
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'WEBHOOK_DELIVERIES_PURGED',
                entityType: 'Tenant',
                entityId: tenantId,
                details: `Purged ${purged} webhook deliveries older than ${WEBHOOK_LIMITS.logDays} days`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', model: 'WebhookDelivery', recordCount: purged },
                metadata: { deliveries: purged, retentionDays: WEBHOOK_LIMITS.logDays },
            }),
        );
    }
    return { purged };
}
