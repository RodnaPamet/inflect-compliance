/**
 * Stripe, for the modules an organization pays for by card. A workspace's plan
 * is `stripe.ts`; the two never share a customer.
 *
 * What is read here is what the customer has now, never what an event carries
 * (#5316). What it means is `billing/module-card-payments.ts`.
 */
import type { CardSubscription } from '@/lib/billing/module-card-payments';
import { isKnownOffer, type ModuleOfferId } from '@/lib/billing/module-plans';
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
