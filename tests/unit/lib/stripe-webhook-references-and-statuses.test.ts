/**
 * How the Stripe webhook reads the references an event carries (an id, an
 * empty string, an expanded object, an invoice's parent) and how it maps the
 * live statuses `incomplete` and `unpaid`, a subscription with no metadata,
 * and a re-fetch that fails with something other than an Error.
 */

const mockStripe = {
    subscriptions: { retrieve: jest.fn() },
};
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn(() => mockStripe) }));

const mockDb = {
    billingAccount: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    billingEvent: { findUnique: jest.fn(), create: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockDb, prisma: mockDb }));

jest.mock('@/lib/observability/logger', () => ({
    logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import type Stripe from 'stripe';
import { handleWebhookEvent, SubscriptionRefetchError } from '@/lib/stripe';

const OLD_ENV = process.env;

function eventOf(type: string, object: Record<string, unknown>): Stripe.Event {
    return { id: `evt-${type}`, type, data: { object } } as unknown as Stripe.Event;
}

beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...OLD_ENV, NODE_ENV: 'test', STRIPE_SECRET_KEY: 'sk_test_x' };
    mockDb.billingEvent.findUnique.mockResolvedValue(null);
    mockDb.billingAccount.updateMany.mockResolvedValue({ count: 1 });
    mockDb.billingAccount.findUnique.mockResolvedValue({ tenantId: 't1', stripeSubscriptionId: 'sub_1' });
});

afterAll(() => {
    process.env = OLD_ENV;
});

describe('live statuses', () => {
    it('writes an incomplete subscription as INCOMPLETE on its metadata plan', async () => {
        mockStripe.subscriptions.retrieve.mockResolvedValue({
            id: 'sub_1', status: 'incomplete', metadata: { plan: 'ENTERPRISE' },
        });
        await handleWebhookEvent(eventOf('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1' }));
        expect(mockDb.billingAccount.updateMany).toHaveBeenCalledWith({
            where: { stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1' },
            data: {
                stripeSubscriptionId: 'sub_1',
                plan: 'ENTERPRISE',
                status: 'INCOMPLETE',
                currentPeriodEnd: null,
                trialEndsAt: null,
            },
        });
    });

    it('writes an unpaid subscription as PAST_DUE', async () => {
        mockStripe.subscriptions.retrieve.mockResolvedValue({
            id: 'sub_1', status: 'unpaid', metadata: { plan: 'PRO' },
        });
        await handleWebhookEvent(eventOf('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1' }));
        expect(mockDb.billingAccount.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ status: 'PAST_DUE', plan: 'PRO' }) }),
        );
    });

    it('reads a subscription with no metadata at all as PRO', async () => {
        mockStripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1', status: 'active' });
        await handleWebhookEvent(eventOf('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1' }));
        expect(mockDb.billingAccount.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ status: 'ACTIVE', plan: 'PRO' }) }),
        );
    });
});

describe('a re-fetch that fails with something other than an Error', () => {
    it('throws SubscriptionRefetchError carrying the failure as text and writes nothing', async () => {
        mockStripe.subscriptions.retrieve.mockRejectedValue('socket hang up');
        const err: unknown = await handleWebhookEvent(
            eventOf('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1' }),
        ).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SubscriptionRefetchError);
        expect(err).toMatchObject({
            name: 'SubscriptionRefetchError',
            message: 'Could not re-fetch Stripe subscription sub_1',
            details: { cause: 'socket hang up' },
        });
        expect(mockDb.billingAccount.updateMany).not.toHaveBeenCalled();
        expect(mockDb.billingEvent.create).not.toHaveBeenCalled();
    });
});

describe('references an event carries', () => {
    it('ignores a subscription event whose customer is an empty string', async () => {
        await handleWebhookEvent(eventOf('customer.subscription.updated', { id: 'sub_1', customer: '' }));
        expect(mockDb.billingAccount.findUnique).not.toHaveBeenCalled();
        expect(mockStripe.subscriptions.retrieve).not.toHaveBeenCalled();
    });

    it('ignores a subscription event that names no subscription id', async () => {
        await handleWebhookEvent(eventOf('customer.subscription.deleted', { customer: 'cus_1' }));
        expect(mockDb.billingAccount.findUnique).not.toHaveBeenCalled();
        expect(mockDb.billingEvent.create).not.toHaveBeenCalled();
    });

    it('reads an expanded customer object by its id', async () => {
        mockStripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1', status: 'active', metadata: { plan: 'PRO' } });
        await handleWebhookEvent(
            eventOf('customer.subscription.updated', { id: 'sub_1', customer: { id: 'cus_obj', object: 'customer' } }),
        );
        expect(mockDb.billingAccount.findUnique).toHaveBeenCalledWith({ where: { stripeCustomerId: 'cus_obj' } });
    });

    it('ignores a checkout whose expanded customer carries an empty id', async () => {
        await handleWebhookEvent(
            eventOf('checkout.session.completed', { customer: { id: '' }, subscription: 'sub_1' }),
        );
        expect(mockDb.billingAccount.findUnique).not.toHaveBeenCalled();
        expect(mockDb.billingAccount.update).not.toHaveBeenCalled();
    });

    it('falls back to the top-level subscription when the invoice parent has no subscription details', async () => {
        mockStripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1', status: 'active', metadata: { plan: 'PRO' } });
        await handleWebhookEvent(
            eventOf('invoice.payment_succeeded', {
                customer: 'cus_1',
                parent: { type: 'quote_details' },
                subscription: 'sub_1',
            }),
        );
        expect(mockStripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1');
        expect(mockDb.billingEvent.create).toHaveBeenCalledTimes(1);
    });

    it('falls back to the top-level subscription when the parent details name none', async () => {
        mockStripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1', status: 'active', metadata: { plan: 'PRO' } });
        await handleWebhookEvent(
            eventOf('invoice.payment_succeeded', {
                customer_id: 'cus_1',
                parent: { subscription_details: { subscription: null } },
                subscription: { id: 'sub_1' },
            }),
        );
        expect(mockDb.billingAccount.findUnique).toHaveBeenCalledWith({ where: { stripeCustomerId: 'cus_1' } });
        expect(mockStripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1');
    });

    it('prefers the subscription the invoice parent names', async () => {
        mockStripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1', status: 'active', metadata: { plan: 'PRO' } });
        await handleWebhookEvent(
            eventOf('invoice.payment_succeeded', {
                customer: 'cus_1',
                parent: { subscription_details: { subscription: 'sub_1' } },
                subscription: 'sub_other',
            }),
        );
        expect(mockStripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1');
    });
});
