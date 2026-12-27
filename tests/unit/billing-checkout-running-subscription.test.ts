/**
 * A workspace whose subscription runs opens no second checkout (#6854):
 * Stripe would charge both. The route asks before it makes a customer or a
 * session, and answers with a reason that the billing page shows as it is.
 */
import { NextRequest } from 'next/server';

jest.mock('@/lib/billing/entitlements', () => ({ getBillingMode: () => 'SAAS' }));
jest.mock('@/lib/security/permission-middleware', () => ({
    requirePermission: (_key: string, handler: (r: unknown, a: unknown, ctx: unknown) => Promise<Response>) => (req: unknown, routeArgs: unknown) =>
        handler(req, routeArgs, { userId: 'u-1', tenantId: 't-1', tenantSlug: 'acme' }),
}));

const findUnique = jest.fn();
const updateMany = jest.fn(async (_args: unknown) => ({ count: 1 }));
jest.mock('@/lib/prisma', () => {
    const db = { billingAccount: { findUnique: (...a: unknown[]) => findUnique(...a), updateMany: (args: unknown) => updateMany(args) } };
    return { __esModule: true, default: db, prisma: db };
});

const stripe = {
    subscriptions: { retrieve: jest.fn(), list: jest.fn(async () => ({ data: [] as unknown[] })) },
    checkout: { sessions: { create: jest.fn() } },
    customers: { create: jest.fn(), retrieve: jest.fn(async () => ({ id: 'cus_1' })) },
};
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn(() => stripe) }));

const OLD_ENV = process.env;
beforeAll(() => {
    process.env = { ...OLD_ENV, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PRICE_ID_ENTERPRISE: 'price_test_enterprise' };
});
afterAll(() => {
    process.env = OLD_ENV;
});

async function checkout() {
    const { POST } = await import('@/app/api/t/[tenantSlug]/billing/checkout/route');
    const req = new NextRequest('http://localhost/api/t/acme/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ plan: 'ENTERPRISE' }),
        headers: { 'Content-Type': 'application/json', host: 'localhost:3000' },
    });
    const res = (await POST(req, { params: Promise.resolve({ tenantSlug: 'acme' }) } as never)) as Response;
    return { status: res.status, body: (await res.json()) as { url?: string; error?: { code: string; message: string } } };
}

beforeEach(() => {
    jest.clearAllMocks();
    findUnique.mockResolvedValue({ id: 'ba-1', tenantId: 't-1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_pro' });
    stripe.checkout.sessions.create.mockResolvedValue({ url: 'https://pay.example.test' });
});

it('answers 409 and opens nothing while the subscription runs', async () => {
    stripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_pro', status: 'active' });
    const { status, body } = await checkout();
    expect(status).toBe(409);
    expect(body.error?.message).toMatch(/running subscription already.*Manage billing/);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
});

it('opens a checkout once Stripe says that it has ended, though its event has not come', async () => {
    stripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_pro', status: 'canceled' });
    expect(await checkout()).toEqual({ status: 200, body: { url: 'https://pay.example.test' } });
});

it('answers 409, opens nothing and stores the plan when the customer pays for one that the account does not store', async () => {
    findUnique.mockResolvedValue({ id: 'ba-1', tenantId: 't-1', stripeCustomerId: 'cus_1', stripeSubscriptionId: null });
    const paid = { id: 'sub_new', status: 'active', metadata: { plan: 'PRO' } };
    stripe.subscriptions.list.mockResolvedValueOnce({ data: [paid] });
    stripe.subscriptions.retrieve.mockResolvedValue(paid);
    const { status, body } = await checkout();
    expect(status).toBe(409);
    expect(body.error?.message).toMatch(/charged for a plan already.*Reload the page/);
    expect(updateMany).toHaveBeenCalledWith({ where: { stripeCustomerId: 'cus_1', stripeSubscriptionId: null }, data: expect.objectContaining({ stripeSubscriptionId: 'sub_new', plan: 'PRO', status: 'ACTIVE' }) });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
});
