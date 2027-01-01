/**
 * Which Stripe price is a seat of which module offer.
 *
 * One price for each offer, a month for one seat, made in Stripe by whoever
 * runs the deployment and named in its environment, as the workspace plans'
 * are (`STRIPE_PRICE_ID_PRO`). No amount stands in the source. An offer
 * without a price cannot be bought by card here.
 *
 * The four names are read as they are set. Two offers under one price would
 * give whoever pays for one the other, so such a price is nobody's.
 */
import { MODULE_OFFERS, type ModuleOfferId } from './module-plans';

function configured(): Readonly<Record<ModuleOfferId, string | undefined>> {
    return {
        CRM: process.env.STRIPE_PRICE_ID_MODULE_CRM,
        ERP: process.env.STRIPE_PRICE_ID_MODULE_ERP,
        BUSINESS: process.env.STRIPE_PRICE_ID_MODULE_BUSINESS,
        PM: process.env.STRIPE_PRICE_ID_MODULE_PM,
    };
}

/**
 * The settings of Stripe's customer portal for modules: a page of its own,
 * because the one for workspace plans offers their prices. `null` where none is
 * set, and nothing is sold by card then: who buys must be able to cancel.
 */
export function modulePortalConfiguration(): string | null {
    return process.env.STRIPE_PORTAL_CONFIGURATION_ID_MODULES || null;
}

/** Whether a card can pay for the offer in this deployment. */
export function isSoldByCard(offer: ModuleOfferId): boolean {
    return seatPriceOf(offer) !== null && modulePortalConfiguration() !== null;
}

/** The offer a price is a seat of, or `null` for any other price. */
export function offerOfPrice(priceId: string): ModuleOfferId | null {
    const prices = configured();
    const offers = MODULE_OFFERS.filter((offer) => prices[offer] === priceId);
    return offers.length === 1 ? offers[0] : null;
}

/** The price of a seat of the offer, or `null` where it cannot be bought by card. */
export function seatPriceOf(offer: ModuleOfferId): string | null {
    const priceId = configured()[offer];
    return priceId && offerOfPrice(priceId) === offer ? priceId : null;
}
