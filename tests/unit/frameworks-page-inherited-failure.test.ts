/**
 * The Frameworks page when the whole inherited-reach summary fails: the list
 * still renders, the failure is logged, and the client is told some counts are
 * missing — never handed an empty result that reads as "nothing is reached".
 */
import type { ReactElement } from 'react';

const warn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...args: unknown[]) => warn(...args), error: jest.fn() },
}));
const summarise = jest.fn();
jest.mock('@/app-layer/usecases/framework', () => ({
    listFrameworks: async () => [{ key: 'SOC2' }],
    computeCoverage: async () => ({ mapped: 0, total: 1 }),
    summariseInheritedReach: (...args: unknown[]) => summarise(...args),
}));
jest.mock('@/app-layer/usecases/framework-delta', () => ({ countNewTenantFrameworkDeltas: async () => 0 }));
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: async () => ({
        tenantId: 'tenant-1',
        appPermissions: { frameworks: { view: true, install: false } },
    }),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/frameworks/FrameworksClient', () => ({ FrameworksClient: () => null }));
jest.mock('@/components/ForbiddenPage', () => ({ ForbiddenPage: () => null }));

import FrameworksPage from '@/app/t/[tenantSlug]/(app)/frameworks/page';

const render = async () =>
    (await FrameworksPage({ params: Promise.resolve({ tenantSlug: 'acme' }) }) as ReactElement<Record<string, unknown>>).props;

describe('the Frameworks page and its inherited-reach hint', () => {
    beforeEach(() => {
        warn.mockClear();
        summarise.mockReset();
    });

    it('logs a failed summary by its error class and tells the list counts are missing', async () => {
        summarise.mockRejectedValue(new TypeError('connect to db-7 refused'));
        const props = await render();
        expect(props.frameworks).toHaveLength(1);
        expect(props.inheritedFailed).toBe(true);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][1]).toMatchObject({ tenantId: 'tenant-1', errorName: 'TypeError' });
        expect(JSON.stringify(warn.mock.calls)).not.toContain('db-7');
    });

    it('passes on a summary in which one framework failed, and one in which none did', async () => {
        const whole = { reach: { SOC2: 3 }, truncated: false, truncatedBy: [], failed: [] as string[] };
        summarise.mockResolvedValue({ ...whole, failed: ['NIS2'] });
        expect(await render()).toMatchObject({ inheritedReach: { SOC2: 3 }, inheritedFailed: true });
        summarise.mockResolvedValue(whole);
        expect(await render()).toMatchObject({ inheritedReach: { SOC2: 3 }, inheritedFailed: false });
        expect(warn).not.toHaveBeenCalled();
    });
});
