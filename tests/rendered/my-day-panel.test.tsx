/**
 * Infleqt Audit 4Ud (#6447) — My Day (owner decisions 112-115).
 *
 *   - the groups that have something, each with its count and the requests
 *     linked to their page; nothing at all is one line, never empty headings;
 *   - each request carries how late it is, that it is due today, or the
 *     working days left;
 *   - a docked column at xl and wider; below it, a line above the list that
 *     opens the same content in a sheet;
 *   - the client home and the auditor's list both carry it.
 */
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/client',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));

import { MyDayContent, MyDayRail, MyDaySummary, myDayIsEmpty } from '@/components/evidence-requests/MyDayPanel';
import { ClientRequestsClient } from '@/components/client/ClientRequestsClient';
import type { MyDay, MyDayItem } from '@/app-layer/usecases/evidence-request-my-day';
import en from '../../messages/en.json';

const m = en.myDay;

function item(over: Partial<MyDayItem>): MyDayItem {
    return {
        id: 'r',
        label: 'R-1',
        title: 'Bank letters',
        auditTitle: 'FY2026 audit',
        status: 'OPEN',
        due: '2026-12-21',
        workingDays: 1,
        ...over,
    };
}

const DAY: MyDay = {
    today: '2026-12-21',
    timeZone: 'Europe/Sofia',
    horizonDays: 7,
    overdue: { count: 3, items: [item({ id: 'o1', label: 'R-4', title: 'Payroll', due: '2026-12-17', workingDays: -2 })] },
    dueToday: { count: 1, items: [item({ id: 't1', label: 'R-5', title: 'Leavers', due: '2026-12-21', workingDays: 0 })] },
    upcoming: { count: 1, items: [item({ id: 'u1', label: 'R-6', title: 'Fixed assets', due: '2026-12-29', workingDays: 3 })] },
    toDecide: { count: 0, items: [] },
};

const EMPTY: MyDay = {
    ...DAY,
    overdue: { count: 0, items: [] },
    dueToday: { count: 0, items: [] },
    upcoming: { count: 0, items: [] },
    toDecide: null,
};

const hrefOf = (id: string) => `/t/acme/client/requests/${id}`;

afterEach(cleanup);

describe('MyDayContent', () => {
    it('shows only the groups that have something, with their counts', () => {
        render(<MyDayContent idPrefix="x" myDay={DAY} hrefOf={hrefOf} />);
        expect(screen.getByTestId('x-my-day-overdue')).toHaveAttribute('data-count', '3');
        expect(screen.getByTestId('x-my-day-dueToday')).toHaveAttribute('data-count', '1');
        expect(screen.getByTestId('x-my-day-upcoming')).toHaveAttribute('data-count', '1');
        expect(screen.queryByTestId('x-my-day-toDecide')).toBeNull();
        expect(screen.queryByTestId('x-my-day-empty')).toBeNull();
        expect(screen.getByText(m.group.overdue)).toBeInTheDocument();
        expect(within(screen.getByTestId('x-my-day-dueToday')).getByRole('heading')).toHaveTextContent(m.group.dueToday);
    });

    it('links each request to its page, labelled as on the list', () => {
        render(<MyDayContent idPrefix="x" myDay={DAY} hrefOf={hrefOf} />);
        const overdue = screen.getByTestId('x-my-day-overdue');
        expect(within(overdue).getByRole('link', { name: 'R-4 - Payroll' })).toHaveAttribute('href', '/t/acme/client/requests/o1');
        expect(within(overdue).getByText('FY2026 audit')).toBeInTheDocument();
    });

    it('says when a group has more than it lists', () => {
        render(<MyDayContent idPrefix="x" myDay={DAY} hrefOf={hrefOf} />);
        expect(within(screen.getByTestId('x-my-day-overdue')).getByText(m.more.replace('{count}', '2'))).toBeInTheDocument();
        expect(within(screen.getByTestId('x-my-day-upcoming')).queryByText(/more/)).toBeNull();
    });

    it('marks a request due today as such', () => {
        render(<MyDayContent idPrefix="x" myDay={DAY} hrefOf={hrefOf} />);
        const row = screen.getByTestId('x-my-day-dueToday').querySelector('li[data-request-id="t1"]') as HTMLElement;
        expect(within(row).getByText(m.dueTodayChip)).toBeInTheDocument();
    });

    it('marks a request late on no working day as late, without a count', () => {
        const day: MyDay = { ...EMPTY, overdue: { count: 1, items: [item({ id: 'o', due: '2026-12-19', workingDays: 0 })] } };
        render(<MyDayContent idPrefix="x" myDay={day} hrefOf={hrefOf} />);
        expect(within(screen.getByTestId('x-my-day-overdue')).getByText(m.lateNoWorkingDay)).toBeInTheDocument();
    });

    it('shows the waiting-for-decision group when there is one', () => {
        const day: MyDay = { ...EMPTY, toDecide: { count: 1, items: [item({ id: 'd', status: 'SUBMITTED', due: null, workingDays: null })] } };
        render(<MyDayContent idPrefix="x" myDay={day} hrefOf={hrefOf} />);
        expect(screen.getByTestId('x-my-day-toDecide')).toHaveAttribute('data-count', '1');
        expect(screen.getByText(m.group.toDecide)).toBeInTheDocument();
    });

    it('is one line when nothing needs the person', () => {
        expect(myDayIsEmpty(EMPTY)).toBe(true);
        expect(myDayIsEmpty(DAY)).toBe(false);
        render(<MyDayContent idPrefix="x" myDay={EMPTY} hrefOf={hrefOf} />);
        expect(screen.getByTestId('x-my-day-empty')).toBeInTheDocument();
        expect(screen.queryByTestId('x-my-day-overdue')).toBeNull();
    });
});

describe('the two ways in', () => {
    it('docks the content in a column', () => {
        render(<MyDayRail idPrefix="x" myDay={DAY} hrefOf={hrefOf} />);
        expect(screen.getByTestId('x-my-day')).toBeInTheDocument();
        // The aside's own trigger is off: the summary above the list stands for it.
        expect(screen.queryByTestId('aside-panel-sheet-trigger')).toBeNull();
    });

    it('opens the same content in a sheet from the line above the list', async () => {
        render(<MyDaySummary idPrefix="x" myDay={DAY} hrefOf={hrefOf} />);
        const summary = screen.getByTestId('x-my-day-summary');
        expect(summary).toHaveTextContent(m.title);
        expect(screen.queryByTestId('x-sheet-my-day')).toBeNull();
        fireEvent.click(summary);
        await waitFor(() => expect(screen.getByTestId('x-sheet-my-day')).toBeInTheDocument());
        expect(screen.getByTestId('x-sheet-my-day-overdue')).toHaveAttribute('data-count', '3');
    });
});

describe('the client home', () => {
    beforeEach(() => {
        global.fetch = jest.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({ requests: [], truncated: false }),
        })) as unknown as typeof fetch;
    });

    it('carries My Day beside the list, and the line above it', async () => {
        render(<ClientRequestsClient tenantSlug="acme" myDay={DAY} />);
        await waitFor(() => expect(screen.getByTestId('client-requests-my-day-summary')).toBeInTheDocument());
        expect(screen.getByTestId('list-page-aside')).toBeInTheDocument();
        expect(screen.getByTestId('client-requests-my-day')).toBeInTheDocument();
    });

    it('carries nothing of it when the page read none', async () => {
        render(<ClientRequestsClient tenantSlug="acme" />);
        await waitFor(() => expect(global.fetch).toHaveBeenCalled());
        expect(screen.queryByTestId('client-requests-my-day-summary')).toBeNull();
        expect(screen.queryByTestId('list-page-aside')).toBeNull();
    });
});
