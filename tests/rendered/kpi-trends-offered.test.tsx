/**
 * The trends behind the KPI cards are Compliance's. The task list, which shows
 * them, is also the page of a workspace that holds only modules, where the route
 * refuses them: there nothing is asked, rather than refused on every visit.
 */
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SWRConfig } from 'swr';

import { useKpiTrends } from '@/lib/charts/kpi-trends';
import { OfferedPagesProvider } from '@/lib/modules/use-offered-pages';

const realFetch = global.fetch;
const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ dataPoints: [] }) }));
beforeEach(() => {
    fetchMock.mockClear();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterAll(() => {
    global.fetch = realFetch;
});

const within = (pages: readonly string[] | undefined) =>
    function Workspace({ children }: { children: ReactNode }) {
        return (
            <SWRConfig value={{ provider: () => new Map() }}>
                <OfferedPagesProvider pages={pages}>{children}</OfferedPagesProvider>
            </SWRConfig>
        );
    };

it('asks for the trends where Compliance is offered', async () => {
    const { result } = renderHook(() => useKpiTrends('acme'), { wrapper: within(undefined) });
    await waitFor(() => expect(result.current.data).toEqual({ dataPoints: [] }));
    expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/dashboard/trends?days=30');
});

it('asks nothing in a workspace that holds only modules', async () => {
    const { result } = renderHook(() => useKpiTrends('acme'), { wrapper: within(['tasks', 'calendar', 'admin']) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([fetchMock.mock.calls.length, result.current.data, result.current.isLoading]).toEqual([0, undefined, false]);
});
