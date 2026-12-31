/**
 * Webhooks (Islestone module A37c; Islestone's `usecases/webhook.ts`, same
 * licensor; its owner decisions 653 to 658 and 689 to 693).
 *
 *   - **Whose**: the workspace's or one project's, under
 *     `pm_integrations.manage`, changed by a signed-in person alone. At most 25
 *     a workspace, held under the workspace's advisory lock. A private project's
 *     is there for those who see the project; the workspace's hears no private
 *     project, and what it carried of one while it was open is shown to those who
 *     see it alone, and never sent again (8.4b, `webhook-sight.ts`).
 *   - **The URL** is one the Platform's outbound guard allows, checked at save
 *     and again at every attempt. Stored encrypted; answered whole only by the
 *     one webhook's own read; audited by its host.
 *   - **The signing secret** is made here and answered once, at creation and at
 *     "Replace secret", which keeps the old one signing for 24 hours.
 *   - **A change** names the version read (428 without, 409 on a stale one);
 *     turning a webhook On takes it off hold. **A delete** is soft: pending
 *     deliveries are cancelled and the log is kept to its 30 days.
 *   - **"Send test"** and **"Send again"** (one delivery, or every failed one of
 *     a window, 1,000 at most) are refused while the webhook is Off or on hold.
 *     Sent again, a delivery keeps its id and its bytes and is signed anew.
 *
 * Every change is audited with ids, fields, hosts and counts, never a secret, a
 * URL's path or query, or a payload.
 */
import type { WebhookDeliveryStatus } from '@prisma/client';

import { checkWebhookUrl } from '@/app-layer/automation/webhook-safety';
import { logEvent } from '@/app-layer/events/audit';
import { withoutUnseen } from '@/app-layer/domain/pm/unseen-projects';
import { openProjects, unseenProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanManageWebhooks, assertCanReadWebhooks } from '@/app-layer/policies/pm/webhook';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { DELIVERY_PAGE_MAX, WebhookRepository, type DeliveryRow, type WebhookRow, type WebhookRowWithUrl } from '@/app-layer/repositories/pm/WebhookRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { decodeCursor, encodeCursor, InvalidCursorError, type KeysetOrder } from '@/lib/pm/pagination';
import { isWebhookEvent, publicEventName, WEBHOOK_EVENT_NAMES, WEBHOOK_TEST_EVENT_NAME } from '@/lib/pm/webhooks/events';
import { generateSigningSecret } from '@/lib/pm/webhooks/signature';
import {
    maskWebhookUrl,
    WEBHOOK_LIMITS,
    type WebhookData,
    type WebhookDeliveryData,
    type WebhookDeliveryDetail,
    type WebhookDeliveryPage,
    type WebhookListResponse,
    type WebhookWithSecret,
} from '@/lib/pm/webhooks/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { auditWords } from './audit-words';
import { enqueueDeliveryAttempts, insertNamedDeliveryInTx } from './webhook-delivery';
import { deliveriesOutside } from './webhook-sight';

export const WEBHOOK_LIMIT = 'WEBHOOK_LIMIT' as const;

const HOUR_MS = 3_600_000;
const LOG_ORDER: KeysetOrder = { column: 'createdAt', direction: 'desc', kind: 'date' };

export interface WebhookCreateInput {
    name: string;
    url: string;
    eventNames: string[];
    projectId?: string | null;
    status?: 'ENABLED' | 'DISABLED';
}

export type WebhookUpdateInput = Partial<WebhookCreateInput>;

// ─── Shapes ─────────────────────────────────────────────────────────

function toData(row: WebhookRow | WebhookRowWithUrl, opts: { withUrl?: boolean } = {}): WebhookData {
    const url = 'urlEncrypted' in row ? row.urlEncrypted : null;
    return {
        id: row.id,
        name: row.name,
        urlHost: row.urlHost,
        urlMasked: url ? maskWebhookUrl(url) : `https://${row.urlHost}/…`,
        ...(opts.withUrl && url ? { url } : {}),
        eventNames: [...row.eventNames],
        project: row.project ? { id: row.project.id, name: row.project.name, keyPrefix: row.project.keyPrefix, ...(row.project.isPrivate ? { isPrivate: true } : {}) } : null,
        status: row.status,
        heldAt: row.heldAt?.toISOString() ?? null,
        holdReason: row.holdReason,
        heldEventCount: row.heldEventCount,
        lastSucceededAt: row.lastSucceededAt?.toISOString() ?? null,
        previousSecretEndsAt: row.previousSigningSecretEndsAt?.toISOString() ?? null,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

/** `unseen`: it is about a project the reader does not see, so what it was about is left out. */
function toDeliveryData(row: DeliveryRow, mayManage: boolean, webhookLive: boolean, unseen = false): WebhookDeliveryData {
    return {
        id: row.id,
        webhookId: row.webhookId,
        deliveryKey: row.idempotencyKey,
        cause: row.cause,
        eventName: row.eventName,
        type: publicEventName(row.eventName),
        entityType: row.entityType,
        entityId: unseen ? null : row.entityId,
        unseen,
        status: row.status,
        attemptCount: row.attemptCount,
        nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
        failureCode: row.failureCode,
        httpStatus: row.httpStatus,
        sentAgainFromId: row.sentAgainFromId,
        occurredAt: row.occurredAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        finishedAt: row.finishedAt?.toISOString() ?? null,
        // Any ended delivery may be sent again, while its webhook is On.
        sendAgain: mayManage && webhookLive && !unseen && (row.status === 'SUCCEEDED' || row.status === 'FAILED' || row.status === 'CANCELLED'),
    };
}

// ─── Validation ─────────────────────────────────────────────────────

function cleanName(raw: string): string {
    const name = sanitizePlainText(raw).trim();
    if (name.length < 1 || name.length > WEBHOOK_LIMITS.nameMax) {
        throw badRequest(`A webhook's name is 1 to ${WEBHOOK_LIMITS.nameMax} characters.`, { field: 'name' });
    }
    return name;
}

function cleanUrl(raw: string): { url: string; host: string } {
    const url = raw.trim();
    if (url.length > WEBHOOK_LIMITS.urlMax) throw badRequest(`A webhook's URL is at most ${WEBHOOK_LIMITS.urlMax} characters.`, { field: 'url' });
    const verdict = checkWebhookUrl(url);
    if (!verdict.ok || !verdict.host) {
        throw badRequest('The URL must be a public https address.', { field: 'url', reason: 'URL_REFUSED' });
    }
    const parsed = new URL(url);
    if (parsed.username || parsed.password) throw badRequest('Put no user name or password in the URL; use the signing secret.', { field: 'url', reason: 'URL_REFUSED' });
    return { url: parsed.toString(), host: parsed.host };
}

function cleanEvents(raw: readonly string[]): string[] {
    const names = [...new Set(raw)];
    if (names.length === 0) throw badRequest('Choose at least one event.', { field: 'eventNames' });
    const unknown = names.filter((n) => !isWebhookEvent(n));
    if (unknown.length > 0) throw badRequest(`Not an event a webhook can listen to: ${unknown.join(', ')}.`, { field: 'eventNames', reason: 'EVENT_UNKNOWN', events: unknown });
    // The catalogue's order, so the stored list reads the same whatever order it was chosen in.
    return WEBHOOK_EVENT_NAMES.filter((n) => names.includes(n));
}

async function cleanProject(db: PrismaTx, ctx: RequestContext, projectId: string | null | undefined): Promise<string | null> {
    if (projectId === null || projectId === undefined) return null;
    const [p] = await ProjectRepository.visibleByIds(db, ctx, await visibleProjects(ctx, db), [projectId]);
    if (!p) throw badRequest('Project not found', { field: 'projectId', reason: 'PROJECT_NOT_FOUND' });
    if (p.archivedAt) throw new ConflictError('The project is archived.', { reason: 'PROJECT_ARCHIVED' });
    return p.id;
}

async function liveWebhook(db: PrismaTx, ctx: RequestContext, id: string): Promise<WebhookRowWithUrl> {
    const row = await WebhookRepository.visibleById(db, ctx.tenantId, await visibleProjects(ctx, db), id);
    if (!row || row.deletedAt) throw notFound('Webhook not found');
    return row;
}

function assertOn(row: WebhookRow): void {
    if (row.status !== 'ENABLED') throw new ConflictError('The webhook is Off. Turn it on first.', { reason: 'WEBHOOK_OFF' });
    if (row.heldAt) throw new ConflictError('The webhook is on hold. Turn it on again first.', { reason: 'WEBHOOK_HELD' });
}

// ─── Reads ──────────────────────────────────────────────────────────

export async function listWebhooks(ctx: RequestContext): Promise<WebhookListResponse> {
    await assertCanReadWebhooks(ctx);
    return runInPmReadContext(ctx, async (db) => ({ webhooks: (await WebhookRepository.list(db, ctx.tenantId, await visibleProjects(ctx, db))).map((r) => toData(r)), limit: WEBHOOK_LIMITS.perWorkspace }));
}

/** One webhook with its whole URL (the edit form). */
export async function getWebhook(ctx: RequestContext, id: string): Promise<WebhookData> {
    await assertCanReadWebhooks(ctx);
    return runInPmReadContext(ctx, async (db) => toData(await liveWebhook(db, ctx, id), { withUrl: true }));
}

/** A webhook's delivery log, newest first, keyset-paged, by status and event. */
export async function listWebhookDeliveries(
    ctx: RequestContext,
    webhookId: string,
    query: { status?: WebhookDeliveryStatus; eventName?: string; cursor?: string; limit?: number },
): Promise<WebhookDeliveryPage> {
    await assertCanReadWebhooks(ctx);
    const limit = Math.min(Math.max(query.limit ?? 50, 1), DELIVERY_PAGE_MAX);
    let after: { createdAt: Date; id: string } | null = null;
    if (query.cursor) {
        try {
            const c = decodeCursor(query.cursor, LOG_ORDER);
            after = { createdAt: new Date(c.k), id: c.id };
        } catch (err) {
            if (err instanceof InvalidCursorError) throw badRequest('Invalid cursor.', { field: 'cursor' });
            throw err;
        }
    }
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const w = await WebhookRepository.visibleById(db, ctx.tenantId, v, webhookId);
        if (!w) throw notFound('Webhook not found');
        const rows = await WebhookRepository.listPage(db, ctx.tenantId, webhookId, { status: query.status, eventName: query.eventName }, after, limit);
        const hasNextPage = rows.length > limit;
        const page = hasNextPage ? rows.slice(0, limit) : rows;
        // The payloads are opened only where one may be about a project the reader does not see.
        const unseen = w.projectId === null && v.kind === 'GRANTED' ? await deliveriesOutside(db, ctx, v, await WebhookRepository.sourceForSendAgain(db, ctx.tenantId, page.map((r) => r.id))) : new Set<string>();
        const items = page.map((r) => toDeliveryData(r, isPersonContext(ctx), !w.deletedAt, unseen.has(r.id)));
        const last = items[items.length - 1];
        return { items, pageInfo: { hasNextPage, nextCursor: hasNextPage && last ? encodeCursor({ k: last.createdAt, id: last.id }) : null } };
    });
}

/** One delivery with its attempts and its stored payload. */
export async function getWebhookDelivery(ctx: RequestContext, deliveryId: string): Promise<WebhookDeliveryDetail> {
    await assertCanReadWebhooks(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const row = await WebhookRepository.getDetail(db, ctx.tenantId, deliveryId);
        if (!row) throw notFound('Delivery not found');
        const v = await visibleProjects(ctx, db);
        const w = await WebhookRepository.visibleById(db, ctx.tenantId, v, row.webhookId);
        if (!w) throw notFound('Delivery not found');
        const unseen = w.projectId === null && (await deliveriesOutside(db, ctx, v, [row])).has(row.id);
        let payload: unknown;
        try {
            payload = withoutUnseen(JSON.parse(row.payloadJson) as unknown, await unseenProjects(ctx, db, v));
        } catch {
            payload = null;
        }
        return {
            ...toDeliveryData(row, isPersonContext(ctx), !w.deletedAt, unseen),
            attempts: row.attempts.map((a) => ({
                attemptNumber: a.attemptNumber,
                startedAt: a.startedAt.toISOString(),
                finishedAt: a.finishedAt?.toISOString() ?? null,
                httpStatus: a.httpStatus,
                elapsedMs: a.elapsedMs,
                failureCode: a.failureCode,
            })),
            payload: unseen ? null : payload,
        };
    });
}

// ─── Writes ─────────────────────────────────────────────────────────

export async function createWebhook(ctx: RequestContext, input: WebhookCreateInput): Promise<WebhookWithSecret> {
    await assertCanManageWebhooks(ctx);
    const name = cleanName(input.name);
    const { url, host } = cleanUrl(input.url);
    const eventNames = cleanEvents(input.eventNames);
    const signingSecret = generateSigningSecret();
    return runInPmContext(ctx, async (db) => {
        await WebhookRepository.lockWorkspaceWebhooks(db, ctx.tenantId);
        if ((await WebhookRepository.countLive(db, ctx.tenantId)) >= WEBHOOK_LIMITS.perWorkspace) {
            throw new AppError(`This workspace has ${WEBHOOK_LIMITS.perWorkspace} webhooks. Delete one first.`, WEBHOOK_LIMIT, 409, true, { reason: WEBHOOK_LIMIT, limit: WEBHOOK_LIMITS.perWorkspace });
        }
        const projectId = await cleanProject(db, ctx, input.projectId);
        const row = await WebhookRepository.create(db, ctx.tenantId, { projectId, name, url, urlHost: host, signingSecret, eventNames, status: input.status ?? 'ENABLED', actorUserId: ctx.userId });
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'WEBHOOK_CREATED',
            entityType: 'Webhook',
            entityId: row.id,
            details: `Made a webhook to ${say(host)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Webhook', operation: 'created' },
            metadata: { host: say(host), projectId, eventNames, status: row.status },
        });
        return { webhook: toData(row, { withUrl: true }), signingSecret };
    });
}

export async function updateWebhook(ctx: RequestContext, id: string, input: WebhookUpdateInput, expectedVersion: number | undefined): Promise<WebhookData> {
    await assertCanManageWebhooks(ctx);
    if (expectedVersion === undefined) throw new AppError('Send the webhook’s version in an If-Match header.', 'PRECONDITION_REQUIRED', 428);
    const name = input.name !== undefined ? cleanName(input.name) : undefined;
    const cleaned = input.url !== undefined ? cleanUrl(input.url) : undefined;
    const eventNames = input.eventNames !== undefined ? cleanEvents(input.eventNames) : undefined;
    return runInPmContext(ctx, async (db) => {
        if (!(await WebhookRepository.lockForWrite(db, ctx.tenantId, id))) throw notFound('Webhook not found');
        const before = await liveWebhook(db, ctx, id);
        if (before.version !== expectedVersion) {
            throw new ConflictError('The webhook changed since you read it.', { reason: 'VERSION_CONFLICT', version: before.version, webhook: toData(before, { withUrl: true }) });
        }
        const projectId = input.projectId !== undefined ? await cleanProject(db, ctx, input.projectId) : undefined;
        const turningOn = input.status === 'ENABLED' && (before.status !== 'ENABLED' || before.heldAt !== null);
        const after = await WebhookRepository.updateVersioned(db, ctx.tenantId, id, expectedVersion, ctx.userId, {
            ...(name !== undefined ? { name } : {}),
            ...(cleaned ? { url: cleaned.url, urlHost: cleaned.host } : {}),
            ...(eventNames !== undefined ? { eventNames } : {}),
            ...(projectId !== undefined ? { projectId } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            // A person turning a webhook On takes it off hold.
            ...(turningOn ? { clearHold: true } : {}),
        });
        if (!after) throw new ConflictError('The webhook changed since you read it.', { reason: 'VERSION_CONFLICT' });
        const changedFields = (['name', 'url', 'eventNames', 'projectId', 'status'] as const).filter((k) => input[k] !== undefined);
        const say = await auditWords(db, ctx, [before.projectId, after.projectId]);
        await logEvent(db, ctx, {
            action: 'WEBHOOK_UPDATED',
            entityType: 'Webhook',
            entityId: id,
            details: `Changed a webhook to ${say(after.urlHost)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Webhook', operation: 'updated', changedFields },
            metadata: { changedFields, host: say(after.urlHost), ...(cleaned && cleaned.host !== before.urlHost ? { fromHost: say(before.urlHost) } : {}), version: after.version },
        });
        if (input.status !== undefined && (input.status !== before.status || turningOn)) {
            const on = input.status === 'ENABLED';
            await logEvent(db, ctx, {
                action: on ? 'WEBHOOK_TURNED_ON' : 'WEBHOOK_TURNED_OFF',
                entityType: 'Webhook',
                entityId: id,
                details: on ? 'A webhook was turned on' : 'A webhook was turned off',
                detailsJson: { category: 'status_change', entityName: 'Webhook', fromStatus: before.heldAt ? 'HELD' : before.status, toStatus: input.status },
                metadata: { heldReason: before.holdReason },
            });
        }
        return toData(after, { withUrl: true });
    });
}

/** "Replace secret": a new secret answered once; the old one signs 24 hours more. */
export async function replaceWebhookSecret(ctx: RequestContext, id: string, now: Date = new Date()): Promise<WebhookWithSecret> {
    await assertCanManageWebhooks(ctx);
    const signingSecret = generateSigningSecret();
    return runInPmContext(ctx, async (db) => {
        if (!(await WebhookRepository.lockForWrite(db, ctx.tenantId, id))) throw notFound('Webhook not found');
        await liveWebhook(db, ctx, id);
        const current = await WebhookRepository.currentSecret(db, ctx.tenantId, id);
        if (!current) throw notFound('Webhook not found');
        const endsAt = new Date(now.getTime() + WEBHOOK_LIMITS.previousSecretHours * HOUR_MS);
        const after = await WebhookRepository.replaceSecret(db, ctx.tenantId, id, ctx.userId, { current: signingSecret, previous: current, endsAt });
        if (!after) throw notFound('Webhook not found');
        const say = await auditWords(db, ctx, after.projectId);
        await logEvent(db, ctx, {
            action: 'WEBHOOK_SECRET_REPLACED',
            entityType: 'Webhook',
            entityId: id,
            details: 'Replaced a webhook\'s signing secret',
            detailsJson: { category: 'entity_lifecycle', entityName: 'Webhook', operation: 'updated', changedFields: ['signingSecret'] },
            metadata: { host: say(after.urlHost), previousSecretEndsAt: endsAt.toISOString() },
        });
        return { webhook: toData(after, { withUrl: true }), signingSecret };
    });
}

/** Delete softly: pending deliveries cancelled, the log kept to the window. */
export async function deleteWebhook(ctx: RequestContext, id: string, now: Date = new Date()): Promise<{ id: string; deleted: true; cancelled: number }> {
    await assertCanManageWebhooks(ctx);
    return runInPmContext(ctx, async (db) => {
        if (!(await WebhookRepository.lockForWrite(db, ctx.tenantId, id))) throw notFound('Webhook not found');
        const before = await liveWebhook(db, ctx, id);
        if (!(await WebhookRepository.softDelete(db, ctx.tenantId, id, ctx.userId, now))) throw notFound('Webhook not found');
        const cancelled = await WebhookRepository.cancelPendingOf(db, ctx.tenantId, id, 'WEBHOOK_DELETED', now);
        const say = await auditWords(db, ctx, before.projectId);
        await logEvent(db, ctx, {
            action: 'WEBHOOK_DELETED',
            entityType: 'Webhook',
            entityId: id,
            details: `Deleted a webhook to ${say(before.urlHost)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Webhook', operation: 'deleted' },
            metadata: { host: say(before.urlHost), cancelledDeliveries: cancelled },
        });
        return { id, deleted: true as const, cancelled };
    });
}

/** "Send test": a `webhook.test` delivery, five an hour a webhook, never counted toward a hold. */
export async function sendWebhookTest(ctx: RequestContext, id: string, now: Date = new Date()): Promise<WebhookDeliveryData> {
    await assertCanManageWebhooks(ctx);
    const out = await runInPmContext(ctx, async (db) => {
        if (!(await WebhookRepository.lockForWrite(db, ctx.tenantId, id))) throw notFound('Webhook not found');
        const w = await liveWebhook(db, ctx, id);
        assertOn(w);
        if ((await WebhookRepository.countTestsSince(db, ctx.tenantId, id, new Date(now.getTime() - HOUR_MS))) >= WEBHOOK_LIMITS.testsPerHour) {
            throw new AppError(`A webhook takes at most ${WEBHOOK_LIMITS.testsPerHour} tests an hour.`, 'TEST_LIMIT', 429, true, { reason: 'TEST_LIMIT', limit: WEBHOOK_LIMITS.testsPerHour });
        }
        const row = await insertNamedDeliveryInTx(
            db,
            ctx,
            id,
            {
                cause: 'TEST',
                eventName: WEBHOOK_TEST_EVENT_NAME,
                eventKey: `${id}:${now.toISOString()}:${ctx.requestId}`,
                entityType: null,
                entityId: null,
                executionId: null,
                actor: { kind: 'member', memberId: ctx.userId },
                data: { webhookId: id },
            },
            now,
        );
        if (!row) throw new ConflictError('That test was already sent.', { reason: 'TEST_ALREADY_SENT' });
        const say = await auditWords(db, ctx, w.projectId);
        await logEvent(db, ctx, {
            action: 'WEBHOOK_TEST_SENT',
            entityType: 'Webhook',
            entityId: id,
            details: `Sent a test to ${say(w.urlHost)}`,
            detailsJson: { category: 'custom', event: 'webhook_test_sent' },
            metadata: { host: say(w.urlHost), deliveryId: row.id },
        });
        const delivery = await WebhookRepository.getDetail(db, ctx.tenantId, row.id);
        if (!delivery) throw notFound('Delivery not found');
        return { row, delivery };
    });
    await enqueueDeliveryAttempts(ctx.tenantId, [out.row], now);
    return toDeliveryData(out.delivery, true, true);
}

/** "Send again" of the given deliveries of one webhook, in the caller's transaction; the rows to enqueue. The workspace's webhook is sent nothing about a private project, whoever asks. */
async function sendAgainInTx(db: PrismaTx, ctx: RequestContext, webhook: Pick<WebhookRow, 'id' | 'projectId'>, deliveryIds: readonly string[], now: Date) {
    const webhookId = webhook.id;
    const sources = await WebhookRepository.sourceForSendAgain(db, ctx.tenantId, deliveryIds);
    const kept = webhook.projectId === null ? await deliveriesOutside(db, ctx, await openProjects(db, ctx.tenantId), sources) : new Set<string>();
    const own = sources.filter((s) => s.webhookId === webhookId && !kept.has(s.id));
    return WebhookRepository.insertDeliveries(
        db,
        ctx.tenantId,
        own.map((s) => ({
            webhookId,
            cause: 'SENT_AGAIN' as const,
            eventName: s.eventName,
            entityType: s.entityType,
            entityId: s.entityId,
            executionId: s.executionId,
            // The same `webhook-id` and the same bytes: the stored payload, decrypted and stored again.
            idempotencyKey: s.idempotencyKey,
            payloadJson: s.payloadJson,
            occurredAt: s.occurredAt,
            nextAttemptAt: now,
            sentAgainFromId: s.id,
            sentAgainByUserId: ctx.userId,
        })),
    );
}

/** "Send again" on one delivery. */
export async function sendDeliveryAgain(ctx: RequestContext, deliveryId: string, now: Date = new Date()): Promise<{ queued: number; deliveryIds: string[] }> {
    await assertCanManageWebhooks(ctx);
    const rows = await runInPmContext(ctx, async (db) => {
        const [source] = await WebhookRepository.sourceForSendAgain(db, ctx.tenantId, [deliveryId]);
        if (!source || !(await WebhookRepository.visibleById(db, ctx.tenantId, await visibleProjects(ctx, db), source.webhookId))) throw notFound('Delivery not found');
        if (source.status === 'PENDING' || source.status === 'SENDING') {
            throw new ConflictError('The delivery is still being sent.', { reason: 'DELIVERY_NOT_ENDED' });
        }
        if (!(await WebhookRepository.lockForWrite(db, ctx.tenantId, source.webhookId))) throw notFound('Delivery not found');
        const w = await liveWebhook(db, ctx, source.webhookId);
        assertOn(w);
        const inserted = await sendAgainInTx(db, ctx, w, [deliveryId], now);
        if (inserted.length === 0) throw new ConflictError('The delivery is about a private project, which a webhook of the whole workspace does not hear.', { reason: 'PROJECT_PRIVATE' });
        const say = await auditWords(db, ctx, w.projectId);
        await logEvent(db, ctx, {
            action: 'WEBHOOK_DELIVERIES_SENT_AGAIN',
            entityType: 'Webhook',
            entityId: w.id,
            details: `Sent 1 delivery again to ${say(w.urlHost)}`,
            detailsJson: { category: 'custom', event: 'webhook_deliveries_sent_again', count: inserted.length },
            metadata: { host: say(w.urlHost), count: inserted.length, deliveryId },
        });
        return inserted;
    });
    await enqueueDeliveryAttempts(ctx.tenantId, rows, now);
    return { queued: rows.length, deliveryIds: rows.map((r) => r.id) };
}

/** "Send again every failed delivery" of one webhook created in `[from, to)`. */
export async function sendFailedDeliveriesAgain(ctx: RequestContext, webhookId: string, window: { from: string; to: string }, now: Date = new Date()): Promise<{ queued: number }> {
    await assertCanManageWebhooks(ctx);
    const from = new Date(window.from);
    const to = new Date(window.to);
    if (!(from < to)) throw badRequest('The window must start before it ends.', { field: 'from' });
    if (from.getTime() < now.getTime() - (WEBHOOK_LIMITS.logDays + 1) * 24 * HOUR_MS) {
        throw badRequest(`The delivery log keeps ${WEBHOOK_LIMITS.logDays} days.`, { field: 'from' });
    }
    const rows = await runInPmContext(ctx, async (db) => {
        if (!(await WebhookRepository.lockForWrite(db, ctx.tenantId, webhookId))) throw notFound('Webhook not found');
        const w = await liveWebhook(db, ctx, webhookId);
        assertOn(w);
        const ids = await WebhookRepository.failedInWindow(db, ctx.tenantId, webhookId, from, to, WEBHOOK_LIMITS.sendAgainMax);
        if (ids.length > WEBHOOK_LIMITS.sendAgainMax) {
            throw new AppError(`More than ${WEBHOOK_LIMITS.sendAgainMax} failed deliveries in that window; choose a shorter one.`, 'TOO_MANY_DELIVERIES', 422, true, { reason: 'TOO_MANY_DELIVERIES', limit: WEBHOOK_LIMITS.sendAgainMax });
        }
        const inserted = ids.length > 0 ? await sendAgainInTx(db, ctx, w, ids, now) : [];
        const say = await auditWords(db, ctx, w.projectId);
        await logEvent(db, ctx, {
            action: 'WEBHOOK_DELIVERIES_SENT_AGAIN',
            entityType: 'Webhook',
            entityId: webhookId,
            details: `Sent ${inserted.length} failed deliveries again to ${say(w.urlHost)}`,
            detailsJson: { category: 'custom', event: 'webhook_deliveries_sent_again', count: inserted.length },
            metadata: { host: say(w.urlHost), count: inserted.length, from: from.toISOString(), to: to.toISOString() },
        });
        return inserted;
    });
    await enqueueDeliveryAttempts(ctx.tenantId, rows, now);
    return { queued: rows.length };
}
