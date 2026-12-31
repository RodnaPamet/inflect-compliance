/**
 * Whether an organization may buy a module offer by card. Pure: the plans an
 * owner reads and the command that opens Stripe's payment page ask this one
 * rule, so the page offers a purchase exactly where the command takes it.
 *
 * Refused, in this order, where a payment would give nothing, or would be a
 * second one for the same thing:
 *
 *   - NOT_OFFERED   an audit-edition organization is offered no module, and an
 *                   offer not sold yet (`SOLD_OFFERS`) is offered to nobody;
 *   - SELF_HOSTED   a self-hosted deployment holds every granted module in full;
 *   - NOT_BY_CARD   this deployment has no price for a seat of it, or no page
 *                   where a customer could change or cancel it afterwards;
 *   - NOT_GRANTED   the platform operator has not granted every module of the
 *                   offer, and a payment grants none;
 *   - PAID_BY_CARD  a card pays already for an offer sharing a module with this
 *                   one, this one included: its seats and its offer are changed
 *                   in Stripe's customer portal, and a second one would be
 *                   charged as well. Also where the plan has ended here and
 *                   Stripe still has it, unpaid for weeks;
 *   - HAS_PLAN      a plan that shares a module runs, and no card pays for it:
 *                   the operator gave it, and suspended, held or unpaid it is
 *                   the operator's to settle.
 *
 * A trial and a plan that has ended keep nobody from buying. Nor does holding
 * the module with no plan (`HELD_WITHOUT_PLAN` for a trial): a purchase does not
 * end after 30 days. It does count seats, which the page says before it is made.
 *
 * Who buys during a trial keeps its free days (owner decision 866): `freeUntil`.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { BillingMode } from './billing-mode';
import { OFFER_MODULES, isKnownOffer, isSoldOffer, type ModuleOfferId } from './module-plans';

export const MODULE_CHECKOUT_REFUSALS = [
    'NOT_OFFERED',
    'SELF_HOSTED',
    'NOT_BY_CARD',
    'NOT_GRANTED',
    'PAID_BY_CARD',
    'HAS_PLAN',
] as const;
export type ModuleCheckoutRefusal = (typeof MODULE_CHECKOUT_REFUSALS)[number];

/** One of the organization's subscriptions, as far as a purchase asks. */
export interface CheckoutSubscription {
    readonly offer: string;
    readonly status: string;
    readonly paymentHeldSince: Date | null;
    readonly stripeSubscriptionId: string | null;
    readonly trialEndsAt: Date | null;
}

export interface ModuleCheckoutFacts {
    readonly offer: ModuleOfferId;
    /** `AUDIT` for an audit-edition organization. */
    readonly edition: string | undefined;
    readonly billingMode: BillingMode;
    /** Whether a card can pay for the offer here at all (`module-prices.ts`). */
    readonly byCard: boolean;
    /** The modules granted to the organization now (revoked grants left out). */
    readonly granted: readonly GrantedModuleId[];
    readonly subscriptions: readonly CheckoutSubscription[];
}

/** Whether two offers cover a module in common. One this build does not know may cover any. */
export function sharesModule(offer: ModuleOfferId, other: string): boolean {
    return !isKnownOffer(other) || OFFER_MODULES[other].some((m) => OFFER_MODULES[offer].includes(m));
}

const OVER_OR_TRIED: readonly string[] = ['TRIALING', 'ENDED'];

export function moduleCheckoutRefusal(f: ModuleCheckoutFacts): ModuleCheckoutRefusal | null {
    if (f.edition === 'AUDIT' || !isSoldOffer(f.offer)) return 'NOT_OFFERED';
    if (f.billingMode === 'SELFHOSTED') return 'SELF_HOSTED';
    if (!f.byCard) return 'NOT_BY_CARD';
    if (!OFFER_MODULES[f.offer].every((m) => f.granted.includes(m))) return 'NOT_GRANTED';
    const sharing = f.subscriptions.filter((s) => sharesModule(f.offer, s.offer));
    if (sharing.some((s) => s.stripeSubscriptionId !== null)) return 'PAID_BY_CARD';
    return sharing.some((s) => s.paymentHeldSince !== null || !OVER_OR_TRIED.includes(s.status)) ? 'HAS_PLAN' : null;
}

/**
 * Until when a purchase of the offer is free: the end of the organization's
 * running trial of it, or of one that shares a module with it, the latest of
 * several. `null` where no free day is left; what is bought is then charged at
 * once.
 */
export function freeUntil(offer: ModuleOfferId, subscriptions: readonly CheckoutSubscription[], now: Date): Date | null {
    return subscriptions.reduce<Date | null>((latest, s) => {
        const end = s.status === 'TRIALING' && sharesModule(offer, s.offer) ? s.trialEndsAt : null;
        return end !== null && end > now && (latest === null || end > latest) ? end : latest;
    }, null);
}

const DAY = 24 * 60 * 60 * 1000;

/** The same in days, as Stripe counts them: whole ones, so a started day is given in full. */
export const freeDaysFrom = (now: Date, until: Date): number => Math.max(1, Math.ceil((until.getTime() - now.getTime()) / DAY));
