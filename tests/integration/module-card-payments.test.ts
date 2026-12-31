/**
 * An organization that pays its modules by card: from Stripe's signed webhook
 * to its module subscriptions, on the real route, the real writer and the real
 * database. Stripe is a stand-in that answers which subscriptions the customer
 * has now; the signature is made and checked by Stripe's own library.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { MODULE_PLAN_DEFAULTS, commercialTermsOf, type ModuleOfferId } from '@/lib/billing/module-plans';
import { applyModuleCardEvent, compareCardPayments } from '@/app-layer/usecases/module-card-payments';
import { applyCardPayments, recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';
import type { CardSubscription } from '@/lib/billing/module-card-payments';

const SUITE = randomUUID().slice(0, 8);
const WEBHOOK_SECRET = `whsec_${SUITE}`;
const PRICES: Record<'CRM' | 'ERP' | 'BUSINESS', string> = { CRM: `price_crm_${SUITE}`, ERP: `price_erp_${SUITE}`, BUSINESS: `price_biz_${SUITE}` };
const SETTINGS: Record<string, string> = {
    STRIPE_SECRET_KEY: `sk_test_${SUITE}`,
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICE_ID_MODULE_CRM: PRICES.CRM,
    STRIPE_PRICE_ID_MODULE_ERP: PRICES.ERP,
    STRIPE_PRICE_ID_MODULE_BUSINESS: PRICES.BUSINESS,
};
const saved = Object.fromEntries(Object.keys(SETTINGS).map((name) => [name, process.env[name]]));

type Live = { id: string; status: string; metadata?: Record<string, string>; items: Array<[price: string, quantity: number]> };
/** What Stripe holds, by customer. */
const mockLive: Record<string, Live[]> = {};
let mockListFails: Error | null = null;
/** What Stripe says of a customer it is asked for by itself. */
let mockCustomer: 'KNOWN' | 'DELETED' | 'UNKNOWN' = 'KNOWN';
const mockList = jest.fn();
jest.mock('stripe', () => {
    const RealStripe = jest.requireActual<typeof import('stripe').default>('stripe');
    return {
        __esModule: true,
        default: class {
            webhooks = new RealStripe('sk_test_unused').webhooks;
            customers = {
                retrieve: async (id: string) => {
                    if (mockCustomer === 'UNKNOWN') throw Object.assign(new Error('No such customer'), { code: 'resource_missing' });
                    return { id, deleted: mockCustomer === 'DELETED' };
                },
            };
            subscriptions = {
                list: (params: { customer: string }) => {
                    mockList(params);
                    return (async function* () {
                        if (mockListFails) throw mockListFails;
                        for (const s of mockLive[params.customer] ?? []) {
                            yield { id: s.id, status: s.status, metadata: s.metadata ?? {}, items: { data: s.items.map(([id, quantity]) => ({ price: { id }, quantity })) } };
                        }
                    })();
                },
            };
        },
    };
});

let mockPlanChanges = true;
jest.mock('@/lib/billing/module-plan-brake', () =>
    Object.defineProperty({}, 'MODULE_PLAN_CHANGES_ACTIVE', { enumerable: true, get: () => mockPlanChanges }),
);
const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { debug: jest.fn(), info: jest.fn(), warn: (...args: unknown[]) => mockWarn(...args), error: jest.fn(), fatal: jest.fn() },
}));

import Stripe from 'stripe';
import { POST } from '@/app/api/stripe/webhook/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const DAY = 24 * 60 * 60 * 1000;
const orgIds: string[] = [];
let organizationId = '';
let slug = '';
let customer = '';
let seq = 0;
const FOR_NOTHING = 'An organization pays Stripe for something it does not get';
const nextEventId = () => `evt_${SUITE}_${seq++}`;

/** Sends Stripe's signed event to the route; its status. */
async function deliver(type: string, over: { id?: string; customer?: string; object?: Record<string, unknown> } = {}): Promise<number> {
    const payload = JSON.stringify({
        id: over.id ?? nextEventId(),
        object: 'event',
        type,
        data: { object: { id: 'sub_of_the_event', customer: over.customer ?? customer, ...over.object } },
    });
    const signature = new Stripe('sk_test_unused').webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    const res = await POST(
        new NextRequest('http://localhost/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': signature }, body: payload }),
    );
    return res.status;
}
const has = (...subs: Live[]) => {
    mockLive[customer] = subs;
};
const pays = (offer: keyof typeof PRICES, quantity: number, over: Partial<Live> = {}): Live => ({ id: `sub_${offer}`, status: 'active', items: [[PRICES[offer], quantity]], ...over });
const row = (offer: ModuleOfferId) =>
    prisma.organizationModuleSubscription.findUnique({ where: { organizationId_offer: { organizationId, offer } } });
const logged = () => prisma.moduleBillingEvent.findMany({ where: { organizationId }, orderBy: [{ occurredAt: 'asc' }] });
/** An event of the operator's, a moment ago. */
const operator = (offer: ModuleOfferId, kind: 'ACTIVATED' | 'SUSPENDED' | 'ENDED' | 'PAYMENT_UNCERTAIN') =>
    recordModuleBillingEvent({ organizationSlug: slug, provider: 'OPERATOR', providerEventId: nextEventId(), offer, kind, occurredAt: new Date(), ...(kind === 'ACTIVATED' && { seats: null }) });

/** What the organization may do with the module now. */
const access = async (module: 'CRM' | 'ERP') =>
    commercialTermsOf(await prisma.organizationModuleSubscription.findMany({ where: { organizationId } }), new Date(), 'SAAS', ['CRM', 'ERP']).find((t) => t.module === module)?.access;
/** CRM with three seats, paid twenty days ago and owed for so many days. */
async function owedFor(days: number): Promise<void> {
    for (const [status, ago] of [['active', 20], ['past_due', days]] as const) {
        const crm: CardSubscription = { id: 'sub_CRM', status, namedOffer: null, items: [{ priceId: PRICES.CRM, quantity: 3 }] };
        await applyCardPayments({ organizationId, stripeEventId: nextEventId(), readAt: new Date(Date.now() - ago * DAY), subscriptions: [crm] });
    }
}

beforeAll(() => {
    Object.assign(process.env, SETTINGS);
});

beforeEach(async () => {
    slug = `card-${SUITE}-${orgIds.length}`;
    customer = `cus_${SUITE}_${orgIds.length}`;
    organizationId = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    orgIds.push(organizationId);
    await prisma.organizationBillingAccount.create({ data: { organizationId, stripeCustomerId: customer } });
    await prisma.organizationModuleGrant.createMany({ data: (['CRM', 'ERP'] as const).map((module) => ({ organizationId, module })) });
    mockListFails = null;
    mockCustomer = 'KNOWN';
    mockPlanChanges = true;
    mockWarn.mockClear();
    mockList.mockClear();
});

afterAll(async () => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
    await prisma.organizationBillingAccount.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await prisma.$disconnect();
});

describe('a card that pays', () => {
    it('gives the offer with its seats, once, and grants no module', async () => {
        has(pays('CRM', 5));
        const id = nextEventId();
        expect(await deliver('checkout.session.completed', { id })).toBe(200);
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 5, provider: 'STRIPE', stripeSubscriptionId: 'sub_CRM', version: 1 });
        expect(await logged()).toMatchObject([{ provider: 'STRIPE', providerEventId: `${id}:CRM:ACTIVATED`, outcome: 'APPLIED', seats: 5, seatsStated: true }]);
        const audit = await prisma.orgAuditLog.findMany({ where: { organizationId, action: 'ORG_MODULE_SUBSCRIPTION_CHANGED' } });
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ actorType: 'SYSTEM', detailsJson: { by: 'card-payment', offer: 'CRM', to: 'ACTIVE', seats: 5 } });
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId } })).toBe(2);

        // Stripe sends it again.
        expect(await deliver('checkout.session.completed', { id })).toBe(200);
        expect(await logged()).toHaveLength(1);
        expect((await row('CRM'))?.version).toBe(1);
    });

    it('follows the seats, a payment that fails, the payment after it, and the end', async () => {
        has(pays('CRM', 5));
        await deliver('customer.subscription.created');
        has(pays('CRM', 8));
        await deliver('customer.subscription.updated');
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 8 });

        has(pays('CRM', 80, { status: 'past_due' }));
        const before = Date.now();
        await deliver('invoice.payment_failed');
        const owed = await row('CRM');
        // Nothing more is given before it is paid.
        expect(owed).toMatchObject({ status: 'PAST_DUE', seats: 8, stripeSubscriptionId: 'sub_CRM' });
        expect((owed?.graceEndsAt?.getTime() ?? 0) - before).toBeGreaterThanOrEqual(MODULE_PLAN_DEFAULTS.graceDays * DAY);
        // The grace does not begin again with the next try, or when Stripe gives up.
        has(pays('CRM', 80, { status: 'unpaid' }));
        await deliver('customer.subscription.updated');
        expect((await row('CRM'))?.graceEndsAt).toEqual(owed?.graceEndsAt);

        has(pays('CRM', 80));
        await deliver('invoice.payment_succeeded');
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 80, graceEndsAt: null });

        has();
        await deliver('customer.subscription.deleted');
        expect(await row('CRM')).toMatchObject({ status: 'ENDED', stripeSubscriptionId: null });
        expect((await row('CRM'))?.exportUntil?.getTime()).toBeGreaterThan(Date.now());
    });

    it('waits for the first payment', async () => {
        has(pays('CRM', 5, { status: 'incomplete' }));
        expect(await deliver('customer.subscription.created')).toBe(200);
        expect(await row('CRM')).toBeNull();
        expect(await logged()).toEqual([]);
    });

    it('a change of offer in the portal ends the old one and begins the new', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        has(pays('CRM', 5, { items: [[PRICES.BUSINESS, 5]] }));
        await deliver('customer.subscription.updated');
        expect(await row('CRM')).toMatchObject({ status: 'ENDED', stripeSubscriptionId: null });
        expect(await row('BUSINESS')).toMatchObject({ status: 'ACTIVE', seats: 5, stripeSubscriptionId: 'sub_CRM' });
        // And back.
        has(pays('CRM', 5));
        await deliver('customer.subscription.updated');
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 5 });
        expect(await row('BUSINESS')).toMatchObject({ status: 'ENDED' });
    });

    it('changing the plan while a payment is owed gives no new days of grace, and no more seats', async () => {
        // The days are over, and CRM is read only.
        await owedFor(10);
        expect(await access('CRM')).toBe('READ_ONLY');

        has(pays('CRM', 500, { status: 'past_due', items: [[PRICES.ERP, 500]] }));
        expect(await deliver('customer.subscription.updated')).toBe(200);
        expect(await row('ERP')).toMatchObject({ status: 'PAST_DUE', seats: 3, stripeSubscriptionId: 'sub_CRM' });
        expect(await access('ERP')).toBe('READ_ONLY');
        // And back again.
        has(pays('CRM', 3, { status: 'past_due' }));
        expect(await deliver('customer.subscription.updated')).toBe(200);
        expect(await access('CRM')).toBe('READ_ONLY');

        has(pays('CRM', 8));
        await deliver('invoice.payment_succeeded');
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 8 });
        expect(await access('CRM')).toBe('FULL');
    });

    it('a detour through a plan that the operator gave makes an old debt no younger', async () => {
        await operator('ERP', 'ACTIVATED');
        await owedFor(10);
        // Changed to the plan it was given, which the card pays for nothing, and back.
        for (const [price, left] of [[PRICES.ERP, 'NONE'], [PRICES.CRM, 'READ_ONLY']] as const) {
            has(pays('CRM', 500, { status: 'past_due', items: [[price, 500]] }));
            expect(await deliver('customer.subscription.updated')).toBe(200);
            expect(await access('CRM')).toBe(left);
        }
        expect(await row('CRM')).toMatchObject({ status: 'PAST_DUE', stripeSubscriptionId: 'sub_CRM' });
        expect(await access('ERP')).toBe('FULL');
    });

    it('two events of one change that arrive at once give the days that were left, whichever is first', async () => {
        await owedFor(4);
        const until = (await row('CRM'))!.graceEndsAt!.getTime();
        has(pays('CRM', 500, { status: 'past_due', items: [[PRICES.BUSINESS, 500]] }));
        expect(await Promise.all(['customer.subscription.updated', 'invoice.payment_failed'].map((type) => deliver(type)))).toEqual([200, 200]);
        const now = await row('BUSINESS');
        expect(now).toMatchObject({ status: 'PAST_DUE', seats: 3, stripeSubscriptionId: 'sub_CRM' });
        expect(now!.graceEndsAt!.getTime()).toBeLessThanOrEqual(until);
        expect(now!.graceEndsAt!.getTime()).toBeGreaterThan(until - DAY - 60_000);
        expect(await row('CRM')).toMatchObject({ status: 'ENDED' });
    });

    it('two checkouts that were both paid give the seats of both, and the end of one leaves the other', async () => {
        has(pays('CRM', 5), pays('CRM', 3, { id: 'sub_second' }));
        await deliver('checkout.session.completed');
        expect(await row('CRM')).toMatchObject({ seats: 8 });
        has(pays('CRM', 3, { id: 'sub_second' }));
        await deliver('customer.subscription.deleted');
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 3, stripeSubscriptionId: 'sub_second' });
    });
});

describe('what the operator decided', () => {
    it('a subscription given by hand is not ended by a card that stops', async () => {
        await operator('ERP', 'ACTIVATED');
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        has();
        await deliver('customer.subscription.deleted');
        expect(await row('CRM')).toMatchObject({ status: 'ENDED' });
        expect(await row('ERP')).toMatchObject({ status: 'ACTIVE', provider: 'OPERATOR', seats: null });
    });

    it('a plan ended by hand stays ended when the owner changes it in the portal, and the operator is told', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        await operator('CRM', 'ENDED');
        has(pays('CRM', 5, { items: [[PRICES.BUSINESS, 5]] }));
        for (const _ of [1, 2]) {
            mockWarn.mockClear();
            expect(await deliver('customer.subscription.updated')).toBe(200);
            expect(mockWarn).toHaveBeenCalledWith(FOR_NOTHING, expect.objectContaining({ payments: [{ stripeSubscriptionId: 'sub_CRM', offer: 'BUSINESS', why: 'ENDED_BY_HAND' }] }));
        }
        expect(await row('BUSINESS')).toBeNull();
        expect(await row('CRM')).toMatchObject({ status: 'ENDED', provider: 'OPERATOR', stripeSubscriptionId: 'sub_CRM' });
        // Stopped in Stripe as well, nothing pays for it any more.
        has();
        await deliver('customer.subscription.deleted');
        expect(await row('CRM')).toMatchObject({ status: 'ENDED', stripeSubscriptionId: null });
    });

    it('an end is recorded for an organization of the audit edition too, whose card paid before', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        await prisma.organization.update({ where: { id: organizationId }, data: { productEdition: 'AUDIT' } });
        has();
        expect(await deliver('customer.subscription.deleted')).toBe(200);
        expect(await row('CRM')).toMatchObject({ status: 'ENDED', stripeSubscriptionId: null });
    });

    it('where the card changes the plan of an audit organization, the old one ends and the new one does not begin', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        await prisma.organization.update({ where: { id: organizationId }, data: { productEdition: 'AUDIT' } });
        has(pays('CRM', 5, { items: [[PRICES.BUSINESS, 5]] }));
        expect(await deliver('customer.subscription.updated')).toBe(500);
        expect(await row('CRM')).toMatchObject({ status: 'ENDED' });
        expect(await row('BUSINESS')).toBeNull();
    });

    it('a suspension stays through the month’s next payment, and lifting it keeps the card behind it', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        await operator('CRM', 'SUSPENDED');
        has(pays('CRM', 7));
        await deliver('invoice.payment_succeeded');
        expect(await row('CRM')).toMatchObject({ status: 'SUSPENDED', seats: 7 });
        await operator('CRM', 'ACTIVATED');
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', stripeSubscriptionId: 'sub_CRM' });
        has();
        await deliver('customer.subscription.deleted');
        expect(await row('CRM')).toMatchObject({ status: 'ENDED' });
    });

    it('a suspension is not lifted by a change of plan, nor by cancelling and buying again', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        await operator('CRM', 'SUSPENDED');
        has(pays('CRM', 5, { items: [[PRICES.BUSINESS, 5]] }));
        await deliver('customer.subscription.updated');
        expect(await row('CRM')).toMatchObject({ status: 'SUSPENDED', stripeSubscriptionId: null });
        expect(await row('BUSINESS')).toMatchObject({ status: 'SUSPENDED', seats: 5, stripeSubscriptionId: 'sub_CRM' });
        // Lifted where it is paid for, it runs on beside the one left behind.
        await operator('BUSINESS', 'ACTIVATED');
        has(pays('CRM', 5, { items: [[PRICES.BUSINESS, 6]] }));
        await deliver('invoice.payment_succeeded');
        expect(await row('BUSINESS')).toMatchObject({ status: 'ACTIVE', seats: 6 });

        has(pays('CRM', 5, { id: 'sub_again' }));
        await deliver('checkout.session.completed');
        expect(await row('CRM')).toMatchObject({ status: 'SUSPENDED', stripeSubscriptionId: null });
        expect(mockWarn).toHaveBeenLastCalledWith(FOR_NOTHING, { component: 'module-card-payments', organizationId, payments: [{ stripeSubscriptionId: 'sub_again', offer: 'CRM', why: 'GIVEN_BY_HAND' }] });
    });

    it('a plan given by hand is not taken over by a change of plan, and stays when the card stops', async () => {
        await operator('ERP', 'ACTIVATED');
        has(pays('CRM', 3));
        await deliver('checkout.session.completed');
        has(pays('CRM', 3, { items: [[PRICES.ERP, 3]] }));
        await deliver('customer.subscription.updated');
        expect(await row('ERP')).toMatchObject({ status: 'ACTIVE', seats: null, provider: 'OPERATOR', stripeSubscriptionId: null });
        has();
        await deliver('customer.subscription.deleted');
        expect(await row('ERP')).toMatchObject({ status: 'ACTIVE', seats: null });
    });

    it('a plan ended by hand stays ended while the card goes on, and the operator is told each time', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        await operator('CRM', 'ENDED');
        await deliver('invoice.payment_succeeded');
        expect(await compareCardPayments({ organizationId, stripeCustomerId: customer }, 'daily')).toEqual({ recorded: 0, paidForNothing: 1 });
        expect(await row('CRM')).toMatchObject({ status: 'ENDED', provider: 'OPERATOR' });
        expect(mockWarn.mock.calls.filter(([m]) => m === FOR_NOTHING)).toHaveLength(2);
    });
});

describe('a change of plan that the card declined', () => {
    it('begins the new plan as owed, so nobody loses the module before the grace is over', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        has(pays('CRM', 5, { status: 'past_due', items: [[PRICES.BUSINESS, 5]] }));
        await deliver('customer.subscription.updated');
        const owed = await row('BUSINESS');
        expect(owed).toMatchObject({ status: 'PAST_DUE', seats: 5, stripeSubscriptionId: 'sub_CRM' });
        expect(owed!.graceEndsAt!.getTime() - Date.now()).toBeGreaterThan((MODULE_PLAN_DEFAULTS.graceDays - 1) * DAY);
        // The next failure does not begin it again.
        await deliver('invoice.payment_failed');
        expect((await row('BUSINESS'))!.graceEndsAt).toEqual(owed!.graceEndsAt);
    });

    it('is found by the daily comparison too', async () => {
        has(pays('CRM', 5, { status: 'past_due' }));
        expect(await compareCardPayments({ organizationId, stripeCustomerId: customer }, 'daily')).toEqual({ recorded: 2, paidForNothing: 0 });
        expect(await row('CRM')).toMatchObject({ status: 'PAST_DUE', seats: 5 });
    });

    it('is told to the operator where a payment held on a shared module refuses it, then and every day', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        await operator('CRM', 'PAYMENT_UNCERTAIN');
        has(pays('CRM', 5, { items: [[PRICES.BUSINESS, 5]] }));
        await deliver('customer.subscription.updated');
        const refused = { payments: [{ stripeSubscriptionId: 'sub_CRM', offer: 'BUSINESS', why: 'REFUSED' }] };
        expect(mockWarn).toHaveBeenLastCalledWith(FOR_NOTHING, expect.objectContaining(refused));
        expect(await compareCardPayments({ organizationId, stripeCustomerId: customer }, 'daily')).toEqual({ recorded: 0, paidForNothing: 1 });
    });
});

describe('events that come late, or half', () => {
    const paid = (seats: number): CardSubscription[] => [{ id: 'sub_CRM', status: 'active', namedOffer: null, items: [{ priceId: PRICES.CRM, quantity: seats }] }];

    it('an older reading that is written later changes nothing, also where the newer one found nothing changed', async () => {
        const base = Date.now() - DAY;
        const apply = (seats: number, minute: number) =>
            applyCardPayments({ organizationId, stripeEventId: nextEventId(), readAt: new Date(base + minute * 60_000), subscriptions: paid(seats) });
        await apply(5, 0);
        // Five seats, six, five again: the last reading is written before the one between.
        await apply(5, 2);
        await apply(6, 1);
        expect(await row('CRM')).toMatchObject({ seats: 5 });
        expect((await logged()).map((e) => e.outcome)).toEqual(['APPLIED', 'STALE', 'IGNORED']);
    });

    it('a delivery that comes again writes only what is not recorded yet', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        // Half of what `id` has to say is recorded already: CRM ended.
        const id = nextEventId();
        await recordModuleBillingEvent({ organizationSlug: slug, provider: 'STRIPE', providerEventId: `${id}:CRM:ENDED`, offer: 'CRM', kind: 'ENDED', occurredAt: new Date(), stripeSubscriptionId: null });
        has(pays('CRM', 5, { items: [[PRICES.BUSINESS, 5]] }));
        expect(await deliver('customer.subscription.updated', { id })).toBe(200);
        expect(await row('BUSINESS')).toMatchObject({ status: 'ACTIVE', seats: 5 });
        expect((await logged()).filter((e) => e.providerEventId.startsWith(id))).toHaveLength(2);
    });

    it('answers 503 while Stripe cannot be read and 500 while plan changes are paused, writing nothing', async () => {
        has(pays('CRM', 5));
        const id = nextEventId();
        mockListFails = new Error('socket hang up');
        expect(await deliver('checkout.session.completed', { id })).toBe(503);
        mockListFails = null;
        mockPlanChanges = false;
        expect(await deliver('checkout.session.completed', { id })).toBe(500);
        expect(await logged()).toEqual([]);
        mockPlanChanges = true;
        expect(await deliver('checkout.session.completed', { id })).toBe(200);
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE' });
    });

    it('a customer deleted in Stripe pays for nothing, whether Stripe lists none or refuses to', async () => {
        for (const refuses of [Object.assign(new Error('No such customer'), { code: 'resource_missing' }), null]) {
            has(pays('CRM', 5));
            mockListFails = null;
            await deliver('checkout.session.completed');
            expect(await row('CRM')).toMatchObject({ status: 'ACTIVE' });
            has();
            mockListFails = refuses;
            mockCustomer = 'DELETED';
            expect(await deliver('customer.subscription.deleted')).toBe(200);
            expect(await row('CRM')).toMatchObject({ status: 'ENDED' });
            mockCustomer = 'KNOWN';
        }
    });

    it('a customer that Stripe does not know ends nothing: it was made with other keys', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        const before = await logged();
        mockCustomer = 'UNKNOWN';
        for (const refuses of [Object.assign(new Error('No such customer'), { code: 'resource_missing' }), null]) {
            has();
            mockListFails = refuses;
            expect(await deliver('customer.subscription.updated')).toBe(500);
            await expect(compareCardPayments({ organizationId, stripeCustomerId: customer }, 'daily')).rejects.toThrow(/does not know/);
        }
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 5 });
        expect(await logged()).toEqual(before);
    });
});

describe('whose event it is', () => {
    it('one of a customer that no organization has goes to the workspace plans', async () => {
        expect(await deliver('customer.subscription.updated', { customer: `cus_nobody_${SUITE}` })).toBe(200);
        expect(mockList).not.toHaveBeenCalled();
        expect(mockWarn).toHaveBeenCalledWith('Stripe event for a customer that no workspace has; nothing changed', expect.anything());
    });

    it('one that names no customer is no organization’s', async () => {
        const event = { id: `evt_none_${SUITE}`, type: 'customer.subscription.updated', data: { object: {} } };
        expect(await applyModuleCardEvent(event as unknown as Parameters<typeof applyModuleCardEvent>[0])).toBe(false);
        expect(mockList).not.toHaveBeenCalled();
    });

    it('one that says nothing about a payment is acknowledged without a look', async () => {
        expect(await deliver('customer.updated')).toBe(200);
        expect(mockList).not.toHaveBeenCalled();
    });

    it('a payment for something that names no module is told to an operator', async () => {
        has({ id: 'sub_other', status: 'active', items: [[`price_other_${SUITE}`, 1]] });
        expect(await deliver('invoice.payment_succeeded')).toBe(200);
        expect(await logged()).toEqual([]);
        expect(mockWarn).toHaveBeenCalledWith(FOR_NOTHING, expect.objectContaining({ payments: [{ stripeSubscriptionId: 'sub_other', offer: null, why: 'NAMES_NO_OFFER' }] }));
    });
});

describe('the daily comparison with Stripe', () => {
    const compare = () => compareCardPayments({ organizationId, stripeCustomerId: customer }, 'daily');

    it('writes nothing where nothing is different, whatever state the plan is in', async () => {
        has({ id: 'sub_a', status: 'active', items: [[PRICES.CRM, 5]] });
        await deliver('customer.subscription.created');
        expect(await compare()).toEqual({ recorded: 0, paidForNothing: 0 });
        has({ id: 'sub_a', status: 'past_due', items: [[PRICES.CRM, 5]] });
        await deliver('invoice.payment_failed');
        const owed = await row('CRM');
        const before = await logged();
        expect(await compare()).toEqual({ recorded: 0, paidForNothing: 0 });
        expect(await logged()).toEqual(before);
        // Not even the time: a day more must not lengthen the grace.
        expect(await row('CRM')).toEqual(owed);
    });

    it('records what no webhook brought: seats, an end, and what was bought', async () => {
        has({ id: 'sub_a', status: 'active', items: [[PRICES.CRM, 5]] });
        await deliver('customer.subscription.created');
        has({ id: 'sub_a', status: 'active', items: [[PRICES.CRM, 9]] });
        expect(await compare()).toEqual({ recorded: 1, paidForNothing: 0 });
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 9, provider: 'STRIPE' });

        has({ id: 'sub_b', status: 'active', items: [[PRICES.ERP, 2]] });
        expect(await compare()).toEqual({ recorded: 2, paidForNothing: 0 });
        expect(await row('CRM')).toMatchObject({ status: 'ENDED', stripeSubscriptionId: null });
        expect(await row('ERP')).toMatchObject({ status: 'ACTIVE', seats: 2, stripeSubscriptionId: 'sub_b' });
        expect(await compare()).toEqual({ recorded: 0, paidForNothing: 0 });
    });

    it('sees the same seats behind another subscription', async () => {
        has({ id: 'sub_a', status: 'active', items: [[PRICES.CRM, 5]] });
        await deliver('customer.subscription.created');
        has({ id: 'sub_new', status: 'active', items: [[PRICES.CRM, 5]] });
        expect(await compare()).toEqual({ recorded: 1, paidForNothing: 0 });
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', stripeSubscriptionId: 'sub_new' });
    });

    it('leaves what the operator gave or suspended, and names what is paid for nothing', async () => {
        await operator('ERP', 'ACTIVATED');
        has({ id: 'sub_other', status: 'active', items: [[`price_other_${SUITE}`, 1]] });
        expect(await compare()).toEqual({ recorded: 0, paidForNothing: 1 });
        expect(await row('ERP')).toMatchObject({ status: 'ACTIVE', provider: 'OPERATOR' });
        expect(mockWarn).toHaveBeenCalledWith(FOR_NOTHING, expect.objectContaining({ payments: [{ stripeSubscriptionId: 'sub_other', offer: null, why: 'NAMES_NO_OFFER' }] }));
    });

    it('names a plan that is paid for and whose module was never granted, every time', async () => {
        await prisma.organizationModuleGrant.updateMany({ where: { organizationId, module: 'ERP' }, data: { revokedAt: new Date() } });
        has(pays('BUSINESS', 3));
        expect(await compare()).toEqual({ recorded: 1, paidForNothing: 1 });
        expect(await compare()).toEqual({ recorded: 0, paidForNothing: 1 });
        // And the payment did not grant it.
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId, revokedAt: null } })).toBe(1);
        expect(mockWarn).toHaveBeenLastCalledWith(FOR_NOTHING, expect.objectContaining({ payments: [{ stripeSubscriptionId: 'sub_BUSINESS', offer: 'BUSINESS', why: 'NOT_GRANTED' }] }));
    });

    it('writes nothing where Stripe cannot be read', async () => {
        has({ id: 'sub_a', status: 'active', items: [[PRICES.CRM, 5]] });
        await deliver('customer.subscription.created');
        mockListFails = new Error('connection reset');
        await expect(compare()).rejects.toThrow();
        expect(await row('CRM')).toMatchObject({ status: 'ACTIVE', seats: 5 });
    });
});

describe('the organization’s customer', () => {
    it('is one for each organization, is not seen by a workspace, and keeps its organization', async () => {
        await expect(prisma.organizationBillingAccount.create({ data: { organizationId, stripeCustomerId: `${customer}_2` } })).rejects.toThrow(/Unique constraint/);
        await expect(
            prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
                await tx.$queryRawUnsafe('SELECT * FROM "OrganizationBillingAccount"');
            }),
        ).rejects.toThrow(/permission denied/);
        await expect(prisma.organization.delete({ where: { id: organizationId } })).rejects.toThrow(/OrganizationBillingAccount_organizationId_fkey/);
    });
});
