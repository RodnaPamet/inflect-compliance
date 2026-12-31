/**
 * The monthly token budget where a run starts: the month's spend is read only
 * for a tenant that set a budget, an unreadable setting admits the run and is
 * logged, and a refusal happens before anything is written. Setting the budget
 * is audited with the value before and after.
 */
import { strictMock } from '../../helpers/strict-mock';

const settingsFindUnique = jest.fn();
const settingsUpsert = jest.fn();
const aggregate = jest.fn();
const appendAuditEntry = jest.fn();
const warn = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenantSecuritySettings: {
            findUnique: (...a: unknown[]) => settingsFindUnique(...a),
            upsert: (...a: unknown[]) => settingsUpsert(...a),
        },
    },
}));
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: (_ctx: unknown, fn: (tx: unknown) => unknown) =>
        fn({ workflowRun: { aggregate: (...a: unknown[]) => aggregate(...a) } }),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...a: unknown[]) => appendAuditEntry(...a),
    }),
);
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...a: unknown[]) => warn(...a), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { ENGINE_RUN_CAPS } from '@/lib/agentic/run-caps';
import {
    assertWithinMonthlyBudget,
    evaluateMonthlyBudgetForRun,
    readMonthlyTokenBudget,
    setMonthlyTokenBudget,
    spentThisMonth,
} from '@/lib/agentic/monthly-budget-policy';
import { makeRequestContext } from '../../helpers/make-context';

const NOW = new Date('2026-05-17T10:00:00.000Z');
const RUN = ENGINE_RUN_CAPS.TOKENS;
const ctx = makeRequestContext('ADMIN', { tenantId: 't1', userId: 'u1', requestId: 'req' });

const budget = (agentMonthlyTokenBudget: number | null) => settingsFindUnique.mockResolvedValue({ agentMonthlyTokenBudget });
const spent = (costTokens: number | null) => aggregate.mockResolvedValue({ _sum: { costTokens } });

beforeEach(() => jest.resetAllMocks());

describe('the month’s spend', () => {
    it('is what this tenant’s runs charged since the month began in UTC, and zero for no run', async () => {
        spent(120);
        await expect(spentThisMonth(ctx, NOW)).resolves.toBe(120);
        expect(aggregate.mock.calls[0][0].where).toEqual({
            tenantId: 't1',
            startedAt: { gte: new Date('2026-05-01T00:00:00.000Z') },
        });
        spent(null);
        await expect(spentThisMonth(ctx, NOW)).resolves.toBe(0);
    });
});

describe('a run at the door', () => {
    it.each([
        ['no settings row', null],
        ['no budget set', { agentMonthlyTokenBudget: null }],
    ])('starts with %s, and the spend is not summed', async (_name, row) => {
        settingsFindUnique.mockResolvedValue(row);
        await expect(assertWithinMonthlyBudget(ctx)).resolves.toMatchObject({ allowed: true, budgetTokens: null });
        expect(aggregate).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
    });

    it.each([
        ['an error', new Error('database is away'), 'database is away'],
        ['something that is not an error', 'gone', 'gone'],
    ])('starts when the setting cannot be read (%s), and says so in the log', async (_name, thrown, message) => {
        settingsFindUnique.mockRejectedValue(thrown);
        await expect(evaluateMonthlyBudgetForRun(ctx, NOW)).resolves.toMatchObject({ allowed: true, budgetTokens: null });
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('settings read failed'),
            expect.objectContaining({ tenantId: 't1', error: message }),
        );
    });

    it('starts when its worst case lands on the budget, and is refused one token over', async () => {
        budget(RUN + 100);
        spent(100);
        await expect(assertWithinMonthlyBudget(ctx, NOW)).resolves.toMatchObject({ allowed: true, spentThisMonth: 100 });
        spent(101);
        await expect(assertWithinMonthlyBudget(ctx, NOW)).rejects.toMatchObject({ status: 403 });
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('refused at the door'),
            expect.objectContaining({ spentThisMonth: 101, budgetTokens: RUN + 100, runTokenCap: RUN }),
        );
    });
});

describe('setting the budget', () => {
    it('stores it and audits what it was before', async () => {
        settingsFindUnique.mockResolvedValue(null);
        await expect(readMonthlyTokenBudget(ctx)).resolves.toBeNull();
        budget(RUN);
        await expect(setMonthlyTokenBudget(ctx, RUN * 2)).resolves.toEqual({ budget: RUN * 2 });
        expect(settingsUpsert).toHaveBeenCalledWith({
            where: { tenantId: 't1' },
            create: { tenantId: 't1', agentMonthlyTokenBudget: RUN * 2 },
            update: { agentMonthlyTokenBudget: RUN * 2 },
        });
        expect(appendAuditEntry).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'AGENT_MONTHLY_TOKEN_BUDGET_SET',
                userId: 'u1',
                detailsJson: { previousBudget: RUN, budget: RUN * 2 },
            }),
        );
    });

    it('clears it with null', async () => {
        budget(RUN);
        await expect(setMonthlyTokenBudget(ctx, null)).resolves.toEqual({ budget: null });
        expect(settingsUpsert.mock.calls[0][0].update).toEqual({ agentMonthlyTokenBudget: null });
    });

    it('refuses a budget no run fits in, and a caller who does not govern agents, writing nothing', async () => {
        await expect(setMonthlyTokenBudget(ctx, 1)).rejects.toMatchObject({ status: 400 });
        const reader = makeRequestContext('READER', { tenantId: 't1' });
        await expect(setMonthlyTokenBudget(reader, RUN)).rejects.toMatchObject({ status: 403 });
        expect(settingsUpsert).not.toHaveBeenCalled();
        expect(appendAuditEntry).not.toHaveBeenCalled();
    });
});
