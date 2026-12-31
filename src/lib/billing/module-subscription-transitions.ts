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
 *                      any subscription → REFUSED TRIAL_ALREADY_USED (on
 *                                         any offer sharing a module, P12.H)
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
 *   PAYMENT_UNCERTAIN  any subscription → the same status, the payment HELD
 *                                         from the event (P12.2b)
 *
 * A suspension is the operator's, and a card neither lifts nor ends it: Stripe
 * goes on charging and reports it every month. From `STRIPE`, ACTIVATED moves a
 * suspended subscription's seats and leaves it suspended, and PAYMENT_SUCCEEDED
 * and ENDED are IGNORED. Nor does another offer get round it: one that shares a
 * module with a suspended subscription and that a card begins is SUSPENDED from
 * the start (`suspendedOnSharedModule`), or an owner would lift the suspension by
 * changing CRM to Business in Stripe's portal.
 *
 * With no subscription, only TRIAL_STARTED and ACTIVATED create one; any
 * other kind is REFUSED NO_SUBSCRIPTION. An event more than
 * `FUTURE_SKEW_MS` ahead of the server's clock is REFUSED FROM_THE_FUTURE:
 * once accepted it would make every real event after it stale.
 *
 * ═══ A HELD PAYMENT (P12.2b) ═══
 *
 * A payment whose result the provider could not confirm holds the
 * subscription (`paymentHeldSince`) until the platform operator reconciles
 * it. The hold changes nothing anybody holds now: a live subscription keeps
 * its status, so a module in use stays in use. What it stops is any event
 * that would give more: while held, an event that would make the
 * subscription ACTIVE from another status, or raise its seats (`raises`), is
 * REFUSED PAYMENT_HELD, whoever sends it, the operator's own ACTIVATED
 * included. Events that give less (a failed payment, a suspension, an end,
 * fewer seats) still apply, and the hold stays through them.
 *
 * Only the operator's PAYMENT_SUCCEEDED or PAYMENT_FAILED
 * (`RECONCILING_PROVIDER`) ends a hold: the event applies as it would have
 * without the hold, and the hold is cleared in the same write, so it is
 * APPLIED even where the status does not move. A provider's own later
 * success is refused like any raise: whether the uncertain payment was taken
 * is the reconciliation's to say, not the next event's. A trigger holds the
 * same lines for every writer.
 *
 * The doubt is about the hold's modules, not only its row. While another of
 * the organization's subscriptions whose offer shares a module with this one
 * holds a payment (`heldOnSharedModule`), this one may not give more either,
 * and may not be created: a Business trial must not reopen ERP while ERP's
 * payment is in doubt. That is REFUSED PAYMENT_HELD_FOR_MODULE, except for
 * the operator's payment result, which is the reconciler's to send. An offer
 * that shares no module (CRM beside a held ERP) is not touched.
 *
 * ═══ A MODULE IS STARTED ONCE (P12.H) ═══
 *
 * Order and trials are about modules, not only offers. Before P12.H an event
 * that created a subscription was judged against its own offer alone, so a
 * Business subscription ended in a downgrade to CRM did not stop an ERP
 * subscription from being created: a late ERP activation that happened
 * before the downgrade, or a second trial, silently gave ERP back. Now, when
 * another of the organization's subscriptions shares a module with the offer
 * (`sharedOfferLastEventAt`, the latest event any of them has seen), an
 * event that would create this one is:
 *
 *   - REFUSED TRIAL_ALREADY_USED when it is a trial: a module is tried once,
 *     the rule the owner's own trial already asks (`moduleTrialRefusal`);
 *   - STALE OLDER_THAN_SHARED_OFFER_EVENT when it happened no later than that
 *     event: it predates what the organization's subscriptions have since
 *     said about the module, so it cannot bring the module back.
 *
 * An activation that happens after it still creates the subscription: buying
 * ERP again after a downgrade is a new purchase. The held-payment refusal
 * above is asked first, so a doubt about a payment is named as one.
 */
import {
    MODULE_PLAN_BOUNDS,
    MODULE_PLAN_DEFAULTS,
    OFFER_MODULES,
    type ModuleOfferId,
    type ModuleSubscriptionStatusId,
} from './module-plans';

export const MODULE_BILLING_EVENT_KINDS = [
    'TRIAL_STARTED',
    'ACTIVATED',
    'PAYMENT_FAILED',
    'PAYMENT_SUCCEEDED',
    'PAYMENT_UNCERTAIN',
    'SEATS_CHANGED',
    'SUSPENDED',
    'ENDED',
] as const;
export type ModuleBillingEventKindId = (typeof MODULE_BILLING_EVENT_KINDS)[number];

/** The one provider whose payment result ends a hold: the platform operator, reconciling. */
export const RECONCILING_PROVIDER = 'OPERATOR' as const;

/** The provider that reports what a card paid. It never lifts a suspension. */
export const CARD_PROVIDER = 'STRIPE' as const;

/** How far ahead of the server's clock an event may claim to have happened. */
export const FUTURE_SKEW_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ModuleBillingEventFacts {
    readonly kind: ModuleBillingEventKindId;
    /** Who reports it. Only `RECONCILING_PROVIDER` ends a held payment; absent is not it. */
    readonly provider?: string;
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
    /** When a payment whose result is not known was reported; `null` when none is held. */
    readonly paymentHeldSince: Date | null;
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
    readonly paymentHeldSince: Date | null;
}

export type ModuleBillingRefusal =
    | 'FROM_THE_FUTURE'
    | 'NO_SUBSCRIPTION'
    | 'TRIAL_ALREADY_USED'
    | 'PAYMENT_HELD'
    | 'PAYMENT_HELD_FOR_MODULE'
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
    | 'SEATS_UNCHANGED'
    | 'ALREADY_HELD';

export type ModuleBillingPlan =
    /** The state moves; `create` when there was no subscription. */
    | { readonly outcome: 'APPLIED'; readonly create: boolean; readonly next: ModuleSubscriptionState }
    /** Observed: the state stays, `lastEventAt` moves. */
    | { readonly outcome: 'IGNORED'; readonly code: ModuleBillingIgnoreReason; readonly next: ModuleSubscriptionState }
    /**
     * No later than the last event seen, by this subscription or (for an
     * event that would create it) by one sharing a module: nothing is written.
     */
    | { readonly outcome: 'STALE'; readonly code: 'OLDER_THAN_LAST_EVENT' | 'OLDER_THAN_SHARED_OFFER_EVENT' }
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
        paymentHeldSince: c.paymentHeldSince,
    };
}

function active(seats: number | null, paymentHeldSince: Date | null): ModuleSubscriptionState {
    return { status: 'ACTIVE', seats, trialEndsAt: null, graceEndsAt: null, endedAt: null, exportUntil: null, paymentHeldSince };
}

/** Whether `next` gives more than `current`: ACTIVE from another status, or more seats (`null` is unlimited). */
export function raises(
    current: { readonly status: string; readonly seats: number | null },
    next: Pick<ModuleSubscriptionState, 'status' | 'seats'>,
): boolean {
    if (next.status === 'ACTIVE' && current.status !== 'ACTIVE') return true;
    if (current.seats === null) return false;
    return next.seats === null || next.seats > current.seats;
}

/** Whether the event is the operator's reconciliation of a held payment. */
function reconciles(e: ModuleBillingEventFacts): boolean {
    return e.provider === RECONCILING_PROVIDER && (e.kind === 'PAYMENT_SUCCEEDED' || e.kind === 'PAYMENT_FAILED');
}

/**
 * The hold's rules over a plan made as if nothing were held: the operator's
 * reconciliation clears it, anything else that would give more is refused,
 * and everything else keeps it.
 */
function underHold(current: CurrentModuleSubscription, e: ModuleBillingEventFacts, plan: ModuleBillingPlan): ModuleBillingPlan {
    if (current.paymentHeldSince === null) return plan;
    if (plan.outcome === 'STALE' || plan.outcome === 'REFUSED') return plan;
    if (reconciles(e)) return { outcome: 'APPLIED', create: false, next: { ...plan.next, paymentHeldSince: null } };
    if (plan.outcome === 'APPLIED' && raises(current, plan.next)) return { outcome: 'REFUSED', code: 'PAYMENT_HELD' };
    return plan;
}

/** What the writer knows of the organization's other subscriptions. */
export interface ModuleBillingContext {
    /** Another subscription whose offer shares a module with this one holds a payment. */
    readonly heldOnSharedModule?: boolean;
    /** Another subscription whose offer shares a module with this one is suspended. */
    readonly suspendedOnSharedModule?: boolean;
    /**
     * The latest event seen by any other subscription whose offer shares a
     * module with this one, in any status; `null` or absent when there is none.
     */
    readonly sharedOfferLastEventAt?: Date | null;
}

/** One of the organization's other subscriptions, as the context reads it. */
export interface OtherModuleSubscription {
    readonly offer: string;
    readonly status?: string;
    readonly paymentHeldSince: Date | null;
    readonly lastEventAt: Date;
}

/**
 * The context of an event on `offer`, from the organization's other
 * subscriptions: the writer's one rule, which a fold of the event log asks too.
 */
export function billingContextOf(offer: ModuleOfferId, others: readonly OtherModuleSubscription[]): ModuleBillingContext {
    const modules = OFFER_MODULES[offer];
    const sharing = others.filter(
        (o) => o.offer !== offer && (OFFER_MODULES[o.offer as ModuleOfferId] ?? []).some((m) => modules.includes(m)),
    );
    const latest = sharing.reduce<Date | null>(
        (at, o) => (at === null || o.lastEventAt.getTime() > at.getTime() ? o.lastEventAt : at),
        null,
    );
    return {
        heldOnSharedModule: sharing.some((o) => o.paymentHeldSince !== null),
        suspendedOnSharedModule: sharing.some((o) => o.status === 'SUSPENDED'),
        sharedOfferLastEventAt: latest,
    };
}

export function planModuleBillingEvent(
    current: CurrentModuleSubscription | null,
    e: ModuleBillingEventFacts,
    now: Date,
    context: ModuleBillingContext = {},
): ModuleBillingPlan {
    const plan = planOwn(current, e, now);
    if (plan.outcome !== 'APPLIED') return plan;
    if (context.heldOnSharedModule === true && !reconciles(e) && (current === null || raises(current, plan.next))) {
        return { outcome: 'REFUSED', code: 'PAYMENT_HELD_FOR_MODULE' };
    }
    const shared = context.sharedOfferLastEventAt ?? null;
    if (current === null && shared !== null) {
        if (e.kind === 'TRIAL_STARTED') return { outcome: 'REFUSED', code: 'TRIAL_ALREADY_USED' };
        if (e.occurredAt.getTime() <= shared.getTime()) return { outcome: 'STALE', code: 'OLDER_THAN_SHARED_OFFER_EVENT' };
    }
    // A failed payment's return is no beginning: the operator let that plan run beside the suspended one.
    const begins = plan.next.status === 'ACTIVE' && (current === null || current.status === 'ENDED' || current.status === 'TRIALING');
    if (context.suspendedOnSharedModule === true && e.provider === CARD_PROVIDER && begins) {
        return { ...plan, next: { ...plan.next, status: 'SUSPENDED' } };
    }
    return plan;
}

/** The event's effect on this subscription alone, its own hold included. */
function planOwn(current: CurrentModuleSubscription | null, e: ModuleBillingEventFacts, now: Date): ModuleBillingPlan {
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
                    paymentHeldSince: null,
                },
            };
        }
        if (e.kind === 'ACTIVATED') return { outcome: 'APPLIED', create: true, next: active(e.seats ?? null, null) };
        return { outcome: 'REFUSED', code: 'NO_SUBSCRIPTION' };
    }

    if (e.occurredAt.getTime() <= current.lastEventAt.getTime()) {
        return { outcome: 'STALE', code: 'OLDER_THAN_LAST_EVENT' };
    }
    if (!KNOWN.includes(current.status)) return { outcome: 'REFUSED', code: 'UNKNOWN_STATUS' };

    return underHold(current, e, planOnSubscription(current, e));
}

/** The event's effect on a subscription that exists, known and older than the event, before the hold's rules. */
function planOnSubscription(current: CurrentModuleSubscription, e: ModuleBillingEventFacts): ModuleBillingPlan {
    const now0 = stateOf(current);
    const held = current.paymentHeldSince;
    const applied = (next: ModuleSubscriptionState): ModuleBillingPlan => ({ outcome: 'APPLIED', create: false, next });
    const ignored = (code: ModuleBillingIgnoreReason): ModuleBillingPlan => ({ outcome: 'IGNORED', code, next: now0 });

    switch (e.kind) {
        case 'TRIAL_STARTED':
            return { outcome: 'REFUSED', code: 'TRIAL_ALREADY_USED' };
        case 'ACTIVATED':
            if (current.status === 'SUSPENDED' && e.provider === CARD_PROVIDER) {
                return e.seats === undefined || e.seats === current.seats
                    ? ignored('ALREADY_SUSPENDED')
                    : applied({ ...now0, seats: e.seats });
            }
            if (current.status === 'ACTIVE' && (e.seats === undefined || e.seats === current.seats)) {
                return ignored('ALREADY_ACTIVE');
            }
            return applied(active(e.seats === undefined ? current.seats : e.seats, held));
        case 'PAYMENT_FAILED':
            if (current.status === 'ACTIVE') {
                return applied({
                    ...active(current.seats, held),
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
            if (current.status === 'SUSPENDED' && e.provider === CARD_PROVIDER) return ignored('ALREADY_SUSPENDED');
            return applied(active(current.seats, held));
        case 'PAYMENT_UNCERTAIN':
            if (held !== null) return ignored('ALREADY_HELD');
            return applied({ ...now0, paymentHeldSince: e.occurredAt });
        case 'SEATS_CHANGED':
            if (e.seats === undefined) return { outcome: 'REFUSED', code: 'SEATS_MISSING' };
            if (current.status === 'ENDED') return ignored('ALREADY_ENDED');
            if (e.seats === current.seats) return ignored('SEATS_UNCHANGED');
            return applied({ ...now0, seats: e.seats });
        case 'SUSPENDED':
            if (current.status === 'SUSPENDED') return ignored('ALREADY_SUSPENDED');
            if (current.status === 'ENDED') return ignored('ALREADY_ENDED');
            return applied({ ...active(current.seats, held), status: 'SUSPENDED' });
        case 'ENDED': {
            if (current.status === 'ENDED') return ignored('ALREADY_ENDED');
            if (current.status === 'SUSPENDED' && e.provider === CARD_PROVIDER) return ignored('ALREADY_SUSPENDED');
            const days = e.exitWindowDays ?? MODULE_PLAN_DEFAULTS.exitWindowDays;
            return applied({
                status: 'ENDED',
                seats: current.seats,
                trialEndsAt: null,
                graceEndsAt: null,
                endedAt: e.occurredAt,
                exportUntil: addDays(e.occurredAt, days),
                paymentHeldSince: held,
            });
        }
        default:
            return { outcome: 'REFUSED', code: 'UNKNOWN_KIND' };
    }
}
