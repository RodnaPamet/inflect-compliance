/**
 * Infleqt Audit 4b (#6243; owner decisions 85-88) — the firm dashboard, an
 * audit firm's organization home.
 *
 *   - firm totals sit above one row per client, and each row opens that
 *     client's audit dashboard on the audit it counted;
 *   - a client with no figures says why, never zeros;
 *   - a firm whose clients have no open audit is told so, with no totals;
 *   - a firm with no client is pointed at its clients.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ orgSlug: 'firm' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/firm',
    useSearchParams: () => new URLSearchParams(),
}));

import FirmDashboardClient from '@/app/org/[orgSlug]/(app)/FirmDashboardClient';
import type { FirmDashboard, FirmClientRow } from '@/app-layer/usecases/firm-dashboard';
import en from '../../messages/en.json';

const t = en.firmDashboard;

const counted: FirmClientRow = {
    tenantId: 't-bravo',
    name: 'Bravo Ltd',
    slug: 'bravo',
    audit: { id: 'a-b', title: 'FY2025 audit', status: 'IN_PROGRESS' },
    figures: { overdue: 3, awaitingReview: 1, upcoming: 2, openRequests: 5, openFindings: { CRITICAL: 1, HIGH: 2, MEDIUM: 1, LOW: 1 } },
    gap: null,
};
const notMember: FirmClientRow = { tenantId: 't-delta', name: 'Delta Ltd', slug: 'delta', audit: null, figures: null, gap: 'NOT_A_MEMBER' };
const noAudit: FirmClientRow = { tenantId: 't-charlie', name: 'Charlie Ltd', slug: 'charlie', audit: null, figures: null, gap: 'NO_OPEN_AUDIT' };

function data(overrides: Partial<FirmDashboard> = {}): FirmDashboard {
    return {
        clients: [counted, notMember, noAudit],
        truncated: false,
        days: 30,
        totals: { clientsCounted: 1, overdue: 3, awaitingReview: 1, upcoming: 2, criticalFindings: 1, highFindings: 2 },
        ...overrides,
    };
}

describe('the firm dashboard', () => {
    it('shows the firm totals over the clients it counted', () => {
        render(<FirmDashboardClient orgSlug="firm" data={data()} />);
        expect(document.getElementById('firm-dashboard-overdue')).toHaveTextContent('3');
        expect(document.getElementById('firm-dashboard-awaiting')).toHaveTextContent('1');
        expect(document.getElementById('firm-dashboard-upcoming')).toHaveTextContent('Due in the next 30 days');
        expect(document.getElementById('firm-dashboard-findings')).toHaveTextContent('3');
        expect(document.getElementById('firm-dashboard-counted')).toHaveTextContent('Across 1 clients with an open audit');
    });

    it('opens each client’s audit dashboard on the audit it counted', () => {
        render(<FirmDashboardClient orgSlug="firm" data={data()} />);
        expect(screen.getByRole('link', { name: 'Bravo Ltd' })).toHaveAttribute('href', '/t/bravo/dashboard?audit=a-b');
        expect(screen.getByRole('link', { name: 'Charlie Ltd' })).toHaveAttribute('href', '/t/charlie/dashboard');
        const table = screen.getByTestId('firm-dashboard-table');
        expect(within(table).getByText('1 critical · 2 high · 2 other')).toBeInTheDocument();
    });

    it('says why a client has no figures, never zeros', () => {
        render(<FirmDashboardClient orgSlug="firm" data={data()} />);
        expect(screen.getByTestId('firm-dashboard-gap-t-delta')).toHaveTextContent(t.gap.NOT_A_MEMBER);
        expect(screen.getByTestId('firm-dashboard-gap-t-charlie')).toHaveTextContent(t.gap.NO_OPEN_AUDIT);
    });

    it('has no totals when no client has an open audit', () => {
        render(<FirmDashboardClient orgSlug="firm" data={data({ clients: [noAudit], totals: null })} />);
        expect(document.getElementById('firm-dashboard-none-counted')).toHaveTextContent(t.noneCountedTitle);
        expect(document.getElementById('firm-dashboard-overdue')).toBeNull();
        expect(screen.getByTestId('firm-dashboard-table')).toBeInTheDocument();
    });

    it('points a firm with no client at its clients', () => {
        render(<FirmDashboardClient orgSlug="firm" data={data({ clients: [], totals: null })} />);
        expect(document.getElementById('firm-dashboard-no-clients')).toHaveTextContent(t.noClientsTitle);
        expect(screen.getByRole('link', { name: t.openClients })).toHaveAttribute('href', '/org/firm/tenants');
        expect(screen.queryByTestId('firm-dashboard-table')).toBeNull();
    });

    it('says when the list is cut short', () => {
        render(<FirmDashboardClient orgSlug="firm" data={data({ truncated: true })} />);
        expect(document.getElementById('firm-dashboard-truncated')).toHaveTextContent(t.truncated);
    });
});
