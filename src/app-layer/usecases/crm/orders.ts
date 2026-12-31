/**
 * CRM's sales orders (Inflect Business P10.1): the accepted quote revision a
 * customer orders, and the workspace's ORDER POLICY that decides how an
 * accepted revision reaches finance (`order-policy.ts`).
 *
 * A seller who may work the deal OPENS an order for an ACCEPTED revision
 * whose stored content still checks out, at a team account, on a deal that
 * was not lost (`createCrmSalesOrder`). The order copies the revision's
 * figures and every line, and is frozen (trigger `crm_sales_order_guard`);
 * at most one order that is not cancelled exists per revision (partial
 * unique), so a second open, by anybody, answers the first (`EXISTING`).
 * A create key replays the first answer for the same person and input, and
 * is 409 `CRM_ORDER_KEY_REUSED` otherwise.
 *
 * The order's status is its own: DRAFT until the customer's confirmation is
 * recorded (how and when, a closed list of channels), CONFIRMED after, and
 * PARTIALLY_FULFILLED / FULFILLED from the stock provider's deliveries
 * (P10.2). It moves independently of the invoice intent's status. A draft or
 * confirmed order is CANCELLED with a closed reason, but never once finance
 * has its revision: finance holds its entry instead (the database refuses the
 * same, `CRM_SALES_ORDER_INVOICE_INTENT`). Every step names the version read
 * (409 `CRM_STALE_VERSION` with the latest) and a workspace-unique command
 * id (the same command again answers `replayed`), takes the revision's
 * finance lock, and writes an event, a timeline entry and an audit row. The
 * person's note is encrypted on the event and in no audit row or timeline.
 *
 * Both finance paths end in ONE invoice intent: an order adds no invoice of
 * its own. A confirmed order is offered to finance through the finance
 * queue's own offer (`offerCrmInvoiceIntents` with `orderIds`), and a revision
 * already offered directly keeps its intent when an order is opened for it.
 *
 * Nothing here writes stock, books an invoice or sends a message.
 */
import type { CrmOrderPolicy, CrmSalesOrderEventKind, CrmSalesOrderStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, internal, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { CRM_ORDER_CREATION_ACTIVE, CRM_STOCK_REFRESH_ACTIVE } from '@/lib/crm/order-brake';
import { assertCrm, assertMayWorkDeal, holdsCrmKey, isRecordId, mayWorkDeal, recordDenial, visibleDealWhere } from './policy';
import { appendTimeline, staleVersion } from './records';
import { CRM_COMMAND_KEY, readVisibleDeal, type CrmDealRow } from './deals';
import { revisionWithQuoteSelect, viewOf, type RevisionWithQuote } from './quote-decisions';
import { quoteReference } from './quote-views';
import { quoteText, utcToday } from './quote-values';
import { sha256Of } from './invoice-intents';
import { readOrderFulfilmentInTx, type CrmOrderFulfilment } from './stock-fulfilment';
import { readOrderDeliveryNotesInTx, type CrmDeliveryNoteView } from './delivery-note-views';
import {
    CRM_CONFIRMED_ORDER_STATUSES,
    CRM_LIVE_ORDER_STATUSES,
    CRM_OPEN_ORDER_STATUSES,
    CRM_ORDER_POLICIES,
    readOrderPolicyInTx,
    salesOrderReference,
} from './order-policy';

/** How the customer confirmed. A CHECK holds the same list; a new channel widens it in a migration. */
export const CRM_ORDER_CONFIRMATION_CHANNELS = ['EMAIL', 'PHONE', 'IN_PERSON', 'SIGNED_DOCUMENT', 'PURCHASE_ORDER'] as const;
export type CrmOrderConfirmationChannel = (typeof CRM_ORDER_CONFIRMATION_CHANNELS)[number];
/** Why an order is cancelled. A CHECK holds the same list. */
export const CRM_ORDER_CANCEL_REASONS = ['CUSTOMER_REQUEST', 'NOT_CONFIRMED', 'PRICE_ERROR', 'DUPLICATE', 'OTHER'] as const;
export type CrmOrderCancelReason = (typeof CRM_ORDER_CANCEL_REASONS)[number];
export const CRM_SALES_ORDER_STATUSES = ['DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED'] as const satisfies readonly CrmSalesOrderStatus[];
/** A customer or shop reference: one line of up to 100 characters (a CHECK holds the same). */
export const CRM_ORDER_REFERENCE_MAX = 100;
export const CRM_ORDER_NOTE_MAX = 2000;
export const CRM_ORDER_PAGE_MAX = 100;
/** How many steps an order's detail lists. */
export const CRM_ORDER_EVENTS_SHOWN = 200;
/** A stated confirmation time may run this far ahead of the server's clock. */
export const CRM_ORDER_CONFIRMATION_SKEW_MS = 5 * 60 * 1000;

/** Why an order is not opened for a revision. */
export type CrmOrderOpenRefusal = 'NOT_FOUND' | 'NOT_ACCEPTED' | 'INTEGRITY' | 'ACCOUNT_PRIVATE' | 'DEAL_LOST' | 'NOT_YOURS';

const OPEN_REFUSAL_MESSAGE: Record<CrmOrderOpenRefusal, string> = {
    NOT_FOUND: 'Quote revision not found.',
    NOT_ACCEPTED: 'Only a revision the customer accepted is ordered.',
    INTEGRITY: 'The revision’s stored content does not check out; it cannot be ordered.',
    ACCOUNT_PRIVATE: 'The account is private: make it a team account so the order can be fulfilled.',
    DEAL_LOST: 'The deal was lost; its quote is not ordered.',
    NOT_YOURS: 'Only the deal’s owner or a sales manager opens its order.',
};

// ─── Views ──────────────────────────────────────────────────────────────────

export interface CrmSalesOrderView {
    id: string;
    orderNumber: number;
    /** `SO-0001`. */
    orderReference: string;
    quoteId: string;
    revisionId: string;
    dealId: string;
    accountId: string;
    /** The deal's title and its account's name now (P10.1b, for lists; read through the order's visibility, which is its deal's). */
    dealTitle: string;
    accountName: string;
    /** `Q-0001`. */
    quoteReference: string;
    quoteNumber: number;
    revisionNumber: number;
    currency: string;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
    contentHash: string;
    lineCount: number;
    status: CrmSalesOrderStatus;
    statusChangedAt: Date;
    customerReference: string | null;
    shopReference: string | null;
    confirmedAt: Date | null;
    confirmationChannel: CrmOrderConfirmationChannel | null;
    cancelReasonCode: CrmOrderCancelReason | null;
    version: number;
    createdByUserId: string;
    createdAt: Date;
    updatedAt: Date;
}

export interface CrmSalesOrderLineView {
    position: number;
    productId: string | null;
    lineLabel: string;
    unitLabel: string;
    quantity: string;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
}

export interface CrmSalesOrderEventView {
    id: string;
    kind: CrmSalesOrderEventKind;
    fromStatus: CrmSalesOrderStatus | null;
    toStatus: CrmSalesOrderStatus;
    toVersion: number;
    channel: CrmOrderConfirmationChannel | null;
    occurredAt: Date | null;
    reasonCode: CrmOrderCancelReason | null;
    note: string | null;
    /** The stock movement behind a FULFILMENT step (P10.2). */
    movementId: string | null;
    actorUserId: string;
    createdAt: Date;
}

/** The revision's place in the finance queue, as the order's page shows it. */
export interface CrmSalesOrderIntentRef {
    id: string;
    status: string;
    version: number;
    offeredAt: Date;
}

export interface CrmSalesOrderDetail {
    order: CrmSalesOrderView;
    lines: CrmSalesOrderLineView[];
    events: CrmSalesOrderEventView[];
    /** The workspace's order policy now. */
    orderPolicy: CrmOrderPolicy;
    /** The revision's invoice intent, whichever path made it, or null. */
    intent: CrmSalesOrderIntentRef | null;
    /** What the stock provider delivered and took back on it (P10.2). */
    fulfilment: CrmOrderFulfilment;
    /** The delivery notes issued for its deliveries (P10.3), oldest first. */
    deliveryNotes: CrmDeliveryNoteView[];
    /** What the caller may do with it now, as the commands decide it. */
    can: {
        confirm: boolean;
        cancel: boolean;
        /** Offer it to finance: confirmed, not offered yet, and the caller may work the deal. */
        offer: boolean;
        /** Ask the stock system what is available for the lines: a connection in use, reading not paused. */
        checkStock: boolean;
        /**
         * Read the stock system's deliveries and returns now: as `checkStock`,
         * by a person who works deals (the read is the workspace's, not this order's).
         */
        refreshStock: boolean;
    };
}

export interface CrmSalesOrderPage {
    items: CrmSalesOrderView[];
    nextCursor: string | null;
}

export type CrmSalesOrderOpenResult =
    | { outcome: 'CREATED' | 'EXISTING'; order: CrmSalesOrderDetail; replayed: boolean; refusal: null }
    | { outcome: 'REFUSED'; order: null; replayed: false; refusal: { code: CrmOrderOpenRefusal; message: string } };

export interface CrmSalesOrderCommandResult {
    order: CrmSalesOrderDetail;
    event: CrmSalesOrderEventView;
    replayed: boolean;
}

export interface CrmOrderSettingsView {
    orderPolicy: CrmOrderPolicy;
    version: number;
    updatedAt: Date;
    /** Orders still waiting on something (draft, confirmed, partly fulfilled): reviewed before the policy changes. */
    openOrders: number;
}

// ─── Inputs ─────────────────────────────────────────────────────────────────

export interface CreateCrmSalesOrderInput {
    revisionId: string;
    customerReference?: string | null;
    shopReference?: string | null;
    note?: string | null;
    createKey?: string | null;
}

export interface ConfirmCrmSalesOrderInput {
    channel: string;
    /** When the customer confirmed, as stated (ISO time). */
    confirmedAt: string;
    note?: string | null;
    expectedVersion: number;
    commandId: string;
}

export interface CancelCrmSalesOrderInput {
    reasonCode: string;
    note?: string | null;
    expectedVersion: number;
    commandId: string;
}

export interface CrmSalesOrderListInput {
    status?: string | null;
    dealId?: string | null;
    revisionId?: string | null;
    cursor?: string | null;
    limit?: number | null;
}

export interface UpdateCrmOrderSettingsInput {
    orderPolicy: string;
    expectedVersion: number;
    /** The number of open orders the person reviewed: the count read now, or the change is refused. */
    reviewedOpenOrders: number;
}

// ─── Rows ───────────────────────────────────────────────────────────────────

export const salesOrderSelect = {
    id: true,
    orderNumber: true,
    quoteId: true,
    revisionId: true,
    dealId: true,
    accountId: true,
    quoteNumber: true,
    revisionNumber: true,
    currency: true,
    netMinor: true,
    taxMinor: true,
    grossMinor: true,
    contentHash: true,
    lineCount: true,
    status: true,
    statusChangedAt: true,
    customerReference: true,
    shopReference: true,
    confirmedAt: true,
    confirmationChannel: true,
    cancelReasonCode: true,
    version: true,
    createKey: true,
    createFingerprint: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    revision: { select: { quote: { select: { deal: { select: { title: true, account: { select: { name: true } } } } } } } },
} as const;

export type SalesOrderRow = Prisma.CrmSalesOrderGetPayload<{ select: typeof salesOrderSelect }>;

const lineSelect = {
    position: true,
    productId: true,
    lineLabel: true,
    unitLabel: true,
    quantity: true,
    netMinor: true,
    taxMinor: true,
    grossMinor: true,
} as const;

const eventSelect = {
    id: true,
    orderId: true,
    kind: true,
    fromStatus: true,
    toStatus: true,
    toVersion: true,
    channel: true,
    occurredAt: true,
    reasonCode: true,
    orderNote: true,
    movementId: true,
    actorUserId: true,
    commandId: true,
    commandFingerprint: true,
    createdAt: true,
} as const;

type EventRow = Prisma.CrmSalesOrderEventGetPayload<{ select: typeof eventSelect }>;

function channelOf(value: string | null): CrmOrderConfirmationChannel | null {
    return value !== null && (CRM_ORDER_CONFIRMATION_CHANNELS as readonly string[]).includes(value)
        ? (value as CrmOrderConfirmationChannel)
        : null;
}

function cancelReasonOf(value: string | null): CrmOrderCancelReason | null {
    return value !== null && (CRM_ORDER_CANCEL_REASONS as readonly string[]).includes(value) ? (value as CrmOrderCancelReason) : null;
}

export function toOrderView(row: SalesOrderRow): CrmSalesOrderView {
    return {
        id: row.id,
        orderNumber: row.orderNumber,
        orderReference: salesOrderReference(row.orderNumber),
        quoteId: row.quoteId,
        revisionId: row.revisionId,
        dealId: row.dealId,
        accountId: row.accountId,
        dealTitle: row.revision.quote.deal.title,
        accountName: row.revision.quote.deal.account.name,
        quoteReference: quoteReference(row.quoteNumber),
        quoteNumber: row.quoteNumber,
        revisionNumber: row.revisionNumber,
        currency: row.currency,
        netMinor: row.netMinor,
        taxMinor: row.taxMinor,
        grossMinor: row.grossMinor,
        contentHash: row.contentHash,
        lineCount: row.lineCount,
        status: row.status,
        statusChangedAt: row.statusChangedAt,
        customerReference: row.customerReference,
        shopReference: row.shopReference,
        confirmedAt: row.confirmedAt,
        confirmationChannel: channelOf(row.confirmationChannel),
        cancelReasonCode: cancelReasonOf(row.cancelReasonCode),
        version: row.version,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

function toEventView(row: EventRow): CrmSalesOrderEventView {
    return {
        id: row.id,
        kind: row.kind,
        fromStatus: row.fromStatus,
        toStatus: row.toStatus,
        toVersion: row.toVersion,
        channel: channelOf(row.channel),
        occurredAt: row.occurredAt,
        reasonCode: cancelReasonOf(row.reasonCode),
        note: row.orderNote,
        movementId: row.movementId,
        actorUserId: row.actorUserId,
        createdAt: row.createdAt,
    };
}

/** The visibility of an order: its deal's. */
export function visibleOrderWhere(ctx: RequestContext): Prisma.CrmSalesOrderWhereInput {
    return { revision: { quote: { deal: visibleDealWhere(ctx) } } };
}

/** An order the caller may see, or not found. */
export async function readVisibleOrder(db: PrismaTx, ctx: RequestContext, orderId: string): Promise<SalesOrderRow> {
    if (!isRecordId(orderId)) throw notFound('Sales order not found.', { reason: 'CRM_ORDER_NOT_FOUND' });
    const row = await db.crmSalesOrder.findFirst({
        where: { id: orderId, tenantId: ctx.tenantId, ...visibleOrderWhere(ctx) },
        select: salesOrderSelect,
    });
    if (!row) throw notFound('Sales order not found.', { reason: 'CRM_ORDER_NOT_FOUND' });
    return row;
}

/** One line, as stored: sanitised, controls folded to spaces, at most `max` characters, or null. */
function referenceText(value: string | null | undefined, field: string): string | null {
    if (value === null || value === undefined) return null;
    const text = singleLineText(sanitizePlainText(String(value)));
    if (text === null) return null;
    if (text.length > CRM_ORDER_REFERENCE_MAX) {
        throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', field, max: CRM_ORDER_REFERENCE_MAX });
    }
    return text;
}

function assertCommandId(value: string | null | undefined, field = 'commandId'): void {
    if (!CRM_COMMAND_KEY.test(value ?? '')) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field });
    }
}

function assertExpectedVersion(value: number): void {
    if (!Number.isInteger(value) || value < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
}

/** The revision's finance lock: an order and the revision's invoice intent are written one at a time. */
async function lockRevision(db: PrismaTx, tenantId: string, revisionId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-invoice-intent:${tenantId}:${revisionId}`);
}

// ─── Detail ─────────────────────────────────────────────────────────────────

async function detailInTx(db: PrismaTx, ctx: RequestContext, order: SalesOrderRow): Promise<CrmSalesOrderDetail> {
    const [lines, events, intent, deal, orderPolicy, stockConnection] = await Promise.all([
        db.crmSalesOrderLine.findMany({
            where: { tenantId: ctx.tenantId, orderId: order.id },
            orderBy: { position: 'asc' },
            take: 100,
            select: lineSelect,
        }),
        db.crmSalesOrderEvent.findMany({
            where: { tenantId: ctx.tenantId, orderId: order.id },
            orderBy: { toVersion: 'asc' },
            take: CRM_ORDER_EVENTS_SHOWN,
            select: eventSelect,
        }),
        db.crmInvoiceIntent.findFirst({
            where: { tenantId: ctx.tenantId, revisionId: order.revisionId },
            select: { id: true, status: true, version: true, offeredAt: true },
        }),
        db.crmDeal.findFirst({
            where: { tenantId: ctx.tenantId, id: order.dealId, ...visibleDealWhere(ctx) },
            select: { ownerUserId: true, stage: { select: { kind: true } }, account: { select: { visibility: true } } },
        }),
        readOrderPolicyInTx(db, ctx.tenantId),
        db.crmStockConnection.findFirst({ where: { tenantId: ctx.tenantId, disabledAt: null }, select: { id: true } }),
    ]);
    const works = deal !== null && holdsCrmKey(ctx, 'deals_manage') && mayWorkDeal(ctx, deal);
    const confirmed = (CRM_CONFIRMED_ORDER_STATUSES as readonly string[]).includes(order.status);
    const fulfilment = await readOrderFulfilmentInTx(db, ctx.tenantId, order.id, lines);
    const deliveryNotes = await readOrderDeliveryNotesInTx(db, ctx.tenantId, order.id);
    const stockReadable = stockConnection !== null && CRM_STOCK_REFRESH_ACTIVE;
    return {
        order: toOrderView(order),
        lines: lines.map((l) => ({ ...l })),
        events: events.map(toEventView),
        orderPolicy,
        intent: intent ? { id: intent.id, status: intent.status, version: intent.version, offeredAt: intent.offeredAt } : null,
        fulfilment,
        deliveryNotes,
        can: {
            confirm: works && order.status === 'DRAFT',
            cancel: works && intent === null && (order.status === 'DRAFT' || order.status === 'CONFIRMED'),
            offer: works && confirmed && intent === null
                && deal?.account.visibility === 'TEAM' && deal?.stage.kind !== 'LOST',
            checkStock: stockReadable,
            refreshStock: stockReadable && holdsCrmKey(ctx, 'deals_manage') && !ctx.apiKeyId && !!ctx.userId,
        },
    };
}

/** One order with its lines, its history and the revision's finance entry. */
export async function getCrmSalesOrder(ctx: RequestContext, orderId: string): Promise<CrmSalesOrderDetail> {
    await assertCrm(ctx, 'view', 'CrmSalesOrder', orderId);
    return runInTenantContext(ctx, async (db) => detailInTx(db, ctx, await readVisibleOrder(db, ctx, orderId)));
}

function parseCursor(cursor: string | null | undefined): { createdAt: Date; id: string } | null {
    if (!cursor) return null;
    const [at, id] = cursor.split('_');
    const when = at ? new Date(Number(at)) : null;
    if (!when || Number.isNaN(when.getTime()) || !isRecordId(id)) {
        throw badRequest('That is not a page cursor.', { reason: 'CRM_CURSOR_INVALID', field: 'cursor' });
    }
    return { createdAt: when, id };
}

/** The orders the caller may see (their deals'), newest first. */
export async function listCrmSalesOrders(ctx: RequestContext, input: CrmSalesOrderListInput = {}): Promise<CrmSalesOrderPage> {
    await assertCrm(ctx, 'view', 'CrmSalesOrder');
    const status = input.status ?? null;
    if (status !== null && !(CRM_SALES_ORDER_STATUSES as readonly string[]).includes(status)) {
        throw badRequest('That is not an order status.', { reason: 'CRM_ORDER_STATUS', field: 'status' });
    }
    for (const [field, value] of [['dealId', input.dealId], ['revisionId', input.revisionId]] as const) {
        if (value && !isRecordId(value)) throw badRequest('That is not a record id.', { reason: 'CRM_ID_INVALID', field });
    }
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), CRM_ORDER_PAGE_MAX);
    const after = parseCursor(input.cursor);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmSalesOrder.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...visibleOrderWhere(ctx),
                ...(status ? { status: status as CrmSalesOrderStatus } : {}),
                ...(input.dealId ? { dealId: input.dealId } : {}),
                ...(input.revisionId ? { revisionId: input.revisionId } : {}),
                ...(after
                    ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] }
                    : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: limit + 1,
            select: salesOrderSelect,
        });
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        return {
            items: page.map(toOrderView),
            nextCursor: rows.length > limit && last ? `${last.createdAt.getTime()}_${last.id}` : null,
        };
    });
}

// ─── Opening an order ───────────────────────────────────────────────────────

function openRefusalOf(
    ctx: RequestContext,
    row: RevisionWithQuote,
    deal: Pick<CrmDealRow, 'stage' | 'account'>,
): Exclude<CrmOrderOpenRefusal, 'NOT_FOUND' | 'NOT_YOURS'> | null {
    if (row.status !== 'ACCEPTED') return 'NOT_ACCEPTED';
    if (viewOf(ctx, row, utcToday()).integrity !== 'VERIFIED') return 'INTEGRITY';
    if (deal.account.visibility !== 'TEAM') return 'ACCOUNT_PRIVATE';
    if (deal.stage.kind === 'LOST') return 'DEAL_LOST';
    return null;
}

function refused(code: CrmOrderOpenRefusal): CrmSalesOrderOpenResult {
    return { outcome: 'REFUSED', order: null, replayed: false, refusal: { code, message: OPEN_REFUSAL_MESSAGE[code] } };
}

/**
 * Open a sales order for an accepted revision. 201 `CREATED`, 200 `EXISTING`
 * (the revision's order that is not cancelled, whoever opened it) or
 * `REFUSED` with a code; a revision out of sight is `NOT_FOUND`, never named.
 */
export async function createCrmSalesOrder(ctx: RequestContext, input: CreateCrmSalesOrderInput): Promise<CrmSalesOrderOpenResult> {
    await assertCrm(ctx, 'view', 'CrmSalesOrder');
    await assertCrm(ctx, 'deals_manage', 'CrmSalesOrder');
    if (!CRM_ORDER_CREATION_ACTIVE) {
        throw new ConflictError('Opening sales orders is paused.', { reason: 'CRM_ORDER_CREATION_PAUSED' });
    }
    const createKey = input.createKey ?? null;
    if (createKey !== null) assertCommandId(createKey, 'createKey');
    const revisionId = input.revisionId;
    if (!isRecordId(revisionId)) return refused('NOT_FOUND');
    const customerReference = referenceText(input.customerReference, 'customerReference');
    const shopReference = referenceText(input.shopReference, 'shopReference');
    const note = quoteText(input.note, CRM_ORDER_NOTE_MAX, 'note');
    const fingerprint = sha256Of({ scope: 'open', revisionId, customerReference, shopReference, note });

    return runInTenantContext(ctx, async (db): Promise<CrmSalesOrderOpenResult> => {
        await lockRevision(db, ctx.tenantId, revisionId);
        // One lock per workspace serialises order numbers, and with them a
        // concurrent first use of the same key. Always taken after the
        // revision's, so the two never wait on each other in reverse.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-order-number:${ctx.tenantId}`);
        if (createKey) {
            const found = await db.crmSalesOrder.findFirst({
                where: { tenantId: ctx.tenantId, createKey },
                select: { id: true, createdByUserId: true, createFingerprint: true, revisionId: true },
            });
            if (found) {
                if (found.createdByUserId !== ctx.userId || found.createFingerprint !== fingerprint || found.revisionId !== revisionId) {
                    throw new ConflictError('That key was already used for another order.', { reason: 'CRM_ORDER_KEY_REUSED' });
                }
                const order = await readVisibleOrder(db, ctx, found.id);
                return { outcome: 'CREATED', order: await detailInTx(db, ctx, order), replayed: true, refusal: null };
            }
        }

        const row = await db.crmQuoteRevision.findFirst({
            where: { id: revisionId, tenantId: ctx.tenantId, quote: { deal: visibleDealWhere(ctx) } },
            select: revisionWithQuoteSelect,
        });
        if (!row) return refused('NOT_FOUND');
        const live = await db.crmSalesOrder.findFirst({
            where: { tenantId: ctx.tenantId, revisionId, status: { in: [...CRM_LIVE_ORDER_STATUSES] } },
            select: salesOrderSelect,
        });
        if (live) return { outcome: 'EXISTING', order: await detailInTx(db, ctx, live), replayed: false, refusal: null };

        const deal = await readVisibleDeal(db, ctx, row.quote.dealId);
        const code = openRefusalOf(ctx, row, deal);
        if (code) return refused(code);
        if (!mayWorkDeal(ctx, deal)) {
            await recordDenial(ctx, 'CrmSalesOrder', revisionId, 'CRM_DEAL_NOT_YOURS');
            return refused('NOT_YOURS');
        }

        const last = await db.crmSalesOrder.aggregate({ where: { tenantId: ctx.tenantId }, _max: { orderNumber: true } });
        const orderNumber = (last._max.orderNumber ?? 0) + 1;
        const created = await db.crmSalesOrder.create({
            data: {
                tenantId: ctx.tenantId,
                orderNumber,
                quoteId: row.quote.id,
                revisionId,
                dealId: deal.id,
                accountId: deal.accountId,
                quoteNumber: row.quote.quoteNumber,
                revisionNumber: row.revisionNumber,
                currency: row.currency,
                netMinor: row.netMinor,
                taxMinor: row.taxMinor,
                grossMinor: row.grossMinor,
                contentHash: row.contentHash,
                lineCount: row.lineCount,
                customerReference,
                shopReference,
                createKey,
                createFingerprint: createKey ? fingerprint : null,
                createdByUserId: ctx.userId,
            },
            select: salesOrderSelect,
        });
        await db.crmSalesOrderLine.createMany({
            data: row.lines.map((l) => ({
                tenantId: ctx.tenantId,
                orderId: created.id,
                position: l.position,
                productId: l.productId,
                lineLabel: l.lineLabel,
                unitLabel: l.unitLabel,
                quantity: l.quantity,
                netMinor: l.netMinor,
                taxMinor: l.taxMinor,
                grossMinor: l.grossMinor,
            })),
        });
        await db.crmSalesOrderEvent.create({
            data: {
                tenantId: ctx.tenantId,
                orderId: created.id,
                kind: 'CREATED',
                fromStatus: null,
                toStatus: 'DRAFT',
                toVersion: 1,
                orderNote: note,
                actorUserId: ctx.userId,
                // `/` is outside every caller's key alphabet: the opening's own step.
                commandId: `open/${created.id}`,
                commandFingerprint: fingerprint,
            },
        });
        await appendTimeline(db, ctx, {
            kind: 'ORDER_CREATED',
            accountId: deal.accountId,
            data: { orderId: created.id, orderNumber, quoteId: row.quote.id, revisionId, dealId: deal.id },
        });
        await logEvent(db, ctx, {
            action: 'CRM_SALES_ORDER_CREATED',
            entityType: 'CrmSalesOrder',
            entityId: created.id,
            details: 'Sales order opened from an accepted quote',
            detailsJson: {
                category: 'custom',
                event: 'crm_sales_order_created',
                orderNumber,
                quoteId: row.quote.id,
                revisionId,
                dealId: deal.id,
                currency: row.currency,
                grossMinor: row.grossMinor,
                contentHash: row.contentHash,
                lineCount: row.lineCount,
                hasCustomerReference: customerReference !== null,
                hasShopReference: shopReference !== null,
            },
        });
        return { outcome: 'CREATED', order: await detailInTx(db, ctx, created), replayed: false, refusal: null };
    });
}

// ─── Confirming and cancelling ──────────────────────────────────────────────

type OrderStep =
    | { kind: 'CONFIRMED'; channel: CrmOrderConfirmationChannel; occurredAt: Date; note: string | null; expectedVersion: number; commandId: string }
    | { kind: 'CANCELLED'; reasonCode: CrmOrderCancelReason; note: string | null; expectedVersion: number; commandId: string };

const STEP_FROM: Record<OrderStep['kind'], readonly CrmSalesOrderStatus[]> = {
    CONFIRMED: ['DRAFT'],
    CANCELLED: ['DRAFT', 'CONFIRMED'],
};

function parseConfirmation(input: ConfirmCrmSalesOrderInput): OrderStep {
    assertCommandId(input.commandId);
    assertExpectedVersion(input.expectedVersion);
    const channel = channelOf(input.channel ?? null);
    if (!channel) throw badRequest('Choose how the customer confirmed.', { reason: 'CRM_ORDER_CHANNEL', field: 'channel' });
    const occurredAt = new Date(String(input.confirmedAt ?? ''));
    if (Number.isNaN(occurredAt.getTime())) {
        throw badRequest('Say when the customer confirmed.', { reason: 'CRM_ORDER_CONFIRMED_AT', field: 'confirmedAt' });
    }
    if (occurredAt.getTime() > Date.now() + CRM_ORDER_CONFIRMATION_SKEW_MS) {
        throw badRequest('A confirmation is not in the future.', { reason: 'CRM_ORDER_CONFIRMED_AT_FUTURE', field: 'confirmedAt' });
    }
    const note = quoteText(input.note, CRM_ORDER_NOTE_MAX, 'note');
    return { kind: 'CONFIRMED', channel, occurredAt, note, expectedVersion: input.expectedVersion, commandId: input.commandId };
}

function parseCancellation(input: CancelCrmSalesOrderInput): OrderStep {
    assertCommandId(input.commandId);
    assertExpectedVersion(input.expectedVersion);
    const reasonCode = cancelReasonOf(input.reasonCode ?? null);
    if (!reasonCode) throw badRequest('Choose why it is cancelled.', { reason: 'CRM_ORDER_CANCEL_REASON', field: 'reasonCode' });
    const note = quoteText(input.note, CRM_ORDER_NOTE_MAX, 'note');
    if (reasonCode === 'OTHER' && !note) {
        throw badRequest('Say why it is cancelled.', { reason: 'CRM_ORDER_CANCEL_NOTE_REQUIRED', field: 'note' });
    }
    return { kind: 'CANCELLED', reasonCode, note, expectedVersion: input.expectedVersion, commandId: input.commandId };
}

function stepFingerprint(ctx: RequestContext, orderId: string, step: OrderStep): string {
    return sha256Of({
        scope: step.kind,
        userId: ctx.userId ?? null,
        orderId,
        channel: step.kind === 'CONFIRMED' ? step.channel : null,
        occurredAt: step.kind === 'CONFIRMED' ? step.occurredAt.toISOString() : null,
        reasonCode: step.kind === 'CANCELLED' ? step.reasonCode : null,
        note: step.note,
        expectedVersion: step.expectedVersion,
    });
}

async function applyOrderStep(ctx: RequestContext, orderId: string, step: OrderStep): Promise<CrmSalesOrderCommandResult> {
    const fingerprint = stepFingerprint(ctx, orderId, step);
    return runInTenantContext(ctx, async (db) => {
        const replayOf = async (recorded: EventRow): Promise<CrmSalesOrderCommandResult> => {
            if (recorded.orderId !== orderId || recorded.actorUserId !== ctx.userId || recorded.commandFingerprint !== fingerprint) {
                throw new ConflictError('That command id was already used for another step.', { reason: 'CRM_ORDER_COMMAND_REUSED' });
            }
            const order = await readVisibleOrder(db, ctx, orderId);
            return { order: await detailInTx(db, ctx, order), event: toEventView(recorded), replayed: true };
        };
        const recordedCommand = () => db.crmSalesOrderEvent.findFirst({
            where: { tenantId: ctx.tenantId, commandId: step.commandId },
            select: eventSelect,
        });

        const prior = await recordedCommand();
        if (prior) return replayOf(prior);
        const seen = await readVisibleOrder(db, ctx, orderId);
        const deal = await readVisibleDeal(db, ctx, seen.dealId);
        await assertMayWorkDeal(ctx, deal);
        // The revision's finance lock, so a cancellation and an offer to
        // finance never both win; then the order read again under it.
        await lockRevision(db, ctx.tenantId, seen.revisionId);
        const raced = await recordedCommand();
        if (raced) return replayOf(raced);
        const order = await readVisibleOrder(db, ctx, orderId);
        const stale = () => new ConflictError('The order changed since you read it.', {
            reason: 'CRM_STALE_VERSION',
            entity: 'CrmSalesOrder',
            currentVersion: order.version,
            latest: toOrderView(order),
        });
        if (order.version !== step.expectedVersion) throw stale();
        if (!STEP_FROM[step.kind].includes(order.status)) {
            throw new ConflictError(
                step.kind === 'CONFIRMED' ? 'Only a draft order is confirmed.' : 'Only a draft or confirmed order is cancelled.',
                { reason: 'CRM_ORDER_STATE', status: order.status },
            );
        }
        if (step.kind === 'CONFIRMED') {
            const revision = await db.crmQuoteRevision.findFirst({
                where: { tenantId: ctx.tenantId, id: order.revisionId },
                select: { createdAt: true },
            });
            if (!revision) throw internal('A sales order names a revision that is gone');
            if (step.occurredAt.getTime() < revision.createdAt.getTime()) {
                throw badRequest('A confirmation is not older than the quote it confirms.', {
                    reason: 'CRM_ORDER_CONFIRMED_AT_BEFORE_QUOTE',
                    field: 'confirmedAt',
                });
            }
        } else {
            const intent = await db.crmInvoiceIntent.findFirst({
                where: { tenantId: ctx.tenantId, revisionId: order.revisionId },
                select: { id: true },
            });
            if (intent) {
                throw new ConflictError('Finance already has this order’s quote: ask finance to hold its entry instead.', {
                    reason: 'CRM_ORDER_INVOICE_INTENT_EXISTS',
                    intentId: intent.id,
                });
            }
        }

        const now = new Date();
        const moved = await db.crmSalesOrder.updateMany({
            where: { id: order.id, tenantId: ctx.tenantId, version: step.expectedVersion, status: order.status },
            data: step.kind === 'CONFIRMED'
                ? { status: 'CONFIRMED', statusChangedAt: now, confirmedAt: step.occurredAt, confirmationChannel: step.channel, version: { increment: 1 } }
                : { status: 'CANCELLED', statusChangedAt: now, cancelReasonCode: step.reasonCode, version: { increment: 1 } },
        });
        if (moved.count === 0) throw stale();
        const toStatus: CrmSalesOrderStatus = step.kind;
        const event = await db.crmSalesOrderEvent.create({
            data: {
                tenantId: ctx.tenantId,
                orderId: order.id,
                kind: step.kind,
                fromStatus: order.status,
                toStatus,
                toVersion: step.expectedVersion + 1,
                channel: step.kind === 'CONFIRMED' ? step.channel : null,
                occurredAt: step.kind === 'CONFIRMED' ? step.occurredAt : null,
                reasonCode: step.kind === 'CANCELLED' ? step.reasonCode : null,
                orderNote: step.note,
                actorUserId: ctx.userId,
                commandId: step.commandId,
                commandFingerprint: fingerprint,
            },
            select: eventSelect,
        });
        await appendTimeline(db, ctx, {
            kind: step.kind === 'CONFIRMED' ? 'ORDER_CONFIRMED' : 'ORDER_CANCELLED',
            accountId: order.accountId,
            data: step.kind === 'CONFIRMED'
                ? { orderId: order.id, orderNumber: order.orderNumber, channel: step.channel, confirmedAt: step.occurredAt.toISOString() }
                : { orderId: order.id, orderNumber: order.orderNumber, reasonCode: step.reasonCode },
        });
        await logEvent(db, ctx, {
            action: step.kind === 'CONFIRMED' ? 'CRM_SALES_ORDER_CONFIRMED' : 'CRM_SALES_ORDER_CANCELLED',
            entityType: 'CrmSalesOrder',
            entityId: order.id,
            details: step.kind === 'CONFIRMED' ? 'Sales order confirmed by the customer' : 'Sales order cancelled',
            detailsJson: {
                category: 'custom',
                event: step.kind === 'CONFIRMED' ? 'crm_sales_order_confirmed' : 'crm_sales_order_cancelled',
                revisionId: order.revisionId,
                dealId: order.dealId,
                fromStatus: order.status,
                toStatus,
                toVersion: step.expectedVersion + 1,
                ...(step.kind === 'CONFIRMED'
                    ? { channel: step.channel, confirmedAt: step.occurredAt.toISOString() }
                    : { reasonCode: step.reasonCode }),
            },
        });
        const after = await readVisibleOrder(db, ctx, orderId);
        return { order: await detailInTx(db, ctx, after), event: toEventView(event), replayed: false };
    });
}

/** Record the customer's confirmation of a draft order: how and when they confirmed. */
export async function confirmCrmSalesOrder(ctx: RequestContext, orderId: string, input: ConfirmCrmSalesOrderInput): Promise<CrmSalesOrderCommandResult> {
    await assertCrm(ctx, 'view', 'CrmSalesOrder', orderId);
    await assertCrm(ctx, 'deals_manage', 'CrmSalesOrder', orderId);
    return applyOrderStep(ctx, orderId, parseConfirmation(input));
}

/**
 * Cancel a draft or confirmed order with a closed reason (`OTHER` needs a
 * note), never once finance has its revision.
 */
export async function cancelCrmSalesOrder(ctx: RequestContext, orderId: string, input: CancelCrmSalesOrderInput): Promise<CrmSalesOrderCommandResult> {
    await assertCrm(ctx, 'view', 'CrmSalesOrder', orderId);
    await assertCrm(ctx, 'deals_manage', 'CrmSalesOrder', orderId);
    return applyOrderStep(ctx, orderId, parseCancellation(input));
}

// ─── The order policy ───────────────────────────────────────────────────────

const settingsSelect = { orderPolicy: true, version: true, updatedAt: true } as const;

async function ensureOrderSettingsInTx(db: PrismaTx, ctx: RequestContext) {
    await db.crmOrderSettings.createMany({ data: [{ tenantId: ctx.tenantId }], skipDuplicates: true });
    const row = await db.crmOrderSettings.findFirst({ where: { tenantId: ctx.tenantId }, select: settingsSelect });
    if (!row) throw internal('CRM order settings missing after their insert');
    return row;
}

function countOpenOrders(db: PrismaTx, ctx: RequestContext): Promise<number> {
    return db.crmSalesOrder.count({ where: { tenantId: ctx.tenantId, status: { in: [...CRM_OPEN_ORDER_STATUSES] } } });
}

async function settingsViewInTx(db: PrismaTx, ctx: RequestContext): Promise<CrmOrderSettingsView> {
    const row = await ensureOrderSettingsInTx(db, ctx);
    return { orderPolicy: row.orderPolicy, version: row.version, updatedAt: row.updatedAt, openOrders: await countOpenOrders(db, ctx) };
}

/** The workspace's order policy and how many orders are open: a sales manager's. */
export async function getCrmOrderSettings(ctx: RequestContext): Promise<CrmOrderSettingsView> {
    await assertCrm(ctx, 'team_manage', 'CrmOrderSettings');
    return runInTenantContext(ctx, (db) => settingsViewInTx(db, ctx));
}

/**
 * Change the order policy: a sales manager in person (never a key), naming
 * the version read and the number of open orders reviewed (409
 * `CRM_ORDER_POLICY_REVIEW_STALE` when it is no longer the count). A change
 * never moves an order or an intent already written: a draft order keeps its
 * revision from finance under either policy.
 */
export async function updateCrmOrderSettings(ctx: RequestContext, input: UpdateCrmOrderSettingsInput): Promise<CrmOrderSettingsView> {
    await assertCrm(ctx, 'team_manage', 'CrmOrderSettings');
    if (ctx.apiKeyId || !ctx.userId) {
        await recordDenial(ctx, 'CrmOrderSettings', ctx.tenantId, 'CRM_ORDER_POLICY_NEEDS_A_PERSON');
        throw forbidden('The order policy is changed by a person, not a key.', { reason: 'CRM_ORDER_POLICY_NEEDS_A_PERSON' });
    }
    assertExpectedVersion(input.expectedVersion);
    if (!(CRM_ORDER_POLICIES as readonly string[]).includes(input.orderPolicy)) {
        throw badRequest('That is not an order policy.', { reason: 'CRM_ORDER_POLICY', field: 'orderPolicy' });
    }
    if (!Number.isInteger(input.reviewedOpenOrders) || input.reviewedOpenOrders < 0) {
        throw badRequest('Name the number of open orders you reviewed.', { reason: 'CRM_ORDER_POLICY_REVIEW', field: 'reviewedOpenOrders' });
    }
    const orderPolicy = input.orderPolicy as CrmOrderPolicy;
    return runInTenantContext(ctx, async (db) => {
        // Serialised per workspace, so two managers never both pass the review count.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-order-settings:${ctx.tenantId}`);
        const before = await ensureOrderSettingsInTx(db, ctx);
        if (before.version !== input.expectedVersion) throw staleVersion('CrmOrderSettings', before.version);
        const openOrders = await countOpenOrders(db, ctx);
        if (openOrders !== input.reviewedOpenOrders) {
            throw new ConflictError('The open orders changed since you reviewed them. Review them again.', {
                reason: 'CRM_ORDER_POLICY_REVIEW_STALE',
                openOrders,
            });
        }
        if (before.orderPolicy === orderPolicy) return settingsViewInTx(db, ctx);
        const moved = await db.crmOrderSettings.updateMany({
            where: { tenantId: ctx.tenantId, version: input.expectedVersion },
            data: { orderPolicy, version: { increment: 1 }, updatedByUserId: ctx.userId },
        });
        if (moved.count === 0) throw staleVersion('CrmOrderSettings', before.version);
        await logEvent(db, ctx, {
            action: 'CRM_ORDER_POLICY_CHANGED',
            entityType: 'CrmOrderSettings',
            entityId: ctx.tenantId,
            details: 'Order policy changed',
            detailsJson: {
                category: 'custom',
                event: 'crm_order_policy_changed',
                fromPolicy: before.orderPolicy,
                toPolicy: orderPolicy,
                reviewedOpenOrders: openOrders,
            },
        });
        return settingsViewInTx(db, ctx);
    });
}
