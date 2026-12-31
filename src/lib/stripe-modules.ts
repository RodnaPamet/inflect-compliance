/**
 * Stripe, for the modules an organization pays for by card. A workspace's plan
 * is `stripe.ts`; the two never share a customer.
 *
 * What is read here is what the customer has now, never what an event carries
 * (#5316). What it means is `billing/module-card-payments.ts`.
 */
import type { CardSubscription } from '@/lib/billing/module-card-payments';
import { MODULE_PLAN_BOUNDS, isKnownOffer, type ModuleOfferId } from '@/lib/billing/module-plans';
import { conflict } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { SubscriptionRefetchError, getStripe, idOf, isResourceMissing } from '@/lib/stripe';

/** Stripe's most for one page. A customer with more subscriptions than this is read page by page. */
const PAGE = 100;

/** The offer our checkout wrote on a subscription (`metadata.offer`). */
function namedOfferOf(metadata: Record<string, string> | null | undefined): ModuleOfferId | null {
    const named = metadata?.offer;
    return named !== undefined && isKnownOffer(named) ? named : null;
}

/**
 * Every subscription of the customer but the cancelled ones, which is what
 * Stripe lists when no status is asked for. A customer that Stripe has no more
 * has none. Any other failure throws {@link SubscriptionRefetchError}: nothing
 * is written, and the webhook answers 503 so that the event comes again.
 */
export async function cardSubscriptionsOf(stripeCustomerId: string): Promise<CardSubscription[]> {
    const found: CardSubscription[] = [];
    try {
        for await (const sub of getStripe().subscriptions.list({ customer: stripeCustomerId, limit: PAGE })) {
            found.push({
                id: sub.id,
                status: sub.status,
                namedOffer: namedOfferOf(sub.metadata),
                items: sub.items.data.map((item) => ({ priceId: idOf(item.price), quantity: item.quantity ?? null })),
            });
        }
    } catch (err) {
        if (isResourceMissing(err)) return [];
        throw new SubscriptionRefetchError(`of ${stripeCustomerId}`, err);
    }
    return found;
}

/**
 * Whether the customer was deleted in Stripe, which refuses every payment page
 * for it and has cancelled what it paid for. One that Stripe does not know at all
 * was made with other keys, and may be paying there: it is not replaced, somebody
 * has to look.
 */
export async function isDeletedOrganizationCustomer(stripeCustomerId: string): Promise<boolean> {
    try {
        return (await getStripe().customers.retrieve(stripeCustomerId)).deleted === true;
    } catch (err) {
        if (!isResourceMissing(err)) throw err;
        logger.error('Stripe does not know the customer an organization stores; check that the configured key is the one it was made with', {
            component: 'module-card-payments',
            stripeCustomerId,
        });
        throw conflict("Stripe does not know this organization's billing account, so nothing can be bought or changed here. Ask support to look at it.");
    }
}

/** A new Stripe customer for an organization: its name, so that an invoice names it, and nobody's address. */
export async function createOrganizationCustomer(organizationId: string, name: string): Promise<string> {
    return (await getStripe().customers.create({ name, metadata: { organizationId } })).id;
}

export interface SeatPurchase {
    readonly stripeCustomerId: string;
    readonly offer: ModuleOfferId;
    readonly priceId: string;
    readonly seats: number;
    readonly successUrl: string;
    readonly cancelUrl: string;
}

/**
 * Stripe's payment page for a month's seats, paid again every month.
 *
 * Prices are before VAT (owner decision 859). Stripe works the VAT out from the
 * address and the VAT number that it asks for here. It adds VAT only for the
 * countries that the account's tax registrations name: with none, the page opens
 * and charges no VAT (`docs/billing.md`, "Turning on payment by card").
 */
export async function openSeatCheckout(p: SeatPurchase): Promise<string> {
    const session = await getStripe().checkout.sessions.create({
        customer: p.stripeCustomerId,
        mode: 'subscription',
        line_items: [
            { price: p.priceId, quantity: p.seats, adjustable_quantity: { enabled: true, minimum: MODULE_PLAN_BOUNDS.seats.min, maximum: MODULE_PLAN_BOUNDS.seats.max } },
        ],
        automatic_tax: { enabled: true },
        billing_address_collection: 'required',
        tax_id_collection: { enabled: true },
        // Stripe asks for both where it is to keep what the payer types for an existing customer.
        customer_update: { name: 'auto', address: 'auto' },
        // Read back where the price is no longer the configured one (`module-card-payments.ts`).
        subscription_data: { metadata: { offer: p.offer } },
        success_url: p.successUrl,
        cancel_url: p.cancelUrl,
    });
    if (!session.url) throw new Error('Stripe did not return a checkout URL');
    return session.url;
}
