/**
 * The PM module's estimates in the views (Islestone module A19b; Islestone's
 * `tests/rendered/estimates.test.tsx` and the teams case of its
 * `settings-pages.test.tsx`, same licensor, its owner decisions 257 to 259),
 * with the copy of both languages:
 *
 *   - the detail's Estimate field in the item's team's unit (points as a
 *     number, hours parsed from "2h 30m"), sent with `If-Match` and the unit
 *     it was typed in, a value the parser refuses never sent; no field for a
 *     team that does not estimate, a disabled one for a reader;
 *   - the create dialog's estimate in the unit's own column, and a field set
 *     that requires it;
 *   - the board card's badge, and what the cached row keeps;
 *   - the burn-up's switch, its summary line and its table;
 *   - settings → Teams showing and changing how a team estimates.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

/**
 * The copy of either language, by `mockLocale`. `next-intl` and the ICU engine
 * are ESM, which jest cannot parse, so this evaluates what these messages use:
 * `{name}` and flat `one` / `other` plurals.
 */
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const messages = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') } as Record<string, unknown>;
    const PLURAL = /\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g;
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const id = `${mockLocale}:${ns}`;
        const hit = cache.get(id);
        if (hit) return hit;
        const root = messages[mockLocale];
        const t = (key: string, params: Record<string, unknown> = {}) => {
            const v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
            if (typeof v !== 'string') return key;
            return v
                .replace(PLURAL, (_, name: string, one: string, other: string) => (params[name] === 1 ? one : other).replace('#', String(params[name])))
                .replace(/\{(\w+)\}/g, (block, name: string) => (name in params ? String(params[name]) : block));
        };
        cache.set(id, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => mockLocale };
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/work-items/WEB-1',
    useSearchParams: () => new URLSearchParams(),
}));

const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => ({ data: path ? mockReads[path] : undefined, error: undefined, isLoading: false, mutate: jest.fn() }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useCurrentUserId: () => 'u-ana',
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));
const mockApiGet = jest.fn();
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: (...args: unknown[]) => mockApiGet(...args),
}));
jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Who else has the item open (A28c) is `pm-here-now.test.tsx`; its room's token would be one more request here.
jest.mock('@/components/pm/presence/lazy-here-now', () => ({ LazyItemHereNow: () => null }));

import { BurnUpChart } from '@/components/pm/cycles/BurnUpChart';
import { TeamsSettings } from '@/components/pm/settings/TeamsSettings';
import { WorkItemBoard } from '@/components/pm/work-items/board/WorkItemBoard';
import { stateColumns } from '@/components/pm/work-items/board/board-model';
import { toRow } from '@/components/pm/work-items/data/use-work-item-mutations';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { EstimateText } from '@/components/pm/work-items/fields/EstimateInput';
import { NewWorkItemModal } from '@/components/pm/work-items/NewWorkItemModal';
import { WorkItemDetail } from '@/components/pm/work-items/WorkItemDetail';
import type { EstimateUnitValue } from '@/lib/pm/work-items/estimate';
import type { WorkItemAffordances, WorkItemDetailData, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const withUnit = (estimateUnit: EstimateUnitValue | null, over: Partial<WorkItemViewConfig> = {}): WorkItemViewConfig => ({
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core', estimateUnit }],
    states: [{ id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true }],
    types: [{ id: 'ty-task', name: 'Task', icon: null, color: null }],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [],
    ...over,
});
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };
const READER: WorkItemAffordances = { create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false };

const ITEM: WorkItemDetailData = {
    id: 'w-1',
    key: 'WEB-1',
    number: 1,
    title: 'Fix the footer',
    projectId: 'p-web',
    teamId: 't-core',
    typeId: 'ty-task',
    stateId: 's-todo',
    stateCategory: 'UNSTARTED',
    priority: 'NONE',
    assigneeId: null,
    createdByUserId: 'u-ana',
    parentId: null,
    cycleId: null,
    milestoneId: null,
    sortKey: 'a0',
    startDate: null,
    dueDate: null,
    version: 4,
    labelIds: [],
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:00:00.000Z',
    description: null,
    project: { id: 'p-web', keyPrefix: 'WEB', name: 'Website', archivedAt: null },
    state: { id: 's-todo', name: 'Todo', category: 'UNSTARTED' },
    type: { id: 'ty-task', name: 'Task' },
    parent: null,
    labels: [],
    counts: { subItems: 0, comments: 0, watchers: 0 },
};

function renderPm(ui: React.ReactElement, opts: { config?: WorkItemViewConfig; can?: WorkItemAffordances; locale?: 'en' | 'bg' } = {}) {
    mockLocale = opts.locale ?? 'en';
    const wrap = (node: React.ReactElement) => (
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={opts.config ?? withUnit('POINTS')} affordances={opts.can ?? ALL}>
                {node}
            </WorkConfigProvider>
        </SWRConfig>
    );
    const out = render(wrap(ui));
    return { ...out, rerender: (node: React.ReactElement) => out.rerender(wrap(node)) };
}

const fetchMock = jest.fn();
const answer = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const sent = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i]! as [string, RequestInit];
    return { url, method: init.method, ifMatch: (init.headers as Record<string, string>)['If-Match'], body: JSON.parse(init.body as string) as unknown };
};
beforeEach(() => {
    fetchMock.mockReset();
    mockApiGet.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
    mockReads['/pm/members'] = [];
    mockReads['/pm/work-items/w-1'] = ITEM;
});
const readItem = (over: Partial<WorkItemDetailData>) => {
    mockReads['/pm/work-items/w-1'] = { ...ITEM, ...over };
};
const sheet = <WorkItemDetail workItemId="w-1" variant="sheet" />;

describe("the detail's estimate", () => {
    it('shows points, and sends a change with If-Match and the unit, with no axe violations', async () => {
        readItem({ estimatePoints: 3 });
        fetchMock.mockResolvedValue(answer({ ...ITEM, estimatePoints: 5, version: 5 }));
        renderPm(sheet);
        const input = screen.getByRole('textbox', { name: 'Estimate' });
        expect(input).toHaveValue('3');
        fireEvent.change(input, { target: { value: '5' } });
        await act(async () => {
            fireEvent.blur(input);
        });
        expect(sent()).toEqual({ url: '/api/t/acme/pm/work-items/w-1/estimate', method: 'PUT', ifMatch: '"4"', body: { value: 5, unit: 'POINTS' } });
        expect(await axe(screen.getByRole('group', { name: 'Properties' }))).toHaveNoViolations();
    });

    it('reads hours as a duration, sends minutes, and refuses what it cannot parse without sending it', async () => {
        readItem({ estimatePoints: 4 });
        fetchMock.mockResolvedValue(answer({ ...ITEM, estimateMinutes: 150, version: 5 }));
        renderPm(sheet, { config: withUnit('HOURS') });
        const input = screen.getByRole('textbox', { name: 'Estimate' });
        // The points the item kept from before are not the estimate under hours.
        expect(input).toHaveValue('');
        fireEvent.change(input, { target: { value: 'two hours' } });
        fireEvent.blur(input);
        expect(await screen.findByText(/Give a duration such as 2h 30m/)).toBeInTheDocument();
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(fetchMock).not.toHaveBeenCalled();
        fireEvent.change(input, { target: { value: '2h 30m' } });
        await act(async () => {
            fireEvent.keyDown(input, { key: 'Enter' });
        });
        expect(sent().body).toEqual({ value: 150, unit: 'HOURS' });
    });

    it('clears with an empty text, and sends nothing for an unchanged one', async () => {
        readItem({ estimatePoints: 3 });
        fetchMock.mockResolvedValue(answer({ ...ITEM, estimatePoints: null, version: 5 }));
        renderPm(sheet);
        const input = screen.getByRole('textbox', { name: 'Estimate' });
        fireEvent.change(input, { target: { value: ' 3 ' } });
        fireEvent.blur(input);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(input).toHaveValue('3');
        fireEvent.change(input, { target: { value: '' } });
        await act(async () => {
            fireEvent.blur(input);
        });
        expect(sent().body).toEqual({ value: null, unit: 'POINTS' });
    });

    it('offers none for a team that does not estimate, whatever its type requires, and a disabled one to a reader', () => {
        readItem({ estimatePoints: 3 });
        const required = { fieldSetEntries: [{ typeId: 'ty-task', projectId: null, builtInField: 'estimate' as const, customFieldId: null, requirement: 'REQUIRED' as const }] };
        const { unmount } = renderPm(sheet, { config: withUnit(null, required) });
        expect(screen.queryByRole('textbox', { name: /Estimate/ })).toBeNull();
        expect(screen.queryByText(/Estimate/)).toBeNull();
        unmount();
        renderPm(sheet, { can: READER });
        expect(screen.getByRole('textbox', { name: 'Estimate' })).toBeDisabled();
    });

    it('is worded, shown and read in Bulgarian', async () => {
        readItem({ estimateMinutes: 90 });
        fetchMock.mockResolvedValue(answer({ ...ITEM, estimateMinutes: 135, version: 5 }));
        renderPm(sheet, { config: withUnit('HOURS'), locale: 'bg' });
        const input = screen.getByRole('textbox', { name: 'Оценка' });
        expect(input).toHaveValue('1 ч 30 мин');
        fireEvent.change(input, { target: { value: '2 ч 15 мин' } });
        await act(async () => {
            fireEvent.blur(input);
        });
        expect(sent().body).toEqual({ value: 135, unit: 'HOURS' });
    });
});

describe('the create dialog', () => {
    it("asks for a required estimate, keeps the text the person typed, and sends it in the unit's own column", async () => {
        const required = { fieldSetEntries: [{ typeId: 'ty-task', projectId: null, builtInField: 'estimate' as const, customFieldId: null, requirement: 'REQUIRED' as const }] };
        fetchMock.mockResolvedValue(answer({ ...ITEM, id: 'w-2', key: 'WEB-2' }));
        renderPm(<NewWorkItemModal open onOpenChange={jest.fn()} />, { config: withUnit('HOURS', required) });
        fireEvent.change(document.getElementById('pm-work-item-title-input')!, { target: { value: 'Plan it' } });
        const submit = () => act(async () => {
            fireEvent.click(document.getElementById('pm-work-item-create-submit')!);
        });
        await submit();
        expect(document.getElementById('pm-work-item-create-error')).toHaveTextContent('Estimate');
        expect(fetchMock).not.toHaveBeenCalled();
        const input = document.getElementById('pm-work-item-estimate-input')!;
        fireEvent.change(input, { target: { value: '1.5' } });
        expect(input).toHaveValue('1.5');
        await submit();
        expect(sent().body).toMatchObject({ title: 'Plan it', estimateMinutes: 90 });
        expect(sent().body).not.toHaveProperty('estimatePoints');
    });
});

describe('the board and the cached row', () => {
    it("shows the card's estimate in the team's unit, read out as one", async () => {
        mockApiGet.mockResolvedValue({ items: [{ ...toRow(ITEM), estimatePoints: 5, estimateMinutes: 90 }], pageInfo: { hasNextPage: false } });
        renderPm(<WorkItemBoard scope={{ projectId: 'p-web' }} columns={stateColumns(withUnit('POINTS').states)} laneBy="none" onOpen={jest.fn()} canEdit canAssign />);
        const prefix = await screen.findByText('Estimate', { exact: false, selector: '.sr-only' });
        expect(prefix.parentElement).toHaveTextContent('Estimate 5 pts');
    });

    it('keeps both estimate columns, so a list or card placed after a write shows the estimate', () => {
        expect(toRow({ ...ITEM, estimatePoints: 5, estimateMinutes: 90 })).toMatchObject({ estimatePoints: 5, estimateMinutes: 90 });
        expect(toRow(ITEM)).toMatchObject({ estimatePoints: null, estimateMinutes: null });
    });

    it('reads points and hours as text, and nothing for none or a team that does not estimate', () => {
        const { rerender, container } = renderPm(<EstimateText unit="POINTS" value={1} />);
        expect(container).toHaveTextContent('1 pt');
        rerender(<EstimateText unit="HOURS" value={150} />);
        expect(container).toHaveTextContent('2h 30m');
        rerender(<EstimateText unit={null} value={5} />);
        expect(container.textContent).toBe('');
        rerender(<EstimateText unit="POINTS" value={null} />);
        expect(container.textContent).toBe('');
    });
});

describe("the burn-up's measures", () => {
    const points = [
        { date: '2026-11-16', scope: 8, started: 3, completed: 0, unestimated: 2 },
        { date: '2026-11-17', scope: 13, started: 8, completed: 5, unestimated: 1 },
    ];

    it("offers the server's measures, says how many items have no estimate, with no axe violations", async () => {
        const onMeasure = jest.fn();
        const { container } = renderPm(<BurnUpChart points={points} measure="points" measures={['items', 'points']} onMeasure={onMeasure} />);
        expect(screen.getByTestId('pm-burn-up-summary')).toHaveTextContent('13 points in scope, 1 item not estimated');
        const table = screen.getByRole('table', { name: /at the end of each day/ });
        expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Day', 'Scope', 'Started', 'Completed', 'Not estimated']);
        fireEvent.click(screen.getByRole('radio', { name: 'Items' }));
        expect(onMeasure).toHaveBeenCalledWith('items');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('reads hours as durations, and offers no switch when only items are counted', () => {
        const { rerender } = renderPm(<BurnUpChart points={[{ date: '2026-11-16', scope: 150, started: 60, completed: 0, unestimated: 0 }]} measure="hours" measures={['items', 'hours']} onMeasure={jest.fn()} />);
        expect(screen.getByTestId('pm-burn-up-summary')).toHaveTextContent('2h 30m in scope, every item estimated');
        expect(within(screen.getByRole('table', { name: /at the end of each day/ })).getAllByRole('cell').map((c) => c.textContent)).toEqual(['2h 30m', '1h', '0m', '0']);
        rerender(<BurnUpChart points={[{ date: '2026-11-16', scope: 1, started: 0, completed: 0 }]} measures={['items']} onMeasure={jest.fn()} />);
        expect(screen.queryByRole('radio', { name: 'Items' })).toBeNull();
        expect(screen.queryByTestId('pm-burn-up-summary')).toBeNull();
    });
});

describe('settings → Teams', () => {
    const can = { manageWorkConfig: true, createProject: true, editProject: true, archiveProject: true, manageCustomFields: true };

    it("shows how each team estimates, and changes it in the team's dialog", async () => {
        mockReads['/pm/teams'] = [
            { id: 'team-1', name: 'Core', estimateUnit: 'POINTS' },
            { id: 'team-2', name: 'Growth', estimateUnit: null },
        ];
        fetchMock.mockResolvedValue(answer({ id: 'team-1', name: 'Core', estimateUnit: 'HOURS' }));
        renderPm(<TeamsSettings affordances={can} />);
        const table = await screen.findByTestId('pm-settings-teams-table');
        expect(within(table).getByText('Points')).toBeInTheDocument();
        expect(within(table).getByText('Off')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Edit Core' }));
        const dialog = await screen.findByRole('dialog', { name: 'Edit team' });
        expect(within(dialog).getByRole('radio', { name: 'Points' })).toBeChecked();
        expect(within(dialog).getByRole('radiogroup', { name: 'Estimates in' })).toHaveAccessibleDescription(/keep their value in the other unit/);
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Hours' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(sent()).toMatchObject({ url: '/api/t/acme/pm/teams/team-1', method: 'PATCH', body: { name: 'Core', estimateUnit: 'HOURS' } });
    });

    it("sets a new team's unit after it is made", async () => {
        mockReads['/pm/teams'] = [];
        fetchMock.mockResolvedValue(answer({ id: 'team-9', name: 'Platform' }));
        renderPm(<TeamsSettings affordances={can} />);
        fireEvent.click(document.getElementById('pm-new-team-btn')!);
        const dialog = await screen.findByRole('dialog', { name: 'New team' });
        fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: 'Platform' } });
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Points' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create team' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        expect(sent(0)).toMatchObject({ method: 'POST', body: { name: 'Platform' } });
        expect(sent(1)).toMatchObject({ url: '/api/t/acme/pm/teams/team-9', method: 'PATCH', body: { estimateUnit: 'POINTS' } });
    });
});
