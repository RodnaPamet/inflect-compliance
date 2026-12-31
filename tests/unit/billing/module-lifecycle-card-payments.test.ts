/**
 * The daily job's first step: every organization with a Stripe customer is
 * compared, one that fails keeps nobody else from it, and a Stripe that does not
 * answer ends the step, never the job. What one comparison writes is in
 * `tests/integration/module-card-payments.test.ts`.
 */
import { SubscriptionRefetchError } from '@/lib/stripe';
import { runModuleSubscriptionLifecycle } from '@/app-layer/jobs/module-subscription-lifecycle';

const mockAccounts = jest.fn();
const mockCompare = jest.fn();
jest.mock('@/app-layer/usecases/module-card-payments', () => ({
    readCardPayingOrganizations: (...args: unknown[]) => mockAccounts(...args),
    compareCardPayments: (...args: unknown[]) => mockCompare(...args),
}));
const mockSubscriptions = jest.fn(async () => []);
jest.mock('@/app-layer/usecases/module-subscriptions', () => ({
    readModuleSubscriptionsForLifecycle: () => mockSubscriptions(),
    offboardLapsedModuleSubscription: jest.fn(),
}));
let mockBillingMode = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));
let mockPlanChanges = true;
jest.mock('@/lib/billing/module-plan-brake', () =>
    Object.defineProperty({}, 'MODULE_PLAN_CHANGES_ACTIVE', { enumerable: true, get: () => mockPlanChanges }),
);
const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { debug: jest.fn(), info: jest.fn(), warn: (...args: unknown[]) => mockWarn(...args), error: jest.fn(), fatal: jest.fn() },
}));

const account = (n: number) => ({ id: `acc-${n}`, organizationId: `org-${n}`, stripeCustomerId: `cus-${n}` });
const NOTHING = { skipped: false, compared: 0, recorded: 0, paidForNothing: 0, failed: 0, gaveUp: false };

beforeEach(() => {
    jest.clearAllMocks();
    mockBillingMode = 'SAAS';
    mockPlanChanges = true;
    mockAccounts.mockResolvedValue([account(1), account(2), account(3), account(4), account(5)]);
    mockCompare.mockResolvedValue({ recorded: 0, paidForNothing: 0 });
});

it('compares every organization with a customer, and warns of what no webhook had brought', async () => {
    mockCompare.mockResolvedValueOnce({ recorded: 2, paidForNothing: 1 });
    const { cardPayments, truncated } = await runModuleSubscriptionLifecycle();
    expect(cardPayments).toEqual({ ...NOTHING, compared: 5, recorded: 2, paidForNothing: 1 });
    expect(truncated).toBe(false);
    expect(mockCompare.mock.calls.map(([a, why]) => [a.stripeCustomerId, why])).toEqual([1, 2, 3, 4, 5].map((n) => [`cus-${n}`, 'daily']));
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining('no Stripe webhook had brought'), expect.objectContaining({ organizationId: 'org-1', recorded: 2 }));
});

it('gives up for the day when Stripe does not answer three times in a row, and the rest of the pass runs', async () => {
    const silent = () => new SubscriptionRefetchError('of a customer', new Error('timeout'));
    mockCompare.mockRejectedValueOnce(silent()).mockResolvedValueOnce({ recorded: 0, paidForNothing: 0 }).mockRejectedValue(silent());
    const { cardPayments } = await runModuleSubscriptionLifecycle();
    // The first failure is not in a row with the last three.
    expect(cardPayments).toEqual({ ...NOTHING, compared: 1, failed: 4, gaveUp: true });

    mockCompare.mockClear();
    const next = await runModuleSubscriptionLifecycle();
    expect(next.cardPayments).toEqual({ ...NOTHING, failed: 3, gaveUp: true });
    expect(mockCompare).toHaveBeenCalledTimes(3);
    // Once to end, once to tell, in each pass.
    expect(mockSubscriptions).toHaveBeenCalledTimes(4);
});

it('one organization that fails by itself keeps nobody behind it from being read', async () => {
    mockCompare
        .mockRejectedValueOnce(new Error('unknown customer'))
        .mockRejectedValueOnce(new Error('unknown customer'))
        .mockRejectedValueOnce(new Error('unknown customer'));
    const { cardPayments } = await runModuleSubscriptionLifecycle();
    expect(cardPayments).toEqual({ ...NOTHING, compared: 2, failed: 3 });
});

it('reads the customers page by page', async () => {
    const full = Array.from({ length: 500 }, (_, n) => account(n));
    mockAccounts.mockResolvedValueOnce(full).mockResolvedValueOnce([account(500)]);
    const { cardPayments } = await runModuleSubscriptionLifecycle();
    expect(cardPayments.compared).toBe(501);
    expect(mockAccounts.mock.calls).toEqual([[null, 500], ['acc-499', 500]]);
});

it.each([
    ['a self-hosted deployment', () => (mockBillingMode = 'SELFHOSTED')],
    ['paused plan changes', () => (mockPlanChanges = false)],
])('asks Stripe nothing under %s', async (_name, set) => {
    set();
    const { cardPayments } = await runModuleSubscriptionLifecycle();
    expect(cardPayments).toEqual({ ...NOTHING, skipped: true });
    expect(mockAccounts).not.toHaveBeenCalled();
});
