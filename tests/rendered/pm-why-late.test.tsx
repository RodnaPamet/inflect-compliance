/**
 * "Why is this late?" and "What if" (roadmap 7.5a), rendered, in English and in
 * Bulgarian, over answers built by the code the server runs
 * (`lib/pm/work-items/why-late.ts`), so what is shown is what is answered:
 *
 *   1. An item's chain, the first cause first, each link of it a link; days
 *      off, ties, an unseen blocker and another project are said in words; no
 *      accessibility violation, and no key left untranslated.
 *   2. A milestone with several late items: the chain of the last one, the
 *      others listed.
 *   3. Nothing to say, a failed read or a person without the right shows
 *      nothing at all; a changed record asks again.
 *   4. "What if" asks for one change of one item, says what would come of it and
 *      that nothing is saved; a length that is no length is not sent.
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
    usePathname: () => '/t/acme/pm/work-items/WEB-3',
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
let mockChoose: (day: Date | null) => void = () => {};
jest.mock('@/components/ui/date-picker/date-picker', () => {
    const { DatePicker } = jest.requireActual('@/components/ui/date-picker/date-picker');
    return {
        DatePicker: (props: { onChange: (day: Date | null) => void }) => {
            mockChoose = props.onChange;
            return <DatePicker {...props} />;
        },
    };
});

import { WhyLatePanel } from '@/components/pm/why-late/WhyLatePanel';
import type { WhyLateAbout } from '@/components/pm/why-late/use-why-late';
import { ApiClientError } from '@/lib/api-client';
import type { TimelineData, TimelineRow } from '@/lib/pm/work-items/timeline';
import { explainItem, explainMilestone, withHiddenBlockers, type WhatIfAsked, type WhyLate } from '@/lib/pm/work-items/why-late';

const row = (n: number, title: string, startDate: string | null, dueDate: string | null, over: Partial<TimelineRow> = {}): TimelineRow => ({
    id: `w-${n}`,
    key: `WEB-${n}`,
    title,
    projectId: 'p-web',
    teamId: 't-1',
    typeId: 'ty-1',
    stateCategory: 'UNSTARTED',
    assigneeId: null,
    parentId: null,
    sortKey: `a${n}`,
    startDate,
    dueDate,
    actualStart: null,
    actualFinish: null,
    milestoneId: null,
    calendarId: 'cal',
    version: 1,
    context: false,
    ...over,
});

/** Friday, 21 March 2031, with Monday the 31st a holiday. */
const DATA: TimelineData = {
    asOf: '2031-03-21',
    rows: [
        row(1, 'Foundation', '2031-03-24', '2031-03-28', { projectId: 'p-ops', key: 'OPS-1', context: true }),
        row(2, 'Walls', '2031-03-26', '2031-03-27'),
        row(3, 'Roof', '2031-04-01', '2031-04-02', { milestoneId: 'm-beta' }),
        row(4, 'Windows', '2031-03-27', '2031-03-28'),
        row(5, 'Paint', '2031-03-20', '2031-04-03', { milestoneId: 'm-beta', stateCategory: 'STARTED', actualStart: '2031-03-24' }),
        row(6, 'Garden', null, null, { milestoneId: 'm-beta' }),
        row(7, 'Fine', '2031-03-24', '2031-03-25'),
    ],
    edges: [
        { id: 'e1', fromId: 'w-1', toId: 'w-2' },
        { id: 'e2', fromId: 'w-1', toId: 'w-4' },
        { id: 'e3', fromId: 'w-2', toId: 'w-3' },
        { id: 'e4', fromId: 'w-4', toId: 'w-3' },
    ],
    calendars: [{ id: 'cal', teamId: null, timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5], holidays: ['2031-03-31'] }],
    milestones: [{ id: 'm-beta', projectId: 'p-web', name: 'Beta', dueDate: '2031-04-02' }],
    projects: [
        { id: 'p-web', name: 'Website', keyPrefix: 'WEB', dueDate: null, archived: false },
        { id: 'p-ops', name: 'Operations', keyPrefix: 'OPS', dueDate: null, archived: false },
    ],
    hiddenDependencies: 1,
    omittedContextRows: 0,
};

const roof = (asked: WhatIfAsked | null = null) => withHiddenBlockers(DATA, explainItem(DATA, 'w-3', asked)!, new Map([['w-2', 1]]));
const ROOF: WhyLateAbout = { kind: 'ITEM', workItemId: 'w-3' };
const BETA: WhyLateAbout = { kind: 'MILESTONE', projectId: 'p-web', milestoneId: 'm-beta' };

/** What the server would answer to a request, from the same code. */
function answer(url: string): WhyLate {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    const id = searchParams.get('workItemId');
    const asked: WhatIfAsked | null = id
        ? { workItemId: id, ...(searchParams.has('days') ? { days: Number(searchParams.get('days')) } : searchParams.has('startDate') ? { startDate: searchParams.get('startDate')! } : { dueDate: searchParams.get('dueDate')! }) }
        : null;
    if (pathname.endsWith('/milestones/m-beta/why-late')) return explainMilestone(DATA, 'm-beta', asked)!;
    if (pathname.endsWith('/work-items/w-3/why-late')) return roof(asked);
    return explainItem(DATA, pathname.split('/').at(-2)!, asked)!;
}

const show = (about: WhyLateAbout, stamp = '1') => {
    const tree = (s: string) => (
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <main>
                <h1>Page</h1>
                <WhyLatePanel about={about} stamp={s} />
            </main>
        </SWRConfig>
    );
    const view = render(tree(stamp));
    return { ...view, restamp: (s: string) => view.rerender(tree(s)) };
};
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

beforeEach(() => {
    mockLocale = 'en';
    mockRead.mockReset();
    mockRead.mockImplementation(async (url: string) => answer(url));
});

describe('why an item is late', () => {
    it('tells the chain from the first cause to the item, each link a link', async () => {
        const { container } = show(ROOF);
        const panel = await screen.findByRole('region', { name: 'Why will this be late?' });
        expect(within(panel).getByText('By the plan it ends on 04 Apr 2031:')).toBeInTheDocument();
        expect(within(panel).getByText('Past its due date, 02 Apr 2031, by 2 working days')).toBeInTheDocument();
        expect(within(panel).getByText('Past the date of the milestone Beta, 02 Apr 2031, by 2 working days')).toBeInTheDocument();

        const links = within(within(panel).getByRole('list', { name: 'What holds it, the first cause first' })).getAllByRole('listitem');
        expect(links.map((li) => within(li).getByRole('link').getAttribute('href'))).toEqual(['/t/acme/pm/work-items/OPS-1', '/t/acme/pm/work-items/WEB-2', '/t/acme/pm/work-items/WEB-3']);
        expect(links[0]).toHaveTextContent('Its start date is 24 Mar 2031. Without that date it could start on 21 Mar 2031. It belongs to another project. What holds it up there is not looked at.');
        expect(links[1]).toHaveTextContent('It waits for OPS-1, which ends on 28 Mar 2031.');
        expect(links[1]).toHaveTextContent('In between nobody works, 29 Mar 2031 to 31 Mar 2031: 1 holiday beside the usual days off.');
        expect(links[1]).toHaveTextContent('1 item you may not see blocks it too. Its dates are not counted here.');
        // The windows end on the same day as the walls.
        expect(links[2]).toHaveTextContent('03 Apr 2031 to 04 Apr 2031 · 2 working days');
        expect(links[2]).toHaveTextContent('It waits for WEB-2, which ends on 02 Apr 2031. WEB-4 holds it just as long.');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a long chain shows its beginning and its end, and counts what it leaves out between them', async () => {
        const rows = Array.from({ length: 20 }, (_, i) => row(i + 1, `Step ${i + 1}`, '2031-03-24', '2031-03-24'));
        const long: TimelineData = { ...DATA, rows, edges: rows.slice(1).map((r, i) => ({ id: `e${i}`, fromId: rows[i]!.id, toId: r.id })) };
        mockRead.mockImplementation(async () => explainItem(long, 'w-20'));
        show({ kind: 'ITEM', workItemId: 'w-20' });
        const links = within(await screen.findByTestId('pm-why-late-chain')).getAllByRole('listitem');
        const said = links.map((li) => within(li).queryByRole('link')?.textContent?.split(' ')[0] ?? li.textContent);
        expect(said).toEqual([...Array.from({ length: 8 }, (_, i) => `WEB-${i + 1}`), '5 more items in between', ...Array.from({ length: 7 }, (_, i) => `WEB-${i + 14}`)]);
    });

    it('in Bulgarian, with no word left in English', async () => {
        mockLocale = 'bg';
        const { container } = show(ROOF);
        const panel = await screen.findByRole('region', { name: 'Защо ще закъснее?' });
        expect(panel).toHaveTextContent('Чака OPS-1, който приключва на');
        expect(panel).toHaveTextContent('WEB-4 го задържа също толкова.');
        expect(panel).toHaveTextContent('Блокира го и 1 елемент, който нямате право да виждате.');
        fireEvent.click(within(panel).getByRole('button', { name: 'Ами ако…' }));
        fireEvent.click(within(panel).getByRole('button', { name: 'Вижте какво се променя' }));
        expect(await within(panel).findByText('Нищо не е запазено.')).toBeInTheDocument();
        // Titles, keys and names are the workspace's own, and a month's name follows the display setting, which no provider sets here.
        const said = panel.textContent!.replace(/(WEB|OPS)-\d|Foundation|Walls|Roof|Windows|Beta|Website|Mar|Apr/g, '');
        expect(said).not.toMatch(/[A-Za-z]{2,}/);
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('why a milestone is late', () => {
    it('explains its last item and lists the others that end after it', async () => {
        const { container } = show(BETA);
        const panel = await screen.findByRole('region', { name: 'Why will this be late?' });
        expect(panel).toHaveTextContent('By the plan the last of its items ends on 07 Apr 2031:');
        expect(panel).toHaveTextContent('It started on 24 Mar 2031 and takes 10 working days. It started 2 working days after its start date.');
        const others = within(panel).getByRole('region', { name: 'Items that end after the milestone (2)' });
        expect(within(others).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['WEB-5 Paint07 Apr 2031, 3 working days late', 'WEB-3 Roof04 Apr 2031, 2 working days late']);
        expect(panel).toHaveTextContent('1 open item of the milestone has no dates, so nothing is known of its end.');
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('an item that is on time and makes another late', () => {
    it('says which, by when, and what holds it itself', async () => {
        const data: TimelineData = {
            ...DATA,
            rows: [row(1, 'Foundation', '2031-03-24', '2031-03-28'), row(2, 'Walls', '2031-04-01', '2031-04-03', { milestoneId: 'm-beta' })],
            edges: [{ id: 'e1', fromId: 'w-1', toId: 'w-2' }],
        };
        mockRead.mockImplementation(async () => explainItem(data, 'w-1'));
        const { container } = show({ kind: 'ITEM', workItemId: 'w-1' });
        const panel = await screen.findByRole('region', { name: 'What does this make late?' });
        expect(panel).toHaveTextContent('It is on time itself, but WEB-2 after it ends on 03 Apr 2031:Past the date of the milestone Beta, 02 Apr 2031, by 1 working day');
        expect(within(panel).getAllByRole('link').map((a) => a.textContent)).toEqual(['WEB-1 Foundation']);
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('when there is nothing to show', () => {
    it('an item on time, a refusal and a failure leave the page as it was', async () => {
        for (const reply of [async () => explainItem(DATA, 'w-7'), async () => Promise.reject(new ApiClientError('Forbidden', 'FORBIDDEN', 403)), async () => Promise.reject(new Error('offline'))]) {
            mockRead.mockImplementation(reply);
            const { container, unmount } = show({ kind: 'ITEM', workItemId: 'w-7' });
            await waitFor(() => expect(mockRead).toHaveBeenCalled());
            await settle();
            expect(container.querySelector('main')!.children).toHaveLength(1);
            unmount();
            mockRead.mockReset();
        }
    });

    it('a loop is named only where a date has passed already', async () => {
        const looped: TimelineData = { ...DATA, edges: [...DATA.edges, { id: 'e9', fromId: 'w-3', toId: 'w-2' }] };
        mockRead.mockImplementation(async () => explainItem(looped, 'w-3'));
        const first = show(ROOF);
        await waitFor(() => expect(mockRead).toHaveBeenCalled());
        await settle();
        expect(screen.queryByTestId('pm-why-late')).toBeNull();
        first.unmount();
        mockRead.mockImplementation(async () => explainItem({ ...looped, asOf: '2031-04-03' }, 'w-3'));
        show(ROOF);
        const panel = await screen.findByRole('region', { name: 'Why is this late?' });
        expect(panel).toHaveTextContent('These items block each other in a loop, so no dates can be computed: WEB-2, WEB-3. Remove one of the blocks relations.');
        expect(within(panel).queryByRole('button')).toBeNull();
    });

    it('a date that has passed is said also where nothing has dates to work from', async () => {
        const undated: TimelineData = {
            ...DATA,
            asOf: '2031-04-03',
            rows: [row(3, 'Roof', '2031-04-01', '2031-04-01'), row(8, 'Tiles', null, null, { parentId: 'w-3' }), row(9, 'Gutter', null, null, { parentId: 'w-3', stateCategory: 'CANCELLED' }), row(6, 'Garden', null, null, { milestoneId: 'm-beta' })],
            edges: [],
        };
        // A parent's own dates place nothing, and it has a due date all the same.
        mockRead.mockImplementation(async () => explainItem(undated, 'w-3'));
        const first = show(ROOF);
        const panel = await screen.findByRole('region', { name: 'Why is this late?' });
        expect(panel).toHaveTextContent('Its open sub-items have no dates, so the timeline does not know when it ends.');
        expect(within(panel).getByRole('listitem')).toHaveTextContent('Past its due date, 01 Apr 2031, by 2 working days');
        expect(within(panel).queryByRole('button')).toBeNull();
        first.unmount();
        mockRead.mockImplementation(async () => explainMilestone(undated, 'm-beta'));
        const second = show(BETA);
        const beta = await screen.findByRole('region', { name: 'Why is this late?' });
        expect(beta).toHaveTextContent('None of its open items has dates, so the timeline does not know when it ends.');
        expect(within(beta).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Past the date of the milestone Beta, 02 Apr 2031, by 1 working day']);
        second.unmount();
        // Before that day there is nothing to say on a page that asks by itself.
        mockRead.mockImplementation(async () => explainItem({ ...undated, asOf: '2031-04-01' }, 'w-3'));
        show(ROOF);
        await settle();
        expect(screen.queryByTestId('pm-why-late')).toBeNull();
    });

    it('asks again when the record changes, and only then', async () => {
        const { restamp } = show(ROOF);
        await screen.findByTestId('pm-why-late');
        expect(mockRead).toHaveBeenCalledTimes(1);
        fireEvent.focus(window);
        restamp('1');
        await settle();
        expect(mockRead).toHaveBeenCalledTimes(1);
        restamp('2');
        await waitFor(() => expect(mockRead).toHaveBeenCalledTimes(2));
    });
});

describe('what if', () => {
    const open = async (about: WhyLateAbout = ROOF) => {
        const view = show(about);
        const panel = await screen.findByTestId('pm-why-late');
        fireEvent.click(within(panel).getByRole('button', { name: 'What if…' }));
        return { ...view, panel, form: within(panel).getByRole('region', { name: 'What if' }) };
    };

    it('starts from the first cause, tries a length and says what it would do, and that nothing is saved', async () => {
        const { form, container } = await open();
        expect(form).toHaveTextContent('Change one item and see what the timeline would say. Nothing is saved.');
        const days = within(form).getByRole('spinbutton', { name: 'Working days' });
        expect(days).toHaveValue(5);
        fireEvent.change(days, { target: { value: '2' } });
        fireEvent.click(within(form).getByRole('button', { name: 'See what changes' }));
        const result = await within(form).findByTestId('pm-what-if-result');
        expect(mockRead).toHaveBeenLastCalledWith('/api/t/acme/pm/work-items/w-3/why-late?workItemId=w-1&days=2');
        expect(result).toHaveTextContent('If OPS-1 took 2 working days:');
        expect(within(result).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            'WEB-3: ends on 02 Apr 2031 instead of 04 Apr 2031, 2 working days earlier, no longer late',
            'Milestone Beta: still ends on 07 Apr 2031Past the date of the milestone Beta, 02 Apr 2031, by 3 working days',
            'Past the date of the milestone Beta, 02 Apr 2031, by 3 working days',
            'Project Website: still ends on 07 Apr 2031',
        ]);
        expect(result).toHaveTextContent('Nothing was saved.');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('refuses a length that is none, and asks for nothing', async () => {
        const { form } = await open();
        const asked = mockRead.mock.calls.length;
        for (const value of ['0', '1.5', '', '1001']) {
            fireEvent.change(within(form).getByRole('spinbutton'), { target: { value } });
            fireEvent.click(within(form).getByRole('button', { name: 'See what changes' }));
            expect(await within(form).findByRole('alert')).toHaveTextContent('A whole number from 1 to 1,000.');
        }
        await settle();
        expect(mockRead).toHaveBeenCalledTimes(asked);
    });

    it('tries a date, and says so when it could not be worked out', async () => {
        const { form } = await open();
        fireEvent.click(within(form).getByRole('radio', { name: 'Start date' }));
        act(() => mockChoose(new Date(2031, 2, 21)));
        fireEvent.click(within(form).getByRole('button', { name: 'See what changes' }));
        expect(await within(form).findByTestId('pm-what-if-result')).toHaveTextContent('If OPS-1 had the start date 21 Mar 2031:');
        expect(mockRead).toHaveBeenLastCalledWith('/api/t/acme/pm/work-items/w-3/why-late?workItemId=w-1&startDate=2031-03-21');

        mockRead.mockImplementation(async () => Promise.reject(new ApiClientError('Bad request', 'BAD_REQUEST', 400)));
        fireEvent.click(within(form).getByRole('radio', { name: 'Due date' }));
        act(() => mockChoose(new Date(2031, 2, 26)));
        fireEvent.click(within(form).getByRole('button', { name: 'See what changes' }));
        expect(await within(form).findByText('It could not be worked out. Try again.')).toBeInTheDocument();
        expect(within(form).queryByTestId('pm-what-if-result')).toBeNull();

        // The same once more is asked once more.
        mockRead.mockImplementation(async (url: string) => answer(url));
        fireEvent.click(within(form).getByRole('button', { name: 'See what changes' }));
        expect(await within(form).findByTestId('pm-what-if-result')).toHaveTextContent('If OPS-1 had the due date 26 Mar 2031:');
        expect(within(form).queryByText('It could not be worked out. Try again.')).toBeNull();
    });

    it('does not wait for an answer a changed plan no longer has', async () => {
        const { form } = await open();
        const looped: TimelineData = { ...DATA, edges: [...DATA.edges, { id: 'e9', fromId: 'w-3', toId: 'w-2' }] };
        mockRead.mockImplementation(async () => explainItem(looped, 'w-3', { workItemId: 'w-1', days: 5 }));
        fireEvent.click(within(form).getByRole('button', { name: 'See what changes' }));
        expect(await within(form).findByText('It could not be worked out. Try again.')).toBeInTheDocument();
        expect(within(form).queryByText('Working it out…')).toBeNull();
    });

    it('offers a started item no start date', async () => {
        const { form } = await open(BETA);
        expect(within(form).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Length', 'Due date']);
        expect(within(form).queryByLabelText('Item')).toBeNull();
    });
});
