/**
 * Infleqt Audit 4Ua (#6444) — the grouped request list (owner decisions
 * 100-104), shared by the auditor's list and a client user's home.
 *
 *   - grouped by audit, every group open at first and foldable (100);
 *   - accepted requests out of the way until "Show accepted" (101);
 *   - the description under the title while "Show details" is on (102);
 *   - "My requests" / "Team requests" one switch, in the address (103).
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

let search = new URLSearchParams();
const replace = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace, refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/client',
    useSearchParams: () => search,
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));

import {
    groupRequestsByAudit,
    hrefWithParam,
    readRequestListSwitches,
    withoutFinished,
} from '@/components/evidence-requests/RequestGroups';
import { ClientRequestsClient } from '@/components/client/ClientRequestsClient';
import type { ClientRequestRow } from '@/components/client/client-request-types';
import type { ClientDashboard } from '@/app-layer/usecases/client-dashboard';
import en from '../../messages/en.json';

const g = en.requestGroups;
const t = en.clientRequests;

function row(over: Partial<ClientRequestRow>): ClientRequestRow {
    return {
        id: 'r',
        number: 1,
        label: 'R-1',
        title: 'Leaver list',
        description: null,
        auditId: 'a',
        auditTitle: 'FY2026 audit',
        status: 'OPEN',
        dueDate: null,
        overdue: false,
        askedOfMe: true,
        ...over,
    };
}

const ROWS: ClientRequestRow[] = [
    row({ id: 'b2', number: 2, label: 'R-2', title: 'Payroll', auditId: 'b', auditTitle: 'FY2025 audit', askedOfMe: false }),
    row({ id: 'a3', number: 3, label: 'R-3', title: 'Bank letters', description: 'Every account at year end.' }),
    row({ id: 'a1', number: 1, label: 'R-1', title: 'Leaver list', status: 'ACCEPTED' }),
    row({ id: 'b1', number: 1, label: 'R-1', title: 'Fixed assets', auditId: 'b', auditTitle: 'FY2025 audit' }),
];

function manager(): ClientDashboard {
    return { view: 'COMPANY', canChooseView: true, figures: null } as unknown as ClientDashboard;
}

function serve(rows: ClientRequestRow[]) {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ requests: rows, truncated: false }) })) as unknown as typeof fetch;
}

beforeEach(() => {
    search = new URLSearchParams();
    replace.mockClear();
});
afterEach(cleanup);

describe('the rules', () => {
    it('groups by audit title, and orders each group by number', () => {
        const groups = groupRequestsByAudit(ROWS);
        expect(groups.map((x) => x.auditTitle)).toEqual(['FY2025 audit', 'FY2026 audit']);
        expect(groups.map((x) => x.rows.map((r) => r.id))).toEqual([['b1', 'b2'], ['a1', 'a3']]);
    });

    it('leaves finished requests out unless shown or filtered for', () => {
        const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
        expect(ids(withoutFinished(ROWS, false, ['ACCEPTED'], []))).toEqual(['b2', 'a3', 'b1']);
        expect(ids(withoutFinished(ROWS, true, ['ACCEPTED'], []))).toEqual(['b2', 'a3', 'a1', 'b1']);
        expect(ids(withoutFinished(ROWS, false, ['ACCEPTED'], ['ACCEPTED']))).toEqual(['b2', 'a3', 'a1', 'b1']);
    });

    it('reads the switches from the address, with accepted off and details on by default', () => {
        expect(readRequestListSwitches(new URLSearchParams(), 'TEAM')).toEqual({ showFinished: false, showDetails: true, view: 'TEAM' });
        expect(readRequestListSwitches(new URLSearchParams('accepted=1&details=0&view=mine'), 'TEAM')).toEqual({
            showFinished: true,
            showDetails: false,
            view: 'MINE',
        });
        expect(readRequestListSwitches(new URLSearchParams('view=team'), 'MINE').view).toBe('TEAM');
        expect(readRequestListSwitches(new URLSearchParams(), 'MINE').view).toBe('MINE');
    });

    it('moves one parameter and keeps the rest', () => {
        const p = new URLSearchParams('status=OPEN&view=mine');
        expect(hrefWithParam('/x', p, 'view', null)).toBe('/x?status=OPEN');
        expect(hrefWithParam('/x', p, 'accepted', '1')).toBe('/x?status=OPEN&view=mine&accepted=1');
        expect(hrefWithParam('/x', new URLSearchParams(), 'view', null)).toBe('/x');
    });
});

describe('a client user’s list', () => {
    it('groups the requests by audit, all open, each row "number - title" linking to the request', async () => {
        serve(ROWS);
        render(<ClientRequestsClient tenantSlug="acme" />);
        const link = await screen.findByRole('link', { name: 'R-3 - Bank letters' });
        expect(link).toHaveAttribute('href', '/t/acme/client/requests/a3');
        expect(document.querySelector('[data-audit-group="a"]')).not.toBeNull();
        expect(document.querySelector('[data-audit-group="b"]')).not.toBeNull();
        expect(screen.getByRole('link', { name: 'R-1 - Fixed assets' })).toBeInTheDocument();
        // Each group counts what it shows: the accepted R-1 of FY2026 is hidden.
        expect(document.querySelector('[data-audit-group="a"] [data-group-count]')).toHaveAttribute('data-group-count', '1');
        expect(document.querySelector('[data-audit-group="b"] [data-group-count]')).toHaveAttribute('data-group-count', '2');
    });

    it('hides accepted requests until "Show accepted" is on', async () => {
        serve(ROWS);
        render(<ClientRequestsClient tenantSlug="acme" />);
        await screen.findByRole('link', { name: 'R-3 - Bank letters' });
        expect(screen.queryByRole('link', { name: 'R-1 - Leaver list' })).toBeNull();
        fireEvent.click(document.getElementById('client-requests-show-accepted')!);
        expect(replace).toHaveBeenCalledWith('/t/acme/client?accepted=1', { scroll: false });
    });

    it('shows them when the address says so', async () => {
        search = new URLSearchParams('accepted=1');
        serve(ROWS);
        render(<ClientRequestsClient tenantSlug="acme" />);
        expect(await screen.findByRole('link', { name: 'R-1 - Leaver list' })).toBeInTheDocument();
    });

    it('shows the description under the title, and hides it with "Show details" off', async () => {
        serve(ROWS);
        const { unmount } = render(<ClientRequestsClient tenantSlug="acme" />);
        expect(await screen.findByText('Every account at year end.')).toBeInTheDocument();
        fireEvent.click(document.getElementById('client-requests-show-details')!);
        expect(replace).toHaveBeenCalledWith('/t/acme/client?details=0', { scroll: false });
        unmount();
        search = new URLSearchParams('details=0');
        render(<ClientRequestsClient tenantSlug="acme" />);
        await screen.findByRole('link', { name: 'R-3 - Bank letters' });
        expect(screen.queryByText('Every account at year end.')).toBeNull();
    });

    it('folds a group', async () => {
        serve(ROWS);
        render(<ClientRequestsClient tenantSlug="acme" />);
        await screen.findByRole('link', { name: 'R-3 - Bank letters' });
        const trigger = screen.getByRole('button', { name: /FY2026 audit/ });
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await act(async () => {
            fireEvent.click(trigger);
        });
        await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
        expect(screen.getByRole('button', { name: /FY2025 audit/ })).toHaveAttribute('aria-expanded', 'true');
    });

    it('offers a manager "My requests" and "Team requests", one switch with the dashboard, in the address', async () => {
        serve(ROWS);
        render(<ClientRequestsClient tenantSlug="acme" dashboard={manager()} />);
        await screen.findByRole('link', { name: 'R-2 - Payroll' });
        expect(screen.getByRole('link', { name: g.team })).toHaveAttribute('href', '/t/acme/client');
        expect(screen.getByRole('link', { name: g.mine })).toHaveAttribute('href', '/t/acme/client?view=mine');
    });

    it('on "My requests" leaves out what is asked of a colleague', async () => {
        search = new URLSearchParams('view=mine');
        serve(ROWS);
        render(<ClientRequestsClient tenantSlug="acme" dashboard={manager()} />);
        await screen.findByRole('link', { name: 'R-3 - Bank letters' });
        expect(screen.queryByRole('link', { name: 'R-2 - Payroll' })).toBeNull();
    });

    it('offers a contributor no switch', async () => {
        serve(ROWS);
        render(<ClientRequestsClient tenantSlug="acme" />);
        await screen.findByRole('link', { name: 'R-3 - Bank letters' });
        expect(screen.queryByRole('link', { name: g.mine })).toBeNull();
    });

    it('says nothing is asked, rather than drawing empty groups', async () => {
        serve([]);
        render(<ClientRequestsClient tenantSlug="acme" />);
        expect(await screen.findByText(t.emptyTitle)).toBeInTheDocument();
        expect(document.querySelector('[data-audit-group]')).toBeNull();
    });
});
