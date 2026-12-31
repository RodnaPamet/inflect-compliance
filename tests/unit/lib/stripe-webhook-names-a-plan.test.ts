/**
 * The payment webhook tells a workspace's plan from anything else a customer
 * pays for (#6852).
 *
 * A subscription that named no plan was read as PRO, and any completed checkout
 * took the place of the subscription the account stored. So a module sold to a
 * workspace on ENTERPRISE would have made it PRO, and the module's end would
 * have made it FREE. What is not a plan now changes nothing.
 *
 * Runs of real events against one account row, with Stripe answering the live
 * subscription.
 */
import type Stripe from 'stripe';

const stripeMock = { subscriptions: { retrieve: jest.fn(), list: jest.fn() } };
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn(() => stripeMock) }));

type Row = {
    tenantId: string;
    stripeCustomerId: string;
    stripeSubscriptionId: string | null;
    plan: string;
    status: string;
    currentPeriodEnd: Date | null;
    trialEndsAt: Date | null;
};
let row: Row;
let recorded: Array<{ stripeEventId: string; tenantId: string; type: string }>;
const writes = jest.fn();

const db = {
    billingAccount: {
        findUnique: async ({ where }: { where: { stripeCustomerId?: string; tenantId?: string } }) =>
            (where.stripeCustomerId ?? row.stripeCustomerId) === row.stripeCustomerId && (where.tenantId ?? row.tenantId) === row.tenantId ? { ...row } : null,
        update: async ({ data }: { data: Partial<Row> }) => {
            writes(data);
            row = { ...row, ...data };
        },
        updateMany: async ({ where, data }: { where: Partial<Row>; data: Partial<Row> }) => {
            writes(data);
            if (!(Object.keys(where) as Array<keyof Row>).every((k) => where[k] === row[k])) return { count: 0 };
            row = { ...row, ...data };
            return { count: 1 };
        },
    },
    billingEvent: {
        findUnique: async ({ where }: { where: { stripeEventId: string } }) =>
            recorded.find((e) => e.stripeEventId === where.stripeEventId) ?? null,
        create: async ({ data }: { data: (typeof recorded)[number] }) => {
            recorded.push(data);
        },
    },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: db, prisma: db }));
jest.mock('@/lib/observability/logger', () => ({
    logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const OLD_ENV = process.env;
const PERIOD_END = 1_900_000_000;
const PRICE = { PRO: 'price_test_pro', ENTERPRISE: 'price_test_enterprise', MODULE: 'price_test_module' };

let lib!: typeof import('@/lib/stripe');
let warn!: jest.Mock;

/** Loads the product with these prices: it reads them once, when the module loads. */
function configure(prices: { PRO: string; ENTERPRISE: string }) {
    process.env = {
        ...OLD_ENV,
        STRIPE_SECRET_KEY: 'sk_test_x',
        STRIPE_PRICE_ID_PRO: prices.PRO,
        STRIPE_PRICE_ID_ENTERPRISE: prices.ENTERPRISE,
    };
    jest.isolateModules(() => {
        lib = require('@/lib/stripe');
        warn = require('@/lib/observability/logger').logger.warn;
    });
}

beforeAll(() => configure(PRICE));
afterAll(() => {
    process.env = OLD_ENV;
});

type Live = { status: string; metadata?: Record<string, string> | null; price?: string | string[] };
/** The subscriptions Stripe holds, by id. One that is not here is answered `resource_missing`. */
let live: Record<string, Live>;

beforeEach(() => {
    warn.mockClear();
    writes.mockClear();
    recorded = [];
    live = {};
    row = {
        tenantId: 't1',
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: null,
        plan: 'FREE',
        status: 'ACTIVE',
        currentPeriodEnd: null,
        trialEndsAt: null,
    };
    stripeMock.subscriptions.retrieve.mockImplementation(async (id: string) => {
        const sub = live[id];
        if (!sub) throw Object.assign(new Error('No such subscription'), { code: 'resource_missing' });
        const prices = [sub.price ?? []].flat();
        return {
            id,
            customer: 'cus_1',
            status: sub.status,
            metadata: sub.metadata,
            items: { data: prices.map((price) => ({ current_period_end: PERIOD_END, price: { id: price } })) },
        };
    });
    stripeMock.subscriptions.list.mockImplementation(async () => ({
        data: Object.entries(live)
            .filter(([, sub]) => sub.status !== 'canceled')
            .map(([id, sub]) => ({ id, status: sub.status, metadata: sub.metadata, items: { data: [sub.price ?? []].flat().map((price) => ({ current_period_end: PERIOD_END, price: { id: price } })) } })),
    }));
});

let n = 0;
/** Deliver one event about a subscription, as Stripe names it for that type. */
async function deliver(type: string, subscription: string) {
    n += 1;
    const id = `evt_${n}`;
    const object = type.startsWith('customer.subscription.')
        ? { id: subscription, customer: 'cus_1' }
        : { customer: 'cus_1', subscription };
    await lib.handleWebhookEvent({ id, type, data: { object } } as unknown as Stripe.Event);
    return id;
}

const EVERY_EVENT = [
    'checkout.session.completed',
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'invoice.payment_succeeded',
    'invoice.payment_failed',
];
/** What names no plan of a workspace. */
const NO_PLAN: ReadonlyArray<[string, Live]> = [
    ['no metadata at all', { status: 'active' }],
    ['null metadata and another price', { status: 'active', metadata: null, price: PRICE.MODULE }],
    ['metadata about something else', { status: 'active', metadata: { offer: 'CRM' }, price: PRICE.MODULE }],
    ['a plan this build does not know', { status: 'active', metadata: { plan: 'TEAM' }, price: PRICE.MODULE }],
    ['the name of a plan nobody buys', { status: 'active', metadata: { plan: 'FREE' }, price: PRICE.MODULE }],
];

describe('a subscription that names no plan', () => {
    it.each(NO_PLAN)('gives a workspace with no subscription nothing: %s', async (_label, sub) => {
        // The plan an operator set by hand, so nothing else holds it.
        row = { ...row, plan: 'ENTERPRISE' };
        const before = { ...row };
        for (const status of [sub.status, 'past_due', 'canceled']) {
            live = { sub_other: { ...sub, status } };
            for (const type of EVERY_EVENT) await deliver(type, 'sub_other');
        }
        expect(row).toEqual(before);
        expect(writes).not.toHaveBeenCalled();
    });

    it.each(NO_PLAN)('leaves the plan that runs beside it alone, from its checkout to its end: %s', async (_label, sub) => {
        live = { sub_plan: { status: 'active', metadata: { plan: 'ENTERPRISE' }, price: PRICE.ENTERPRISE } };
        await deliver('checkout.session.completed', 'sub_plan');
        const running = { ...row };
        expect(running).toMatchObject({ stripeSubscriptionId: 'sub_plan', plan: 'ENTERPRISE', status: 'ACTIVE' });
        writes.mockClear();

        live.sub_other = sub;
        for (const type of EVERY_EVENT.filter((t) => !t.endsWith('deleted'))) await deliver(type, 'sub_other');
        // It ends. A checkout delivered again after that finds it ended, and then gone.
        live.sub_other = { ...sub, status: 'canceled' };
        await deliver('customer.subscription.deleted', 'sub_other');
        await deliver('checkout.session.completed', 'sub_other');
        delete live.sub_other;
        await deliver('checkout.session.completed', 'sub_other');
        expect(row).toEqual(running);
        expect(writes).not.toHaveBeenCalled();

        // The plan goes on as before: its next payment fails, and it ends.
        live.sub_plan = { ...live.sub_plan, status: 'past_due' };
        await deliver('invoice.payment_failed', 'sub_plan');
        expect(row).toMatchObject({ plan: 'ENTERPRISE', status: 'PAST_DUE' });
        live.sub_plan = { ...live.sub_plan, status: 'canceled' };
        await deliver('customer.subscription.deleted', 'sub_plan');
        expect(row).toMatchObject({ plan: 'FREE', status: 'CANCELED', stripeSubscriptionId: null });
    });

    it('is recorded once, and an operator is told which one it was', async () => {
        live = { sub_other: { status: 'active', price: PRICE.MODULE } };
        const id = await deliver('checkout.session.completed', 'sub_other');
        expect(recorded).toEqual([expect.objectContaining({ stripeEventId: id, tenantId: 't1', type: 'checkout.session.completed' })]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
            expect.stringMatching(/names no workspace plan/),
            expect.objectContaining({ eventId: id, tenantId: 't1', stripeSubscriptionId: 'sub_other' }),
        );
    });
});

describe('a plan somebody pays for', () => {
    it('is not given for an attempt whose first payment never went through, nor taken by its end', async () => {
        row = { ...row, plan: 'TRIAL' };
        const before = { ...row };
        for (const status of ['incomplete', 'incomplete_expired']) {
            live = { sub_try: { status, metadata: { plan: 'ENTERPRISE' }, price: PRICE.ENTERPRISE } };
            for (const type of EVERY_EVENT) await deliver(type, 'sub_try');
        }
        expect(row).toEqual(before);
        live = { sub_try: { status: 'active', metadata: { plan: 'ENTERPRISE' }, price: PRICE.ENTERPRISE } };
        await deliver('customer.subscription.updated', 'sub_try');
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_try', plan: 'ENTERPRISE', status: 'ACTIVE' });
    });

    it.each([
        ['its metadata', { status: 'active', metadata: { plan: 'ENTERPRISE' } }, 'ENTERPRISE'],
        ['its metadata, at a price that is not configured', { status: 'active', metadata: { plan: 'PRO' }, price: PRICE.MODULE }, 'PRO'],
        ['the price that is charged, whatever its metadata', { status: 'active', metadata: { plan: 'PRO' }, price: PRICE.ENTERPRISE }, 'ENTERPRISE'],
        ['the PRO price alone', { status: 'active', price: PRICE.PRO }, 'PRO'],
        ['the ENTERPRISE price alone', { status: 'active', metadata: {}, price: PRICE.ENTERPRISE }, 'ENTERPRISE'],
        ['a plan’s price beside another', { status: 'active', price: [PRICE.MODULE, PRICE.PRO] }, 'PRO'],
        ['both prices', { status: 'active', price: [PRICE.PRO, PRICE.ENTERPRISE] }, 'ENTERPRISE'],
    ])('is named by %s, in a checkout and in an event of its own', async (_label, sub, plan) => {
        const start = { ...row };
        live = { sub_plan: sub };
        for (const type of ['checkout.session.completed', 'customer.subscription.created']) {
            row = { ...start };
            await deliver(type, 'sub_plan');
            expect(row).toMatchObject({ stripeSubscriptionId: 'sub_plan', plan, status: 'ACTIVE' });
        }
        expect(warn).not.toHaveBeenCalled();
    });

    it('takes the place of the one before it when it is checked out, and tells an operator that there were two', async () => {
        row = { ...row, stripeSubscriptionId: 'sub_old', plan: 'PRO' };
        live = { sub_new: { status: 'active', price: PRICE.ENTERPRISE } };
        await deliver('checkout.session.completed', 'sub_new');
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_new', plan: 'ENTERPRISE' });
        expect(warn).toHaveBeenCalledWith(
            expect.stringMatching(/took the place of another/),
            expect.objectContaining({ stripeSubscriptionId: 'sub_new', replacedSubscriptionId: 'sub_old' }),
        );
        // Its own event, delivered again, replaces nothing.
        warn.mockClear();
        await deliver('checkout.session.completed', 'sub_new');
        expect(warn).not.toHaveBeenCalled();
    });

    it('follows a change of price in the customer portal, up and down (#6854)', async () => {
        row = { ...row, stripeSubscriptionId: 'sub_plan', plan: 'PRO' };
        // The portal changes the item's price; the metadata is the checkout's still.
        for (const plan of ['ENTERPRISE', 'PRO'] as const) {
            live = { sub_plan: { status: 'active', metadata: { plan: 'PRO' }, price: PRICE[plan] } };
            await deliver('customer.subscription.updated', 'sub_plan');
            expect(row).toMatchObject({ stripeSubscriptionId: 'sub_plan', plan });
        }
    });

    it('is the one its metadata names where both plans are configured with one price', async () => {
        try {
            configure({ PRO: PRICE.PRO, ENTERPRISE: PRICE.PRO });
            live = { sub_plan: { status: 'active', metadata: { plan: 'PRO' }, price: PRICE.PRO } };
            await deliver('customer.subscription.created', 'sub_plan');
            expect(row).toMatchObject({ stripeSubscriptionId: 'sub_plan', plan: 'PRO' });
        } finally {
            configure(PRICE);
        }
    });

    it('keeps the plan it moved to in the customer portal when that price is replaced in the configuration', async () => {
        row = { ...row, stripeSubscriptionId: 'sub_plan', plan: 'ENTERPRISE' };
        live = { sub_plan: { status: 'active', metadata: { plan: 'PRO' }, price: 'price_test_enterprise_before' } };
        await deliver('invoice.payment_succeeded', 'sub_plan');
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_plan', plan: 'ENTERPRISE' });
    });

    it('is not taken away by the checkout of an older one, delivered again after that one ended (#6854)', async () => {
        row = { ...row, stripeSubscriptionId: 'sub_new', plan: 'ENTERPRISE' };
        const running = { ...row };
        live = { sub_old: { status: 'canceled', metadata: { plan: 'PRO' }, price: PRICE.PRO } };
        await deliver('checkout.session.completed', 'sub_old');
        live = {};
        await deliver('checkout.session.completed', 'sub_old');
        expect(row).toEqual(running);
        expect(writes).not.toHaveBeenCalled();
    });

    it('is not taken away by one that ended, also when it was checked out while Stripe was asked', async () => {
        row = { ...row, stripeSubscriptionId: 'sub_old', plan: 'PRO' };
        stripeMock.subscriptions.retrieve.mockImplementationOnce(async () => {
            row = { ...row, stripeSubscriptionId: 'sub_new', plan: 'ENTERPRISE' };
            return { id: 'sub_old', customer: 'cus_1', status: 'canceled', metadata: { plan: 'PRO' } };
        });
        await deliver('checkout.session.completed', 'sub_old');
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_new', plan: 'ENTERPRISE' });
    });
});

/**
 * One made by hand in Stripe's dashboard, at a price that is not configured, and
 * stored while such a one was read as PRO. Its workspace pays, so it goes on.
 */
describe('the subscription an account already stores goes on, whatever it names', () => {
    beforeEach(() => {
        row = { ...row, stripeSubscriptionId: 'sub_hand', plan: 'PRO', status: 'ACTIVE' };
    });

    it('keeps its plan while its status and dates follow Stripe', async () => {
        live = { sub_hand: { status: 'past_due', price: 'price_test_older' } };
        await deliver('invoice.payment_failed', 'sub_hand');
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_hand', plan: 'PRO', status: 'PAST_DUE', currentPeriodEnd: new Date(PERIOD_END * 1000) });

        live.sub_hand.status = 'active';
        for (const type of ['invoice.payment_succeeded', 'customer.subscription.updated', 'checkout.session.completed']) {
            await deliver(type, 'sub_hand');
            expect(row).toMatchObject({ stripeSubscriptionId: 'sub_hand', plan: 'PRO', status: 'ACTIVE' });
        }
        expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/names no workspace plan/), expect.anything());
    });

    it('keeps a plan an operator set for it by hand', async () => {
        row = { ...row, plan: 'ENTERPRISE' };
        live = { sub_hand: { status: 'active', price: 'price_test_older' } };
        await deliver('invoice.payment_succeeded', 'sub_hand');
        expect(row).toMatchObject({ plan: 'ENTERPRISE', status: 'ACTIVE' });
    });

    it('ends to FREE when it ends, or when Stripe no longer has it (#5082)', async () => {
        const stored = { ...row };
        live = { sub_hand: { status: 'canceled', price: 'price_test_older' } };
        await deliver('customer.subscription.deleted', 'sub_hand');
        expect(row).toMatchObject({ plan: 'FREE', status: 'CANCELED', stripeSubscriptionId: null });

        row = stored;
        live = {};
        await deliver('customer.subscription.updated', 'sub_hand');
        expect(row).toMatchObject({ plan: 'FREE', status: 'CANCELED', stripeSubscriptionId: null });
    });

    it('does not come back over a plan checked out while Stripe was asked (#5316)', async () => {
        stripeMock.subscriptions.retrieve.mockImplementationOnce(async () => {
            row = { ...row, stripeSubscriptionId: 'sub_new', plan: 'ENTERPRISE' };
            return { id: 'sub_hand', customer: 'cus_1', status: 'active', metadata: {} };
        });
        await deliver('checkout.session.completed', 'sub_hand');
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_new', plan: 'ENTERPRISE' });
    });
});

/** Two paid for at once, or one replaced by hand in Stripe's dashboard. */
describe('the end of the stored subscription while the customer pays for another', () => {
    const PAID = { plan: 'ENTERPRISE', status: 'ACTIVE', stripeSubscriptionId: 'sub_new', currentPeriodEnd: new Date(PERIOD_END * 1000) };
    const FREE = { plan: 'FREE', status: 'CANCELED', stripeSubscriptionId: null };
    beforeEach(() => {
        row = { ...row, stripeSubscriptionId: 'sub_old', plan: 'PRO' };
        live = { sub_old: { status: 'canceled', price: PRICE.PRO }, sub_new: { status: 'active', price: PRICE.ENTERPRISE } };
    });

    it('takes that one up, with its own plan, status and dates; the first one’s late events change nothing', async () => {
        live.sub_old!.status = 'active';
        for (const type of ['customer.subscription.created', 'invoice.payment_succeeded']) await deliver(type, 'sub_new');
        expect(row).toMatchObject({ plan: 'PRO', stripeSubscriptionId: 'sub_old' });
        live.sub_old!.status = 'canceled';
        await deliver('customer.subscription.deleted', 'sub_old');
        expect(row).toMatchObject(PAID);
        for (const type of EVERY_EVENT) await deliver(type, 'sub_old');
        delete live.sub_old;
        for (const type of EVERY_EVENT) await deliver(type, 'sub_old');
        expect(row).toMatchObject(PAID);
        // It ends too, and nothing else runs.
        live.sub_new!.status = 'canceled';
        await deliver('customer.subscription.deleted', 'sub_new');
        expect(row).toMatchObject(FREE);
    });

    it('comes to the same when the other one’s events follow the end', async () => {
        const { sub_new } = live;
        delete live.sub_new;
        await deliver('customer.subscription.deleted', 'sub_old');
        expect(row).toMatchObject(FREE);
        live.sub_new = { ...sub_new!, status: 'incomplete' };
        await deliver('customer.subscription.created', 'sub_new');
        expect(row).toMatchObject(FREE);
        live.sub_new.status = 'active';
        await deliver('invoice.payment_succeeded', 'sub_new');
        expect(row).toMatchObject(PAID);
    });

    it.each([
        ['a module', { status: 'active', price: PRICE.MODULE }],
        ['a plan whose first payment is open', { status: 'incomplete', price: PRICE.ENTERPRISE }],
        ['a plan that nobody paid in time', { status: 'incomplete_expired', price: PRICE.ENTERPRISE }],
    ])('is written as FREE beside %s', async (_label, sub) => {
        live.sub_new = sub;
        await deliver('customer.subscription.deleted', 'sub_old');
        expect(row).toMatchObject(FREE);
    });

    it('takes the one that is paid for before one that is owed, and the higher plan of two that are', async () => {
        live = { sub_owed: { status: 'past_due', price: PRICE.ENTERPRISE }, sub_pro: { status: 'active', price: PRICE.PRO }, ...live };
        await deliver('customer.subscription.deleted', 'sub_old');
        expect(row).toMatchObject(PAID);
        live.sub_new!.status = 'canceled';
        await deliver('customer.subscription.deleted', 'sub_new');
        expect(row).toMatchObject({ plan: 'PRO', status: 'ACTIVE', stripeSubscriptionId: 'sub_pro' });
        live.sub_pro!.status = 'canceled';
        await deliver('customer.subscription.deleted', 'sub_pro');
        expect(row).toMatchObject({ plan: 'ENTERPRISE', status: 'PAST_DUE', stripeSubscriptionId: 'sub_owed' });
    });

    it('writes and records nothing while Stripe does not say what else runs, so the event comes again', async () => {
        const before = { ...row };
        stripeMock.subscriptions.list.mockRejectedValueOnce(new Error('timeout'));
        await expect(deliver('customer.subscription.deleted', 'sub_old')).rejects.toMatchObject({ status: 503 });
        expect({ row, recorded }).toEqual({ row: before, recorded: [] });
        await deliver('customer.subscription.deleted', 'sub_old');
        expect(row).toMatchObject(PAID);
    });

    it('leaves a plan that was checked out while Stripe was asked', async () => {
        stripeMock.subscriptions.list.mockImplementationOnce(async () => {
            row = { ...row, stripeSubscriptionId: 'sub_bought', plan: 'PRO' };
            return { data: [{ id: 'sub_new', status: 'active', items: { data: [{ price: { id: PRICE.ENTERPRISE } }] } }] };
        });
        await deliver('customer.subscription.deleted', 'sub_old');
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_bought', plan: 'PRO' });
    });

    it('does not keep one that ended before it was stored, whose event was about another', async () => {
        stripeMock.subscriptions.list.mockImplementationOnce(async () => {
            const data = [{ id: 'sub_new', status: 'active', items: { data: [{ price: { id: PRICE.ENTERPRISE } }] } }];
            live.sub_new!.status = 'canceled';
            await deliver('customer.subscription.deleted', 'sub_new');
            return { data };
        });
        await deliver('customer.subscription.deleted', 'sub_old');
        expect(row).toMatchObject(FREE);
    });
});

describe('a second checkout (#6854)', () => {
    it.each(['active', 'trialing', 'past_due', 'unpaid', 'paused'])('is refused while the stored subscription is %s', async (status) => {
        row = { ...row, stripeSubscriptionId: 'sub_plan', plan: 'PRO' };
        live = { sub_plan: { status, price: PRICE.PRO } };
        await expect(lib.assertNoRunningSubscription('t1')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/running subscription already/) });
    });

    it.each(['canceled', 'incomplete_expired', 'incomplete'])('is let through when it is %s, whatever the account still says', async (status) => {
        row = { ...row, stripeSubscriptionId: 'sub_plan', plan: 'PRO' };
        live = { sub_plan: { status, price: PRICE.PRO } };
        await expect(lib.assertNoRunningSubscription('t1')).resolves.toBeUndefined();
    });

    it('is let through when Stripe has the subscription no more', async () => {
        row = { ...row, stripeSubscriptionId: 'sub_gone' };
        await expect(lib.assertNoRunningSubscription('t1')).resolves.toBeUndefined();
    });

    it('asks Stripe nothing where an operator made the account by hand', async () => {
        row = { ...row, stripeCustomerId: 'manual:t1' };
        stripeMock.subscriptions.list.mockClear();
        await expect(lib.assertNoRunningSubscription('t1')).resolves.toBeUndefined();
        expect(stripeMock.subscriptions.list).not.toHaveBeenCalled();
    });

    it('is refused when a plan is paid for that the account does not store, and not for anything else', async () => {
        live = { sub_module: { status: 'active', price: PRICE.MODULE }, sub_late: { status: 'incomplete', price: PRICE.PRO } };
        await expect(lib.assertNoRunningSubscription('t1')).resolves.toBeUndefined();
        live.sub_paid = { status: 'active', price: PRICE.PRO };
        await expect(lib.assertNoRunningSubscription('t1')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/charged for a plan already/) });
    });

    it.each([null, 'sub_ended'])('writes the plan that is paid for as it refuses, so a reload shows it: over %s', async (stored) => {
        row = { ...row, stripeSubscriptionId: stored };
        live = { sub_ended: { status: 'canceled', price: PRICE.PRO }, sub_paid: { status: 'active', price: PRICE.ENTERPRISE } };
        await expect(lib.assertNoRunningSubscription('t1')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Reload the page/) });
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_paid', plan: 'ENTERPRISE', status: 'ACTIVE' });
        // The end that was still on its way, and a second press.
        await deliver('customer.subscription.deleted', 'sub_ended');
        await expect(lib.assertNoRunningSubscription('t1')).rejects.toMatchObject({ message: expect.stringMatching(/running subscription already/) });
        expect(row).toMatchObject({ stripeSubscriptionId: 'sub_paid', plan: 'ENTERPRISE' });
    });

    it('writes nothing where no plan is paid for', async () => {
        row = { ...row, stripeSubscriptionId: 'sub_ended', plan: 'PRO' };
        live = { sub_module: { status: 'active', price: PRICE.MODULE } };
        await expect(lib.assertNoRunningSubscription('t1')).resolves.toBeUndefined();
        expect(writes).not.toHaveBeenCalled();
    });

    it('is refused when Stripe cannot be asked, so none is made by guess', async () => {
        row = { ...row, stripeSubscriptionId: 'sub_plan' };
        stripeMock.subscriptions.retrieve.mockRejectedValueOnce(new Error('timeout'));
        await expect(lib.assertNoRunningSubscription('t1')).rejects.toMatchObject({ status: 503 });
    });
});
