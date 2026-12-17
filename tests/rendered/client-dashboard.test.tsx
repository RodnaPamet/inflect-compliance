/**
 * Infleqt Audit 4c (#6244; owner decisions 89-92) — a Client's dashboard,
 * above the request list on the client home.
 *
 *   - the figures are shown, and the returned and due-soon requests each link
 *     to the request's own page;
 *   - a manager switches between the company's requests and their own in the
 *     address; a contributor is offered no switch;
 *   - nothing asked in an open audit is said in words, never as zeros.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';

import { ClientDashboard } from '@/components/client/ClientDashboard';
import type { ClientDashboard as Data } from '@/app-layer/usecases/client-dashboard';
import en from '../../messages/en.json';

const t = en.clientDashboard;

function data(overrides: Partial<Data> = {}): Data {
    return {
        view: 'COMPANY',
        canChooseView: true,
        figures: {
            waiting: 7,
            overdue: 2,
            withAuditor: 1,
            accepted: 3,
            returned: {
                count: 1,
                items: [{ id: 'r-2', label: 'R-2', title: 'Bank letters', auditTitle: 'FY2025', dueDate: '2026-06-14T00:00:00.000Z', overdue: true }],
            },
            upcoming: {
                count: 12,
                days: 30,
                items: [{ id: 'r-3', label: 'R-3', title: 'Payroll', auditTitle: 'FY2025', dueDate: '2026-06-15T00:00:00.000Z', overdue: false }],
            },
        },
        ...overrides,
    };
}

describe('a Client’s dashboard', () => {
    it('shows the figures', () => {
        render(<ClientDashboard tenantSlug="acme" data={data()} />);
        expect(document.getElementById('client-dashboard-waiting')).toHaveTextContent('7');
        expect(document.getElementById('client-dashboard-overdue')).toHaveTextContent('2');
        expect(document.getElementById('client-dashboard-upcoming')).toHaveTextContent('12');
        expect(document.getElementById('client-dashboard-with-auditor')).toHaveTextContent('1');
        expect(document.getElementById('client-dashboard-accepted')).toHaveTextContent('3');
    });

    it('links each listed request to its page, and says how many more there are', () => {
        render(<ClientDashboard tenantSlug="acme" data={data()} />);
        expect(screen.getByRole('link', { name: 'R-2 · Bank letters' })).toHaveAttribute('href', '/t/acme/client/requests/r-2');
        expect(screen.getByRole('link', { name: 'R-3 · Payroll' })).toHaveAttribute('href', '/t/acme/client/requests/r-3');
        expect(document.getElementById('client-dashboard-upcoming-list-more')).toHaveTextContent('11 more not shown');
        expect(document.getElementById('client-dashboard-returned-more')).toBeNull();
    });

    it('offers a manager the company and their own requests, in the address', () => {
        render(<ClientDashboard tenantSlug="acme" data={data()} />);
        expect(screen.getByRole('link', { name: t.viewCompany })).toHaveAttribute('href', '/t/acme/client');
        expect(screen.getByRole('link', { name: t.viewMine })).toHaveAttribute('href', '/t/acme/client?view=mine');
    });

    it('offers a contributor no switch', () => {
        render(<ClientDashboard tenantSlug="acme" data={data({ view: 'MINE', canChooseView: false })} />);
        expect(screen.queryByRole('link', { name: t.viewCompany })).toBeNull();
    });

    it('says nothing is asked rather than showing zeros', () => {
        render(<ClientDashboard tenantSlug="acme" data={data({ view: 'MINE', canChooseView: false, figures: null })} />);
        expect(document.getElementById('client-dashboard-nothing')).toHaveTextContent(t.nothingMine);
        expect(document.getElementById('client-dashboard-waiting')).toBeNull();
    });

    it('says when nothing was returned', () => {
        const d = data();
        d.figures!.returned = { count: 0, items: [] };
        render(<ClientDashboard tenantSlug="acme" data={d} />);
        expect(document.getElementById('client-dashboard-returned')).toHaveTextContent(t.returnedEmpty);
    });
});
