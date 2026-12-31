/**
 * Whether an organization may buy a module offer by card. Pure: no database.
 */
import {
    MODULE_CHECKOUT_REFUSALS,
    freeDaysFrom,
    freeUntil,
    moduleCheckoutRefusal,
    sharesModule,
    type CheckoutSubscription,
    type ModuleCheckoutFacts,
} from '@/lib/billing/module-checkout';

const facts = (over: Partial<ModuleCheckoutFacts> = {}): ModuleCheckoutFacts => ({
    offer: 'CRM',
    edition: undefined,
    billingMode: 'SAAS',
    byCard: true,
    granted: ['CRM', 'ERP'],
    subscriptions: [],
    ...over,
});
const plan = (offer: string, over: Partial<CheckoutSubscription> = {}): CheckoutSubscription => ({
    offer,
    status: 'ACTIVE',
    paymentHeldSince: null,
    stripeSubscriptionId: null,
    trialEndsAt: null,
    ...over,
});
const refusal = (over: Partial<ModuleCheckoutFacts>) => moduleCheckoutRefusal(facts(over));

it('sells an offer that is on sale, granted and running nowhere', () => {
    expect(refusal({})).toBeNull();
    expect(refusal({ offer: 'BUSINESS' })).toBeNull();
});

it.each([
    ['NOT_OFFERED', { edition: 'AUDIT' }],
    ['NOT_OFFERED', { offer: 'PM', granted: ['PM'] }],
    ['SELF_HOSTED', { billingMode: 'SELFHOSTED' }],
    ['NOT_BY_CARD', { byCard: false }],
    ['NOT_GRANTED', { offer: 'BUSINESS', granted: ['CRM'] }],
    ['PAID_BY_CARD', { subscriptions: [plan('CRM', { stripeSubscriptionId: 'sub_1' })] }],
    ['PAID_BY_CARD', { offer: 'BUSINESS', subscriptions: [plan('ERP', { status: 'PAST_DUE', stripeSubscriptionId: 'sub_1' })] }],
    // Ended here after weeks unpaid, and still in Stripe: buying it again would be charged beside it.
    ['PAID_BY_CARD', { subscriptions: [plan('BUSINESS', { status: 'ENDED', stripeSubscriptionId: 'sub_1' })] }],
    ['HAS_PLAN', { subscriptions: [plan('CRM')] }],
    ['HAS_PLAN', { subscriptions: [plan('BUSINESS', { status: 'SUSPENDED' })] }],
    ['HAS_PLAN', { subscriptions: [plan('CRM', { status: 'TRIALING', paymentHeldSince: new Date(0) })] }],
    ['HAS_PLAN', { subscriptions: [plan('AN_OFFER_OF_NEXT_YEAR')] }],
] as const)('refuses as %s: %j', (code, over) => {
    expect(refusal(over as Partial<ModuleCheckoutFacts>)).toBe(code);
});

it('every refusal is met above, and the first that holds is the answer', () => {
    // Everything is wrong at once: the order of the list is the order asked.
    const all: Partial<ModuleCheckoutFacts> = { edition: 'AUDIT', billingMode: 'SELFHOSTED', byCard: false, granted: [], subscriptions: [plan('CRM', { stripeSubscriptionId: 'sub_1' }), plan('BUSINESS')] };
    const mended: Array<Partial<ModuleCheckoutFacts>> = [{}, { edition: undefined }, { billingMode: 'SAAS' }, { byCard: true }, { granted: ['CRM'] }, { subscriptions: [plan('BUSINESS')] }];
    const answers = mended.map((_, i) => refusal(Object.assign({}, all, ...mended.slice(0, i + 1))));
    expect(answers).toEqual([...MODULE_CHECKOUT_REFUSALS]);
});

it('a trial, a plan that ended and a plan of another module keep nobody from buying', () => {
    for (const s of [plan('CRM', { status: 'TRIALING' }), plan('BUSINESS', { status: 'ENDED' }), plan('ERP', { stripeSubscriptionId: 'sub_2' }), plan('PM')]) {
        expect(refusal({ subscriptions: [s] })).toBeNull();
    }
});

it('offers share a module where one covers what the other covers', () => {
    expect([sharesModule('CRM', 'BUSINESS'), sharesModule('BUSINESS', 'ERP'), sharesModule('CRM', 'ERP'), sharesModule('CRM', 'PM')]).toEqual([true, true, false, false]);
});

describe('free days that are left (owner decision 866)', () => {
    const now = new Date('2027-01-10T12:00:00Z');
    const day = (iso: string) => new Date(`${iso}T12:00:00Z`);
    const trial = (offer: string, end: string, over: Partial<CheckoutSubscription> = {}) => plan(offer, { status: 'TRIALING', trialEndsAt: day(end), ...over });

    it('are those of a running trial that shares a module, the latest of several', () => {
        expect(freeUntil('CRM', [trial('CRM', '2027-01-20')], now)).toEqual(day('2027-01-20'));
        expect(freeUntil('BUSINESS', [trial('ERP', '2027-01-25'), trial('CRM', '2027-01-20')], now)).toEqual(day('2027-01-25'));
        expect(freeUntil('CRM', [trial('BUSINESS', '2027-01-20'), trial('CRM', '2027-01-25')], now)).toEqual(day('2027-01-25'));
    });

    it('are none where no trial runs, it is of another module, or its days are over', () => {
        for (const s of [
            [],
            [trial('ERP', '2027-01-20')],
            // Its days of grace may run still: full use, and no free day.
            [trial('CRM', '2027-01-10')],
            [trial('CRM', '2027-01-20', { status: 'ENDED' })],
            [plan('CRM', { status: 'TRIALING' })],
        ]) {
            expect(freeUntil('CRM', s, now)).toBeNull();
        }
    });

    it('are counted whole, and a started one in full', () => {
        expect(freeDaysFrom(now, day('2027-01-20'))).toBe(10);
        expect(freeDaysFrom(now, new Date('2027-01-20T12:00:01Z'))).toBe(11);
        expect(freeDaysFrom(now, new Date('2027-01-10T12:00:01Z'))).toBe(1);
    });
});
