/**
 * What an organization pays for by card: an owner opens Stripe's pages, and
 * Stripe's webhook brings what was paid for to the module subscriptions.
 *
 * ═══ WHO PAYS ═══
 *
 * An organization OWNER, as with a trial: an admin reads the plans and may not
 * spend. No card, name or address passes through here. The payment page and the
 * customer portal are Stripe's own, opened for the organization's customer,
 * and nothing is written when somebody opens one: a plan begins when Stripe
 * says it is paid. The purchase is asked for by `moduleCheckoutRefusal`, and
 * then Stripe is asked, because a payment made a moment ago may not have
 * arrived yet.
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
 * Any failure throws, the route answers 5xx, and Stripe sends the event again
 * for up to three days: also while module plan changes are paused. A payment
 * that gives nothing here is not one that Stripe could mend by sending it again:
 * it is answered, and an operator told (`PaidForNothing`).
 * Checkout's own brake (`MODULE_PAID_CHECKOUT_ACTIVE`) is not asked: it stops
 * new purchases, and who has bought must go on being served.
 *
 * What an event did not bring after all (Stripe gave up, the endpoint was
 * misconfigured, a database was restored) the lifecycle job finds the next
 * morning (`compareCardPayments`): it reads every such customer once a day.
 */
import type Stripe from 'stripe';

import prisma from '@/lib/prisma';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { offerPaymentsOf } from '@/lib/billing/module-card-payments';
import { freeDaysFrom, sharesModule, type ModuleCheckoutRefusal } from '@/lib/billing/module-checkout';
import { MODULE_PAID_CHECKOUT_ACTIVE } from '@/lib/billing/module-checkout-brake';
import { MODULE_PLAN_CHANGES_ACTIVE } from '@/lib/billing/module-plan-brake';
import type { ModuleOfferId } from '@/lib/billing/module-plans';
import { modulePortalConfiguration, offerOfPrice, seatPriceOf } from '@/lib/billing/module-prices';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { isOrgOwner } from '@/lib/org-roles';
import { createPortalSession, idOf } from '@/lib/stripe';
import {
    cardSubscriptionsOf,
    closeOpenCheckouts,
    createOrganizationCustomer,
    isDeletedOrganizationCustomer,
    openSeatCheckout,
} from '@/lib/stripe-modules';
import type { OrgContext } from '../types';
import { applyCardPayments, assertMayManagePlans, assertOfferSold, readModuleCheckout, type AppliedCardPayments } from './module-subscriptions';

const COMPONENT = 'module-card-payments';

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
    const { paidForNothing } = await applyCardPayments({
        organizationId: account.organizationId,
        stripeEventId: event.id,
        readAt,
        subscriptions,
    });
    warnOfPaidForNothing(account.organizationId, paidForNothing);
    return true;
}

/** An operator has to look, in Stripe or here: somebody pays, and nothing comes of it. */
function warnOfPaidForNothing(organizationId: string, payments: AppliedCardPayments['paidForNothing']): void {
    if (payments.length === 0) return;
    logger.warn('An organization pays Stripe for something it does not get', { component: COMPONENT, organizationId, payments });
}

/**
 * The plans Stripe charges the organization's card for now, asked of Stripe
 * itself: one that gives nothing here (`PaidForNothing`) stands in no row. A
 * payment for something that is no plan's is named by its subscription.
 */
export async function plansChargedByCard(organizationId: string): Promise<string[]> {
    const account = await prisma.organizationBillingAccount.findUnique({ where: { organizationId }, select: { stripeCustomerId: true } });
    if (account === null) return [];
    const { payments, unnamed } = offerPaymentsOf(await cardSubscriptionsOf(account.stripeCustomerId), [], offerOfPrice);
    return [...[...payments.keys()].sort(), ...unnamed];
}

// ─── The daily comparison (8.7c) ────────────────────────────────────

export interface CardPayingOrganization {
    readonly id: string;
    readonly organizationId: string;
    readonly stripeCustomerId: string;
}

/** One page of the organizations with a Stripe customer, by id, for the lifecycle job. */
export async function readCardPayingOrganizations(afterId: string | null, take: number): Promise<CardPayingOrganization[]> {
    return prisma.organizationBillingAccount.findMany({
        where: afterId === null ? {} : { id: { gt: afterId } },
        select: { id: true, organizationId: true, stripeCustomerId: true },
        orderBy: { id: 'asc' },
        take,
    });
}

// ─── An owner opens Stripe's pages ──────────────────────────────────

/** The refusal code when somebody other than an organization owner opens a payment page. */
export const MODULE_PAYMENT_OWNER_ONLY = 'MODULE_PAYMENT_OWNER_ONLY' as const;

/** The refusal code while nobody can pay by card (`MODULE_PAID_CHECKOUT_ACTIVE`). */
export const MODULE_PAID_CHECKOUT_OFF = 'MODULE_PAID_CHECKOUT_OFF' as const;

/** The refusal code where this deployment has no portal settings for modules. */
export const MODULE_PAYMENT_PORTAL_NOT_SET = 'MODULE_PAYMENT_PORTAL_NOT_SET' as const;

/** The refusal code where no card of the organization's ever paid for a module. */
export const MODULE_NOTHING_PAID_BY_CARD = 'MODULE_NOTHING_PAID_BY_CARD' as const;

/** Each refusal of a purchase, with its sentence. A switch, so that the error dictionary's collector finds every one. */
function checkoutRefusalError(refusal: ModuleCheckoutRefusal): ConflictError {
    switch (refusal) {
        case 'NOT_OFFERED':
            return new ConflictError('This plan is not offered to this organization.', { reason: 'MODULE_CHECKOUT_NOT_OFFERED' });
        case 'SELF_HOSTED':
            return new ConflictError('A self-hosted deployment holds every granted module in full; there is nothing to buy.', {
                reason: 'MODULE_CHECKOUT_SELF_HOSTED',
            });
        case 'NOT_BY_CARD':
            return new ConflictError('This plan cannot be paid by card here. Ask your provider.', { reason: 'MODULE_CHECKOUT_NOT_BY_CARD' });
        case 'NOT_GRANTED':
            return new ConflictError('This organization has not been granted every module of this plan.', {
                reason: 'MODULE_CHECKOUT_NOT_GRANTED',
            });
        case 'PAID_BY_CARD':
            return new ConflictError(
                'This organization already pays by card for a module of this plan. Change its seats or its plan under "Manage payment"; a second one would be charged as well.',
                { reason: 'MODULE_CHECKOUT_PAID_BY_CARD' },
            );
        case 'HAS_PLAN':
            return new ConflictError('Your provider already gave this organization a plan for one of these modules. Ask them to end it before you pay by card.', {
                reason: 'MODULE_CHECKOUT_HAS_PLAN',
            });
    }
}

/** An owner, and nobody else; an admin's attempt is on the organization's trail. */
async function assertMayPay(ctx: OrgContext, act: 'checkout' | 'portal'): Promise<void> {
    assertMayManagePlans(ctx);
    if (isOrgOwner(ctx.orgRole)) return;
    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: 'ORG_AUTHZ_DENIED',
            detailsJson: { reason: MODULE_PAYMENT_OWNER_ONLY, orgRole: ctx.orgRole, act },
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.warn('audit: failed to record ORG_AUTHZ_DENIED', {
            component: COMPONENT,
            requestId: ctx.requestId,
            organizationId: ctx.organizationId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
    throw forbidden('Only an organization owner pays for modules.', { reason: MODULE_PAYMENT_OWNER_ONLY });
}

/**
 * Reads what the organization's customer pays for now and records what is
 * different, outside any event of Stripe's. `false` where it has no customer.
 */
async function recordWhatIsPaid(organizationId: string, why: string): Promise<boolean> {
    const account = await prisma.organizationBillingAccount.findUnique({ where: { organizationId }, select: { stripeCustomerId: true } });
    if (account === null) return false;
    await compareCardPayments({ organizationId, stripeCustomerId: account.stripeCustomerId }, why);
    return true;
}

export interface CardPaymentComparison {
    /** What the organization's subscriptions did not say yet, now recorded. */
    readonly recorded: number;
    /** Payments that give nothing (`PaidForNothing`). */
    readonly paidForNothing: number;
}

/** What the customer pays for against what stands here; only a difference is written. */
export async function compareCardPayments(
    account: { readonly organizationId: string; readonly stripeCustomerId: string },
    why: string,
): Promise<CardPaymentComparison> {
    const readAt = new Date();
    const subscriptions = await cardSubscriptionsOf(account.stripeCustomerId);
    const { recorded, paidForNothing } = await applyCardPayments({
        organizationId: account.organizationId,
        stripeEventId: `${why}:${account.stripeCustomerId}:${readAt.getTime()}`,
        readAt,
        subscriptions,
        differencesOnly: true,
    });
    warnOfPaidForNothing(account.organizationId, paidForNothing);
    return { recorded, paidForNothing: paidForNothing.length };
}

/**
 * The organization's Stripe customer, made on its first purchase. One that was
 * deleted in Stripe is replaced: deleting it cancelled what it paid for, which
 * is recorded first, because no event finds the organization by it afterwards.
 *
 * Of two purchases at once the second keeps the first one's customer. Its own
 * stays behind in Stripe with nothing on it.
 */
async function customerOfOrganization(ctx: OrgContext): Promise<string> {
    const where = { organizationId: ctx.organizationId };
    const existing = await prisma.organizationBillingAccount.findUnique({ where, select: { stripeCustomerId: true } });
    if (existing && !(await isDeletedOrganizationCustomer(existing.stripeCustomerId))) return existing.stripeCustomerId;

    const { name } = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true } });
    if (existing) await recordWhatIsPaid(ctx.organizationId, 'customer-deleted');
    const stripeCustomerId = await createOrganizationCustomer(ctx.organizationId, name);
    if (existing) {
        await prisma.organizationBillingAccount.updateMany({ where: { ...where, stripeCustomerId: existing.stripeCustomerId }, data: { stripeCustomerId } });
    } else {
        await prisma.organizationBillingAccount.createMany({ data: [{ ...where, stripeCustomerId }], skipDuplicates: true });
    }
    return (await prisma.organizationBillingAccount.findUniqueOrThrow({ where, select: { stripeCustomerId: true } })).stripeCustomerId;
}

/**
 * Stripe's payment page for the seats of an offer, as the organization's owner.
 * Asked in this order: an owner (403), the offer on sale, checkout on, then
 * `moduleCheckoutRefusal` (409), and last Stripe itself: a purchase that was
 * just paid, its event still on the way, is recorded here and not made twice.
 */
export async function openModuleCheckoutAsOwner(
    ctx: OrgContext,
    input: { readonly offer: ModuleOfferId; readonly seats: number; readonly pageUrl: string },
): Promise<{ readonly url: string }> {
    await assertMayPay(ctx, 'checkout');
    assertOfferSold(input.offer);
    if (!MODULE_PAID_CHECKOUT_ACTIVE || !MODULE_PLAN_CHANGES_ACTIVE) {
        // Paused plan changes too: the payment would go through and give nothing until they go on.
        throw new ConflictError('Paying by card is not available yet. Plans are bought through your provider.', { reason: MODULE_PAID_CHECKOUT_OFF });
    }
    let { refusal, freeUntil } = await readModuleCheckout(ctx.organizationId, input.offer);
    if (refusal === 'PAID_BY_CARD' && (await recordWhatIsPaid(ctx.organizationId, 'checkout'))) {
        // An end whose event has not come yet keeps nobody from buying again.
        ({ refusal, freeUntil } = await readModuleCheckout(ctx.organizationId, input.offer));
    }
    if (refusal !== null) throw checkoutRefusalError(refusal);
    const priceId = seatPriceOf(input.offer);
    if (priceId === null) throw checkoutRefusalError('NOT_BY_CARD');

    const stripeCustomerId = await customerOfOrganization(ctx);
    await closeOpenCheckouts(stripeCustomerId);
    const paid = offerPaymentsOf(await cardSubscriptionsOf(stripeCustomerId), [], offerOfPrice).payments;
    if ([...paid.keys()].some((offer) => sharesModule(input.offer, offer))) {
        await recordWhatIsPaid(ctx.organizationId, 'checkout');
        throw checkoutRefusalError('PAID_BY_CARD');
    }
    const url = await openSeatCheckout({
        stripeCustomerId,
        offer: input.offer,
        priceId,
        seats: input.seats,
        // Bought during the trial, it is charged once the free days are over (owner decision 866).
        freeDays: freeUntil === null ? 0 : freeDaysFrom(new Date(), freeUntil),
        successUrl: `${input.pageUrl}?payment=done`,
        cancelUrl: input.pageUrl,
    });
    logger.info('an organization owner opened checkout for a module', {
        component: COMPONENT,
        requestId: ctx.requestId,
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        offer: input.offer,
        seats: input.seats,
    });
    return { url };
}

/**
 * Stripe's customer portal, as the organization's owner: the card, the seats,
 * the offer, the invoices, and the end of it. Open with checkout off too: who
 * pays must be able to stop.
 */
export async function openModulePaymentPortalAsOwner(ctx: OrgContext, input: { readonly pageUrl: string }): Promise<{ readonly url: string }> {
    await assertMayPay(ctx, 'portal');
    const account = await prisma.organizationBillingAccount.findUnique({
        where: { organizationId: ctx.organizationId },
        select: { stripeCustomerId: true },
    });
    if (account === null || (await isDeletedOrganizationCustomer(account.stripeCustomerId))) {
        // Of a customer deleted in Stripe nothing is left to change, and the page says so once it is recorded.
        await recordWhatIsPaid(ctx.organizationId, 'portal');
        throw new ConflictError('This organization does not pay for a module by card.', { reason: MODULE_NOTHING_PAID_BY_CARD });
    }
    const configuration = modulePortalConfiguration();
    if (configuration === null) {
        throw new ConflictError('The page where a payment is changed or cancelled is not set up here. Ask your provider.', {
            reason: MODULE_PAYMENT_PORTAL_NOT_SET,
        });
    }
    return { url: await createPortalSession(account.stripeCustomerId, input.pageUrl, configuration) };
}
