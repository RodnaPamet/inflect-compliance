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
 * ═══ WHAT THE OPERATOR DECIDED STAYS ═══
 *
 * A subscription the operator gave by hand has no Stripe subscription behind
 * it (`stripeSubscriptionId`), so nothing in Stripe can end it, and no payment
 * takes it over: an owner who changes CRM to ERP in the portal, where the
 * operator gave ERP with fifty seats, would otherwise be left with their three,
 * and with none once the card stops. Nor does a payment bring back what the
 * operator ended while the card went on, also not once the owner has changed the
 * plan in the portal: the same Stripe subscription asks for it. Both are payments
 * for nothing, and so named to the operator (`PaidForNothing`), who settles them
 * in Stripe.
 *
 * ═══ A PLAN THAT BEGINS OWED ═══
 *
 * A subscription that was never paid is `incomplete`, which is nothing. One that
 * is owed was paid before: by its first months here, or as another offer, when a
 * change of plan in the portal was charged and the card declined. Where nothing
 * stands here for it yet it is recorded as begun and then unpaid, so its people
 * have the same days of grace as anybody's.
 *
 * The days belong to the debt, not to the offer. An owner who owes already and
 * then changes the plan has what is left of them, and no more seats than before:
 * a change every week would otherwise be use without paying.
 */
import { isSoldOffer, type ModuleOfferId } from './module-plans';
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
    readonly status: string;
    /** Who sent its last event. */
    readonly provider: string;
    readonly stripeSubscriptionId: string | null;
    readonly seats: number | null;
    /** While a payment is owed: until when its people keep full use. */
    readonly graceEndsAt: Date | null;
}

/**
 * A payment that gives nothing here, for an operator to settle:
 *
 *   NAMES_NO_OFFER  the price is no offer's, and nothing on the subscription says which
 *   NOT_SOLD        the offer has a price in Stripe and is not on sale here
 *   GIVEN_BY_HAND   the operator gave the same plan, which stands as it is
 *   ENDED_BY_HAND   the operator ended the plan, and the card goes on paying
 *   NOT_GRANTED     the organization was never granted a module of it
 *   REFUSED         the writer refused it, for a payment held on a shared module
 */
export interface PaidForNothing {
    readonly stripeSubscriptionId: string;
    readonly offer: ModuleOfferId | null;
    readonly why: 'NAMES_NO_OFFER' | 'NOT_SOLD' | 'GIVEN_BY_HAND' | 'ENDED_BY_HAND' | 'NOT_GRANTED' | 'REFUSED';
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
    /** On PAYMENT_FAILED, for a debt that is older than the plan: the whole days left. Without it the days of every plan. */
    readonly graceDays?: number;
    /** What stands behind the offer after it; `null` once nothing does. */
    readonly stripeSubscriptionId: string | null;
}

export interface CardPaymentReading {
    readonly events: CardPaymentEvent[];
    readonly paidForNothing: PaidForNothing[];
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

const GIVEN: readonly string[] = ['ACTIVE', 'PAST_DUE', 'SUSPENDED'];
/** The providers of the operator's own events. The lifecycle job ends what is owed too long, which a payment brings back. */
const BY_HAND: readonly string[] = ['OPERATOR', 'SANDBOX'];

const endedByHand = (row: CardPaidRow): boolean => row.status === 'ENDED' && BY_HAND.includes(row.provider);

const DAY = 24 * 60 * 60 * 1000;

/**
 * What a plan that begins owed begins with: a failed payment opens no plan that
 * more is known of. Paid until this reading, the Stripe subscription has the
 * days of every plan. Owed already under the offer it was changed from, it has
 * those that are left, rounded down so that no number of changes makes them
 * more. Anything else is a debt nobody can date (the plan before it has ended,
 * or stood under one given by hand): it has no days, and its modules are read
 * only until it is paid. The seats are never more than were paid for.
 */
function debtOf(p: OfferPayment, rows: readonly CardPaidRow[], now: Date): { readonly graceDays?: number; readonly seats: number } {
    const holders = rows.filter((r) => r.stripeSubscriptionId === p.stripeSubscriptionId);
    const seats = Math.min(p.seats, ...holders.map((r) => r.seats ?? p.seats));
    if (holders.some((r) => r.status === 'ACTIVE')) return { seats };
    const until = holders.find((r) => r.status === 'PAST_DUE')?.graceEndsAt?.getTime() ?? 0;
    return { seats, graceDays: Math.max(0, Math.floor((until - now.getTime()) / DAY)) };
}

/** What an offer that is paid for, or owed, makes of the organization's row for it. */
function readingOf(offer: ModuleOfferId, p: OfferPayment, rows: readonly CardPaidRow[], left: readonly CardPaidRow[], now: Date): CardPaymentEvent[] | PaidForNothing['why'] {
    const row = rows.find((r) => r.offer === offer);
    if (!isSoldOffer(offer)) return 'NOT_SOLD';
    const { stripeSubscriptionId, seats } = p;
    const stands = row !== undefined && GIVEN.includes(row.status);
    const behind = row?.stripeSubscriptionId === stripeSubscriptionId;
    if (stands && row.stripeSubscriptionId === null) return 'GIVEN_BY_HAND';
    // A plan that this subscription pays for already is its own, whatever else it paid for once.
    const before = stands && behind ? [] : [...(row === undefined ? [] : [row]), ...left];
    if (before.some((r) => r.stripeSubscriptionId === stripeSubscriptionId && endedByHand(r))) return 'ENDED_BY_HAND';
    const begun: CardPaymentEvent = { offer, kind: 'ACTIVATED', seats, stripeSubscriptionId };
    if (p.paid) return [begun];
    const owed: CardPaymentEvent = { offer, kind: 'PAYMENT_FAILED', stripeSubscriptionId };
    // Where a card stands behind the plan the days are the plan's, also when another of its subscriptions is the one still owed.
    if (stands || behind) return [owed];
    const debt = debtOf(p, rows, now);
    return [{ ...begun, seats: debt.seats }, { ...owed, ...(debt.graceDays !== undefined && { graceDays: debt.graceDays }) }];
}

/**
 * The events that bring the organization's subscriptions to what its card
 * pays for. Each states the whole of an offer, also where nothing changed: the
 * writer then notes how new the knowledge is, and an older reading that
 * arrives after it changes nothing.
 *
 * What ended comes first. An offer that shares a module with one that ends is
 * judged against it, and must be the later of the two. A plan ended by hand keeps
 * the Stripe subscription behind it for as long as that goes on, under whatever
 * offer: that is how it is known again.
 */
export function cardPaymentEvents(
    subs: readonly CardSubscription[],
    rows: readonly CardPaidRow[],
    offerOfPrice: (priceId: string) => ModuleOfferId | null,
    now: Date,
): CardPaymentReading {
    const { payments, unnamed } = offerPaymentsOf(subs, rows, offerOfPrice);
    const goesOn = new Set(subs.filter((s) => !NOTHING_TO_READ.includes(s.status)).map((s) => s.id));
    /** Offers that a card paid for and that nothing pays for now. */
    const left = rows.filter((r) => r.stripeSubscriptionId !== null && !payments.has(r.offer));
    const events = left
        .filter((r) => !(endedByHand(r) && r.stripeSubscriptionId !== null && goesOn.has(r.stripeSubscriptionId)))
        .map((r): CardPaymentEvent => ({ offer: r.offer, kind: 'ENDED', stripeSubscriptionId: null }));
    const paidForNothing = unnamed.map((id): PaidForNothing => ({ stripeSubscriptionId: id, offer: null, why: 'NAMES_NO_OFFER' }));
    for (const [offer, p] of payments) {
        const reading = readingOf(offer, p, rows, left, now);
        if (typeof reading === 'string') paidForNothing.push({ stripeSubscriptionId: p.stripeSubscriptionId, offer, why: reading });
        else events.push(...reading);
    }
    return { events, paidForNothing };
}
