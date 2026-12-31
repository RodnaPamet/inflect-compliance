import Stripe from 'stripe';
import prisma from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { isManualCustomerId } from '@/lib/billing/manual-customer';
import { DomainError, conflict } from '@/lib/errors/types';

// ─── Types (matching Prisma enums, duplicated so we don't depend on generated client at import time) ───

type BillingPlan = 'FREE' | 'TRIAL' | 'PRO' | 'ENTERPRISE';
type BillingStatus = 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'INCOMPLETE' | 'TRIALING';

// ─── Lazy Stripe client ───

let _stripe: Stripe | null = null;

export function getStripe(): Stripe {
    if (_stripe) return _stripe;
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('STRIPE_SECRET_KEY is not configured');
    _stripe = new Stripe(key);
    return _stripe;
}

// ─── Price mapping ───

const PLAN_PRICE_MAP: Record<string, string | undefined> = {
    PRO: process.env.STRIPE_PRICE_ID_PRO,
    ENTERPRISE: process.env.STRIPE_PRICE_ID_ENTERPRISE,
};

export function getPriceId(plan: 'PRO' | 'ENTERPRISE'): string {
    const priceId = PLAN_PRICE_MAP[plan];
    if (!priceId) throw new Error(`No Stripe price configured for plan: ${plan}`);
    return priceId;
}

// ─── Customer helpers ───

export async function findOrCreateCustomer(
    tenantId: string,
    tenantName: string,
    adminEmail: string,
): Promise<{ billingAccountId: string; stripeCustomerId: string }> {
    const stripe = getStripe();

    // Check for existing billing account
    const existing = await prisma.billingAccount.findUnique({
        where: { tenantId },
    });

    // A row an operator created with `changeTenantPlan` carries a
    // `manual:<tenantId>` sentinel, not a Stripe customer, and Stripe refused
    // every checkout and portal session for it (#5120). Such a row is given a
    // real customer here; its plan is left as the operator set it.
    const deleted = existing !== null && !isManualCustomerId(existing.stripeCustomerId) && (await isDeletedCustomer(existing.stripeCustomerId));
    if (existing && !deleted && !isManualCustomerId(existing.stripeCustomerId)) {
        return {
            billingAccountId: existing.id,
            stripeCustomerId: existing.stripeCustomerId,
        };
    }

    // Create Stripe customer
    const customer = await stripe.customers.create({
        name: tenantName,
        email: adminEmail,
        metadata: { tenantId },
    });

    if (existing) {
        // Deleting a customer cancelled its subscriptions, and an event of theirs
        // that is still on its way finds no account once the customer is replaced.
        const ends = deleted && existing.stripeSubscriptionId !== null;
        // Only over the values that were read: of two checkouts at once the second
        // would replace the first one's customer, whose payment then found no account.
        const { count } = await prisma.billingAccount.updateMany({
            where: { id: existing.id, stripeCustomerId: existing.stripeCustomerId, ...(ends && { stripeSubscriptionId: existing.stripeSubscriptionId }) },
            data: { stripeCustomerId: customer.id, ...(ends && SUBSCRIPTION_ENDED) },
        });
        const now = count > 0 ? customer.id : (await prisma.billingAccount.findUniqueOrThrow({ where: { id: existing.id }, select: { stripeCustomerId: true } })).stripeCustomerId;
        return { billingAccountId: existing.id, stripeCustomerId: now };
    }

    // Create billing account
    const billingAccount = await prisma.billingAccount.create({
        data: {
            tenantId,
            stripeCustomerId: customer.id,
            plan: 'FREE',
            status: 'ACTIVE',
        },
    });

    return {
        billingAccountId: billingAccount.id,
        stripeCustomerId: customer.id,
    };
}

/**
 * Whether the customer was deleted in Stripe, which refuses every checkout and
 * portal session for it (#6863). Stripe goes on naming a deleted customer. One
 * that it does not know at all belongs to other keys, a test key's to a live one
 * for example, and may be paying there: it is not replaced, somebody has to look.
 */
async function isDeletedCustomer(stripeCustomerId: string): Promise<boolean> {
    try {
        return (await getStripe().customers.retrieve(stripeCustomerId)).deleted === true;
    } catch (err) {
        if (!isResourceMissing(err)) throw err;
        logger.error('Stripe does not know the customer a workspace stores; check that the configured key is the one it was made with', {
            component: 'billing',
            stripeCustomerId,
        });
        throw conflict('Stripe does not know this workspace\'s billing account, so no plan can be bought or changed here. Ask support to look at it.');
    }
}

// ─── Checkout Session ───

/**
 * Statuses in which a subscription is charged, or would be once its payment or
 * its pause is settled. The nearest to being paid for comes first.
 */
const RUNNING_SUBSCRIPTION_STATUSES: readonly string[] = ['active', 'trialing', 'past_due', 'unpaid', 'paused'];

/**
 * Refuses a checkout for a workspace whose subscription still runs. Stripe
 * would make a second one beside it and charge both, and the account stores
 * one (#6854); the plan of the running one is changed in the customer portal.
 *
 * Stripe is asked and not the stored status: an end whose event has not come
 * yet must not keep a workspace from buying again. One that never took its
 * first payment (`incomplete`) ends by itself and keeps nobody back.
 *
 * A running plan that the account does not store is written to it first: the
 * billing page then shows the plan, and the button that changes or cancels it.
 */
export async function assertNoRunningSubscription(tenantId: string): Promise<void> {
    const account = await prisma.billingAccount.findUnique({ where: { tenantId }, select: { stripeCustomerId: true, stripeSubscriptionId: true } });
    if (!account) return;
    const sub = account.stripeSubscriptionId ? await retrieveLiveSubscription(account.stripeSubscriptionId) : null;
    if (sub !== null && RUNNING_SUBSCRIPTION_STATUSES.includes(sub.status as string)) {
        throw conflict('This workspace has a running subscription already. Change its plan under "Manage billing"; a second one would be charged as well.');
    }
    // One the account does not store: just paid, its event still on its way, or
    // left over by a build that did not look for it when the stored one ended.
    const other = isManualCustomerId(account.stripeCustomerId) ? null : await runningPlanOf(account.stripeCustomerId, account.stripeSubscriptionId);
    if (other === null) return;
    await takeUp(account.stripeCustomerId, account.stripeSubscriptionId, other);
    throw conflict('This workspace is charged for a plan already, which this page did not show. Reload the page and change the plan under "Manage billing"; a second one would be charged as well.');
}

/**
 * What the account holds of a running subscription of this customer's that
 * names a workspace plan, other than `butNot`, or `null` when there is none. Of
 * several, the nearest to being paid for, then the higher plan, then the newest,
 * which Stripe lists first.
 */
async function runningPlanOf(stripeCustomerId: string, butNot: string | null) {
    let subs: Array<Record<string, unknown>>;
    try {
        // Every status but `canceled`, Stripe's default.
        const { data } = await getStripe().subscriptions.list({ customer: stripeCustomerId, limit: 100 });
        subs = data as unknown as Array<Record<string, unknown>>;
    } catch (err) {
        if (isResourceMissing(err)) return null;
        throw new SubscriptionRefetchError(`of ${stripeCustomerId}`, err);
    }
    const running = subs.flatMap((sub) => {
        const [id, plan] = [idOf(sub), planNamedBy(sub)];
        const status = RUNNING_SUBSCRIPTION_STATUSES.indexOf(sub.status as string);
        return id === null || id === butNot || plan === null || status === -1 ? [] : [{ status, plan: SOLD_PLANS.indexOf(plan), holds: heldOf(id, sub, plan) }];
    });
    return running.sort((a, b) => a.status - b.status || a.plan - b.plan)[0]?.holds ?? null;
}

/**
 * Writes a running subscription of the customer's in place of the one that
 * ended, while the account still stores that one; whether it did. Then it reads
 * the new one once more: had it ended in between, its event was about a
 * subscription that the account did not store yet, and no other would come.
 */
async function takeUp(stripeCustomerId: string, endedSubscriptionId: string | null, held: ReturnType<typeof heldOf>): Promise<boolean> {
    const { count } = await prisma.billingAccount.updateMany({ where: { stripeCustomerId, stripeSubscriptionId: endedSubscriptionId }, data: held });
    if (count === 0) return false;
    logger.info('A workspace whose stored subscription does not run took up another that its customer is charged for', {
        component: 'billing',
        stripeCustomerId,
        endedSubscriptionId,
        stripeSubscriptionId: held.stripeSubscriptionId,
        plan: held.plan,
    });
    await applyLiveSubscription(stripeCustomerId, held.stripeSubscriptionId, held.stripeSubscriptionId, 'STORED_SUBSCRIPTION_ONLY');
    return true;
}

export async function createCheckoutSession(
    stripeCustomerId: string,
    plan: 'PRO' | 'ENTERPRISE',
    successUrl: string,
    cancelUrl: string,
): Promise<string> {
    const stripe = getStripe();
    const priceId = getPriceId(plan);

    const session = await stripe.checkout.sessions.create({
        customer: stripeCustomerId,
        mode: 'subscription',
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: successUrl,
        cancel_url: cancelUrl,
        subscription_data: {
            metadata: { plan },
        },
    });

    if (!session.url) throw new Error('Stripe did not return a checkout URL');
    return session.url;
}

// ─── Customer Portal ───

export async function createPortalSession(
    stripeCustomerId: string,
    returnUrl: string,
    /** Settings other than the account's default ones, which are the workspace plans'. */
    configuration?: string,
): Promise<string> {
    const stripe = getStripe();

    const session = await stripe.billingPortal.sessions.create({
        customer: stripeCustomerId,
        return_url: returnUrl,
        ...(configuration !== undefined && { configuration }),
    });

    return session.url;
}

// ─── Webhook signature verification ───

export function constructWebhookEvent(
    payload: string | Buffer,
    signature: string,
): Stripe.Event {
    const stripe = getStripe();
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    return stripe.webhooks.constructEvent(payload, signature, secret);
}

// ─── Stripe subscription status → BillingStatus mapping ───

function mapStripeStatus(status: string): BillingStatus {
    switch (status) {
        case 'active': return 'ACTIVE';
        case 'past_due': return 'PAST_DUE';
        case 'canceled': return 'CANCELED';
        case 'incomplete': return 'INCOMPLETE';
        case 'trialing': return 'TRIALING';
        case 'incomplete_expired': return 'CANCELED';
        case 'unpaid': return 'PAST_DUE';
        // A status this build does not know (Stripe's `paused`, or one added
        // later) is not evidence of a paying subscription (#5082).
        default: return 'INCOMPLETE';
    }
}

// ─── Which workspace plan a subscription is for (#6852) ───

/** The plans sold through Stripe. FREE and TRIAL are no subscription's. */
type SoldPlan = Extract<BillingPlan, 'PRO' | 'ENTERPRISE'>;
/** The higher plan first: a subscription that holds both prices is for it. */
const SOLD_PLANS: readonly SoldPlan[] = ['ENTERPRISE', 'PRO'];

/** The ids of the prices on a subscription's items. */
function priceIdsOf(sub: Record<string, unknown>): string[] {
    const items = (sub.items as { data?: unknown } | null | undefined)?.data;
    if (!Array.isArray(items)) return [];
    return items.map((item) => idOf((item as { price?: unknown } | null)?.price)).filter((id) => id !== null);
}

/**
 * The workspace plan a subscription names, or `null` when it names none.
 *
 * The price that is charged says it, where it is one of the two this
 * deployment configures. The customer portal changes the price and nothing
 * else, so a workspace that moved from one plan to the other there paid for
 * the new one and kept the old (#6854). At any other price, an earlier one of
 * the same plan for example, `metadata.plan` says it, which the checkout this
 * file opens has always written. A subscription that does neither is for
 * something else a customer pays for (a module), or for something this build
 * does not know. It was read as PRO, so it gave a workspace a plan nobody
 * bought, or took the place of the plan it had (#6852).
 */
function planNamedBy(sub: Record<string, unknown>): SoldPlan | null {
    const named = (sub.metadata as Record<string, unknown> | null | undefined)?.plan;
    return planPricedBy(sub) ?? SOLD_PLANS.find((plan) => plan === named) ?? null;
}

/**
 * The plan whose configured price the subscription is charged at, or `null` at
 * any other price. Two plans configured with one price are told apart by the
 * metadata alone, as before: the price would name every payer the higher one.
 */
function planPricedBy(sub: Record<string, unknown>): SoldPlan | null {
    if (PLAN_PRICE_MAP.PRO === PLAN_PRICE_MAP.ENTERPRISE) return null;
    const prices = priceIdsOf(sub);
    return SOLD_PLANS.find((plan) => prices.some((id) => id === PLAN_PRICE_MAP[plan])) ?? null;
}

// ─── Subscription period helpers ───
// Stripe v20 moved current_period_end to subscription items.
// We extract it from items or fall back to a safe default.

function getSubscriptionPeriodEnd(sub: Record<string, unknown>): Date | null {
    // Try top-level (older API versions)
    if (typeof sub.current_period_end === 'number') {
        return new Date(sub.current_period_end * 1000);
    }
    // Try items array (Stripe v20+)
    const items = sub.items as { data?: Array<{ current_period_end?: number }> } | undefined;
    if (items?.data?.[0]?.current_period_end) {
        return new Date(items.data[0].current_period_end * 1000);
    }
    return null;
}

function getSubscriptionTrialEnd(sub: Record<string, unknown>): Date | null {
    if (typeof sub.trial_end === 'number') {
        return new Date(sub.trial_end * 1000);
    }
    return null;
}

const db = prisma;

// ─── Live subscription re-fetch (#5316 item 28) ───
//
// Stripe does not deliver webhook events in order, and it re-delivers late
// ones. A handler that applied the snapshot embedded in its event let an
// older event overwrite newer state: `customer.subscription.created`
// (status `incomplete`) arriving after `checkout.session.completed` had
// stored ACTIVE, or a delayed `customer.subscription.updated` arriving after
// `customer.subscription.deleted` and writing the ended subscription back as
// ACTIVE. So every subscription branch reads the subscription as Stripe
// holds it NOW and applies that; an event only says which subscription to
// look at, and the order events arrive in decides nothing.

/**
 * Thrown when the live subscription cannot be read for any reason other than
 * Stripe answering that it no longer exists. Nothing has been written; the
 * webhook route answers non-2xx so Stripe delivers the event again.
 */
export class SubscriptionRefetchError extends DomainError {
    constructor(subscriptionId: string, cause: unknown) {
        super(
            `Could not re-fetch Stripe subscription ${subscriptionId}`,
            'EXTERNAL_SERVICE_ERROR',
            503,
            { cause: cause instanceof Error ? cause.message : String(cause) },
        );
        this.name = 'SubscriptionRefetchError';
    }
}

/** Stripe's own answer that the object does not exist. */
export function isResourceMissing(err: unknown): boolean {
    return (
        typeof err === 'object' &&
        err !== null &&
        (err as { code?: unknown }).code === 'resource_missing'
    );
}

/**
 * The subscription as Stripe holds it now, or `null` when Stripe answers
 * that it no longer exists. Any other failure throws
 * {@link SubscriptionRefetchError} before anything is written.
 */
async function retrieveLiveSubscription(
    subscriptionId: string,
): Promise<Record<string, unknown> | null> {
    try {
        const stripe = getStripe();
        const subResponse = await stripe.subscriptions.retrieve(subscriptionId);
        return subResponse as unknown as Record<string, unknown>;
    } catch (err) {
        if (isResourceMissing(err)) return null;
        throw new SubscriptionRefetchError(subscriptionId, err);
    }
}

/** What an account holds once its subscription has ended and no other of a plan runs. */
const SUBSCRIPTION_ENDED = { status: 'CANCELED', plan: 'FREE', stripeSubscriptionId: null } as const;

/** What an account holds of a subscription that has not ended. `plan` null leaves the plan it has. */
function heldOf(stripeSubscriptionId: string, sub: Record<string, unknown>, plan: SoldPlan | null) {
    return {
        stripeSubscriptionId,
        ...(plan !== null && { plan }),
        status: mapStripeStatus(sub.status as string),
        currentPeriodEnd: getSubscriptionPeriodEnd(sub),
        trialEndsAt: getSubscriptionTrialEnd(sub),
    };
}

/** A live status that means the subscription has ended. */
const ENDED_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);

/**
 * `APPLIED` — the live state was written.
 * `ENDED_AND_NOT_STORED` — the subscription has ended and is not the one the
 *   account stores, so there was nothing to end; nothing written.
 * `FIRST_PAYMENT_OPEN` — the subscription is not the stored one and its first
 *   payment has not gone through (`incomplete`); its event for that writes it.
 * `NAMES_NO_PLAN` — the subscription is not the stored one and names no
 *   workspace plan, so it is none of the account's; nothing written.
 * `SUPERSEDED` — the stored subscription changed during the re-fetch; the
 *   conditional write matched no row and nothing was written.
 */
type LiveApplyOutcome = 'APPLIED' | 'FIRST_PAYMENT_OPEN' | 'ENDED_AND_NOT_STORED' | 'NAMES_NO_PLAN' | 'SUPERSEDED';

/**
 * Re-fetch the subscription an event names and apply Stripe's current state
 * to the customer's billing account.
 *
 * Only what is a workspace's plan is applied (#6852): a subscription that
 * names one (`planNamedBy`), or the one the account already stores. The
 * stored one goes on whatever it names, because it may have been made by hand
 * before its price was configured here: its status, its dates and its end are
 * written, and the plan stays what the account holds. Any other subscription
 * is something else the customer pays for, and leaves the account alone.
 *
 * A subscription that has ended, or that Stripe no longer has, is applied as
 * a deletion: the same write the `customer.subscription.deleted` branch made
 * before #5316 — except to an account that does not store it, which it leaves
 * alone. One that stores no subscription either never subscribed or already had
 * the deletion applied, and its plan may be one an operator set with
 * `changeTenantPlan`, which the deletion would reset to FREE (owner decision,
 * 2026-11-14). One that stores another has bought a plan since: a checkout that
 * Stripe delivers again after its subscription ended must not take that plan
 * away while it is being paid for (#6854).
 *
 * An end asks Stripe whether another plan of the customer's runs: of two paid
 * for at once, or of one replaced by hand in the dashboard, the account stores
 * one, and Stripe sends nothing more about the other before its next payment.
 * That one is taken up in place of FREE.
 */
async function applyLiveSubscription(
    customerId: string,
    subscriptionId: string,
    storedSubscriptionId: string | null,
    scope: SubscriptionScope,
): Promise<LiveApplyOutcome> {
    const sub = await retrieveLiveSubscription(subscriptionId);
    // A plan is for who pays: entitlements read the plan and not the status, and
    // the end of an attempt nobody paid would write FREE over the plan before it.
    if (sub?.status === 'incomplete' && storedSubscriptionId !== subscriptionId) return 'FIRST_PAYMENT_OPEN';
    const ended = sub === null || ENDED_SUBSCRIPTION_STATUSES.has(sub.status as string);

    if (ended && storedSubscriptionId !== subscriptionId) return 'ENDED_AND_NOT_STORED';

    // The stored one, at a price that is not configured, keeps the plan the account
    // holds: its metadata is its checkout's, and knows nothing of a later change of
    // plan in the customer portal.
    const atAnotherPrice = sub !== null && priceIdsOf(sub).length > 0 && planPricedBy(sub) === null;
    const plan = sub === null || (atAnotherPrice && storedSubscriptionId === subscriptionId) ? null : planNamedBy(sub);
    if (plan === null && storedSubscriptionId !== subscriptionId) return 'NAMES_NO_PLAN';

    const other = ended ? await runningPlanOf(customerId, subscriptionId) : null;
    if (other !== null) return (await takeUp(customerId, storedSubscriptionId, other)) ? 'APPLIED' : 'SUPERSEDED';

    // Entitlements read `BillingAccount.plan` and nothing else
    // (docs/billing.md), so this write is what moves a workspace back to FREE
    // when its subscription ends (#5082).
    const data = sub === null || ended ? SUBSCRIPTION_ENDED : heldOf(subscriptionId, sub, plan);

    // A completed checkout of a plan sets a new, running subscription over
    // whatever is stored. Every other write lands only while the account still stores what
    // was read before the Stripe round trip (null included), so a checkout
    // that commits during the re-fetch is not overwritten by an older event
    // (#5316).
    if (scope === 'SETS_SUBSCRIPTION' && plan !== null && !ended) {
        await db.billingAccount.update({ where: { stripeCustomerId: customerId }, data });
        if (storedSubscriptionId !== null && storedSubscriptionId !== subscriptionId) {
            // Two checkouts opened before either was paid. An operator has to
            // look: the one replaced here may still be charged.
            logger.warn('A completed checkout took the place of another stored subscription', {
                component: 'billing',
                stripeSubscriptionId: subscriptionId,
                replacedSubscriptionId: storedSubscriptionId,
            });
        }
        return 'APPLIED';
    }

    const { count } = await db.billingAccount.updateMany({
        where: { stripeCustomerId: customerId, stripeSubscriptionId: storedSubscriptionId },
        data,
    });
    return count === 0 ? 'SUPERSEDED' : 'APPLIED';
}

// ─── Which subscription an event is about ───

/** A Stripe reference: an id, or an expanded object carrying one. */
export function idOf(ref: unknown): string | null {
    if (typeof ref === 'string') return ref || null;
    if (typeof ref === 'object' && ref !== null) {
        const id = (ref as { id?: unknown }).id;
        if (typeof id === 'string' && id) return id;
    }
    return null;
}

/**
 * The subscription an invoice names, or `null` when it names none (a one-off
 * invoice). The pinned SDK's types expose only
 * `parent.subscription_details.subscription` (API versions from 2025-03-31);
 * an endpoint on an older API version sends the top-level
 * `invoice.subscription`. Either is a string or an expanded object with `id`.
 */
function invoiceSubscriptionId(invoice: Record<string, unknown>): string | null {
    const parent = invoice.parent;
    if (typeof parent === 'object' && parent !== null) {
        const details = (parent as { subscription_details?: unknown }).subscription_details;
        if (typeof details === 'object' && details !== null) {
            const fromParent = idOf((details as { subscription?: unknown }).subscription);
            if (fromParent) return fromParent;
        }
    }
    return idOf(invoice.subscription);
}

async function recordBillingEvent(tenantId: string, event: Stripe.Event): Promise<void> {
    await db.billingEvent.create({
        data: {
            tenantId,
            type: event.type,
            stripeEventId: event.id,
            payloadJson: JSON.parse(JSON.stringify(event.data.object)),
        },
    });
}

/**
 * Whether an event may move the account to a subscription other than the one
 * it stores. Only a completed checkout of a plan sets a new subscription
 * (#6852); every other event is applied only when it is about the stored one
 * (#5316).
 */
type SubscriptionScope = 'SETS_SUBSCRIPTION' | 'STORED_SUBSCRIPTION_ONLY';

/**
 * Apply the live state of the subscription an event names, then record the
 * event. The `BillingEvent` row is written only after the account write
 * succeeds, so an event whose write fails is not recorded and Stripe's
 * re-delivery is processed rather than skipped as a duplicate.
 */
async function applySubscriptionEvent(
    event: Stripe.Event,
    customerId: string,
    subscriptionId: string,
    scope: SubscriptionScope,
): Promise<void> {
    const billingAccount = await db.billingAccount.findUnique({
        where: { stripeCustomerId: customerId },
    });
    if (!billingAccount) {
        logger.warn('Stripe event for a customer that no workspace has; nothing changed', { component: 'billing', eventId: event.id, eventType: event.type, stripeCustomerId: customerId });
        return;
    }

    const logFields = {
        component: 'billing',
        eventId: event.id,
        eventType: event.type,
        tenantId: billingAccount.tenantId,
    };
    const stored = billingAccount.stripeSubscriptionId ?? null;
    if (scope === 'STORED_SUBSCRIPTION_ONLY' && stored !== null && stored !== subscriptionId) {
        // An event about a replaced subscription. Recorded so Stripe does not
        // deliver it for ever; the account is left as it is.
        logger.info('Stripe event concerned a non-current subscription; ignored', logFields);
        await recordBillingEvent(billingAccount.tenantId, event);
        return;
    }

    const outcome = await applyLiveSubscription(customerId, subscriptionId, stored, scope);
    if (outcome === 'ENDED_AND_NOT_STORED') {
        logger.info('Stripe event: the subscription has ended and the account does not store it; nothing changed', logFields);
    } else if (outcome === 'FIRST_PAYMENT_OPEN') {
        logger.info('Stripe event: the subscription waits for its first payment; nothing changed', logFields);
    } else if (outcome === 'NAMES_NO_PLAN') {
        // Seen by an operator: somebody pays for something, and no workspace
        // plan came of it. Either it is not one, or its price is not configured.
        logger.warn('Stripe event concerned a subscription that names no workspace plan; nothing changed', {
            ...logFields,
            stripeSubscriptionId: subscriptionId,
        });
    } else if (outcome === 'SUPERSEDED') {
        logger.info('Stripe event superseded: the stored subscription changed during the re-fetch; nothing changed', logFields);
    }
    // Recorded in every outcome. A superseded event lost to a newer write
    // for this customer; its re-delivery would find that newer state and
    // change nothing either.
    await recordBillingEvent(billingAccount.tenantId, event);
}

// ─── Event processor (source of truth for billing state) ───

/**
 * Apply one verified Stripe event. Any error propagates: the webhook route
 * answers non-2xx and Stripe delivers the event again.
 */
export async function handleWebhookEvent(event: Stripe.Event): Promise<void> {
    // Idempotency: skip if already processed
    const existingEvent = await db.billingEvent.findUnique({
        where: { stripeEventId: event.id },
    });
    if (existingEvent) {
        logger.debug('Skipping duplicate event', { component: 'billing', eventId: event.id, eventType: event.type });
        return;
    }

    switch (event.type) {
        case 'checkout.session.completed': {
            const session = event.data.object as unknown as Record<string, unknown>;
            const customerId = idOf(session.customer);
            const subscriptionId = idOf(session.subscription);
            if (!customerId || !subscriptionId) break;

            await applySubscriptionEvent(event, customerId, subscriptionId, 'SETS_SUBSCRIPTION');
            break;
        }

        // The subscription embedded in these events is never applied: it can
        // be older than the state already stored. The event names the
        // subscription; Stripe's live answer is what is written (#5316).
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted': {
            const eventSub = event.data.object as unknown as Record<string, unknown>;
            const customerId = idOf(eventSub.customer);
            const subscriptionId = idOf(eventSub.id);
            if (!customerId || !subscriptionId) break;

            await applySubscriptionEvent(event, customerId, subscriptionId, 'STORED_SUBSCRIPTION_ONLY');
            break;
        }

        // An invoice event's type is not the subscription's state: a late
        // `payment_failed` would set PAST_DUE on a subscription since paid or
        // cancelled. The invoice names the subscription, and its live state
        // is applied like any subscription event's (#5316).
        case 'invoice.payment_failed':
        case 'invoice.payment_succeeded': {
            const invoice = event.data.object as unknown as Record<string, unknown>;
            const customerId = idOf(invoice.customer ?? invoice.customer_id);
            if (!customerId) break;

            const subscriptionId = invoiceSubscriptionId(invoice);
            if (!subscriptionId) {
                logger.debug('Invoice names no subscription; nothing to apply', {
                    component: 'billing',
                    eventId: event.id,
                    eventType: event.type,
                });
                break;
            }

            if (event.type === 'invoice.payment_failed') {
                logger.warn('Payment failed', { component: 'billing', eventId: event.id, stripeCustomerId: customerId });
            }
            await applySubscriptionEvent(event, customerId, subscriptionId, 'STORED_SUBSCRIPTION_ONLY');
            break;
        }

        default:
            // Unhandled event type — log but don't process
            logger.debug('Unhandled event type', { component: 'billing', eventType: event.type });
            break;
    }
}
