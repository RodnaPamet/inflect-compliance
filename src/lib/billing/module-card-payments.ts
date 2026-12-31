/**
 * What an organization's card payments say about its module subscriptions.
 * Pure: the caller (`usecases/module-card-payments.ts`) has read the
 * customer's subscriptions from Stripe and the organization's rows, and the
 * one writer (`usecases/module-subscriptions.ts`) records what comes out.
 *
 * ═══ THE WHOLE CUSTOMER, NOT ONE EVENT ═══
 *
 * Stripe delivers events late, twice and out of order, so an event only says
 * that something of this customer's changed (#5316). What is judged here is
 * every subscription the customer has now, all but the cancelled ones. So
 * nothing depends on which event came first, and these come out right by
 * themselves:
 *
 *   - two checkouts opened at once and both paid: the customer pays for the
 *     seats of both and gets the seats of both;
 *   - CRM changed to Inflect Business in Stripe's customer portal: the one
 *     subscription now names another offer, so CRM ends and Business begins;
 *   - one of two subscriptions of the same offer cancelled: the other goes on.
 *
 * ═══ WHAT STRIPE'S STATUSES MEAN HERE ═══
 *
 *   active, trialing            paid for: use, with the seats bought
 *   past_due, unpaid, paused    a payment is owed: use through the grace, then
 *                               reading only, and no change of seats before it
 *                               is paid
 *   incomplete                  the first payment has not gone through: nothing
 *   canceled, incomplete_expired  over: as if it were not there
 *   anything else               a status this build does not know is no proof
 *                               of a payment: owed (#5082)
 *
 * ═══ ONLY WHAT WAS BOUGHT BY CARD ENDS BY CARD ═══
 *
 * A subscription the operator gave by hand has no Stripe subscription behind
 * it (`stripeSubscriptionId`), so nothing in Stripe can end it.
 */
import type { ModuleOfferId } from './module-plans';
import type { ModuleBillingEventKindId } from './module-subscription-transitions';

/** One item of a Stripe subscription: seats of one price. */
export interface CardSubscriptionItem {
    readonly priceId: string | null;
    readonly quantity: number | null;
}

/** A Stripe subscription, as far as it matters here. */
export interface CardSubscription {
    readonly id: string;
    readonly status: string;
    /** The offer the checkout wrote on it; read only where the price names none. */
    readonly namedOffer: ModuleOfferId | null;
    readonly items: readonly CardSubscriptionItem[];
}

/** The organization's row for an offer, as far as it matters here. */
export interface CardPaidRow {
    readonly offer: ModuleOfferId;
    readonly stripeSubscriptionId: string | null;
}

export interface OfferPayment {
    readonly paid: boolean;
    readonly seats: number;
    /** The subscription behind it: of several, the first of those counted. */
    readonly stripeSubscriptionId: string;
}

/** A billing event the writer is to record, in this order. */
export interface CardPaymentEvent {
    readonly offer: ModuleOfferId;
    readonly kind: Extract<ModuleBillingEventKindId, 'ACTIVATED' | 'PAYMENT_FAILED' | 'ENDED'>;
    /** The seats bought, on ACTIVATED alone. */
    readonly seats?: number;
    /** What stands behind the offer after it; `null` once nothing does. */
    readonly stripeSubscriptionId: string | null;
}

export interface CardPaymentReading {
    readonly events: CardPaymentEvent[];
    /** Subscriptions with an item that names no offer: somebody pays, and nothing came of it. */
    readonly unnamed: string[];
}

const PAID: readonly string[] = ['active', 'trialing'];
const NOTHING_TO_READ: readonly string[] = ['incomplete', 'incomplete_expired', 'canceled'];

/**
 * The offer an item is a seat of. Its price says it. At a price that is not
 * configured (the seat's price before it was raised) the row that the
 * subscription already stands behind says it, and then what the checkout wrote
 * on it: that may be older than a change of plan in the portal. Both are of the
 * whole subscription, so they answer only for one with a single item.
 */
function offerOfItem(
    sub: CardSubscription,
    item: CardSubscriptionItem,
    rows: readonly CardPaidRow[],
    offerOfPrice: (priceId: string) => ModuleOfferId | null,
): ModuleOfferId | null {
    const priced = item.priceId === null ? null : offerOfPrice(item.priceId);
    if (priced !== null || sub.items.length !== 1) return priced;
    return rows.find((r) => r.stripeSubscriptionId === sub.id)?.offer ?? sub.namedOffer;
}

/** What the customer pays for now, by offer, and what of it names none. */
export function offerPaymentsOf(
    subs: readonly CardSubscription[],
    rows: readonly CardPaidRow[],
    offerOfPrice: (priceId: string) => ModuleOfferId | null,
): { readonly payments: ReadonlyMap<ModuleOfferId, OfferPayment>; readonly unnamed: string[] } {
    const payments = new Map<ModuleOfferId, OfferPayment>();
    const unnamed = new Set<string>();
    for (const sub of subs) {
        if (NOTHING_TO_READ.includes(sub.status)) continue;
        const paid = PAID.includes(sub.status);
        for (const item of sub.items) {
            const offer = offerOfItem(sub, item, rows, offerOfPrice);
            if (offer === null) {
                unnamed.add(sub.id);
                continue;
            }
            const seats = item.quantity ?? 0;
            if (seats < 1) continue;
            const soFar = payments.get(offer);
            if (soFar === undefined || (paid && !soFar.paid)) {
                payments.set(offer, { paid, seats, stripeSubscriptionId: sub.id });
            } else if (paid === soFar.paid) {
                payments.set(offer, { ...soFar, seats: soFar.seats + seats });
            }
        }
    }
    return { payments, unnamed: [...unnamed] };
}

/**
 * The events that bring the organization's subscriptions to what its card
 * pays for. Each states the whole of an offer, also where nothing changed: the
 * writer then notes how new the knowledge is, and an older reading that
 * arrives after it changes nothing.
 *
 * What ended comes first. An offer that shares a module with one that ends is
 * judged against it, and must be the later of the two.
 */
export function cardPaymentEvents(
    subs: readonly CardSubscription[],
    rows: readonly CardPaidRow[],
    offerOfPrice: (priceId: string) => ModuleOfferId | null,
): CardPaymentReading {
    const { payments, unnamed } = offerPaymentsOf(subs, rows, offerOfPrice);
    const ended = rows
        .filter((r) => r.stripeSubscriptionId !== null && !payments.has(r.offer))
        .map((r): CardPaymentEvent => ({ offer: r.offer, kind: 'ENDED', stripeSubscriptionId: null }));
    const running = [...payments].map(
        ([offer, p]): CardPaymentEvent =>
            p.paid
                ? { offer, kind: 'ACTIVATED', seats: p.seats, stripeSubscriptionId: p.stripeSubscriptionId }
                : { offer, kind: 'PAYMENT_FAILED', stripeSubscriptionId: p.stripeSubscriptionId },
    );
    return { events: [...ended, ...running], unnamed };
}
