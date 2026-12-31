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
import { MODULE_PLAN_DEFAULTS, type ModuleOfferId } from '@/lib/billing/module-plans';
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
const mockList = jest.fn();
jest.mock('stripe', () => {
    const RealStripe = jest.requireActual<typeof import('stripe').default>('stripe');
    return {
        __esModule: true,
        default: class {
            webhooks = new RealStripe('sk_test_unused').webhooks;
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
const operator = (offer: ModuleOfferId, kind: 'ACTIVATED' | 'SUSPENDED') =>
    recordModuleBillingEvent({ organizationSlug: slug, provider: 'OPERATOR', providerEventId: nextEventId(), offer, kind, occurredAt: new Date(), ...(kind === 'ACTIVATED' && { seats: null }) });

beforeAll(() => {
    Object.assign(process.env, SETTINGS);
});

beforeEach(async () => {
    slug = `card-${SUITE}-${orgIds.length}`;
    customer = `cus_${SUITE}_${orgIds.length}`;
    organizationId = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    orgIds.push(organizationId);
    await prisma.organizationBillingAccount.create({ data: { organizationId, stripeCustomerId: customer } });
    mockListFails = null;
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
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId } })).toBe(0);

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

    it('a delivery that failed half way goes on where it stopped', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        // The first half of what `id` has to say: CRM ended. The other half was not written.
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

    it('a customer that Stripe has no more pays for nothing', async () => {
        has(pays('CRM', 5));
        await deliver('checkout.session.completed');
        mockListFails = Object.assign(new Error('No such customer'), { code: 'resource_missing' });
        await deliver('customer.subscription.deleted');
        expect(await row('CRM')).toMatchObject({ status: 'ENDED' });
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
        expect(mockWarn).toHaveBeenCalledWith('An organization pays Stripe for something that names no module', expect.objectContaining({ stripeSubscriptionIds: ['sub_other'] }));
    });
});

describe('the daily comparison with Stripe', () => {
    beforeEach(async () => {
        await prisma.organizationModuleGrant.createMany({ data: (['CRM', 'ERP'] as const).map((module) => ({ organizationId, module })) });
    });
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
        expect(mockWarn).toHaveBeenCalledWith('An organization pays Stripe for something that names no module', expect.objectContaining({ stripeSubscriptionIds: ['sub_other'] }));
    });

    it('names a plan that is paid for and whose module was never granted, every time', async () => {
        await prisma.organizationModuleGrant.updateMany({ where: { organizationId, module: 'ERP' }, data: { revokedAt: new Date() } });
        has(pays('BUSINESS', 3));
        expect(await compare()).toEqual({ recorded: 1, paidForNothing: 1 });
        expect(await compare()).toEqual({ recorded: 0, paidForNothing: 1 });
        expect(mockWarn).toHaveBeenLastCalledWith('An organization pays for a module that it was not granted', expect.objectContaining({ organizationId, offers: ['BUSINESS'] }));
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
