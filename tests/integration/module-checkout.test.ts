/**
 * An organization owner opens Stripe's payment page for a module's seats, and
 * the customer portal, on the real commands and the real database. Stripe is a
 * stand-in that keeps customers and subscriptions.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, type OrgRole } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getOrgPermissions } from '@/lib/permissions';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { OrgContext } from '@/app-layer/types';
import type { ModuleOfferId } from '@/lib/billing/module-plans';

const SUITE = randomUUID().slice(0, 8);
const PORTAL_SETTINGS = `bpc_${SUITE}`;
const SETTINGS: Record<string, string> = {
    STRIPE_SECRET_KEY: `sk_test_${SUITE}`,
    STRIPE_PRICE_ID_MODULE_CRM: `price_crm_${SUITE}`,
    STRIPE_PRICE_ID_MODULE_BUSINESS: `price_biz_${SUITE}`,
    STRIPE_PORTAL_CONFIGURATION_ID_MODULES: PORTAL_SETTINGS,
};
const saved = Object.fromEntries(Object.keys(SETTINGS).map((name) => [name, process.env[name]]));

const mockCustomers = new Map<string, { deleted: boolean; name: string; metadata: unknown }>();
const mockSubscriptions = new Map<string, Array<{ id: string; status: string; items: Array<[price: string, quantity: number]> }>>();
const mockSessions = jest.fn();
const mockPortals = jest.fn();
let mockBeforeCustomer: (() => Promise<void>) | null = null;
/** The payment pages Stripe has opened. */
const mockOpen: { id: string; customer: string; status: 'open' | 'expired' | 'complete' }[] = [];
let mockBeforeExpire: (() => Promise<void>) | null = null;
jest.mock('stripe', () => ({
    __esModule: true,
    default: class {
        customers = {
            create: async (params: { name: string; metadata: unknown }) => {
                await mockBeforeCustomer?.();
                const id = `cus_${mockCustomers.size + 1}_${params.name}`;
                mockCustomers.set(id, { deleted: false, name: params.name, metadata: params.metadata });
                return { id };
            },
            retrieve: async (id: string) => {
                const customer = mockCustomers.get(id);
                if (!customer) throw Object.assign(new Error('No such customer'), { code: 'resource_missing' });
                return { id, deleted: customer.deleted };
            },
        };
        subscriptions = {
            list: ({ customer }: { customer: string }) =>
                (async function* () {
                    for (const s of mockSubscriptions.get(customer) ?? []) {
                        yield { id: s.id, status: s.status, metadata: {}, items: { data: s.items.map(([id, quantity]) => ({ price: { id }, quantity })) } };
                    }
                })(),
        };
        checkout = {
            sessions: {
                create: async (params: { customer: string }) => {
                    mockSessions(params);
                    mockOpen.push({ id: `cs_${mockOpen.length + 1}`, customer: params.customer, status: 'open' });
                    return { url: 'https://pay.example.test/session' };
                },
                list: ({ customer, status }: { customer: string; status: string }) =>
                    (async function* () {
                        yield* mockOpen.filter((s) => s.customer === customer && s.status === status);
                    })(),
                expire: async (id: string) => {
                    await mockBeforeExpire?.();
                    const session = mockOpen.find((s) => s.id === id)!;
                    if (session.status !== 'open') throw Object.assign(new Error('Only open sessions can be expired'), { type: 'StripeInvalidRequestError' });
                    session.status = 'expired';
                },
            },
        };
        billingPortal = { sessions: { create: async (params: unknown) => (mockPortals(params), { url: 'https://pay.example.test/portal' }) } };
    },
}));

let mockCheckoutActive = true;
jest.mock('@/lib/billing/module-checkout-brake', () =>
    Object.defineProperty({}, 'MODULE_PAID_CHECKOUT_ACTIVE', { enumerable: true, get: () => mockCheckoutActive }),
);
let mockPlanChanges = true;
jest.mock('@/lib/billing/module-plan-brake', () =>
    Object.defineProperty({}, 'MODULE_PLAN_CHANGES_ACTIVE', { enumerable: true, get: () => mockPlanChanges }),
);
let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

import { applyModuleCardEvent, openModuleCheckoutAsOwner, openModulePaymentPortalAsOwner } from '@/app-layer/usecases/module-card-payments';
import { readModulePlansForOrganization, recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const PAGE = 'https://app.example.test/org/x/modules';
const orgIds: string[] = [];
const userIds: string[] = [];
let organizationId = '';
let slug = '';

function ctx(role: OrgRole = 'ORG_OWNER', userId = userIds[0]): OrgContext {
    return { requestId: `req-${SUITE}`, userId, organizationId, orgSlug: slug, orgRole: role, permissions: getOrgPermissions(role) };
}
const buy = (offer: ModuleOfferId = 'CRM', seats = 5, as = ctx()) => openModuleCheckoutAsOwner(as, { offer, seats, pageUrl: PAGE });
const account = () => prisma.organizationBillingAccount.findUnique({ where: { organizationId } });
const planOf = async (offer: ModuleOfferId) => (await readModulePlansForOrganization(ctx())).offers.find((o) => o.offer === offer);
const pays = async (offer: 'CRM' | 'BUSINESS', status = 'active') =>
    mockSubscriptions.set((await account())!.stripeCustomerId, [{ id: `sub_${offer}`, status, items: [[SETTINGS[`STRIPE_PRICE_ID_MODULE_${offer}`], 5]] }]);

async function refused(p: Promise<unknown>): Promise<{ status?: number; reason?: string }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return { status: e.status, reason: e.details?.reason };
    }
    throw new Error('expected a refusal');
}

async function organization(modules: readonly GrantedModuleId[] = ['CRM', 'ERP'], over: { productEdition?: 'AUDIT' } = {}) {
    slug = `buy-${SUITE}-${orgIds.length}`;
    organizationId = (await prisma.organization.create({ data: { name: `Company ${slug}`, slug, ...over } })).id;
    orgIds.push(organizationId);
    await prisma.organizationModuleGrant.createMany({ data: modules.map((m) => ({ organizationId, module: m })) });
}

beforeAll(async () => {
    Object.assign(process.env, SETTINGS);
    const email = `buyer-${SUITE}@example.test`;
    userIds.push((await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Buyer' } })).id);
});
beforeEach(async () => {
    Object.assign(process.env, SETTINGS);
    mockCheckoutActive = true;
    mockBillingMode = 'SAAS';
    mockBeforeCustomer = null;
    mockBeforeExpire = null;
    mockPlanChanges = true;
    mockOpen.length = 0;
    mockSessions.mockClear();
    mockPortals.mockClear();
    await organization();
});
afterAll(async () => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
    await prisma.organizationBillingAccount.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the payment page', () => {
    it('is opened for the organization’s own customer, with the seats asked for and VAT on top', async () => {
        expect(await buy('CRM', 5)).toEqual({ url: 'https://pay.example.test/session' });
        const customer = (await account())!.stripeCustomerId;
        expect(mockCustomers.get(customer)).toEqual({ deleted: false, name: `Company ${slug}`, metadata: { organizationId } });
        expect(mockSessions.mock.calls[0][0]).toMatchObject({
            customer,
            mode: 'subscription',
            line_items: [{ price: SETTINGS.STRIPE_PRICE_ID_MODULE_CRM, quantity: 5 }],
            automatic_tax: { enabled: true },
            // Charged at once: no trial runs.
            subscription_data: { metadata: { offer: 'CRM' } },
            success_url: `${PAGE}?payment=done`,
            cancel_url: PAGE,
        });
        // Nothing is bought by opening it.
        expect(await prisma.organizationModuleSubscription.count({ where: { organizationId } })).toBe(0);

        // A second time, the same customer.
        await buy('CRM', 7);
        expect(mockSessions.mock.calls[1][0]).toMatchObject({ customer });
    });

    it('is one at a time, for an hour: another one opened later ends it', async () => {
        await buy('CRM');
        await buy('BUSINESS');
        expect(mockOpen.map((s) => s.status)).toEqual(['expired', 'open']);
        const { expires_at } = mockSessions.mock.calls[0][0] as { expires_at: number };
        expect(Math.abs(expires_at - Date.now() / 1000 - 3600)).toBeLessThan(60);
    });

    it('one that is paid while another is asked for is found, and not paid twice', async () => {
        await buy('CRM');
        mockBeforeExpire = async () => {
            mockOpen[0].status = 'complete';
            await pays('CRM');
        };
        expect(await refused(buy('BUSINESS'))).toMatchObject({ reason: 'MODULE_CHECKOUT_PAID_BY_CARD' });
        expect(mockSessions).toHaveBeenCalledTimes(1);
        expect((await planOf('CRM'))?.subscription?.status).toBe('ACTIVE');
    });

    it('two owners who buy at once end with one customer', async () => {
        let other: Promise<unknown> | null = null;
        mockBeforeCustomer = async () => {
            mockBeforeCustomer = null;
            other = buy();
            await other;
        };
        await buy();
        await other;
        const customers = mockSessions.mock.calls.map(([p]) => (p as { customer: string }).customer);
        expect(customers).toEqual([(await account())!.stripeCustomerId, (await account())!.stripeCustomerId]);
    });

    it('a customer deleted in Stripe is replaced, and what it paid for has ended', async () => {
        await buy();
        const old = (await account())!.stripeCustomerId;
        await pays('CRM');
        await applyModuleCardEvent({ id: `evt_${SUITE}_paid`, type: 'checkout.session.completed', data: { object: { customer: old } } } as never);
        expect((await planOf('CRM'))?.subscription?.status).toBe('ACTIVE');
        mockCustomers.get(old)!.deleted = true;
        mockSubscriptions.delete(old);
        // No event has said so yet: the rows still name a card that pays.
        expect(await refused(openModulePaymentPortalAsOwner(ctx(), { pageUrl: PAGE }))).toEqual({ status: 409, reason: 'MODULE_NOTHING_PAID_BY_CARD' });
        expect((await planOf('CRM'))?.subscription?.status).toBe('ENDED');
        await buy('CRM');
        expect((await account())!.stripeCustomerId).not.toBe(old);
    });

    it('one that ended a moment ago is bought again at once, before its event has come', async () => {
        await buy();
        await pays('CRM');
        expect(await refused(buy('CRM'))).toMatchObject({ reason: 'MODULE_CHECKOUT_PAID_BY_CARD' });
        mockSubscriptions.delete((await account())!.stripeCustomerId);
        await buy('CRM');
        expect(mockSessions).toHaveBeenCalledTimes(2);
        expect((await planOf('CRM'))?.subscription?.status).toBe('ENDED');
    });

    it('a customer that Stripe does not know is not replaced', async () => {
        await prisma.organizationBillingAccount.create({ data: { organizationId, stripeCustomerId: `cus_of_other_keys_${slug}` } });
        expect((await refused(buy())).status).toBe(409);
        expect(mockSessions).not.toHaveBeenCalled();
        expect((await account())!.stripeCustomerId).toBe(`cus_of_other_keys_${slug}`);
    });
});

describe('who may, and when', () => {
    it('is an owner’s: an admin’s attempt is refused and on the organization’s trail', async () => {
        expect(await refused(buy('CRM', 5, ctx('ORG_ADMIN')))).toEqual({ status: 403, reason: 'MODULE_PAYMENT_OWNER_ONLY' });
        expect(await refused(openModulePaymentPortalAsOwner(ctx('ORG_ADMIN'), { pageUrl: PAGE }))).toEqual({ status: 403, reason: 'MODULE_PAYMENT_OWNER_ONLY' });
        const denied = await prisma.orgAuditLog.findMany({ where: { organizationId, action: 'ORG_AUTHZ_DENIED' }, orderBy: { occurredAt: 'asc' } });
        expect(denied.map((r) => r.detailsJson)).toEqual([
            expect.objectContaining({ act: 'checkout', orgRole: 'ORG_ADMIN' }),
            expect.objectContaining({ act: 'portal', orgRole: 'ORG_ADMIN' }),
        ]);
        expect((await refused(buy('CRM', 5, ctx('ORG_READER')))).status).toBe(403);
    });

    it('is nobody’s while checkout is off, whatever else is true', async () => {
        mockCheckoutActive = false;
        expect(await refused(buy())).toEqual({ status: 409, reason: 'MODULE_PAID_CHECKOUT_OFF' });
        expect(await account()).toBeNull();
        expect((await readModulePlansForOrganization(ctx())).paidCheckout).toBe('OFF');
        // Nor while plan changes are paused: what is paid would not arrive.
        mockCheckoutActive = true;
        mockPlanChanges = false;
        expect(await refused(buy())).toEqual({ status: 409, reason: 'MODULE_PAID_CHECKOUT_OFF' });
        expect((await readModulePlansForOrganization(ctx())).paidCheckout).toBe('OFF');
    });

    it('is refused where a payment would give nothing', async () => {
        expect(await refused(buy('PM'))).toEqual({ status: 409, reason: 'MODULE_OFFER_NOT_SOLD_YET' });
        // No price is set for ERP here.
        expect(await refused(buy('ERP'))).toEqual({ status: 409, reason: 'MODULE_CHECKOUT_NOT_BY_CARD' });
        delete process.env.STRIPE_PORTAL_CONFIGURATION_ID_MODULES;
        expect(await refused(buy('CRM'))).toEqual({ status: 409, reason: 'MODULE_CHECKOUT_NOT_BY_CARD' });
        process.env.STRIPE_PORTAL_CONFIGURATION_ID_MODULES = PORTAL_SETTINGS;
        mockBillingMode = 'SELFHOSTED';
        expect(await refused(buy('CRM'))).toEqual({ status: 409, reason: 'MODULE_CHECKOUT_SELF_HOSTED' });
        mockBillingMode = 'SAAS';
        await organization(['CRM']);
        expect(await refused(buy('BUSINESS'))).toEqual({ status: 409, reason: 'MODULE_CHECKOUT_NOT_GRANTED' });
        await organization(['CRM'], { productEdition: 'AUDIT' });
        expect(await refused(buy('CRM'))).toEqual({ status: 409, reason: 'MODULE_CHECKOUT_NOT_OFFERED' });
        expect(mockSessions).not.toHaveBeenCalled();
    });

    it('keeps the free days of a trial that runs: the plan begins, and the charge waits (owner decision 866)', async () => {
        await recordModuleBillingEvent({
            organizationSlug: slug, offer: 'CRM', kind: 'TRIAL_STARTED', provider: 'OPERATOR', providerEventId: `${slug}-trial`,
            occurredAt: new Date(Date.now() - 60_000), trialDays: 10,
        });
        const { freeUntil, subscription } = (await planOf('CRM'))!;
        expect(freeUntil).toBe(subscription!.trialEndsAt);
        // Inflect Business has CRM in it, ERP has not.
        expect((await planOf('BUSINESS'))?.freeUntil).toBe(freeUntil);
        expect((await planOf('ERP'))?.freeUntil).toBeNull();

        await buy('CRM', 3);
        expect(mockSessions.mock.calls[0][0]).toMatchObject({ subscription_data: { metadata: { offer: 'CRM' }, trial_period_days: 10 } });
        // Stripe calls the free days a trial, and here the plan runs with the seats bought.
        await pays('CRM', 'trialing');
        expect(await refused(buy('CRM'))).toMatchObject({ reason: 'MODULE_CHECKOUT_PAID_BY_CARD' });
        expect(await planOf('CRM')).toMatchObject({ subscription: { status: 'ACTIVE', seats: 5, trialEndsAt: null }, paidByCard: true, freeUntil: null });
    });

    it('is refused beside a plan the provider gave, and open after a trial', async () => {
        const send = (kind: 'TRIAL_STARTED' | 'ACTIVATED', at: number) =>
            recordModuleBillingEvent({ organizationSlug: slug, provider: 'OPERATOR', providerEventId: `${slug}-${kind}`, offer: 'CRM', kind, occurredAt: new Date(at), ...(kind === 'ACTIVATED' && { seats: null }) });
        await send('TRIAL_STARTED', Date.now() - 60_000);
        expect(await planOf('CRM')).toMatchObject({ trialRefusal: 'ALREADY_SUBSCRIBED', checkoutRefusal: null });
        await send('ACTIVATED', Date.now() - 30_000);
        expect(await planOf('BUSINESS')).toMatchObject({ checkoutRefusal: 'HAS_PLAN', paidByCard: false });
        expect(await refused(buy('BUSINESS'))).toEqual({ status: 409, reason: 'MODULE_CHECKOUT_HAS_PLAN' });
    });

    it('a purchase paid a moment ago is recorded and not made twice, also where its event has not come', async () => {
        await buy('CRM');
        await pays('CRM');
        expect(await refused(buy('BUSINESS'))).toEqual({ status: 409, reason: 'MODULE_CHECKOUT_PAID_BY_CARD' });
        expect(mockSessions).toHaveBeenCalledTimes(1);
        expect(await planOf('CRM')).toMatchObject({ subscription: { status: 'ACTIVE', seats: 5 }, checkoutRefusal: 'PAID_BY_CARD', paidByCard: true });
    });

    it('a first payment that did not go through keeps nobody from trying again', async () => {
        await buy('CRM');
        await pays('CRM', 'incomplete');
        await buy('CRM');
        expect(mockSessions).toHaveBeenCalledTimes(2);
    });
});

describe('the customer portal', () => {
    it('opens with the settings for modules, also while checkout is off', async () => {
        expect(await refused(openModulePaymentPortalAsOwner(ctx(), { pageUrl: PAGE }))).toEqual({ status: 409, reason: 'MODULE_NOTHING_PAID_BY_CARD' });
        await buy();
        mockCheckoutActive = false;
        expect(await openModulePaymentPortalAsOwner(ctx(), { pageUrl: PAGE })).toEqual({ url: 'https://pay.example.test/portal' });
        expect(mockPortals).toHaveBeenCalledWith({ customer: (await account())!.stripeCustomerId, return_url: PAGE, configuration: PORTAL_SETTINGS });
        // Without them somebody who pays is not told that nobody does.
        delete process.env.STRIPE_PORTAL_CONFIGURATION_ID_MODULES;
        expect(await refused(openModulePaymentPortalAsOwner(ctx(), { pageUrl: PAGE }))).toEqual({ status: 409, reason: 'MODULE_PAYMENT_PORTAL_NOT_SET' });
    });
});
