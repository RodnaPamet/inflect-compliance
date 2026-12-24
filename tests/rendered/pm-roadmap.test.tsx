/**
 * The roadmap (Islestone module A16e; Islestone's
 * `tests/rendered/roadmap.test.tsx`, sub-phase 3.2c, same licensor; its owner
 * decisions 203, 215, 216 and 217): the table
 * shows the same rows as the chart with no axe violations, every row's "Open
 * timeline" naming the item timeline; the "No dates" list; a scope over the
 * limit says so and draws nothing; the chart renders the widget read-only
 * (no editor, toolbar or menu, nothing from the vendor's CDN) and choosing a
 * bar opens the project's timeline; the Roadmap page: its tab bar, its
 * filters and "Group by", each sent to the server; the Work items page opened
 * on `?layout=timeline`, where a bar leads.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';

const mockPush = jest.fn();
let mockPathname = '/t/acme/pm/roadmap';
let mockSearch = '';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: mockPush, replace: jest.fn(), prefetch: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn() }),
    usePathname: () => mockPathname,
    useSearchParams: () => new URLSearchParams(mockSearch),
    useParams: () => ({ tenantSlug: 'acme' }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { RoadmapPageView } from '@/components/pm/goals/RoadmapPageView';
import { RoadmapView } from '@/components/pm/goals/RoadmapView';
import { RoadmapTabs } from '@/components/pm/goals/goal-parts';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import type { ViewGoal, ViewInitiative } from '@/lib/pm/goals/types';

import { ROADMAP } from '../helpers/pm-roadmap-fixture';
import { installFetch, renderTimeline } from '../helpers/pm-timeline-harness';

const ROUTE = 'GET /roadmap';

function setMode(mode: 'chart' | 'table') {
    window.localStorage.setItem('inflect:pm:roadmap:mode', JSON.stringify(mode));
}

afterEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    mockPush.mockReset();
    mockPathname = '/t/acme/pm/roadmap';
    mockSearch = '';
});

describe('the table (the accessible equivalent)', () => {
    it('lists goal, initiative and project rows with their dates, progress, health, flags and timeline links', async () => {
        setMode('table');
        installFetch({ [ROUTE]: { body: ROADMAP } });
        const { container } = renderTimeline(<RoadmapView filters={{}} />);
        const table = await screen.findByTestId('pm-roadmap-table');
        const launch = await within(table).findByRole('link', { name: 'Open the timeline of Launch' });
        expect(launch).toHaveAttribute('href', '/t/acme/pm/work-items?layout=timeline&initiativeId=i1');
        expect(within(table).getByRole('link', { name: 'Open the timeline of Beta' })).toHaveAttribute('href', '/t/acme/pm/projects/BET?layout=timeline');
        expect(within(table).getByText(/1 late milestone; Finishes after the initiative's due date/)).toBeInTheDocument();
        expect(within(table).getByText('No initiative')).toBeInTheDocument();
        expect(within(table).getAllByText('At risk').length).toBeGreaterThan(0);
        expect(screen.getByTestId('pm-roadmap-summary')).toHaveTextContent(/Planned dates/);
        // The shared table's row-chevron column has an empty header by design (every list's test skips the rule).
        expect(await axe(container, { rules: { 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
    });

    it('a scope over the limit says so and draws nothing', async () => {
        setMode('table');
        installFetch({ [ROUTE]: { status: 422, body: { error: { code: 'ROADMAP_TOO_LARGE', message: 'too large', details: { reason: 'ROADMAP_TOO_LARGE', count: 612, limit: 500, what: 'projects' } } } } });
        renderTimeline(<RoadmapView filters={{}} />);
        expect(await screen.findByTestId('pm-roadmap-too-large')).toHaveTextContent('This roadmap would show 612 projects; it shows at most 500.');
        expect(screen.queryByTestId('pm-roadmap-table')).toBeNull();
    });

    it('sends the filters it is given', async () => {
        setMode('table');
        const { calls } = installFetch({ [ROUTE]: { body: ROADMAP } });
        renderTimeline(<RoadmapView filters={{ initiativeId: 'i1', archived: 'true' }} />);
        await screen.findByTestId('pm-roadmap-table');
        const read = calls.find((c) => c.path === '/roadmap')!;
        expect(Object.fromEntries(read.search)).toEqual({ initiativeId: 'i1', archived: 'true' });
    });
});

describe('the chart (the widget, read-only)', () => {
    // jsdom has no canvas and lays nothing out: as `pm-timeline.test.tsx` does, a
    // context that draws nothing, a size for every element, an observer that reports once.
    const original = HTMLCanvasElement.prototype.getContext;
    const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const SIZES = { clientWidth: 1600, clientHeight: 900, offsetWidth: 1600, offsetHeight: 900 };
    const saved: Record<string, PropertyDescriptor | undefined> = {};
    let savedObserver: typeof ResizeObserver;
    beforeAll(() => {
        const ctx2d = new Proxy({} as Record<string, unknown>, {
            get: (target, prop) => (prop in target ? target[prop as string] : prop === 'measureText' ? (t: string) => ({ width: t.length * 7 }) : () => undefined),
            set: (target, prop, value) => {
                target[prop as string] = value;
                return true;
            },
        });
        HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as typeof HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.toDataURL = () => 'data:,';
        for (const [prop, value] of Object.entries(SIZES)) {
            saved[prop] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
            Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value });
        }
        savedObserver = window.ResizeObserver;
        window.ResizeObserver = class {
            constructor(private cb: ResizeObserverCallback) {}
            observe(target: Element) {
                queueMicrotask(() => this.cb([{ target, contentRect: { width: SIZES.clientWidth, height: SIZES.clientHeight } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver));
            }
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver;
    });
    afterAll(() => {
        HTMLCanvasElement.prototype.getContext = original;
        HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
        for (const [prop, desc] of Object.entries(saved)) {
            if (desc) Object.defineProperty(HTMLElement.prototype, prop, desc);
            else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
        }
        window.ResizeObserver = savedObserver;
    });

    it('draws the bars read-only with the "No dates" list, and a chosen bar opens the project\'s timeline', async () => {
        installFetch({ [ROUTE]: { body: ROADMAP } });
        const { container } = renderTimeline(<RoadmapView filters={{}} />);
        const region = await screen.findByRole('region', { name: 'Roadmap chart' });
        expect(region).toHaveAccessibleDescription(/table view shows the same rows/);
        await waitFor(() => expect(container.querySelector('.pm-timeline-bar')).not.toBeNull());
        // Never editable: the widget is read-only, no editor, toolbar or menu, nothing from the vendor's CDN.
        expect(container.querySelector('.pm-timeline[data-editable]')).toBeNull();
        expect(container.querySelector('.wx-editor, .wx-toolbar, .wx-menu')).toBeNull();
        expect(document.querySelector('link[href*="cdn.svar.dev"]')).toBeNull();
        const bar = [...container.querySelectorAll('.pm-timeline-bar')].find((b) => b.textContent === 'Alpha')!;
        expect(bar).toHaveAttribute('data-kind', 'roadmap-project');
        fireEvent.mouseDown(bar);
        fireEvent.mouseUp(bar);
        fireEvent.click(bar);
        fireEvent.dblClick(bar);
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/projects/ALP?layout=timeline'));
        expect(container.querySelector('.wx-editor, .wx-sidearea, [role="dialog"]')).toBeNull();
        const noDates = screen.getByTestId('pm-roadmap-no-dates');
        expect(within(noDates).getByRole('link', { name: 'Open the timeline of Someday' })).toHaveAttribute('href', '/t/acme/pm/work-items?layout=timeline&initiativeId=i2');
        await act(async () => {
            fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
        });
        expect(await screen.findByTestId('pm-roadmap-table')).toBeInTheDocument();
    });
});

describe('the tab bar (decision 222)', () => {
    it('marks the Roadmap page current on its own path only', () => {
        mockPathname = '/t/acme/pm/roadmap';
        const { unmount } = renderTimeline(<RoadmapTabs />);
        expect(screen.getByRole('link', { name: 'Roadmap' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('link', { name: 'Goals' })).not.toHaveAttribute('aria-current');
        unmount();
        mockPathname = '/t/acme/pm/roadmap/goals';
        renderTimeline(<RoadmapTabs />);
        expect(screen.getByRole('link', { name: 'Roadmap' })).not.toHaveAttribute('aria-current');
        expect(screen.getByRole('link', { name: 'Goals' })).toHaveAttribute('aria-current', 'page');
    });
});

describe('the Roadmap page', () => {
    const OPTIONS = {
        goals: [{ id: 'g1', parentId: null, title: 'Grow' }] as ViewGoal[],
        initiatives: [{ id: 'i1', name: 'Launch' }] as ViewInitiative[],
        teams: [{ id: 'team-1', name: 'Core' }],
    };

    it('sends the address\'s filters, and "Group by: Goal" asks the server again and is remembered', async () => {
        setMode('table');
        const { calls } = installFetch({ [ROUTE]: { body: ROADMAP }, 'GET /members': { body: [] } });
        // The shared filter system reads the address itself in the browser.
        window.history.replaceState(null, '', '/t/acme/pm/roadmap?initiativeId=i1&archived=true');
        renderTimeline(<RoadmapPageView options={OPTIONS} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeInTheDocument();
        await screen.findByTestId('pm-roadmap-table');
        const reads = () => calls.filter((c) => c.path === '/roadmap').map((c) => Object.fromEntries(c.search));
        expect(reads()).toEqual([{ initiativeId: 'i1', archived: 'true' }]);
        const group = screen.getByRole('radiogroup', { name: 'Group by' });
        await act(async () => {
            fireEvent.click(within(group).getByRole('radio', { name: 'Goal' }));
        });
        await waitFor(() => expect(reads()).toContainEqual({ initiativeId: 'i1', archived: 'true', groupBy: 'goal' }));
        expect(window.localStorage.getItem('inflect:pm:roadmap:group-by')).toBe('"goal"');
    });
});

describe('where a bar leads (decision 217)', () => {
    it('`?layout=timeline` opens the work items as a timeline, never the list', async () => {
        mockPathname = '/t/acme/pm/work-items';
        mockSearch = 'layout=timeline&initiativeId=i1';
        const { calls } = installFetch({});
        renderTimeline(<WorkItemsView scope={{}} title="Work items" description="" viewKey="workspace" />);
        expect(await screen.findByTestId('pm-timeline-view')).toBeInTheDocument();
        await waitFor(() => expect(calls.some((c) => c.path === '/work-items/timeline')).toBe(true));
        expect(calls.some((c) => c.method === 'GET' && c.path === '/work-items')).toBe(false);
    });
});
