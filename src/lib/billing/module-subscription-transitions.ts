/**
 * What one module billing event does to an organization's subscription to an
 * offer (Inflect Business P12.1a). Pure: the one writer
 * (`usecases/module-subscriptions.ts`) reads the subscription under the
 * organization's lock, asks this planner, and writes what it says.
 *
 * ═══ ORDER IS THE EVENT'S, NOT THE DELIVERY'S ═══
 *
 * A provider delivers events late, twice and out of order. Each event names
 * when it happened (`occurredAt`), and a subscription records the latest
 * event it has seen (`lastEventAt`). An event no later than that is STALE and
 * changes nothing, so an upgrade replayed after a downgrade can never bring
 * the downgraded right back. Every event that is not stale or refused moves
 * `lastEventAt`, including one that leaves the state as it was (IGNORED):
 * seeing a later "payment succeeded" on an active subscription still means an
 * older "payment failed" must not apply. A trigger holds the same rule for
 * every writer (`organization_module_subscription_forward_only`).
 *
 * ═══ THE TRANSITIONS ═══
 *
 *   TRIAL_STARTED      no subscription  → TRIALING (trial, then grace)
 *                      any subscription → REFUSED TRIAL_ALREADY_USED
 *   ACTIVATED          anything         → ACTIVE (a reactivation clears
 *                                         every date; seats as given, else kept)
 *   PAYMENT_FAILED     ACTIVE           → PAST_DUE, grace from the event
 *                      PAST_DUE         → IGNORED (the first grace stands)
 *   PAYMENT_SUCCEEDED  TRIALING, PAST_DUE, SUSPENDED → ACTIVE
 *                      ENDED            → IGNORED (an ended subscription is
 *                                         reactivated by ACTIVATED alone)
 *   SEATS_CHANGED      any live status  → the same status, the new seats
 *   SUSPENDED          any live status  → SUSPENDED (read-only)
 *   ENDED              any live status  → ENDED, the exit window from the event
 *
 * With no subscription, only TRIAL_STARTED and ACTIVATED create one; any
 * other kind is REFUSED NO_SUBSCRIPTION. An event more than
 * `FUTURE_SKEW_MS` ahead of the server's clock is REFUSED FROM_THE_FUTURE:
 * once accepted it would make every real event after it stale.
 */
import {
    MODULE_PLAN_BOUNDS,
    MODULE_PLAN_DEFAULTS,
    type ModuleSubscriptionStatusId,
} from './module-plans';

export const MODULE_BILLING_EVENT_KINDS = [
    'TRIAL_STARTED',
    'ACTIVATED',
    'PAYMENT_FAILED',
    'PAYMENT_SUCCEEDED',
    'SEATS_CHANGED',
    'SUSPENDED',
    'ENDED',
] as const;
export type ModuleBillingEventKindId = (typeof MODULE_BILLING_EVENT_KINDS)[number];

/** How far ahead of the server's clock an event may claim to have happened. */
export const FUTURE_SKEW_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ModuleBillingEventFacts {
    readonly kind: ModuleBillingEventKindId;
    readonly occurredAt: Date;
    /** Seats bought: a number, `null` for no limit, `undefined` when the event says nothing of seats. */
    readonly seats?: number | null;
    readonly trialDays?: number | null;
    readonly graceDays?: number | null;
    readonly exitWindowDays?: number | null;
}

export interface CurrentModuleSubscription {
    readonly status: ModuleSubscriptionStatusId | string;
    readonly seats: number | null;
    readonly trialEndsAt: Date | null;
    readonly graceEndsAt: Date | null;
    readonly endedAt: Date | null;
    readonly exportUntil: Date | null;
    readonly lastEventAt: Date;
}

/** The subscription's state after an event, as stored. */
export interface ModuleSubscriptionState {
    readonly status: ModuleSubscriptionStatusId;
    readonly seats: number | null;
    readonly trialEndsAt: Date | null;
    readonly graceEndsAt: Date | null;
    readonly endedAt: Date | null;
    readonly exportUntil: Date | null;
}

export type ModuleBillingRefusal =
    | 'FROM_THE_FUTURE'
    | 'NO_SUBSCRIPTION'
    | 'TRIAL_ALREADY_USED'
    | 'SEATS_MISSING'
    | 'OUT_OF_BOUNDS'
    | 'UNKNOWN_STATUS'
    | 'UNKNOWN_KIND';

export type ModuleBillingIgnoreReason =
    | 'ALREADY_ACTIVE'
    | 'ALREADY_PAST_DUE'
    | 'ALREADY_SUSPENDED'
    | 'ALREADY_ENDED'
    | 'NOT_BILLED_YET'
    | 'NOT_BILLED_WHILE_SUSPENDED'
    | 'ENDED_NEEDS_ACTIVATION'
    | 'SEATS_UNCHANGED';

export type ModuleBillingPlan =
    /** The state moves; `create` when there was no subscription. */
    | { readonly outcome: 'APPLIED'; readonly create: boolean; readonly next: ModuleSubscriptionState }
    /** Observed: the state stays, `lastEventAt` moves. */
    | { readonly outcome: 'IGNORED'; readonly code: ModuleBillingIgnoreReason; readonly next: ModuleSubscriptionState }
    /** No later than the last event seen: nothing is written to the subscription. */
    | { readonly outcome: 'STALE'; readonly code: 'OLDER_THAN_LAST_EVENT' }
    /** Not a valid event for this subscription: nothing is written to it. */
    | { readonly outcome: 'REFUSED'; readonly code: ModuleBillingRefusal };

function addDays(at: Date, days: number): Date {
    return new Date(at.getTime() + days * DAY_MS);
}

function within(value: number | null | undefined, bound: { min: number; max: number }): boolean {
    return value === null || value === undefined || (Number.isInteger(value) && value >= bound.min && value <= bound.max);
}

/** Whether the event's own lengths and seats keep the catalogue's bounds. */
export function eventWithinBounds(e: ModuleBillingEventFacts): boolean {
    return (
        within(e.trialDays, MODULE_PLAN_BOUNDS.trialDays) &&
        within(e.graceDays, MODULE_PLAN_BOUNDS.graceDays) &&
        within(e.exitWindowDays, MODULE_PLAN_BOUNDS.exitWindowDays) &&
        within(e.seats, MODULE_PLAN_BOUNDS.seats)
    );
}

const LIVE: readonly string[] = ['TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED'];
const KNOWN: readonly string[] = [...LIVE, 'ENDED'];

function stateOf(c: CurrentModuleSubscription): ModuleSubscriptionState {
    return {
        status: c.status as ModuleSubscriptionStatusId,
        seats: c.seats,
        trialEndsAt: c.trialEndsAt,
        graceEndsAt: c.graceEndsAt,
        endedAt: c.endedAt,
        exportUntil: c.exportUntil,
    };
}

function active(seats: number | null): ModuleSubscriptionState {
    return { status: 'ACTIVE', seats, trialEndsAt: null, graceEndsAt: null, endedAt: null, exportUntil: null };
}

export function planModuleBillingEvent(
    current: CurrentModuleSubscription | null,
    e: ModuleBillingEventFacts,
    now: Date,
): ModuleBillingPlan {
    if (e.occurredAt.getTime() > now.getTime() + FUTURE_SKEW_MS) return { outcome: 'REFUSED', code: 'FROM_THE_FUTURE' };
    if (!eventWithinBounds(e)) return { outcome: 'REFUSED', code: 'OUT_OF_BOUNDS' };

    if (current === null) {
        if (e.kind === 'TRIAL_STARTED') {
            const trialEndsAt = addDays(e.occurredAt, e.trialDays ?? MODULE_PLAN_DEFAULTS.trialDays);
            return {
                outcome: 'APPLIED',
                create: true,
                next: {
                    status: 'TRIALING',
                    seats: e.seats ?? null,
                    trialEndsAt,
                    graceEndsAt: addDays(trialEndsAt, e.graceDays ?? MODULE_PLAN_DEFAULTS.graceDays),
                    endedAt: null,
                    exportUntil: null,
                },
            };
        }
        if (e.kind === 'ACTIVATED') return { outcome: 'APPLIED', create: true, next: active(e.seats ?? null) };
        return { outcome: 'REFUSED', code: 'NO_SUBSCRIPTION' };
    }

    if (e.occurredAt.getTime() <= current.lastEventAt.getTime()) {
        return { outcome: 'STALE', code: 'OLDER_THAN_LAST_EVENT' };
    }
    if (!KNOWN.includes(current.status)) return { outcome: 'REFUSED', code: 'UNKNOWN_STATUS' };

    const now0 = stateOf(current);
    const applied = (next: ModuleSubscriptionState): ModuleBillingPlan => ({ outcome: 'APPLIED', create: false, next });
    const ignored = (code: ModuleBillingIgnoreReason): ModuleBillingPlan => ({ outcome: 'IGNORED', code, next: now0 });

    switch (e.kind) {
        case 'TRIAL_STARTED':
            return { outcome: 'REFUSED', code: 'TRIAL_ALREADY_USED' };
        case 'ACTIVATED':
            if (current.status === 'ACTIVE' && (e.seats === undefined || e.seats === current.seats)) {
                return ignored('ALREADY_ACTIVE');
            }
            return applied(active(e.seats === undefined ? current.seats : e.seats));
        case 'PAYMENT_FAILED':
            if (current.status === 'ACTIVE') {
                return applied({
                    ...active(current.seats),
                    status: 'PAST_DUE',
                    graceEndsAt: addDays(e.occurredAt, e.graceDays ?? MODULE_PLAN_DEFAULTS.graceDays),
                });
            }
            if (current.status === 'PAST_DUE') return ignored('ALREADY_PAST_DUE');
            if (current.status === 'TRIALING') return ignored('NOT_BILLED_YET');
            if (current.status === 'SUSPENDED') return ignored('NOT_BILLED_WHILE_SUSPENDED');
            return ignored('ALREADY_ENDED');
        case 'PAYMENT_SUCCEEDED':
            if (current.status === 'ACTIVE') return ignored('ALREADY_ACTIVE');
            if (current.status === 'ENDED') return ignored('ENDED_NEEDS_ACTIVATION');
            return applied(active(current.seats));
        case 'SEATS_CHANGED':
            if (e.seats === undefined) return { outcome: 'REFUSED', code: 'SEATS_MISSING' };
            if (current.status === 'ENDED') return ignored('ALREADY_ENDED');
            if (e.seats === current.seats) return ignored('SEATS_UNCHANGED');
            return applied({ ...now0, seats: e.seats });
        case 'SUSPENDED':
            if (current.status === 'SUSPENDED') return ignored('ALREADY_SUSPENDED');
            if (current.status === 'ENDED') return ignored('ALREADY_ENDED');
            return applied({ ...active(current.seats), status: 'SUSPENDED' });
        case 'ENDED': {
            if (current.status === 'ENDED') return ignored('ALREADY_ENDED');
            const days = e.exitWindowDays ?? MODULE_PLAN_DEFAULTS.exitWindowDays;
            return applied({
                status: 'ENDED',
                seats: current.seats,
                trialEndsAt: null,
                graceEndsAt: null,
                endedAt: e.occurredAt,
                exportUntil: addDays(e.occurredAt, days),
            });
        }
        default:
            return { outcome: 'REFUSED', code: 'UNKNOWN_KIND' };
    }
}
