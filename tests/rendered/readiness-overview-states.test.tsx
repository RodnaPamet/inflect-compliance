/**
 * The readiness overview shows each cycle's score and says when a read
 * failed, instead of showing "nothing yet" (#4729).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

// A stable translator per namespace, as next-intl gives, so effects settle.
jest.mock('next-intl', () => {
    const shared = jest.requireActual('../../__mocks__/next-intl.js');
    const translators = new Map<string, unknown>();
    return {
        ...shared,
        useTranslations: (ns: string) => {
            if (!translators.has(ns)) translators.set(ns, shared.useTranslations(ns));
            return translators.get(ns);
        },
    };
});

import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';
import { ReadinessOverviewClient } from '@/app/t/[tenantSlug]/(app)/audits/readiness/ReadinessOverviewClient';

const EN = jest.requireActual('../../messages/en.json') as { audits: { overview: Record<string, string> } };
const O = EN.audits.overview;

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const overview = {
    cycles: [{ id: 'c1', name: 'SOC 2 FY26', frameworkKey: 'SOC2', frameworkName: 'SOC 2', status: 'PLANNING' }],
    scoresByCycleId: { c1: { score: 63 } },
};

function serve(coverage: () => ReturnType<typeof reply>, nis2: unknown = { latest: null }) {
    global.fetch = jest.fn(async (url: string) => {
        if (url.endsWith('/audits/readiness/overview')) return coverage();
        if (url.endsWith('/tests/readiness')) return reply(200, []);
        return reply(200, nis2);
    }) as unknown as typeof fetch;
}

// GET /audits/nis2-gap always carries a `latest` readiness; with nothing
// answered its score is the number 0.
const nis2Readiness = (answeredTotal: number, overall: number) => ({
    latest: { answeredTotal, score: { overall } },
    history: [],
});

describe('readiness overview', () => {
    it("shows each cycle's coverage score and its framework's name", async () => {
        serve(() => reply(200, overview));
        render(<ReadinessOverviewClient tenantSlug="acme" />);

        const row = await screen.findByTestId('overview-coverage-row');
        expect(row).toHaveTextContent('SOC 2 FY26');
        expect(row).toHaveTextContent('· SOC 2');
        expect(row).not.toHaveTextContent('SOC2');
        expect(row).toHaveTextContent(O.coverageScore.replace('{pct}', '63'));
        expect(row).toHaveAttribute('href', '/t/acme/audits/cycles/c1/readiness');
    });

    it('says the read failed rather than that there are no cycles, and recovers on retry', async () => {
        let calls = 0;
        serve(() => (calls++ === 0 ? reply(500, {}) : reply(200, overview)));
        render(<ReadinessOverviewClient tenantSlug="acme" />);

        expect(await screen.findByText(O.loadFailed)).toBeInTheDocument();
        expect(screen.queryByText(O.coverageEmpty)).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: O.retry }));
        await waitFor(() => expect(screen.getByTestId('overview-coverage-row')).toBeInTheDocument());
    });

    it('shows a loading state, not the empty state, while it reads', () => {
        global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch;
        render(<ReadinessOverviewClient tenantSlug="acme" />);

        expect(screen.getAllByText(O.loading).length).toBeGreaterThan(0);
        expect(screen.queryByText(O.coverageEmpty)).toBeNull();
        expect(screen.queryByText(O.testEmpty)).toBeNull();
    });

    it('shows no maturity card to a tenant that has answered nothing (#5163)', async () => {
        serve(() => reply(200, overview), nis2Readiness(0, 0));
        render(<ReadinessOverviewClient tenantSlug="acme" />);
        await screen.findByTestId('overview-coverage-row');
        await waitFor(() => expect(screen.queryAllByText(O.loading)).toHaveLength(0));
        expect(screen.queryByText(O.maturityTitle)).toBeNull();
        expect(screen.queryByText('0%')).toBeNull();
    });

    it('neither reads nor shows NIS2 in an audit workspace, whose edition refuses it', async () => {
        serve(() => reply(200, overview), nis2Readiness(12, 41.6));
        render(
            <TenantProvider value={{ tenantSlug: 'acme', edition: 'AUDIT' } as unknown as TenantContextValue}>
                <ReadinessOverviewClient tenantSlug="acme" />
            </TenantProvider>,
        );
        await screen.findByTestId('overview-coverage-row');
        await waitFor(() => expect(screen.queryAllByText(O.loading)).toHaveLength(0));
        const asked = (global.fetch as jest.Mock).mock.calls.map(([u]) => String(u));
        expect(asked).toContain('/api/t/acme/audits/readiness/overview');
        expect(asked.filter((u) => u.includes('nis2'))).toEqual([]);
        expect(screen.queryByText(O.maturityTitle)).toBeNull();
    });

    it('shows the maturity card once the assessment has answers', async () => {
        serve(() => reply(200, overview), nis2Readiness(12, 41.6));
        render(<ReadinessOverviewClient tenantSlug="acme" />);
        expect(await screen.findByText('42%')).toBeInTheDocument();
        expect(screen.getByText(O.maturityTitle)).toBeInTheDocument();
    });
});
