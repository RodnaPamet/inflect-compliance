/**
 * A PM project's Status page (Islestone module 7.4a), rendered, in English and
 * in Bulgarian:
 *
 *   1. The counts, the signals and the lists of one answer, every item a link,
 *      each list saying how many it leaves out; no accessibility violation.
 *   2. A signal that cannot be judged says why, and "nothing slipped" is never
 *      said of a time when due dates were not recorded.
 *   3. Who is over capacity stands on a card of its own, only when the server
 *      sent it, and says that it goes into no report.
 *   4. The period asks the server again; a refusal and a period with too much
 *      in it say so, and a project with nothing in it says that in one place.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

type Locale = 'en' | 'bg';
let mockLocale: Locale = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/WEB/status',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const mockRead = jest.fn();
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: (url: string) => mockRead(url) }));

// The calendar itself, with a way to answer it.
type Range = { from: Date | null; to: Date | null };
let mockChoose: (range: Range) => void = () => {};
jest.mock('@/components/ui/date-picker/date-range-picker', () => {
    const { DateRangePicker } = jest.requireActual('@/components/ui/date-picker/date-range-picker');
    return {
        DateRangePicker: (props: { onChange: (range: Range) => void }) => {
            mockChoose = props.onChange;
            return <DateRangePicker {...props} />;
        },
    };
});

import { ProjectStatusLink } from '@/components/pm/status/ProjectStatusLink';
import { ProjectStatusView } from '@/components/pm/status/ProjectStatusView';
import { ApiClientError } from '@/lib/api-client';
import type { ProjectStatusFacts, ProjectStatusResponse, StatusItem, StatusList, StatusNotForReports } from '@/lib/pm/status/types';

const PROJECT = { id: 'p-web', name: 'Website', archived: false };
const item = (n: number, title: string): StatusItem => ({ workItemId: `w-${n}`, key: `WEB-${n}`, title });
const list = <T,>(items: T[], more = 0): StatusList<T> => ({ total: items.length + more, items, more });
const NONE: StatusList<never> = { total: 0, items: [], more: 0 };

const FACTS: ProjectStatusFacts = {
    project: { id: 'p-web', key: 'WEB', name: 'Website' },
    period: { from: '2031-03-08', to: '2031-03-21', asOf: '2031-03-21', timeZone: 'Europe/Sofia' },
    openNow: 12,
    done: list([{ ...item(1, 'Footer'), on: '2031-03-18' }], 30),
    added: { ...list([{ ...item(2, 'Header'), how: 'MOVED_IN' as const, on: '2031-03-12' }, { ...item(3, 'Menu'), how: 'CREATED' as const, on: '2031-03-10' }]), byHow: { CREATED: 1, IMPORTED: 0, MOVED_IN: 1, BACK: 0 } },
    left: { ...list([{ ...item(4, 'Blog'), how: 'CANCELLED' as const, on: '2031-03-13' }]), total: 2, byHow: { MOVED: 0, CANCELLED: 1, DELETED: 1 } },
    slipped: {
        ...list([{ ...item(5, 'Search'), from: '2031-03-12', to: '2031-03-24', workingDays: 8 }, { ...item(6, 'Login'), from: '2031-03-15', to: '2031-03-16', workingDays: 0 }]),
        record: { covers: 'PART', since: '2031-03-11' },
        undated: list([{ ...item(7, 'Shop'), from: '2031-03-14' }]),
        earlier: 1,
    },
    blocked: list([{ ...item(8, 'Checkout'), dueDate: '2031-04-01', blockers: [item(9, 'Payments')], moreBlockers: 2, hiddenBlockers: 1 }]),
    signals: {
        longStarted: { raised: true, limit: 4, history: { from: '2030-12-28', to: '2031-03-21', measured: 28, needed: 20 }, items: list([{ ...item(10, 'Rewrite'), startedOn: '2031-03-03', age: 14 }]) },
        criticalBlockers: { raised: true, schedule: 'KNOWN', items: list([{ ...item(9, 'Payments'), lateDays: 2, holdsUp: [item(8, 'Checkout')], moreHeldUp: 1 }]) },
        scopeGrowth: { raised: false, added: 2, done: 31, left: 2 },
    },
};
const WORKLOAD: StatusNotForReports = { known: true, overCapacity: list([{ userId: 'u-ana', name: 'Ana', weeks: [{ week: '2031-03-24', overMinutes: 600 }] }]) };
const QUIET: ProjectStatusFacts = {
    ...FACTS,
    openNow: 0,
    done: NONE,
    added: { ...NONE, byHow: { CREATED: 0, IMPORTED: 0, MOVED_IN: 0, BACK: 0 } },
    left: { ...NONE, byHow: { MOVED: 0, CANCELLED: 0, DELETED: 0 } },
    slipped: { ...NONE, record: { covers: 'WHOLE' }, undated: NONE, earlier: 0 },
    blocked: NONE,
    signals: {
        longStarted: { raised: false, limit: null, history: { from: '2030-12-28', to: '2031-03-21', measured: 1, needed: 20 }, items: NONE },
        criticalBlockers: { raised: false, schedule: 'NO_DATES', items: NONE },
        scopeGrowth: { raised: false, added: 0, done: 0, left: 0 },
    },
};

/** The page over `answer`, the server's response or its refusal. */
async function open(answer: ProjectStatusResponse | Error, project = PROJECT) {
    mockRead.mockImplementation(async () => {
        if (answer instanceof Error) throw answer;
        return answer;
    });
    const page = render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <ProjectStatusView project={project} today="2031-03-21" />
        </SWRConfig>,
    );
    if (!(answer instanceof Error)) await screen.findByTestId('pm-status-frame');
    return page;
}
const figure = (key: string) => screen.getByTestId(`pm-status-figure-${key}`).textContent;
const text = (testId: string) => screen.getByTestId(testId).textContent ?? '';

beforeEach(() => {
    mockLocale = 'en';
    mockRead.mockReset();
});

describe.each<[Locale, Record<string, string>]>([
    [
        'en',
        {
            title: 'Status',
            raised: 'At risk',
            clear: 'All right',
            more: '30 more items',
            left: '1 cancelled · 1 deleted',
            slip: '8 working days later',
            daysOff: 'over days off only',
            since: 'recorded from',
            hidden: '1 item in projects you do not see',
            started: '14 working days ago',
            late: '2 working days late',
            week: '10h over',
            private: 'It is never part of a status report',
        },
    ],
    [
        'bg',
        {
            title: 'Състояние',
            raised: 'Има риск',
            clear: 'Наред е',
            more: 'Още 30 елемента',
            left: 'отменени: 1 · изтрити: 1',
            slip: '8 работни дни по-късно',
            daysOff: 'само през почивни дни',
            since: 'се записват от',
            hidden: '1 елемент в проекти, които не виждате',
            started: 'преди 14 работни дни',
            late: '2 работни дни закъснение',
            week: 'над капацитета',
            private: 'Никога не влиза в отчет за състоянието',
        },
    ],
])('the Status page in %s', (locale, copy) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('shows the counts, the signals and the lists, every item a link, without an accessibility violation', async () => {
        const { container } = await open({ facts: FACTS, notForReports: WORKLOAD });
        expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(copy.title);
        expect(['openNow', 'done', 'added', 'left', 'slipped', 'blocked'].map(figure)).toEqual(['12', '31', '2', '2', '2', '1']);

        for (const [n, title] of [[1, 'Footer'], [2, 'Header'], [3, 'Menu'], [4, 'Blog'], [5, 'Search'], [6, 'Login'], [7, 'Shop'], [8, 'Checkout'], [9, 'Payments'], [10, 'Rewrite']] as const) {
            const links = screen.getAllByRole('link', { name: `WEB-${n} ${title}` });
            expect(links.every((l) => l.getAttribute('href') === `/t/acme/pm/work-items/WEB-${n}`)).toBe(true);
        }
        expect(text('pm-status-done')).toContain(copy.more);
        expect(text('pm-status-left')).toContain(copy.left);
        expect(text('pm-status-slipped')).toContain(copy.slip);
        expect(text('pm-status-slipped')).toContain(copy.daysOff);
        expect(text('pm-status-slipped')).toContain(copy.since);
        expect(text('pm-status-undated')).toContain('Shop');
        expect(text('pm-status-blocked')).toContain(copy.hidden);

        const long = screen.getByTestId('pm-status-signal-long-started');
        expect(long.textContent).toContain(copy.raised);
        expect(long.textContent).toContain(copy.started);
        expect(text('pm-status-signal-critical-blockers')).toContain(copy.late);
        expect(text('pm-status-signal-scope-growth')).toContain(copy.clear);
        const workload = screen.getByTestId('pm-status-signal-over-capacity');
        expect(workload.textContent).toContain('Ana');
        expect(workload.textContent).toContain(copy.week);
        expect(workload.textContent).toContain(copy.private);
        expect(within(workload).getByRole('link').getAttribute('href')).toBe('/t/acme/pm/workload?projectId=p-web&over=true');

        // One outline: the page, its two parts, and a heading for each sign and list.
        expect(screen.getAllByRole('heading').map((h) => h.tagName).join(' ')).toBe('H1 H2 H3 H3 H3 H3 H2 H3 H3 H3 H3 H3');
        // Every key has its words, and every word its figures.
        expect(container.textContent).not.toMatch(/projectStatus|\{\w+|undefined|NaN/);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says one thing of a project with nothing in it, without a violation', async () => {
        const { container } = await open({ facts: QUIET, notForReports: { known: true, overCapacity: NONE } });
        expect(screen.queryByTestId('pm-status-figures')).toBeNull();
        expect(screen.queryByTestId('pm-status-signal-long-started')).toBeNull();
        expect(screen.getByText(locale === 'en' ? 'Nothing to report' : 'Няма нищо за отчитане')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });
});

it("a project's page links to it", () => {
    render(<ProjectStatusLink keyPrefix="WEB" />);
    expect(screen.getByRole('link', { name: 'Status' })).toHaveAttribute('href', '/t/acme/pm/projects/WEB/status');
});

describe('what the page does not claim', () => {
    it('a signal that cannot be judged says why, and is no "All right"', async () => {
        await open({ facts: { ...QUIET, openNow: 3 }, notForReports: { known: false, overCapacity: NONE } });
        const long = screen.getByTestId('pm-status-signal-long-started');
        expect(long).toHaveAttribute('data-reading', 'unknown');
        expect(long.textContent).toContain('1 item done with a known start in the last 12 weeks, and it takes 20');
        expect(screen.getByTestId('pm-status-signal-critical-blockers')).toHaveAttribute('data-reading', 'unknown');
        expect(text('pm-status-signal-critical-blockers')).toContain('No open item has dates');
        expect(screen.getByTestId('pm-status-signal-over-capacity')).toHaveAttribute('data-reading', 'unknown');
        expect(screen.getByTestId('pm-status-signal-scope-growth')).toHaveAttribute('data-reading', 'clear');
    });

    it.each(['TOO_LARGE', 'CYCLE'] as const)('a schedule that is %s says so', async (schedule) => {
        await open({ facts: { ...FACTS, signals: { ...FACTS.signals, criticalBlockers: { raised: false, schedule, items: NONE } } } });
        expect(text('pm-status-signal-critical-blockers')).toContain(schedule === 'CYCLE' ? 'block each other in a loop' : 'more items than its timeline can hold');
    });

    it('nothing is said of slips while due dates were not recorded', async () => {
        await open({ facts: { ...FACTS, slipped: { ...NONE, record: { covers: 'NONE' }, undated: NONE, earlier: 0 } } });
        expect(figure('slipped')).toBe('–');
        expect(text('pm-status-slipped')).toContain('it is not known what slipped');
        expect(text('pm-status-slipped')).not.toContain('No due date moved later');
        // The heading counts nothing either.
        expect(text('pm-status-slipped')).not.toContain('(0)');
    });

    it('names nobody to a reader the server sent no workload', async () => {
        await open({ facts: FACTS });
        expect(screen.queryByTestId('pm-status-signal-over-capacity')).toBeNull();
        expect(screen.queryByText('People over capacity')).toBeNull();
        expect(document.body.textContent).not.toContain('Ana');
    });
});

describe('the period', () => {
    const asked = () => mockRead.mock.calls.map(([url]) => String(url));

    it('begins with the last two weeks, and a choice asks the server for its days', async () => {
        await open({ facts: FACTS });
        expect(asked()).toEqual(['/api/t/acme/pm/projects/p-web/status?from=2031-03-08&to=2031-03-21']);
        const group = screen.getByRole('radiogroup', { name: 'Period' });
        expect(within(group).getByRole('radio', { checked: true }).textContent).toBe('2 weeks');
        fireEvent.click(within(group).getByRole('radio', { name: '1 week' }));
        await waitFor(() => expect(asked().at(-1)).toBe('/api/t/acme/pm/projects/p-web/status?from=2031-03-15&to=2031-03-21'));
        fireEvent.click(within(group).getByRole('radio', { name: '12 weeks' }));
        await waitFor(() => expect(asked().at(-1)).toBe('/api/t/acme/pm/projects/p-web/status?from=2030-12-28&to=2031-03-21'));
    });

    it('any two days may be chosen, at most 366 of them', async () => {
        await open({ facts: FACTS });
        const choose = (from: string, to: string) => act(() => mockChoose({ from: new Date(from), to: new Date(to) }));
        choose('2031-03-03', '2031-03-07');
        await waitFor(() => expect(asked().at(-1)).toContain('?from=2031-03-03&to=2031-03-07'));
        expect(screen.queryByRole('radio', { checked: true })).toBeNull();
        choose('2030-03-20', '2031-03-21');
        expect(screen.getByText('Choose at most 366 days.')).toBeInTheDocument();
        expect(asked().at(-1)).toContain('?from=2031-03-03&to=2031-03-07');
        choose('2030-03-21', '2031-03-21');
        await waitFor(() => expect(asked().at(-1)).toContain('?from=2030-03-21&to=2031-03-21'));
        expect(screen.queryByText('Choose at most 366 days.')).toBeNull();
    });

    it('a failed read and one with too much in it say so', async () => {
        const failed = await open(new Error('no'));
        expect(await screen.findByRole('alert')).toHaveTextContent('The status could not be loaded.');
        failed.unmount();
        await open(new ApiClientError('too many', 'ANALYTICS_TOO_LARGE', 422, { reason: 'ANALYTICS_TOO_LARGE', what: 'items', count: 20001, limit: 20000 }));
        expect((await screen.findByTestId('pm-status-too-large')).textContent).toBe('More than 20,000 changes have to be followed for this period. Choose a shorter one.');
        expect(screen.queryByTestId('pm-status-figures')).toBeNull();
    });

    it('an archived project says that it is', async () => {
        await open({ facts: FACTS }, { ...PROJECT, archived: true });
        expect(screen.getByText('This project is archived.')).toBeInTheDocument();
    });
});
