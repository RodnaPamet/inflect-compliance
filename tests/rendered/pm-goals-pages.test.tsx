/**
 * The Roadmap entry's goal and initiative pages (Islestone module A16d;
 * Islestone's `tests/rendered/goals-pages.test.tsx`, sub-phase 3.2b, same
 * licensor), rendered:
 *
 *   1. The goal tree with progress ("N of M done", "No items", never 100 % of
 *      nothing), health and late marks, and the tab bar; no axe violations.
 *   2. A reader is offered no write; a deleted goal is restored from the
 *      Deleted list.
 *   3. A goal's page: status and health with their names, its direct items'
 *      link, its history, and the reason no child fits past three levels.
 *   4. Health is a versioned write; a delete and a project's removal go
 *      through the undo toast and send nothing once undone.
 *   5. The goal dialog sends the parent only when it was changed, and shows a
 *      refusal's own sentence.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

interface CustomCall { id: number; factory: (id: number) => React.ReactElement }
const customCalls: CustomCall[] = [];
let nextSonnerId = 1;
jest.mock('sonner', () => ({
    Toaster: () => null,
    toast: Object.assign((msg: string) => msg, {
        custom: (factory: (id: number) => React.ReactElement) => {
            const id = nextSonnerId++;
            customCalls.push({ id, factory });
            return id;
        },
        dismiss: (id: string | number) => id,
        success: jest.fn(),
        error: jest.fn(),
        warning: jest.fn(),
        info: jest.fn(),
        message: jest.fn(),
        loading: jest.fn(),
    }),
}));

// The shared mock leaves an ICU plural as written; this one reads the counted
// messages ("2 work items name this goal directly.") as well.
jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params: Record<string, unknown> = {}) => {
            const v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
            if (typeof v !== 'string') return key;
            return v
                .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, name: string, one: string, other: string) =>
                    (Number(params[name]) === 1 ? one : other).replace(/#/g, String(params[name])),
                )
                .replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockPush = jest.fn();
let mockPathname = '/t/acme/pm/roadmap/goals';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => mockPathname,
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockReads: Record<string, unknown> = {};
const mockReadLog: string[] = [];
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        mockReadLog.push(url);
        if (!(url in mockReads)) throw new Error(`unexpected read ${url}`);
        return mockReads[url];
    },
}));

import { GoalView } from '@/components/pm/goals/GoalView';
import { GoalsView, nestRows } from '@/components/pm/goals/GoalsView';
import { InitiativeView } from '@/components/pm/goals/InitiativeView';
import { InitiativesView } from '@/components/pm/goals/InitiativesView';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { GoalDetail, GoalSummary, InitiativeDetail, InitiativeSummary, RoadmapAffordances, ViewGoal } from '@/lib/pm/goals/types';

const MANAGER: RoadmapAffordances = { view: true, manage: true, setHealth: true, linkProject: true, setItemGoal: true, createProject: true };
const READER: RoadmapAffordances = { view: true, manage: false, setHealth: false, linkProject: false, setItemGoal: false, createProject: false };
const API = '/api/t/acme/pm';

const base = {
    description: null,
    dueDate: null,
    leadUserId: null,
    health: null,
    healthSetAt: null,
    healthSetByUserId: null,
    version: 3,
    archived: false,
    archivedAt: null,
    deletedAt: null,
    deletionId: null,
    createdByUserId: 'u-ada',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    late: false,
    tooManyProjects: null,
} as const;
const ROOT: GoalSummary = { ...base, id: 'g-root', parentId: null, title: 'Grow revenue', status: 'STARTED', health: 'COMPLETED', progress: { scope: 4, done: 2, started: 1 }, dueDate: '2026-12-31', leadUserId: 'u-bob' };
const CHILD: GoalSummary = { ...base, id: 'g-child', parentId: 'g-root', title: 'Win the enterprise segment', status: 'PLANNED', progress: { scope: 0, done: 0, started: 0 } };
const LATE: GoalSummary = { ...base, id: 'g-late', parentId: null, title: 'Cut churn', status: 'PLANNED', progress: { scope: 3, done: 1, started: 0 }, dueDate: '2026-01-01', late: true };
const OPTIONS = [
    { id: 'g-root', parentId: null, title: 'Grow revenue' },
    { id: 'g-child', parentId: 'g-root', title: 'Win the enterprise segment' },
    { id: 'g-late', parentId: null, title: 'Cut churn' },
] as ViewGoal[];
const DETAIL: GoalDetail = {
    goal: { ...ROOT, healthSetAt: '2026-11-20T10:00:00.000Z', healthSetByUserId: 'u-bob' },
    ancestors: [],
    children: [CHILD],
    initiatives: [],
    depth: 3,
    childFits: false,
    directItems: 2,
    healthHistory: [{ id: 'h1', health: 'COMPLETED', previous: 'AT_RISK', setByUserId: 'u-bob', setAt: '2026-11-20T10:00:00.000Z' }],
};
const INITIATIVE: InitiativeSummary = { ...base, id: 'i-1', goalId: 'g-root', name: 'Self-serve checkout', status: 'STARTED', progress: { scope: 5, done: 1, started: 2 }, late: true, dueDate: '2026-02-01' };
const INITIATIVE_DETAIL: InitiativeDetail = {
    initiative: INITIATIVE,
    goal: { id: 'g-root', title: 'Grow revenue', status: 'STARTED', archived: false },
    goals: [{ id: 'g-root', title: 'Grow revenue' }],
    projects: [
        { id: 'p-1', name: 'Checkout', keyPrefix: 'CHK', teamId: 't-1', archived: false, dueDate: '2026-01-15', progress: { scope: 4, done: 1, started: 2 }, late: true, lateMilestones: 1 },
        { id: 'p-2', name: 'Old billing', keyPrefix: 'OBL', teamId: 't-1', archived: true, dueDate: null, progress: { scope: 1, done: 0, started: 0 }, late: false, lateMilestones: 0 },
    ],
    healthHistory: [],
};
const TEAMS = [{ id: 't-1', name: 'Core' }];
/** A forecast refused for want of items, the smallest answer the section shows (A23c). */
const FORECAST = {
    asOf: '2026-11-27', timeZone: 'UTC', calendarTeamId: null, setAside: [], scope: { kind: 'goal', dueDate: null }, remaining: 0,
    basedOn: { kind: 'projects', projects: [], team: null }, offered: { projects: [], team: null },
    history: { weeks: 12, from: null, to: null, completions: 0, workingDays: 0 }, share: 100, trials: 10_000, seed: 1,
    refused: { reason: 'NOTHING_REMAINING' }, cautions: [], likely: null, due: null, histogram: null, curve: null, record: { status: 'NONE' },
};
const forecastReads = () => mockReadLog.filter((url) => url.includes('/analytics/forecast'));
/** Lets a section that loads on its own arrive, so its absence means something. */
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });

const fetchMock = jest.fn();
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), text: async () => JSON.stringify(body), json: async () => body });
interface Sent { url: string; method: string; body: unknown; ifMatch: string | null }
const sent = (): Sent[] =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({
        url,
        method: init.method ?? 'GET',
        body: init.body ? (JSON.parse(init.body as string) as unknown) : undefined,
        ifMatch: new Headers(init.headers).get('If-Match'),
    }));

beforeEach(() => {
    __resetPendingUndoToastsForTest();
    customCalls.length = 0;
    mockPush.mockReset();
    mockPathname = '/t/acme/pm/roadmap/goals';
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
    mockReadLog.length = 0;
    mockReads[`${API}/members`] = [{ id: 'u-bob', name: 'Bob Marinov', email: 'bob@example.test', image: null }];
});

const show = (ui: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{ui}</SWRConfig>);
/** The mirrored DataTable's row-chevron column has no header text, as other list pages' tests note. */
const axeTable = (container: Element) => axe(container, { rules: { 'empty-table-header': { enabled: false } } });

/** Presses Undo on the last toast, then waits past any send it might have made. */
async function undoLast(message: string) {
    const last = customCalls[customCalls.length - 1]!;
    const host = document.body.appendChild(document.createElement('div'));
    const view = render(last.factory(last.id), { container: host });
    expect(view.getByText(message)).toBeInTheDocument();
    await act(async () => {
        fireEvent.click(view.getByRole('button', { name: 'Undo' }));
    });
    await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
    });
}

describe('nestRows', () => {
    it('nests each row under its nearest shown ancestor and keeps the order among siblings', () => {
        const rows = nestRows(
            [
                { id: 'a', parentId: null },
                { id: 'c', parentId: 'b' },
                { id: 'd', parentId: 'a' },
            ],
            new Map([['b', 'a']]),
        );
        // `b` is filtered out, so `c` hangs under `a`.
        expect(rows.map((r) => [r.id, r.depth])).toEqual([
            ['a', 0],
            ['c', 1],
            ['d', 1],
        ]);
    });

    it('still shows every row of a parent loop, once', () => {
        const rows = nestRows([
            { id: 'a', parentId: 'b' },
            { id: 'b', parentId: 'a' },
        ]);
        expect(rows.map((r) => r.id).sort()).toEqual(['a', 'b']);
    });
});

describe('the Goals page', () => {
    it('shows the tree with progress, health and late marks, and the tab bar, with no axe violations', async () => {
        mockReads[`${API}/goals`] = { goals: [ROOT, CHILD, LATE] };
        const { container } = show(<main><GoalsView initialGoals={[ROOT, CHILD, LATE]} goalOptions={OPTIONS} affordances={MANAGER} /></main>);
        const tabs = screen.getByRole('navigation', { name: 'Roadmap pages' });
        expect(within(tabs).getByRole('link', { name: 'Goals' })).toHaveAttribute('aria-current', 'page');
        expect(within(tabs).getByRole('link', { name: 'Initiatives' })).toHaveAttribute('href', '/t/acme/pm/roadmap/initiatives');
        const table = screen.getByTestId('pm-goals-table');
        expect(within(table).getByRole('link', { name: 'Grow revenue' })).toHaveAttribute('href', '/t/acme/pm/roadmap/goals/g-root');
        expect(within(table).getByText('2 of 4 done')).toBeInTheDocument();
        expect(within(table).getByRole('progressbar', { name: 'Grow revenue: 50% done' })).toBeInTheDocument();
        // Zero items is "No items", never 100 %.
        expect(within(table).getByText('No items')).toBeInTheDocument();
        expect(within(table).getByText('Late')).toBeInTheDocument();
        // Health "Completed" on a started goal shows as set: neither stands for the other.
        expect(within(table).getAllByText('Completed')).toHaveLength(1);
        expect(within(table).getAllByText('No health set')).toHaveLength(2);
        expect(await within(table).findByText('Bob Marinov')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Goal' })).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('offers no create to a reader, and restores from the Deleted list', async () => {
        const gone = { ...CHILD, id: 'g-gone', title: 'Old outcome', deletedAt: '2026-11-20T10:00:00.000Z', progress: null };
        mockReads[`${API}/goals`] = { goals: [ROOT] };
        mockReads[`${API}/goals?deleted=true`] = { goals: [gone] };
        const { unmount } = show(<GoalsView initialGoals={[ROOT]} goalOptions={OPTIONS} affordances={READER} />);
        expect(screen.queryByRole('button', { name: 'Goal' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Deleted' }));
        expect(await screen.findByText('Old outcome')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Restore Old outcome' })).toBeNull();
        unmount();
        show(<GoalsView initialGoals={[ROOT]} goalOptions={OPTIONS} affordances={MANAGER} />);
        fireEvent.click(screen.getByRole('button', { name: 'Deleted' }));
        fetchMock.mockResolvedValue(answer({ ...gone, deletedAt: null }));
        fireEvent.click(await screen.findByRole('button', { name: 'Restore Old outcome' }));
        await waitFor(() => expect(sent()).toEqual([expect.objectContaining({ method: 'POST', url: `${API}/goals/g-gone/restore` })]));
    });
});

describe("a goal's page", () => {
    beforeEach(() => {
        mockPathname = '/t/acme/pm/roadmap/goals/g-root';
        mockReads[`${API}/goals/g-root`] = DETAIL;
    });

    it('shows status and health with their names, its children, its own items and its history, with no axe violations', async () => {
        const { container } = show(<GoalView initialDetail={DETAIL} goalOptions={OPTIONS} affordances={MANAGER} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Grow revenue' })).toBeInTheDocument();
        expect(container).toHaveTextContent('Status: Started · Health: Completed');
        expect(screen.getByText('2 work items name this goal directly.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: "Show the goal's work items" })).toHaveAttribute('href', '/t/acme/pm/work-items?goalId=g-root');
        expect(screen.getByRole('link', { name: 'Win the enterprise segment' })).toHaveAttribute('href', '/t/acme/pm/roadmap/goals/g-child');
        expect(within(screen.getByTestId('pm-health-history')).getByText(/At risk → Completed/)).toBeInTheDocument();
        // Third level: no child fits, and the page says why.
        expect(screen.queryByRole('button', { name: 'Add child goal' })).toBeNull();
        expect(screen.getByText('Goals nest at most three levels; this goal is on the third.')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it("shows the forecast of its open items when the server offers it, and never on an archived goal (A23c)", async () => {
        mockReads[`${API}/analytics/forecast?goalId=g-root&record=0`] = FORECAST;
        const { unmount } = show(<GoalView initialDetail={DETAIL} goalOptions={OPTIONS} affordances={READER} forecast />);
        expect(await within(await screen.findByRole('region', { name: 'Forecast' })).findByText('Nothing left to forecast: no open items.')).toBeInTheDocument();
        unmount();
        mockReadLog.length = 0;
        const without = show(<GoalView initialDetail={DETAIL} goalOptions={OPTIONS} affordances={READER} />);
        await settled();
        without.unmount();
        mockReads[`${API}/goals/g-root`] = { ...DETAIL, goal: { ...DETAIL.goal, archived: true } };
        show(<GoalView initialDetail={{ ...DETAIL, goal: { ...DETAIL.goal, archived: true } }} goalOptions={OPTIONS} affordances={READER} forecast />);
        await settled();
        expect(screen.queryByRole('region', { name: 'Forecast' })).toBeNull();
        expect(forecastReads()).toEqual([]);
    });

    it('sets health with the version it read; a reader sees it read-only', async () => {
        const { unmount } = show(<GoalView initialDetail={DETAIL} goalOptions={OPTIONS} affordances={MANAGER} />);
        fetchMock.mockResolvedValue(answer({ ...ROOT, health: 'AT_RISK' }));
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Health of Grow revenue' })).getByRole('radio', { name: 'At risk' }));
        await waitFor(() => expect(sent()).toEqual([{ method: 'PUT', url: `${API}/goals/g-root/health`, body: { health: 'AT_RISK' }, ifMatch: '"3"' }]));
        unmount();
        show(<GoalView initialDetail={DETAIL} goalOptions={OPTIONS} affordances={READER} />);
        expect(screen.queryByRole('radiogroup')).toBeNull();
        for (const name of ['Delete', 'Edit', 'Add initiative']) expect(screen.queryByRole('button', { name })).toBeNull();
    });

    it('deletes through the undo toast: the page is left at once, and an undone delete sends nothing', async () => {
        show(<GoalView initialDetail={DETAIL} goalOptions={OPTIONS} affordances={MANAGER} />);
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/roadmap/goals');
        await undoLast('Goal deleted with the goals and initiatives below it.');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("edits with the version it read, leaving the parent out unless it was changed, and shows a refusal's own sentence", async () => {
        show(<GoalView initialDetail={DETAIL} goalOptions={OPTIONS} affordances={MANAGER} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox', { name: /^Title/ }), { target: { value: 'Grow revenue by a third' } });
        fetchMock.mockResolvedValue(answer({ error: { code: 'CONFLICT', message: 'This goal was changed by someone else.' } }, 409));
        fireEvent.submit(dialog.querySelector('form')!);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [patch] = sent();
        expect(patch).toMatchObject({ method: 'PATCH', url: `${API}/goals/g-root`, ifMatch: '"3"', body: { title: 'Grow revenue by a third' } });
        expect(patch!.body).not.toHaveProperty('parentId');
        expect(await within(dialog).findByText('This goal was changed by someone else.')).toBeInTheDocument();
    });
});

describe("the Initiatives page and an initiative's page", () => {
    it('lists initiatives with the goal each serves, with no axe violations', async () => {
        mockPathname = '/t/acme/pm/roadmap/initiatives';
        mockReads[`${API}/initiatives`] = { initiatives: [INITIATIVE] };
        const { container } = show(<main><InitiativesView initialInitiatives={[INITIATIVE]} goalOptions={OPTIONS} affordances={MANAGER} /></main>);
        const table = screen.getByTestId('pm-initiatives-table');
        expect(within(table).getByRole('link', { name: 'Self-serve checkout' })).toHaveAttribute('href', '/t/acme/pm/roadmap/initiatives/i-1');
        expect(within(table).getByRole('link', { name: 'Grow revenue' })).toHaveAttribute('href', '/t/acme/pm/roadmap/goals/g-root');
        expect(within(table).getByText('1 of 5 done')).toBeInTheDocument();
        expect(within(screen.getByRole('navigation', { name: 'Roadmap pages' })).getByRole('link', { name: 'Initiatives' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('button', { name: 'Initiative' })).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('shows its projects with progress, late and late milestones, and takes one off through the undo toast', async () => {
        mockReads[`${API}/initiatives/i-1`] = INITIATIVE_DETAIL;
        const { container } = show(<InitiativeView initialDetail={INITIATIVE_DETAIL} goalOptions={OPTIONS} projects={[]} teams={TEAMS} affordances={MANAGER} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Self-serve checkout' })).toBeInTheDocument();
        const table = screen.getByTestId('pm-initiative-projects-table');
        expect(within(table).getByRole('link', { name: 'Checkout' })).toHaveAttribute('href', '/t/acme/pm/projects/CHK');
        expect(within(table).getByText('1 late')).toBeInTheDocument();
        expect(within(table).getByText('archived')).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();
        fireEvent.click(within(table).getByRole('button', { name: 'Remove Checkout from the initiative' }));
        await waitFor(() => expect(within(table).queryByRole('link', { name: 'Checkout' })).toBeNull());
        await undoLast('Checkout removed from the initiative.');
        await waitFor(() => expect(within(screen.getByTestId('pm-initiative-projects-table')).getByRole('link', { name: 'Checkout' })).toBeInTheDocument());
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('shows the forecast of its open items when the server offers it (A23c)', async () => {
        mockReads[`${API}/initiatives/i-1`] = INITIATIVE_DETAIL;
        mockReads[`${API}/analytics/forecast?initiativeId=i-1&record=0`] = FORECAST;
        show(<InitiativeView initialDetail={INITIATIVE_DETAIL} goalOptions={OPTIONS} projects={[]} teams={TEAMS} affordances={READER} forecast />);
        expect(await within(await screen.findByRole('region', { name: 'Forecast' })).findByText('Nothing left to forecast: no open items.')).toBeInTheDocument();
        expect(forecastReads()).toEqual([`${API}/analytics/forecast?initiativeId=i-1&record=0`]);
    });

    it('links a project through its own route, offering none that is already here', async () => {
        mockReads[`${API}/initiatives/i-1`] = INITIATIVE_DETAIL;
        show(
            <InitiativeView
                initialDetail={INITIATIVE_DETAIL}
                goalOptions={OPTIONS}
                projects={[
                    { id: 'p-1', name: 'Checkout', keyPrefix: 'CHK', archived: false },
                    { id: 'p-9', name: 'Payments', keyPrefix: 'PAY', archived: false },
                ]}
                teams={TEAMS}
                affordances={MANAGER}
            />,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('combobox'));
        const option = await screen.findByRole('option', { name: /Payments \(PAY\)/ });
        expect(screen.queryByRole('option', { name: /Checkout/ })).toBeNull();
        fireEvent.click(option);
        fetchMock.mockResolvedValue(answer({}));
        await waitFor(() => expect(dialog.querySelector('button[type="submit"]')).toBeEnabled());
        fireEvent.submit(dialog.querySelector('form')!);
        await waitFor(() => expect(sent()).toEqual([expect.objectContaining({ method: 'PUT', url: `${API}/projects/p-9/initiative`, body: { initiativeId: 'i-1' } })]));
    });

    it('offers no project link, removal or health control to a reader', () => {
        mockReads[`${API}/initiatives/i-1`] = INITIATIVE_DETAIL;
        show(<InitiativeView initialDetail={INITIATIVE_DETAIL} goalOptions={OPTIONS} projects={[]} teams={[]} affordances={READER} />);
        for (const name of ['Add project', 'New project', 'Edit', 'Delete']) expect(screen.queryByRole('button', { name })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
        expect(screen.queryByRole('radiogroup')).toBeNull();
    });

    it("shows its slice of the roadmap and its projects' planned dates, read once with the initiative fixed and archived projects shown (A16e)", async () => {
        window.localStorage.setItem('inflect:pm:roadmap:mode', JSON.stringify('table'));
        const project = { teamId: 't-1', initiativeId: 'i-1', finishesAfterInitiativeDue: false, finishesAfterGoalDue: false };
        mockReads[`${API}/initiatives/i-1`] = INITIATIVE_DETAIL;
        mockReads[`${API}/roadmap?initiativeId=i-1&archived=true`] = {
            asOf: '2026-03-01',
            groupBy: 'initiative',
            goals: [],
            initiatives: [{ id: 'i-1', goalId: null, name: 'Self-serve checkout', status: 'STARTED', dueDate: null, health: null, leadUserId: null, archived: false, span: { start: '2026-01-05', end: '2026-02-20' }, progress: { scope: 5, done: 1, started: 2 }, late: false, finishesAfterDue: false }],
            projects: [
                { ...project, id: 'p-1', name: 'Checkout', keyPrefix: 'CHK', dueDate: '2026-01-15', archived: false, span: { start: '2026-01-05', end: '2026-02-20' }, progress: { scope: 4, done: 1, started: 2 }, overdue: true, itemDueAfter: true, lateMilestones: 1, late: true },
                { ...project, id: 'p-2', name: 'Old billing', keyPrefix: 'OBL', dueDate: null, archived: true, span: null, progress: { scope: 1, done: 0, started: 0 }, overdue: false, itemDueAfter: false, lateMilestones: 0, late: false },
            ],
            milestones: [],
            unlinked: { shown: false, span: null, progress: { scope: 0, done: 0, started: 0 } },
        };
        const { container } = show(<InitiativeView initialDetail={INITIATIVE_DETAIL} goalOptions={OPTIONS} projects={[]} teams={TEAMS} affordances={{ ...READER, roadmap: true }} />);
        expect(screen.getByRole('heading', { level: 2, name: 'Roadmap' })).toBeInTheDocument();
        const slice = await screen.findByTestId('pm-initiative-roadmap-table');
        expect(within(slice).getByRole('link', { name: 'Open timeline: Checkout' })).toHaveAttribute('href', '/t/acme/pm/projects/CHK?layout=timeline');
        const table = screen.getByTestId('pm-initiative-projects-table');
        await waitFor(() => expect(within(table).getByText(/5 Jan 2026 – 20 Feb 2026/)).toBeInTheDocument());
        expect(within(table).getByText('No dates')).toBeInTheDocument();
        expect(mockReadLog.filter((u) => u.includes('/roadmap'))).toHaveLength(1);
        // Two tables on one page: each scroll region has a name of its own (#6907).
        expect(within(table).getByRole('region')).toHaveAccessibleName('Projects in the initiative (scrollable)');
        expect(within(slice).getByRole('region')).toHaveAccessibleName('Table contents: row (scrollable)');
        expect(await axeTable(container)).toHaveNoViolations();
        window.localStorage.clear();
    });

    it('reads no roadmap for a caller the server offers none', () => {
        mockReads[`${API}/initiatives/i-1`] = INITIATIVE_DETAIL;
        show(<InitiativeView initialDetail={INITIATIVE_DETAIL} goalOptions={OPTIONS} projects={[]} teams={[]} affordances={READER} />);
        expect(screen.queryByRole('heading', { level: 2, name: 'Roadmap' })).toBeNull();
        expect(screen.queryByRole('columnheader', { name: 'Planned dates' })).toBeNull();
        expect(mockReadLog.some((u) => u.includes('/roadmap'))).toBe(false);
    });
});
