/**
 * Pure helpers for CRM's order policy (Inflect Business P10.1b): the wire
 * shape the settings read answers, and the body the settings route takes.
 * No React, so each is unit-tested on its own.
 */

/** The server's policies, spelled out; a unit test holds them to the server's. */
export const ORDER_POLICY_VALUES = ['DIRECT', 'ORDER_REQUIRED'] as const;
export type OrderPolicyValue = (typeof ORDER_POLICY_VALUES)[number];

export interface OrderSettings {
    orderPolicy: OrderPolicyValue;
    /** The version every save names; a stale one is refused with 409. */
    version: number;
    updatedAt: string;
    /** The workspace's orders still open, which the person reviews before a change. */
    openOrders: number;
}

/** A server view (dates as `Date`) as the route answers it (dates as text). */
export function orderSettingsOf(view: Omit<OrderSettings, 'updatedAt'> & { updatedAt: Date | string }): OrderSettings {
    return {
        orderPolicy: view.orderPolicy,
        version: view.version,
        updatedAt: view.updatedAt instanceof Date ? view.updatedAt.toISOString() : view.updatedAt,
        openOrders: view.openOrders,
    };
}

/**
 * The order policy as the API takes it, or the key of what is missing: the
 * person reviewed the open orders the page showed, and the body names that
 * count, so the server refuses the change when it moved since.
 */
export function orderSettingsBody(
    draft: { orderPolicy: OrderPolicyValue; reviewed: boolean },
    settings: Pick<OrderSettings, 'orderPolicy' | 'version' | 'openOrders'>,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'nothing' | 'review' } {
    if (draft.orderPolicy === settings.orderPolicy) return { ok: false, missing: 'nothing' };
    if (!draft.reviewed) return { ok: false, missing: 'review' };
    return { ok: true, body: { orderPolicy: draft.orderPolicy, expectedVersion: settings.version, reviewedOpenOrders: settings.openOrders } };
}
