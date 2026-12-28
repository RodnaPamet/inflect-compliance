/**
 * Webhooks and their delivery log (Islestone module A37c; Islestone's
 * `WebhookRepository`, same licensor). The only module with queries against
 * `Webhook`, `WebhookDelivery` and `WebhookDeliveryAttempt`.
 *
 * Every statement names the workspace. The URL, the secrets and a payload are
 * encrypted by the manifest, so only a select that names them decrypts them:
 * the list never does. A webhook is deleted softly; deliveries go with the
 * 30-day purge. Each claim and settle of a delivery is one conditional
 * `updateMany` on the status and attempt it starts from, so a late settle after
 * the sweep took a lapsed lease back changes nothing.
 */
import type { Prisma, WebhookDeliveryCause, WebhookDeliveryFailure, WebhookDeliveryStatus, WebhookHold, WebhookStatus } from '@prisma/client';

import { ofVisibleProjectWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { PrismaTx } from '@/lib/db-context';

/** A workspace's webhooks list reads at most this many (it holds at most 25 live ones; deleted ones are not listed). */
export const WEBHOOK_LIST_CAP = 100;
/** One page of a delivery log at most. */
export const DELIVERY_PAGE_MAX = 100;

export const webhookSelect = {
    id: true,
    projectId: true,
    name: true,
    urlHost: true,
    eventNames: true,
    status: true,
    heldAt: true,
    holdReason: true,
    heldEventCount: true,
    consecutiveFailures: true,
    failingSince: true,
    lastSucceededAt: true,
    previousSigningSecretEndsAt: true,
    version: true,
    deletedAt: true,
    createdAt: true,
    updatedAt: true,
    project: { select: { id: true, name: true, keyPrefix: true, isPrivate: true, archivedAt: true, deletedAt: true } },
} satisfies Prisma.WebhookSelect;

export type WebhookRow = Prisma.WebhookGetPayload<{ select: typeof webhookSelect }>;
export type WebhookRowWithUrl = WebhookRow & { urlEncrypted: string };

export interface WebhookInsert {
    projectId: string | null;
    name: string;
    url: string;
    urlHost: string;
    signingSecret: string;
    eventNames: readonly string[];
    status: WebhookStatus;
    actorUserId: string;
}

export interface WebhookChange {
    projectId?: string | null;
    name?: string;
    url?: string;
    urlHost?: string;
    eventNames?: readonly string[];
    status?: WebhookStatus;
    /** Turning it On clears the hold and its counters. */
    clearHold?: boolean;
}

export const deliverySelect = {
    id: true,
    webhookId: true,
    idempotencyKey: true,
    cause: true,
    eventName: true,
    entityType: true,
    entityId: true,
    status: true,
    attemptCount: true,
    nextAttemptAt: true,
    failureCode: true,
    httpStatus: true,
    sentAgainFromId: true,
    occurredAt: true,
    createdAt: true,
    finishedAt: true,
} satisfies Prisma.WebhookDeliverySelect;

export type DeliveryRow = Prisma.WebhookDeliveryGetPayload<{ select: typeof deliverySelect }>;

export interface DeliveryInsert {
    webhookId: string;
    cause: WebhookDeliveryCause;
    eventName: string;
    entityType: string | null;
    entityId: string | null;
    executionId: string | null;
    idempotencyKey: string;
    payloadJson: string;
    occurredAt: Date;
    nextAttemptAt: Date;
    sentAgainFromId?: string | null;
    sentAgainByUserId?: string | null;
}

/** What one attempt needs, read in its claim's transaction. */
export interface DeliveryForSend {
    id: string;
    webhookId: string;
    idempotencyKey: string;
    cause: WebhookDeliveryCause;
    payloadJson: string;
    status: WebhookDeliveryStatus;
    attemptCount: number;
    nextAttemptAt: Date | null;
    webhook: {
        id: string;
        urlEncrypted: string;
        signingSecretEncrypted: string;
        previousSigningSecretEncrypted: string | null;
        previousSigningSecretEndsAt: Date | null;
        status: WebhookStatus;
        heldAt: Date | null;
        deletedAt: Date | null;
    };
}

/** The webhooks one event may reach: On, not deleted, listening to it, of its scope. */
export interface ListeningWebhook {
    id: string;
    projectId: string | null;
    heldAt: Date | null;
    project: { archivedAt: Date | null; deletedAt: Date | null } | null;
}

export class WebhookRepository {
    // ─── Locks ───────────────────────────────────────────────────────

    /** Every create and every count of a workspace's webhooks (the cap of 25). */
    static async lockWorkspaceWebhooks(db: PrismaTx, tenantId: string): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-webhooks:${tenantId}`}))`;
    }

    static async lockForWrite(db: PrismaTx, tenantId: string, id: string): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "pm"."Webhook" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
        return rows.length > 0;
    }

    /** One webhook's claims, one at a time: the in-flight count and the claim agree. */
    static async lockForSend(db: PrismaTx, tenantId: string, webhookId: string): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-webhook-send:${tenantId}:${webhookId}`}))`;
    }

    // ─── Webhooks ───────────────────────────────────────────────────

    static async countLive(db: PrismaTx, tenantId: string): Promise<number> {
        return db.webhook.count({ where: { tenantId, deletedAt: null } });
    }

    /** The live webhooks the caller sees: the workspace's, and those of the projects they see. */
    static async list(db: PrismaTx, tenantId: string, v: ProjectVisibility): Promise<WebhookRow[]> {
        return db.webhook.findMany({
            where: { tenantId, deletedAt: null, ...ofVisibleProjectWhere(v) },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: WEBHOOK_LIST_CAP,
            select: webhookSelect,
        });
    }

    /** One webhook the caller sees, deleted ones included (the caller decides), with its URL. */
    static async visibleById(db: PrismaTx, tenantId: string, v: ProjectVisibility, id: string): Promise<WebhookRowWithUrl | null> {
        return db.webhook.findFirst({ where: { id, tenantId, ...ofVisibleProjectWhere(v) }, select: { ...webhookSelect, urlEncrypted: true } });
    }

    /** One webhook whoever asks, deleted ones included, with its URL: the engine's. */
    static async getById(db: PrismaTx, tenantId: string, id: string): Promise<WebhookRowWithUrl | null> {
        return db.webhook.findFirst({ where: { id, tenantId }, select: { ...webhookSelect, urlEncrypted: true } });
    }

    static async create(db: PrismaTx, tenantId: string, data: WebhookInsert): Promise<WebhookRowWithUrl> {
        return db.webhook.create({
            data: {
                tenantId,
                projectId: data.projectId,
                name: data.name,
                urlEncrypted: data.url,
                urlHost: data.urlHost,
                signingSecretEncrypted: data.signingSecret,
                eventNames: [...data.eventNames],
                status: data.status,
                createdByUserId: data.actorUserId,
                updatedByUserId: data.actorUserId,
            },
            select: { ...webhookSelect, urlEncrypted: true },
        });
    }

    /** A change on the version read; `null` when the version moved. */
    static async updateVersioned(db: PrismaTx, tenantId: string, id: string, version: number, actorUserId: string, change: WebhookChange): Promise<WebhookRowWithUrl | null> {
        const { count } = await db.webhook.updateMany({
            where: { id, tenantId, version, deletedAt: null },
            data: {
                ...(change.projectId !== undefined ? { projectId: change.projectId } : {}),
                ...(change.name !== undefined ? { name: change.name } : {}),
                ...(change.url !== undefined ? { urlEncrypted: change.url } : {}),
                ...(change.urlHost !== undefined ? { urlHost: change.urlHost } : {}),
                ...(change.eventNames !== undefined ? { eventNames: [...change.eventNames] } : {}),
                ...(change.status !== undefined ? { status: change.status } : {}),
                ...(change.clearHold ? { heldAt: null, holdReason: null, heldEventCount: 0, consecutiveFailures: 0, failingSince: null } : {}),
                updatedByUserId: actorUserId,
                version: { increment: 1 },
            },
        });
        if (count === 0) return null;
        return WebhookRepository.getById(db, tenantId, id);
    }

    /** "Replace secret": the new secret, the old one signing until `endsAt`. */
    static async replaceSecret(db: PrismaTx, tenantId: string, id: string, actorUserId: string, secrets: { current: string; previous: string; endsAt: Date }): Promise<WebhookRowWithUrl | null> {
        const { count } = await db.webhook.updateMany({
            where: { id, tenantId, deletedAt: null },
            data: {
                signingSecretEncrypted: secrets.current,
                previousSigningSecretEncrypted: secrets.previous,
                previousSigningSecretEndsAt: secrets.endsAt,
                updatedByUserId: actorUserId,
                version: { increment: 1 },
            },
        });
        if (count === 0) return null;
        return WebhookRepository.getById(db, tenantId, id);
    }

    /** The current secret alone, decrypted (for "Replace secret"'s overlap). */
    static async currentSecret(db: PrismaTx, tenantId: string, id: string): Promise<string | null> {
        const row = await db.webhook.findFirst({ where: { id, tenantId, deletedAt: null }, select: { signingSecretEncrypted: true } });
        return row?.signingSecretEncrypted ?? null;
    }

    static async softDelete(db: PrismaTx, tenantId: string, id: string, actorUserId: string, now: Date): Promise<boolean> {
        const { count } = await db.webhook.updateMany({
            where: { id, tenantId, deletedAt: null },
            data: { deletedAt: now, status: 'DISABLED', updatedByUserId: actorUserId, version: { increment: 1 } },
        });
        return count > 0;
    }

    /** The webhooks an event reaches: On, not deleted, listening, the workspace's or the event's project's; a private project's event (`heardByAll` false) reaches its own alone. */
    static async listListening(db: PrismaTx, tenantId: string, eventName: string, { projectId, heardByAll }: { projectId: string | null; heardByAll: boolean }): Promise<ListeningWebhook[]> {
        return db.webhook.findMany({
            where: {
                tenantId,
                deletedAt: null,
                status: 'ENABLED',
                eventNames: { has: eventName },
                OR: [...(heardByAll ? [{ projectId: null }] : []), ...(projectId ? [{ projectId }] : [])],
            },
            orderBy: { id: 'asc' },
            take: WEBHOOK_LIST_CAP,
            select: { id: true, projectId: true, heldAt: true, project: { select: { archivedAt: true, deletedAt: true } } },
        });
    }

    /** Events not queued for held webhooks are counted. */
    static async countHeldEvents(db: PrismaTx, tenantId: string, ids: readonly string[]): Promise<void> {
        if (ids.length === 0) return;
        await db.webhook.updateMany({ where: { tenantId, id: { in: [...ids] }, heldAt: { not: null } }, data: { heldEventCount: { increment: 1 } } });
    }

    /** Put a webhook on hold once; `true` when this call did. No version bump: the engine's act, not a person's change. */
    static async hold(db: PrismaTx, tenantId: string, id: string, reason: WebhookHold, now: Date): Promise<boolean> {
        const { count } = await db.webhook.updateMany({
            where: { id, tenantId, heldAt: null, deletedAt: null, status: 'ENABLED' },
            data: { heldAt: now, holdReason: reason },
        });
        return count > 0;
    }

    static async recordSuccess(db: PrismaTx, tenantId: string, id: string, now: Date): Promise<void> {
        await db.webhook.updateMany({ where: { id, tenantId }, data: { lastSucceededAt: now, consecutiveFailures: 0, failingSince: null } });
    }

    /** A delivery failed for good: the counters a hold reads, returned after the write. */
    static async recordFailure(db: PrismaTx, tenantId: string, id: string, now: Date): Promise<{ consecutiveFailures: number; failingSince: Date | null } | null> {
        const rows = await db.$queryRaw<Array<{ consecutiveFailures: number; failingSince: Date | null }>>`
            UPDATE "pm"."Webhook"
               SET "consecutiveFailures" = "consecutiveFailures" + 1,
                   "failingSince" = COALESCE("failingSince", ${now})
             WHERE "id" = ${id} AND "tenantId" = ${tenantId}
         RETURNING "consecutiveFailures", "failingSince"`;
        return rows[0] ?? null;
    }

    /** Webhooks a hold is due on: only failing since `before`, at least `failures` of them. */
    static async holdCandidates(db: PrismaTx, tenantId: string, before: Date, failures: number): Promise<Array<{ id: string; name: string }>> {
        return db.webhook.findMany({
            where: { tenantId, deletedAt: null, status: 'ENABLED', heldAt: null, consecutiveFailures: { gte: failures }, failingSince: { lte: before } },
            orderBy: { id: 'asc' },
            take: WEBHOOK_LIST_CAP,
            select: { id: true, name: true },
        });
    }

    /** The workspace's slug, which every payload names. */
    static async workspaceSlug(db: PrismaTx, tenantId: string): Promise<string | null> {
        const row = await db.tenant.findUnique({ where: { id: tenantId }, select: { slug: true } });
        return row?.slug ?? null;
    }

    /** What a delivery says of a work item, read when it is built: a deleted item's too (Islestone's decision 691). */
    static async itemNamesIncludingDeleted(db: PrismaTx, tenantId: string, id: string) {
        return db.workItem.findFirst({
            where: { id, tenantId },
            select: { id: true, number: true, title: true, version: true, state: { select: { name: true } }, project: { select: { keyPrefix: true } } },
        });
    }

    // ─── Deliveries ─────────────────────────────────────────────────

    /** First sends, each at most once per webhook and id (the partial unique); answers the rows inserted. */
    static async insertDeliveries(db: PrismaTx, tenantId: string, rows: readonly DeliveryInsert[]): Promise<Array<{ id: string; nextAttemptAt: Date | null }>> {
        if (rows.length === 0) return [];
        return db.webhookDelivery.createManyAndReturn({
            data: rows.map((r) => ({
                tenantId,
                webhookId: r.webhookId,
                cause: r.cause,
                eventName: r.eventName,
                entityType: r.entityType,
                entityId: r.entityId,
                executionId: r.executionId,
                idempotencyKey: r.idempotencyKey,
                payloadJson: r.payloadJson,
                occurredAt: r.occurredAt,
                nextAttemptAt: r.nextAttemptAt,
                sentAgainFromId: r.sentAgainFromId ?? null,
                sentAgainByUserId: r.sentAgainByUserId ?? null,
            })),
            skipDuplicates: true,
            select: { id: true, nextAttemptAt: true },
        });
    }

    /** A delivery's stored payload and id, for "Send again". */
    static async sourceForSendAgain(db: PrismaTx, tenantId: string, ids: readonly string[]): Promise<Array<{ id: string; webhookId: string; status: WebhookDeliveryStatus; cause: WebhookDeliveryCause; eventName: string; entityType: string | null; entityId: string | null; executionId: string | null; idempotencyKey: string; payloadJson: string; occurredAt: Date }>> {
        if (ids.length === 0) return [];
        return db.webhookDelivery.findMany({
            where: { tenantId, id: { in: [...ids] } },
            orderBy: { id: 'asc' },
            take: ids.length,
            select: { id: true, webhookId: true, status: true, cause: true, eventName: true, entityType: true, entityId: true, executionId: true, idempotencyKey: true, payloadJson: true, occurredAt: true },
        });
    }

    /** "Send test"s of one webhook since `since` (five an hour). */
    static async countTestsSince(db: PrismaTx, tenantId: string, webhookId: string, since: Date): Promise<number> {
        return db.webhookDelivery.count({ where: { tenantId, webhookId, cause: 'TEST', createdAt: { gte: since } } });
    }

    static async getForSend(db: PrismaTx, tenantId: string, id: string): Promise<DeliveryForSend | null> {
        return db.webhookDelivery.findFirst({
            where: { id, tenantId },
            select: {
                id: true,
                webhookId: true,
                idempotencyKey: true,
                cause: true,
                payloadJson: true,
                status: true,
                attemptCount: true,
                nextAttemptAt: true,
                webhook: {
                    select: {
                        id: true,
                        urlEncrypted: true,
                        signingSecretEncrypted: true,
                        previousSigningSecretEncrypted: true,
                        previousSigningSecretEndsAt: true,
                        status: true,
                        heldAt: true,
                        deletedAt: true,
                    },
                },
            },
        });
    }

    /** Deliveries of one webhook being sent under a live lease; asked before every send. Raw, as `dueBefore` is, and for its reason. */
    static async countSending(db: PrismaTx, tenantId: string, webhookId: string, now: Date): Promise<number> {
        const [row] = await db.$queryRaw<Array<{ sending: number }>>`
            SELECT COUNT(*)::int AS "sending"
              FROM "pm"."WebhookDelivery" d
             WHERE d."tenantId" = ${tenantId} AND d."webhookId" = ${webhookId} AND d."status" = 'SENDING' AND d."leaseUntil" > ${now}`;
        return row?.sending ?? 0;
    }

    /** Claim attempt `attemptNumber` (from `attemptNumber - 1` done), with its lease; `true` when this call did. */
    static async claim(db: PrismaTx, tenantId: string, id: string, attemptNumber: number, leaseUntil: Date): Promise<boolean> {
        const { count } = await db.webhookDelivery.updateMany({
            where: { id, tenantId, status: 'PENDING', attemptCount: attemptNumber - 1 },
            data: { status: 'SENDING', attemptCount: attemptNumber, leaseUntil, nextAttemptAt: null },
        });
        return count > 0;
    }

    static async insertAttempt(db: PrismaTx, tenantId: string, deliveryId: string, attemptNumber: number, startedAt: Date): Promise<void> {
        await db.webhookDeliveryAttempt.create({ data: { tenantId, deliveryId, attemptNumber, startedAt } });
    }

    static async finishAttempt(db: PrismaTx, tenantId: string, deliveryId: string, attemptNumber: number, data: { finishedAt: Date; httpStatus: number | null; elapsedMs: number | null; failureCode: WebhookDeliveryFailure | null }): Promise<void> {
        await db.webhookDeliveryAttempt.updateMany({ where: { tenantId, deliveryId, attemptNumber, finishedAt: null }, data });
    }

    /**
     * Settle the attempt the caller claimed: SUCCEEDED, FAILED, or PENDING
     * again with its next attempt's time. `false` when the row moved (the
     * sweep took the lease back): nothing is written.
     */
    static async settle(
        db: PrismaTx,
        tenantId: string,
        id: string,
        attemptNumber: number,
        data: { status: 'SUCCEEDED' | 'FAILED' | 'PENDING'; httpStatus: number | null; failureCode: WebhookDeliveryFailure | null; nextAttemptAt: Date | null; finishedAt: Date | null },
    ): Promise<boolean> {
        const { count } = await db.webhookDelivery.updateMany({
            where: { id, tenantId, status: 'SENDING', attemptCount: attemptNumber },
            data: { ...data, leaseUntil: null },
        });
        return count > 0;
    }

    /** Hold a pending delivery back (the webhook has four in flight): its next try at `at`. */
    static async defer(db: PrismaTx, tenantId: string, id: string, at: Date): Promise<boolean> {
        const { count } = await db.webhookDelivery.updateMany({ where: { id, tenantId, status: 'PENDING' }, data: { nextAttemptAt: at } });
        return count > 0;
    }

    /** A pending delivery whose webhook is Off, held or deleted ends Cancelled. */
    static async cancel(db: PrismaTx, tenantId: string, id: string, code: WebhookDeliveryFailure, now: Date): Promise<boolean> {
        const { count } = await db.webhookDelivery.updateMany({
            where: { id, tenantId, status: 'PENDING' },
            data: { status: 'CANCELLED', failureCode: code, finishedAt: now, nextAttemptAt: null },
        });
        return count > 0;
    }

    /** Every pending delivery of a webhook ends Cancelled (its delete). */
    static async cancelPendingOf(db: PrismaTx, tenantId: string, webhookId: string, code: WebhookDeliveryFailure, now: Date): Promise<number> {
        const { count } = await db.webhookDelivery.updateMany({
            where: { tenantId, webhookId, status: 'PENDING' },
            data: { status: 'CANCELLED', failureCode: code, finishedAt: now, nextAttemptAt: null },
        });
        return count;
    }

    /** A webhook's delivery log, newest first, by `(createdAt desc, id desc)`; reads one past `take`. */
    static async listPage(
        db: PrismaTx,
        tenantId: string,
        webhookId: string,
        filters: { status?: WebhookDeliveryStatus; eventName?: string },
        after: { createdAt: Date; id: string } | null,
        take: number,
    ): Promise<DeliveryRow[]> {
        return db.webhookDelivery.findMany({
            where: {
                tenantId,
                webhookId,
                ...(filters.status ? { status: filters.status } : {}),
                ...(filters.eventName ? { eventName: filters.eventName } : {}),
                ...(after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            select: deliverySelect,
        });
    }

    /** One delivery with its attempts (at most eight) and its payload. */
    static async getDetail(db: PrismaTx, tenantId: string, id: string) {
        return db.webhookDelivery.findFirst({
            where: { id, tenantId },
            select: {
                ...deliverySelect,
                payloadJson: true,
                attempts: {
                    orderBy: { attemptNumber: 'asc' },
                    take: 8,
                    select: { attemptNumber: true, startedAt: true, finishedAt: true, httpStatus: true, elapsedMs: true, failureCode: true },
                },
            },
        });
    }

    /** One webhook's failed deliveries created in `[from, to)`, oldest first, reading one past `take`. */
    static async failedInWindow(db: PrismaTx, tenantId: string, webhookId: string, from: Date, to: Date, take: number): Promise<string[]> {
        const rows = await db.webhookDelivery.findMany({
            where: { tenantId, webhookId, status: 'FAILED', createdAt: { gte: from, lt: to } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: take + 1,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    /**
     * Pending deliveries due before `before` (the sweep: their job may be missing).
     *
     * Raw, as `lapsedSending` is, for the status written as a literal (A41a): Prisma sends an enum as
     * `CAST($1::text AS …)`, which PostgreSQL does not fold while planning, so `WebhookDelivery_due` and
     * `WebhookDelivery_sending` were never used and every sweep read the whole table.
     */
    static async dueBefore(db: PrismaTx, tenantId: string, before: Date, take: number): Promise<Array<{ id: string; nextAttemptAt: Date | null }>> {
        return db.$queryRaw<Array<{ id: string; nextAttemptAt: Date | null }>>`
            SELECT d."id", d."nextAttemptAt"
              FROM "pm"."WebhookDelivery" d
             WHERE d."tenantId" = ${tenantId} AND d."status" = 'PENDING' AND d."nextAttemptAt" <= ${before}
             ORDER BY d."nextAttemptAt", d."id"
             LIMIT ${take}`;
    }

    /** Deliveries being sent whose lease lapsed before `now` (the worker stopped mid-attempt). */
    static async lapsedSending(db: PrismaTx, tenantId: string, now: Date, take: number): Promise<Array<{ id: string; webhookId: string; attemptCount: number }>> {
        return db.$queryRaw<Array<{ id: string; webhookId: string; attemptCount: number }>>`
            SELECT d."id", d."webhookId", d."attemptCount"
              FROM "pm"."WebhookDelivery" d
             WHERE d."tenantId" = ${tenantId} AND d."status" = 'SENDING' AND d."leaseUntil" < ${now}
             ORDER BY d."leaseUntil", d."id"
             LIMIT ${take}`;
    }

    /** One purge page: deliveries created before `before`, their attempts by cascade. */
    static async purgePage(db: PrismaTx, tenantId: string, before: Date, take: number): Promise<number> {
        const ids = await db.webhookDelivery.findMany({
            where: { tenantId, createdAt: { lt: before } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true },
        });
        if (ids.length === 0) return 0;
        const { count } = await db.webhookDelivery.deleteMany({ where: { tenantId, id: { in: ids.map((r) => r.id) } } });
        return count;
    }
}
