/**
 * Whether an organization's owner may start a module trial themselves
 * (Inflect Business P12.2d, the sandbox checkout). Pure: the plans an owner
 * reads and the command that starts a trial ask this one rule, so the screen
 * offers a trial exactly where the command takes it.
 *
 * A trial is the one plan an owner takes alone. It costs nothing, so it needs
 * no paid checkout (`MODULE_PAID_CHECKOUT_ACTIVE`), but it is still a
 * commercial act of the organization: it uses the offer's one trial for good,
 * and the module turns read-only when it ends. So it is an organization
 * OWNER's (an admin reads the plans and may not start one), and it is refused,
 * in this order, where it would not help or could not hold:
 *
 *   - NOT_OFFERED   an audit-edition organization is offered no module, and
 *                   an offer not sold yet (`SOLD_OFFERS`) is offered to nobody;
 *   - SELF_HOSTED   a self-hosted deployment holds every granted module in
 *                   full with no subscription, and a trial would end that;
 *   - NOT_GRANTED   the platform operator has not granted every module of the
 *                   offer to the organization, so the trial would give nothing;
 *   - ALREADY_SUBSCRIBED  the organization has, or had, a subscription in
 *                   any status to an offer sharing a module with this one
 *                   (the offer itself included): a module is tried once, so
 *                   an organization whose CRM trial ended cannot try CRM again
 *                   as part of Inflect Business. An offer sharing no module
 *                   (ERP beside a bought CRM) may still be tried;
 *   - HELD_WITHOUT_PLAN  the organization holds a module of the offer in full
 *                   by its grant alone, as it did before the module was sold
 *                   (`awaitsSubscription`). A trial would be its first
 *                   subscription, which from then on decides: it would turn use
 *                   without an end into 30 days, 7 of grace, and read only.
 *
 * The one writer decides again under the organization's lock (a trial used
 * meanwhile, a payment held on a shared module), and its answer stands.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { BillingMode } from './billing-mode';
import { OFFER_MODULES, awaitsSubscription, isKnownOffer, isSoldOffer, type ModuleOfferId } from './module-plans';

export const MODULE_TRIAL_REFUSALS = [
    'NOT_OFFERED',
    'SELF_HOSTED',
    'NOT_GRANTED',
    'ALREADY_SUBSCRIBED',
    'HELD_WITHOUT_PLAN',
] as const;
export type ModuleTrialRefusal = (typeof MODULE_TRIAL_REFUSALS)[number];

export interface ModuleTrialFacts {
    readonly offer: ModuleOfferId;
    /** `AUDIT` for an audit-edition organization. */
    readonly edition: string | undefined;
    readonly billingMode: BillingMode;
    /** The modules granted to the organization now (revoked grants left out). */
    readonly granted: readonly GrantedModuleId[];
    /** The offers the organization has a subscription row for, in any status, as stored. */
    readonly subscribedOffers: readonly string[];
}

export function moduleTrialRefusal(f: ModuleTrialFacts): ModuleTrialRefusal | null {
    if (f.edition === 'AUDIT' || !isSoldOffer(f.offer)) return 'NOT_OFFERED';
    if (f.billingMode === 'SELFHOSTED') return 'SELF_HOSTED';
    if (!OFFER_MODULES[f.offer].every((m) => f.granted.includes(m))) return 'NOT_GRANTED';
    const modules = OFFER_MODULES[f.offer];
    // An offer this build does not know may cover any module, this one's too.
    if (f.subscribedOffers.some((o) => !isKnownOffer(o) || OFFER_MODULES[o].some((m) => modules.includes(m)))) {
        return 'ALREADY_SUBSCRIBED';
    }
    if (modules.some((m) => awaitsSubscription(m, f.subscribedOffers))) return 'HELD_WITHOUT_PLAN';
    return null;
}
