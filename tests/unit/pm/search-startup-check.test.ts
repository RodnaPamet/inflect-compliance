/**
 * The startup and readiness checks of the PM module's text-search
 * configuration (Islestone module A11a; owner decision 841): asked only while
 * some workspace holds the module, `skipped` without a single read while the
 * release flag names nobody, `failed` with a reason that names the owner's
 * step and never carries the driver's text, `unknown` (which stops no process)
 * when it cannot be read who holds the module. The probe in `/api/readyz`:
 * `tests/unit/readyz.test.ts`. Against the real dictionary:
 * `tests/integration/pm-search-vectors.test.ts`.
 */
import { SEARCH_CONFIGURATION_FIXTURES } from '@/lib/modules/pm/contract/search-configuration';

const listWorkspacesHoldingModule = jest.fn();
const queryRaw = jest.fn();
jest.mock('@/lib/server/module-grants.server', () => ({ listWorkspacesHoldingModule: (...a: unknown[]) => listWorkspacesHoldingModule(...a) }));
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: { $queryRaw: (...a: unknown[]) => queryRaw(...a) } }));

import { checkPmSearchConfiguration, checkProductionPmSearch, HELD_ANSWER_MS, resetPmSearchCheck } from '@/lib/security/startup-pm-search-check';

const saved = process.env.MODULE_PREVIEW_PM_TENANTS;
const pinned = SEARCH_CONFIGURATION_FIXTURES.map(([input, got]) => ({ input, got }));
const PROD = { NODE_ENV: 'production' };

beforeEach(() => {
    jest.clearAllMocks();
    resetPmSearchCheck();
    process.env.MODULE_PREVIEW_PM_TENANTS = 'acme';
    listWorkspacesHoldingModule.mockResolvedValue({ tenantIds: ['t1'], truncated: false });
    queryRaw.mockResolvedValue(pinned);
});

afterAll(() => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
    else process.env.MODULE_PREVIEW_PM_TENANTS = saved;
});

describe('asked only while a workspace holds the module', () => {
    it('reads nothing at all while the release flag names nobody', async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = '';
        await expect(checkPmSearchConfiguration()).resolves.toEqual({ status: 'skipped' });
        expect(listWorkspacesHoldingModule).not.toHaveBeenCalled();
        expect(queryRaw).not.toHaveBeenCalled();
    });

    it('is skipped, the configuration unread, while no live workspace holds it', async () => {
        listWorkspacesHoldingModule.mockResolvedValue({ tenantIds: [], truncated: false });
        await expect(checkPmSearchConfiguration()).resolves.toEqual({ status: 'skipped' });
        expect(queryRaw).not.toHaveBeenCalled();
    });

    it('keeps the answer for a minute, and asks the configuration on every probe', async () => {
        await checkPmSearchConfiguration(0);
        await checkPmSearchConfiguration(HELD_ANSWER_MS - 1);
        expect(listWorkspacesHoldingModule).toHaveBeenCalledTimes(1);
        expect(queryRaw).toHaveBeenCalledTimes(2);
        await checkPmSearchConfiguration(HELD_ANSWER_MS + 1);
        expect(listWorkspacesHoldingModule).toHaveBeenCalledTimes(2);
    });
});

describe('the answers', () => {
    it('ok when every fixture stems as pinned, the words and the configuration bound as parameters', async () => {
        await expect(checkPmSearchConfiguration()).resolves.toEqual({ status: 'ok' });
        const values = queryRaw.mock.calls[0]!.slice(1);
        expect(values).toEqual(['pm.pm_bg_en', SEARCH_CONFIGURATION_FIXTURES.map(([input]) => input)]);
    });

    it('failed, missing, when the database refuses the read, never carrying the driver\'s text', async () => {
        queryRaw.mockRejectedValue(new Error('text search configuration "pm.pm_bg_en" does not exist at 10.0.0.5'));
        const check = await checkPmSearchConfiguration();
        expect(check).toMatchObject({ status: 'failed', reason: 'missing' });
        expect(JSON.stringify(check)).not.toContain('10.0.0.5');
    });

    it('failed, fixture_mismatch, on another dictionary', async () => {
        queryRaw.mockResolvedValue(pinned.map((f) => (f.input === 'срокът' ? { ...f, got: 'срокът' } : f)));
        await expect(checkPmSearchConfiguration()).resolves.toMatchObject({ status: 'failed', reason: 'fixture_mismatch' });
    });

    it('unknown when it cannot be read who holds the module', async () => {
        listWorkspacesHoldingModule.mockRejectedValue(new Error('connect ECONNREFUSED'));
        await expect(checkPmSearchConfiguration()).resolves.toEqual({ status: 'unknown' });
    });
});

describe('at startup', () => {
    it('refuses a production start on a failed check, naming the step', async () => {
        queryRaw.mockRejectedValue(new Error('no'));
        const outcome = await checkProductionPmSearch(PROD);
        expect(outcome.ok).toBe(false);
        const reason = outcome.ok ? '' : outcome.reason;
        expect(['postgres-refresh', '20270116100000_pm_search_configuration', 'docs/deployment.md'].filter((s) => !reason.includes(s))).toEqual([]);
    });

    it('starts when the check passed, was skipped or could not be asked', async () => {
        await expect(checkProductionPmSearch(PROD)).resolves.toEqual({ ok: true });
        resetPmSearchCheck();
        listWorkspacesHoldingModule.mockResolvedValue({ tenantIds: [], truncated: false });
        await expect(checkProductionPmSearch(PROD)).resolves.toEqual({ ok: true });
        resetPmSearchCheck();
        listWorkspacesHoldingModule.mockRejectedValue(new Error('down'));
        await expect(checkProductionPmSearch(PROD)).resolves.toEqual({ ok: true });
    });

    it('asks nothing outside production', async () => {
        await expect(checkProductionPmSearch({ NODE_ENV: 'development' })).resolves.toEqual({ ok: true });
        expect(listWorkspacesHoldingModule).not.toHaveBeenCalled();
    });
});
