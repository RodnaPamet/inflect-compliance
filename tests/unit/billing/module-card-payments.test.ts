/**
 * What an organization's card payments say about its module subscriptions, and
 * which price is a seat of which offer. Pure: no database and no Stripe.
 */
import {
    cardPaymentEvents,
    offerPaymentsOf,
    type CardPaidRow,
    type CardSubscription,
} from '@/lib/billing/module-card-payments';
import { offerOfPrice, seatPriceOf } from '@/lib/billing/module-prices';
import type { ModuleOfferId } from '@/lib/billing/module-plans';

const PRICES: Record<string, ModuleOfferId> = { price_crm: 'CRM', price_erp: 'ERP', price_business: 'BUSINESS', price_pm: 'PM' };
const byPrice = (id: string) => PRICES[id] ?? null;

function sub(id: string, status: string, items: Array<[price: string | null, quantity: number | null]>, namedOffer: ModuleOfferId | null = null): CardSubscription {
    return { id, status, namedOffer, items: items.map(([priceId, quantity]) => ({ priceId, quantity })) };
}
const row = (offer: ModuleOfferId, stripeSubscriptionId: string | null, over: Partial<CardPaidRow> = {}): CardPaidRow => ({
    offer,
    status: 'ACTIVE',
    provider: stripeSubscriptionId === null ? 'OPERATOR' : 'STRIPE',
    stripeSubscriptionId,
    seats: 3,
    graceEndsAt: null,
    ...over,
});
const NOW = new Date('2027-02-10T09:00:00Z');
const inHours = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000);
const read = (subs: CardSubscription[], rows: CardPaidRow[] = []) => cardPaymentEvents(subs, rows, byPrice, NOW);

describe('what the customer pays for', () => {
    it.each(['active', 'trialing'])('%s: the offer, with the seats bought', (status) => {
        expect(read([sub('sub_1', status, [['price_crm', 5]])])).toEqual({
            events: [{ offer: 'CRM', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_1' }],
            paidForNothing: [],
        });
    });

    it.each(['past_due', 'unpaid', 'paused', 'a_status_of_next_year'])('%s: a payment is owed, and the seats are not touched', (status) => {
        expect(read([sub('sub_1', status, [['price_crm', 9]])], [row('CRM', 'sub_1')]).events).toEqual([
            { offer: 'CRM', kind: 'PAYMENT_FAILED', stripeSubscriptionId: 'sub_1' },
        ]);
    });

    it.each(['incomplete', 'incomplete_expired', 'canceled'])('%s: nothing', (status) => {
        expect(read([sub('sub_1', status, [['price_crm', 5]])])).toEqual({ events: [], paidForNothing: [] });
    });

    it('adds up the seats of two subscriptions of one offer, and names the first', () => {
        expect(read([sub('sub_2', 'active', [['price_crm', 3]]), sub('sub_1', 'active', [['price_crm', 5]])]).events).toEqual([
            { offer: 'CRM', kind: 'ACTIVATED', seats: 8, stripeSubscriptionId: 'sub_2' },
        ]);
    });

    it('counts the paid one of two, whichever Stripe lists first', () => {
        const paid = sub('sub_paid', 'active', [['price_crm', 5]]);
        const owed = sub('sub_owed', 'past_due', [['price_crm', 50]]);
        for (const subs of [[paid, owed], [owed, paid]]) {
            expect(read(subs).events).toEqual([{ offer: 'CRM', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_paid' }]);
        }
    });

    it('reads each item of a subscription that holds several offers', () => {
        expect(read([sub('sub_1', 'active', [['price_crm', 5], ['price_erp', 2]])]).events).toEqual([
            { offer: 'CRM', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_1' },
            { offer: 'ERP', kind: 'ACTIVATED', seats: 2, stripeSubscriptionId: 'sub_1' },
        ]);
    });

    it.each([0, null])('an item with %s seats buys nothing', (quantity) => {
        expect(read([sub('sub_1', 'active', [['price_crm', quantity]])])).toEqual({ events: [], paidForNothing: [] });
    });
});

describe('what ended', () => {
    it('ends an offer that no subscription pays for any more', () => {
        expect(read([], [row('CRM', 'sub_1')]).events).toEqual([{ offer: 'CRM', kind: 'ENDED', stripeSubscriptionId: null }]);
    });

    it('never ends one that no card ever paid for', () => {
        expect(read([], [row('ERP', null)]).events).toEqual([]);
        expect(read([sub('sub_1', 'active', [['price_crm', 5]])], [row('ERP', null)]).events.map((e) => e.offer)).toEqual(['CRM']);
    });

    it('a change of offer in the portal ends the old one first', () => {
        expect(read([sub('sub_1', 'active', [['price_business', 5]])], [row('CRM', 'sub_1')]).events).toEqual([
            { offer: 'CRM', kind: 'ENDED', stripeSubscriptionId: null },
            { offer: 'BUSINESS', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_1' },
        ]);
    });
});

describe('a plan that begins owed', () => {
    const owed = sub('sub_1', 'past_due', [['price_business', 5]]);

    it('is begun and then unpaid where nothing stands here for it: a change of plan that the card declined', () => {
        // With the three seats that were paid for, not the five asked for.
        expect(read([owed], [row('CRM', 'sub_1')]).events).toEqual([
            { offer: 'CRM', kind: 'ENDED', stripeSubscriptionId: null },
            { offer: 'BUSINESS', kind: 'ACTIVATED', seats: 3, stripeSubscriptionId: 'sub_1' },
            { offer: 'BUSINESS', kind: 'PAYMENT_FAILED', stripeSubscriptionId: 'sub_1' },
        ]);
    });

    it('has no days where nobody can say since when it is owed: they began under a plan that has ended', () => {
        const noDays = [
            { offer: 'BUSINESS', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_1' },
            { offer: 'BUSINESS', kind: 'PAYMENT_FAILED', graceDays: 0, stripeSubscriptionId: 'sub_1' },
        ];
        expect(read([owed], [row('BUSINESS', null, { status: 'ENDED' })]).events).toEqual(noDays);
        expect(read([owed]).events).toEqual(noDays);
    });

    it('is only unpaid where it stands, also after it was ended for that', () => {
        for (const status of ['ACTIVE', 'PAST_DUE', 'ENDED']) {
            expect(read([owed], [row('BUSINESS', 'sub_1', { status, provider: 'LIFECYCLE' })]).events.map((e) => e.kind)).toEqual(['PAYMENT_FAILED']);
        }
    });

    it('is the same debt under another subscription of the same plan', () => {
        expect(read([owed], [row('BUSINESS', 'sub_cancelled', { status: 'PAST_DUE', graceEndsAt: inHours(48) })]).events).toEqual([
            { offer: 'BUSINESS', kind: 'PAYMENT_FAILED', stripeSubscriptionId: 'sub_1' },
        ]);
    });
});

describe('a plan changed while a payment is owed', () => {
    const owed = sub('sub_1', 'past_due', [['price_erp', 500]]);
    /** What ERP begins with, after CRM stood like this. */
    const after = (crm: Partial<CardPaidRow>) => {
        const [ended, begun, failed, ...more] = read([owed], [row('CRM', 'sub_1', crm)]).events;
        expect(ended).toEqual({ offer: 'CRM', kind: 'ENDED', stripeSubscriptionId: null });
        expect(more).toEqual([]);
        return { seats: begun?.seats, graceDays: failed?.graceDays };
    };

    it('has the whole days that are left of the grace, and no more seats than before', () => {
        expect(after({ status: 'PAST_DUE', graceEndsAt: inHours(24 * 5 + 7) })).toEqual({ seats: 3, graceDays: 5 });
        expect(after({ status: 'PAST_DUE', graceEndsAt: inHours(23) })).toEqual({ seats: 3, graceDays: 0 });
        expect(after({ status: 'PAST_DUE', graceEndsAt: inHours(-100) })).toEqual({ seats: 3, graceDays: 0 });
        expect(after({ status: 'PAST_DUE', graceEndsAt: inHours(48), seats: null })).toEqual({ seats: 500, graceDays: 2 });
        // Ended by the daily job for not being paid.
        expect(after({ status: 'ENDED', provider: 'LIFECYCLE', graceEndsAt: null })).toEqual({ seats: 3, graceDays: 0 });
        // Stopped by the operator, who gave it no days.
        expect(after({ status: 'SUSPENDED' })).toEqual({ seats: 3, graceDays: 0 });
        // In good standing until now, the change itself is what was not paid.
        expect(after({ status: 'ACTIVE' })).toEqual({ seats: 3, graceDays: undefined });
    });

    it('is a plan like any other once it is paid, with the seats bought', () => {
        expect(read([sub('sub_1', 'active', [['price_erp', 500]])], [row('CRM', 'sub_1', { status: 'PAST_DUE', graceEndsAt: inHours(-100) })]).events).toEqual([
            { offer: 'CRM', kind: 'ENDED', stripeSubscriptionId: null },
            { offer: 'ERP', kind: 'ACTIVATED', seats: 500, stripeSubscriptionId: 'sub_1' },
        ]);
    });
});

describe('a payment for nothing', () => {
    const pays = [sub('sub_1', 'active', [['price_erp', 3]])];
    const nothing = (why: string, offer = 'ERP') => ({ events: [], paidForNothing: [{ stripeSubscriptionId: 'sub_1', offer, why }] });

    it('does not take over a plan that the operator gave, in any state of it', () => {
        for (const status of ['ACTIVE', 'PAST_DUE', 'SUSPENDED']) {
            expect(read(pays, [row('ERP', null, { status })])).toEqual(nothing('GIVEN_BY_HAND'));
        }
        // A trial and a plan that is over are bought.
        for (const status of ['TRIALING', 'ENDED']) {
            expect(read(pays, [row('ERP', null, { status })]).events.map((e) => e.kind)).toEqual(['ACTIVATED']);
        }
    });

    it('does not bring back what the operator ended, and does what the daily job ended', () => {
        for (const provider of ['OPERATOR', 'SANDBOX']) {
            expect(read(pays, [row('ERP', 'sub_1', { status: 'ENDED', provider })])).toEqual(nothing('ENDED_BY_HAND'));
        }
        for (const provider of ['LIFECYCLE', 'STRIPE']) {
            expect(read(pays, [row('ERP', 'sub_1', { status: 'ENDED', provider })]).events.map((e) => e.kind)).toEqual(['ACTIVATED']);
        }
        // Bought anew after that: another subscription.
        expect(read(pays, [row('ERP', 'sub_0', { status: 'ENDED', provider: 'OPERATOR' })]).events.map((e) => e.kind)).toEqual(['ACTIVATED']);
    });

    it('does not bring back under another offer what the operator ended, and knows it again until Stripe ends it', () => {
        const ended = row('CRM', 'sub_1', { status: 'ENDED', provider: 'OPERATOR' });
        expect(read(pays, [ended])).toEqual(nothing('ENDED_BY_HAND'));
        expect(read([sub('sub_1', 'past_due', [['price_erp', 3]])], [ended])).toEqual(nothing('ENDED_BY_HAND'));
        // Over in Stripe too, nothing stands behind it any more.
        expect(read([sub('sub_1', 'canceled', [['price_erp', 3]])], [ended]).events).toEqual([{ offer: 'CRM', kind: 'ENDED', stripeSubscriptionId: null }]);
        // Another subscription, bought since, is no part of it.
        expect(read([sub('sub_2', 'active', [['price_erp', 3]])], [ended]).events.map((e) => [e.offer, e.kind])).toEqual([['CRM', 'ENDED'], ['ERP', 'ACTIVATED']]);
    });

    it('is not one for a plan that the same subscription pays for beside the one ended by hand', () => {
        const rows = [row('CRM', 'sub_1', { status: 'ENDED', provider: 'OPERATOR' }), row('ERP', 'sub_1')];
        expect(read([sub('sub_1', 'active', [['price_erp', 5]])], rows)).toEqual({
            events: [{ offer: 'ERP', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_1' }],
            paidForNothing: [],
        });
        expect(read([sub('sub_1', 'past_due', [['price_erp', 5]])], rows).events).toEqual([{ offer: 'ERP', kind: 'PAYMENT_FAILED', stripeSubscriptionId: 'sub_1' }]);
    });

    it('is one for an offer that is not on sale, and the rest is read all the same', () => {
        expect(read([sub('sub_1', 'active', [['price_pm', 3]])])).toEqual(nothing('NOT_SOLD', 'PM'));
        expect(read([sub('sub_1', 'active', [['price_pm', 3], ['price_crm', 2]])]).events.map((e) => e.offer)).toEqual(['CRM']);
    });
});

describe('a price that is not configured', () => {
    it('is the offer the subscription already stands behind, before what its checkout wrote', () => {
        const old = sub('sub_1', 'active', [['price_last_year', 5]], 'CRM');
        expect(read([old], [row('BUSINESS', 'sub_1')]).events).toEqual([
            { offer: 'BUSINESS', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_1' },
        ]);
        expect(read([old]).events).toEqual([{ offer: 'CRM', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_1' }]);
    });

    it('is nobody’s where neither says it, or where the subscription holds several things', () => {
        expect(read([sub('sub_1', 'active', [['price_other', 1]])])).toEqual({ events: [], paidForNothing: [{ stripeSubscriptionId: 'sub_1', offer: null, why: 'NAMES_NO_OFFER' }] });
        expect(read([sub('sub_2', 'active', [['price_other', 1], ['price_crm', 5]], 'ERP')])).toEqual({
            events: [{ offer: 'CRM', kind: 'ACTIVATED', seats: 5, stripeSubscriptionId: 'sub_2' }],
            paidForNothing: [{ stripeSubscriptionId: 'sub_2', offer: null, why: 'NAMES_NO_OFFER' }],
        });
    });

    it('says nothing of one that has ended', () => {
        expect(offerPaymentsOf([sub('sub_1', 'canceled', [['price_other', 1]])], [], byPrice).unnamed).toEqual([]);
    });
});

describe('the prices this deployment names', () => {
    const NAMES = ['CRM', 'ERP', 'BUSINESS', 'PM'].map((offer) => `STRIPE_PRICE_ID_MODULE_${offer}`);
    const saved = NAMES.map((name) => process.env[name]);
    beforeEach(() => NAMES.forEach((name) => delete process.env[name]));
    afterAll(() =>
        NAMES.forEach((name, i) => {
            if (saved[i] === undefined) delete process.env[name];
            else process.env[name] = saved[i];
        }),
    );

    it('is each price’s own offer, and none where none is set', () => {
        expect(seatPriceOf('CRM')).toBeNull();
        process.env.STRIPE_PRICE_ID_MODULE_CRM = 'price_a';
        process.env.STRIPE_PRICE_ID_MODULE_PM = 'price_b';
        expect([offerOfPrice('price_a'), offerOfPrice('price_b'), offerOfPrice('price_c')]).toEqual(['CRM', 'PM', null]);
        expect([seatPriceOf('CRM'), seatPriceOf('ERP'), seatPriceOf('PM')]).toEqual(['price_a', null, 'price_b']);
    });

    it('a price named twice is nobody’s: one offer would be sold as the other', () => {
        process.env.STRIPE_PRICE_ID_MODULE_CRM = 'price_a';
        process.env.STRIPE_PRICE_ID_MODULE_BUSINESS = 'price_a';
        expect(offerOfPrice('price_a')).toBeNull();
        expect([seatPriceOf('CRM'), seatPriceOf('BUSINESS')]).toEqual([null, null]);
    });

    it('an empty setting is no price', () => {
        process.env.STRIPE_PRICE_ID_MODULE_CRM = '';
        expect(seatPriceOf('CRM')).toBeNull();
    });
});
