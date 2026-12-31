/**
 * What an organization pays for by card, from Stripe's webhook to its module
 * subscriptions.
 *
 * ═══ WHOSE EVENT IS IT ═══
 *
 * An organization pays its modules as one Stripe customer
 * (`OrganizationBillingAccount`), a workspace its plan as another
 * (`BillingAccount`). The customer an event names therefore says whose it is.
 * One of an organization's is answered here and goes no further: read as a
 * workspace's plan it would find no account (`lib/stripe.ts`).
 *
 * ═══ AN EVENT IS A REASON TO LOOK ═══
 *
 * Nothing in the event is used but its id, its type and the customer. The
 * customer's subscriptions are read from Stripe, and the one writer of module
 * subscriptions is given what they say (`applyCardPayments`), which grants no
 * module, switches none on and gives nobody a seat.
 *
 * ═══ NOTHING IS DROPPED IN SILENCE ═══
 *
 * Any refusal or failure throws, the route answers 5xx, and Stripe sends the
 * event again for up to three days: also while module plan changes are paused.
 * Checkout's own brake (`MODULE_PAID_CHECKOUT_ACTIVE`) is not asked: it stops
 * new purchases, and who has bought must go on being served.
 */
import type Stripe from 'stripe';

import prisma from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { cardSubscriptionsOf } from '@/lib/stripe-modules';
import { idOf } from '@/lib/stripe';
import { applyCardPayments } from './module-subscriptions';

/** The events after which what a customer pays for may be different. */
const PAYMENT_EVENTS: ReadonlySet<string> = new Set([
    'checkout.session.completed',
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'customer.subscription.paused',
    'customer.subscription.resumed',
    'invoice.payment_failed',
    'invoice.payment_succeeded',
]);

/** The customer an event is about, or `null` when it names none. */
function customerOf(event: Stripe.Event): string | null {
    return idOf((event.data.object as { customer?: unknown }).customer);
}

/**
 * Applies a verified Stripe event if it is about an organization that pays for
 * modules; whether it was. `false` leaves it to the workspace plans' handler.
 */
export async function applyModuleCardEvent(event: Stripe.Event): Promise<boolean> {
    const stripeCustomerId = customerOf(event);
    if (stripeCustomerId === null) return false;
    const account = await prisma.organizationBillingAccount.findUnique({
        where: { stripeCustomerId },
        select: { organizationId: true },
    });
    if (account === null) return false;
    if (!PAYMENT_EVENTS.has(event.type)) return true;

    const readAt = new Date();
    const subscriptions = await cardSubscriptionsOf(stripeCustomerId);
    const { unnamed } = await applyCardPayments({
        organizationId: account.organizationId,
        stripeEventId: event.id,
        readAt,
        subscriptions,
    });
    if (unnamed.length > 0) {
        // An operator has to look: somebody pays, and nothing came of it.
        logger.warn('An organization pays Stripe for something that names no module', {
            component: 'module-card-payments',
            organizationId: account.organizationId,
            stripeSubscriptionIds: unnamed,
        });
    }
    return true;
}
