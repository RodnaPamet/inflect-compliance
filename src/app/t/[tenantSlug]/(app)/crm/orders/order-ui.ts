/**
 * What the sales order screens share (Inflect Business P10.1b): the shapes
 * the page hands its client (dates as ISO strings, as the API returns them),
 * each status's badge tone, the list's API paths, and the open, confirm and
 * cancel bodies as the API takes them.
 *
 * Pure, so the server page, the client island and a test import the same
 * thing.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type {
    CrmSalesOrderDetail,
    CrmSalesOrderEventView,
    CrmSalesOrderOpenResult,
    CrmSalesOrderView,
} from '@/app-layer/usecases/crm/orders';
import { instantOf, type Wire } from '../quotes/quote-ui';

export type OrderWire = Wire<CrmSalesOrderView>;
export type OrderDetailWire = Wire<CrmSalesOrderDetail>;
export type OrderEventWire = Wire<CrmSalesOrderEventView>;
export type OrderOpenWire = Wire<CrmSalesOrderOpenResult>;

/** The server's statuses, channels and reasons, spelled out; a unit test holds them to the server's. */
export const ORDER_STATUS_VALUES = ['DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED'] as const;
export type OrderStatusValue = (typeof ORDER_STATUS_VALUES)[number];
export const ORDER_CHANNEL_VALUES = ['EMAIL', 'PHONE', 'IN_PERSON', 'SIGNED_DOCUMENT', 'PURCHASE_ORDER'] as const;
export const ORDER_CANCEL_REASON_VALUES = ['CUSTOMER_REQUEST', 'NOT_CONFIRMED', 'PRICE_ERROR', 'DUPLICATE', 'OTHER'] as const;

export const ORDER_STATUS_VARIANT: Record<OrderStatusValue, StatusBadgeVariant> = {
    DRAFT: 'warning',
    CONFIRMED: 'info',
    PARTIALLY_FULFILLED: 'info',
    FULFILLED: 'success',
    CANCELLED: 'neutral',
};

/** A reference or shop line, and a note: the server's limits. */
export const ORDER_REFERENCE_MAX = 100;
export const ORDER_NOTE_MAX = 2000;

/** One page of the order list: the API's default. */
export const ORDER_PAGE_SIZE = 50;

/** The list query the status filter names, read the same way on the server and in the browser. */
export function orderListQuery(raw: { status?: string | null }): { status?: OrderStatusValue } {
    const status = (ORDER_STATUS_VALUES as readonly string[]).includes(raw.status ?? '') ? (raw.status as OrderStatusValue) : undefined;
    return status ? { status } : {};
}

/** The API path of one page of the order list. */
export function orderListPath(query: ReturnType<typeof orderListQuery>, cursor?: string | null): string {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    params.set('limit', String(ORDER_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/orders?${params.toString()}`;
}

/** The page of one order: the list with its sheet open. */
export function orderPagePath(orderId: string): string {
    return `crm/orders?order=${encodeURIComponent(orderId)}`;
}

/** An opening as the API takes it: the references and the note only when typed. */
export function openOrderBody(
    draft: { customerReference: string; shopReference: string; note: string },
    revisionId: string,
    createKey: string,
): Record<string, unknown> {
    const customerReference = draft.customerReference.trim();
    const shopReference = draft.shopReference.trim();
    const note = draft.note.trim();
    return {
        revisionId,
        ...(customerReference ? { customerReference } : {}),
        ...(shopReference ? { shopReference } : {}),
        ...(note ? { note } : {}),
        createKey,
    };
}

/** A confirmation as the API takes it, or the key of what is missing. */
export function confirmOrderBody(
    draft: { channel: string | null; day: string; time: string; note: string },
    expectedVersion: number,
    commandId: string,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'channel' | 'time' } {
    if (!draft.channel) return { ok: false, missing: 'channel' };
    const confirmedAt = instantOf(draft.day, draft.time);
    if (!confirmedAt) return { ok: false, missing: 'time' };
    const note = draft.note.trim();
    return { ok: true, body: { channel: draft.channel, confirmedAt, ...(note ? { note } : {}), expectedVersion, commandId } };
}

/** A cancellation as the API takes it, or the key of what is missing. `OTHER` needs a note. */
export function cancelOrderBody(
    draft: { reasonCode: string | null; note: string },
    expectedVersion: number,
    commandId: string,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'reason' | 'note' } {
    if (!draft.reasonCode) return { ok: false, missing: 'reason' };
    const note = draft.note.trim();
    if (draft.reasonCode === 'OTHER' && !note) return { ok: false, missing: 'note' };
    return { ok: true, body: { reasonCode: draft.reasonCode, ...(note ? { note } : {}), expectedVersion, commandId } };
}

/** The message key of an event's reason, if it carries one. */
export function orderEventDetailKey(event: Pick<OrderEventWire, 'kind' | 'channel' | 'reasonCode'>): string | null {
    if (event.kind === 'CONFIRMED' && event.channel) return `crm.orders.channel.${event.channel}`;
    if (event.kind === 'CANCELLED' && event.reasonCode) return `crm.orders.cancelReason.${event.reasonCode}`;
    return null;
}

// ─── Fulfilment (P10.2b) ────────────────────────────────────────────────────

type AvailabilityLineLike = {
    state: 'FRESH' | 'STALE' | 'UNAVAILABLE' | 'NOT_LINKED' | 'UNIT_MISMATCH';
    sufficient: boolean | null;
    available: string | null;
    quantity: string;
    unitLabel: string;
    unitCode: string | null;
    productId: string | null;
};

/** The badge of a line's availability: only a fresh figure says whether there is enough. */
export function availabilityStateKey(line: Pick<AvailabilityLineLike, 'state' | 'sufficient'>): string {
    if (line.state === 'FRESH') return line.sufficient ? 'crm.orders.fulfilment.check.state.ENOUGH' : 'crm.orders.fulfilment.check.state.SHORT';
    return `crm.orders.fulfilment.check.state.${line.state}`;
}

/**
 * The sentence under a line's badge, with its values; `when` (the figure's
 * time) is filled in by the screen. A line with no figure never shows zero.
 */
export function availabilityDetail(line: AvailabilityLineLike): { key: string; values: Record<string, string> } | null {
    switch (line.state) {
        case 'FRESH':
            return {
                key: 'crm.orders.fulfilment.check.detail.FRESH',
                values: { available: line.available ?? '', quantity: line.quantity, unit: line.unitLabel },
            };
        case 'STALE':
            return { key: 'crm.orders.fulfilment.check.detail.STALE', values: { available: line.available ?? '', unit: line.unitLabel } };
        case 'UNAVAILABLE':
            return { key: 'crm.orders.fulfilment.check.detail.UNAVAILABLE', values: {} };
        case 'NOT_LINKED':
            return {
                key: line.productId ? 'crm.orders.fulfilment.check.detail.NOT_LINKED' : 'crm.orders.fulfilment.check.detail.NO_PRODUCT',
                values: {},
            };
        case 'UNIT_MISMATCH':
            return { key: 'crm.orders.fulfilment.check.detail.UNIT_MISMATCH', values: { unitCode: line.unitCode ?? '', unit: line.unitLabel } };
        default:
            return null;
    }
}

/** A movement's kind; one the stock system sent in no readable shape has none. */
export function movementKindKey(kind: 'DELIVERY' | 'RETURN' | null): string {
    return `crm.orders.fulfilment.movements.kind.${kind ?? 'UNREADABLE'}`;
}

/** How a read of the stock system's deliveries can end; a unit test holds them to the server's. */
export const STOCK_REFRESH_OUTCOME_VALUES = [
    'CAUGHT_UP',
    'MORE_TO_READ',
    'PROVIDER_FAILED',
    'UNREADABLE_SOURCE',
    'CURSOR_MOVED',
    'NO_CONNECTION',
    'CONNECTION_STOPPED',
] as const;

/** How a read of the stock system's deliveries ended, as a sentence; one not known reads as no answer. */
export function refreshOutcomeKey(outcome: string): string {
    const known: readonly string[] = STOCK_REFRESH_OUTCOME_VALUES;
    return `crm.orders.fulfilment.refresh.outcome.${known.includes(outcome) ? outcome : 'PROVIDER_FAILED'}`;
}
