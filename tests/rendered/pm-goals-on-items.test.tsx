/**
 * An item's goal and ancestry on its detail in the PM module (Islestone module
 * A16c; Islestone's `tests/rendered/goals-on-items.test.tsx`, same licensor,
 * its owner decisions 211 and 220).
 *
 *   1. The breadcrumb shows "Goal › Initiative › Project › parents", and an
 *      "Also serves" line only when the item's own goal is not on that path;
 *      hidden levels are counted, never named; no axe violations.
 *   2. The Goal picker offers the view configuration's goals and sends the
 *      change naming the version read (`If-Match`).
 *   3. A reader who may not name goals gets no picker to use, and a workspace
 *      without goals no row at all.
 */
import * as React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
            if (typeof v !== 'string') return key;
            if (params) {
                v = (v as string).replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, p, one, other) =>
                    (Number(params[p]) === 1 ? one : other).replace(/#/g, String(params[p])),
                );
                for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            }
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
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
jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Who else has the item open (A28c) is `pm-here-now.test.tsx`; its room's token would be one more request here.
jest.mock('@/components/pm/presence/lazy-here-now', () => ({ LazyItemHereNow: () => null }));

import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { showsDirectLine } from '@/components/pm/work-items/detail/AncestryBreadcrumb';
import { WorkItemDetail } from '@/components/pm/work-items/WorkItemDetail';
import type { WorkItemAncestry } from '@/lib/pm/goals/types';
import type { WorkItemAffordances, WorkItemDetailData, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [{ id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true }],
    types: [{ id: 'ty-task', name: 'Task', icon: null, color: null }],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    goals: [
        { id: 'g-1', parentId: null, title: 'Grow revenue' },
        { id: 'g-2', parentId: 'g-1', title: 'Win enterprise' },
    ],
    initiatives: [{ id: 'i-1', goalId: 'g-2', name: 'SSO rollout' }],
    fieldSetEntries: [],
};
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true, nameGoals: true };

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
    priority: 'HIGH',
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
    customFields: {},
};

const ANCESTRY: WorkItemAncestry = {
    item: { id: 'w-1', key: 'WEB-1', title: 'Fix the footer' },
    parents: [{ id: 'w-0', key: 'WEB-9', title: 'Parent' }],
    project: { id: 'p-web', name: 'Website', keyPrefix: 'WEB', archived: false },
    initiative: { id: 'i-1', name: 'SSO rollout', status: 'STARTED', archived: false },
    goals: [
        { id: 'g-1', title: 'Grow revenue', status: 'STARTED', archived: false },
        { id: 'g-2', title: 'Win enterprise', status: 'PLANNED', archived: false },
    ],
    directGoals: [{ id: 'g-9', title: 'Cut churn', status: 'STARTED', archived: true }],
    hiddenLevels: 0,
};

function renderSheet({ affordances = ALL, config = CONFIG, ancestry = ANCESTRY }: { affordances?: WorkItemAffordances; config?: WorkItemViewConfig; ancestry?: WorkItemAncestry } = {}) {
    mockReads['/pm/work-items/w-1'] = ITEM;
    mockReads['/pm/work-items/w-1/ancestry'] = ancestry;
    mockReads['/pm/projects/p-web/custom-fields'] = [];
    mockReads['/pm/members'] = [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null }];
    mockReads['/pm/work-items/w-1/watchers'] = [];
    mockReads['/pm/work-items/w-1/comments'] = { items: [], pageInfo: { hasNextPage: false } };
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={config} affordances={affordances}>
                <WorkItemDetail workItemId="w-1" variant="sheet" />
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});

describe("an item's ancestry and goal", () => {
    it("shows the path, and the item's own goal on a second line with archived marked, with no axe violations", async () => {
        const { container } = renderSheet();
        const nav = screen.getByRole('navigation', { name: 'Why this item exists' });
        expect(nav).toHaveTextContent('Grow revenue › Win enterprise › SSO rollout › Website › WEB-9');
        expect(nav).toHaveTextContent('Also serves: Cut churn (archived)');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('shows no second line when the own goal is already on the path, and counts hidden levels without naming them', () => {
        expect(showsDirectLine({ goals: ANCESTRY.goals, directGoals: [ANCESTRY.goals[1]!] })).toBe(false);
        expect(showsDirectLine({ goals: [], directGoals: null })).toBe(false);
        renderSheet({ ancestry: { ...ANCESTRY, initiative: null, goals: [], directGoals: null, hiddenLevels: 3 } });
        const nav = screen.getByRole('navigation', { name: 'Why this item exists' });
        expect(nav).toHaveTextContent('3 levels hidden');
        expect(nav).not.toHaveTextContent('Also serves');
        expect(nav).not.toHaveTextContent('Grow revenue');
    });

    it("offers the configuration's goals and sends the change with If-Match", async () => {
        renderSheet();
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, goalId: 'g-2', version: 5 }) });
        await userEvent.click(screen.getByRole('combobox', { name: 'Goal' }));
        await userEvent.click(await screen.findByRole('option', { name: /Win enterprise/ }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items/w-1/goal');
        expect(init.method).toBe('PUT');
        expect((init.headers as Record<string, string>)['If-Match']).toBe('"4"');
        expect(JSON.parse(init.body as string)).toEqual({ goalId: 'g-2' });
    });

    it('a reader who may not name goals cannot change it, and a workspace without goals shows no Goal row', () => {
        const { unmount } = renderSheet({ affordances: { ...ALL, nameGoals: false } });
        expect(screen.getByRole('combobox', { name: 'Goal' })).toBeDisabled();
        unmount();
        renderSheet({ config: { ...CONFIG, goals: [], initiatives: [] } });
        expect(screen.queryByRole('combobox', { name: 'Goal' })).toBeNull();
    });
});
