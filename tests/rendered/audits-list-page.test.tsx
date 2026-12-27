/** @jest-environment jsdom */

/**
 * The Internal Audit list (2026-12-09) has every register's shape: KPI cards
 * that filter the table, facets in the filter toolbar, a Views menu holding
 * the other audit surfaces, and a table whose row opens the audit's sheet.
 *
 * Each case renders the page and reads what is on screen, or what the router
 * was asked to do.
 */

import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('sonner', () => ({
    Toaster: () => null,
    toast: Object.assign((m: string) => m, {
        custom: jest.fn(), dismiss: jest.fn(), success: jest.fn(),
        error: jest.fn(), warning: jest.fn(), info: jest.fn(),
        message: jest.fn(), loading: jest.fn(),
    }),
}));

// The repo-wide next-intl mock returns a fresh `t` per render, which loops any
// component whose effects depend on it. Real next-intl memoises; so does this.
jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json');
    const lookup = (ns: string, key: string) =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const cache = new Map<string, unknown>();
    const plural = (str: string, params: Record<string, unknown>) =>
        str.replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, n, one, other) =>
            (Number(params[n]) === 1 ? one : other).replace('#', String(params[n])));
    const makeT = (ns: string) => {
        const t = (key: string, params?: Record<string, unknown>) => {
            const val = lookup(ns, key);
            const str = typeof val === 'string' ? val : key;
            return params
                ? plural(str, params).replace(/\{(\w+)(?:, number)?\}/g, (m, n) =>
                    Object.prototype.hasOwnProperty.call(params, n) ? String(params[n]) : m)
                : str;
        };
        t.rich = t; t.markup = t; t.raw = (k: string) => lookup(ns, k);
        t.has = (k: string) => lookup(ns, k) !== undefined;
        return t;
    };
    return {
        useTranslations: (ns = '') => {
            if (!cache.has(ns)) cache.set(ns, makeT(ns));
            return cache.get(ns);
        },
        useLocale: () => 'en',
        useFormatter: () => ({ dateTime: String, number: String, relativeTime: String, list: (l: string[]) => l.join(', ') }),
        NextIntlClientProvider: ({ children }: { children: React.ReactNode }) => children,
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: () => null,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

let currentSearch = new URLSearchParams();
const routerReplace = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({
        push: jest.fn(), replace: routerReplace, back: jest.fn(),
        refresh: jest.fn(), prefetch: jest.fn(),
    }),
    usePathname: () => '/t/acme/audits',
    useSearchParams: () => currentSearch,
    useSelectedLayoutSegment: () => null,
    useSelectedLayoutSegments: () => [],
    notFound: jest.fn(),
    redirect: jest.fn(),
}));

import { SWRConfig } from 'swr';
import { AuditsClient, type AuditListRow } from '@/app/t/[tenantSlug]/(app)/audits/AuditsClient';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { getPermissionsForRole } from '@/lib/permissions';

const TENANT_CTX = {
    userId: 'user-1',
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    role: 'EDITOR' as const,
    membershipRole: 'EDITOR' as const,
    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
    appPermissions: getPermissionsForRole('EDITOR'),
    modules: { processCanvas: false },
};

const row = (over: Partial<AuditListRow> & { id: string; title: string; status: string }): AuditListRow => ({
    frameworkKey: null,
    auditCycleId: null,
    schedule: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    _count: { checklist: 0, findings: 0 },
    ...over,
});

const ROWS: AuditListRow[] = [
    row({ id: 'a-1', title: 'Access review audit', status: 'PLANNED', frameworkKey: 'ISO27001', auditCycleId: 'cyc-1' }),
    row({ id: 'a-2', title: 'Backup audit', status: 'IN_PROGRESS', frameworkKey: 'ISO27001', auditCycleId: 'cyc-1' }),
    row({ id: 'a-3', title: 'Change audit', status: 'IN_PROGRESS' }),
    row({ id: 'a-4', title: 'Data audit', status: 'COMPLETED', auditCycleId: 'cyc-2' }),
];
const CYCLES = [
    { id: 'cyc-1', name: 'FY26 certification', frameworkKey: 'ISO27001', status: 'IN_PROGRESS' },
    { id: 'cyc-2', name: 'NIS2 readiness', frameworkKey: 'NIS2', status: 'PLANNING' },
];
const FRAMEWORKS = [{ key: 'ISO27001', name: 'ISO/IEC 27001' }];

let listRows: AuditListRow[];
const fetchMock = jest.fn();

beforeEach(() => {
    currentSearch = new URLSearchParams();
    window.history.replaceState(null, '', '/t/acme/audits');
    routerReplace.mockClear();
    listRows = ROWS;
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) => {
        const u = String(url);
        const body = u.includes('/audits/cycles')
            ? CYCLES
            : u.includes('/frameworks')
                ? FRAMEWORKS
                : /\/audits\/a-\d$/.test(u)
                    ? { id: 'a-1', title: 'Access review audit', status: 'PLANNED', auditScope: null, checklist: [], findings: [] }
                    : { rows: listRows, truncated: false };
        return Promise.resolve({ ok: true, json: async () => body } as Response);
    });
    (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
});

async function flush() {
    await act(async () => {
        for (let i = 0; i < 5; i++) await Promise.resolve();
    });
}

async function renderPage(opts: { rows?: AuditListRow[]; hasNis2?: boolean; canWrite?: boolean } = {}) {
    const rows = opts.rows ?? ROWS;
    listRows = rows;
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider value={TENANT_CTX}>
                <AuditsClient
                    initialAudits={rows}
                    tenantSlug="acme"
                    hasNis2={opts.hasNis2 ?? false}
                    canWrite={opts.canWrite ?? true}
                />
            </TenantProvider>
        </SWRConfig>,
    );
    await flush();
}

/** The audit titles the table shows, in order. */
function shownTitles(): string[] {
    const table = document.getElementById('audits-table') as HTMLElement;
    return ['Access review audit', 'Backup audit', 'Change audit', 'Data audit'].filter(
        (title) => within(table).queryByText(title) !== null,
    );
}

/** A KPI card's clickable surface, by its value id. */
function kpiCard(id: string): HTMLElement {
    return document.getElementById(id)!.closest('[role="button"]') as HTMLElement;
}

describe('the table', () => {
    it('lists every audit, with its framework and cycle by name', async () => {
        await renderPage();
        expect(shownTitles()).toEqual(['Access review audit', 'Backup audit', 'Change audit', 'Data audit']);
        const table = document.getElementById('audits-table') as HTMLElement;
        expect(within(table).getAllByText('ISO/IEC 27001').length).toBe(2);
        expect(within(table).getAllByText('FY26 certification').length).toBe(2);
        expect(within(table).queryByText('ISO27001')).toBeNull();
    });

    it('a row opens the audit in a sheet', async () => {
        await renderPage();
        await act(async () => { fireEvent.click(screen.getByText('Access review audit')); });
        await flush();
        expect(fetchMock.mock.calls.some(([u]) => /\/audits\/a-1$/.test(String(u)))).toBe(true);
        expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('closing the sheet opened by ?selected= drops the parameter and keeps the filters', async () => {
        currentSearch = new URLSearchParams('selected=a-1&status=PLANNED');
        await renderPage();
        expect(screen.getByRole('dialog')).toBeTruthy();
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]); });
        await flush();
        expect(routerReplace).toHaveBeenCalledWith('/t/acme/audits?status=PLANNED', { scroll: false });
    });
});

describe('the KPI cards filter the table', () => {
    it('count the audits by status', async () => {
        await renderPage();
        expect(document.getElementById('audits-kpi-total')).toHaveTextContent('4');
        expect(document.getElementById('audits-kpi-planned')).toHaveTextContent('1');
        expect(document.getElementById('audits-kpi-in-progress')).toHaveTextContent('2');
        expect(document.getElementById('audits-kpi-completed')).toHaveTextContent('1');
    });

    it('a card narrows the table to its status, and clicking it again clears that', async () => {
        await renderPage();
        await act(async () => { fireEvent.click(kpiCard('audits-kpi-in-progress')); });
        await flush();
        expect(shownTitles()).toEqual(['Backup audit', 'Change audit']);
        await act(async () => { fireEvent.click(kpiCard('audits-kpi-in-progress')); });
        await flush();
        expect(shownTitles()).toHaveLength(4);
    });

    it('a card counts within the other filters, whichever card is active', async () => {
        // The cycle page's "View in the hub" link: `?cycleId=` seeds the facet.
        currentSearch = new URLSearchParams('cycleId=cyc-1');
        window.history.replaceState(null, '', '/t/acme/audits?cycleId=cyc-1');
        await renderPage();
        expect(shownTitles()).toEqual(['Access review audit', 'Backup audit']);
        expect(document.getElementById('audits-kpi-total')).toHaveTextContent('2');
        expect(document.getElementById('audits-kpi-in-progress')).toHaveTextContent('1');
        await act(async () => { fireEvent.click(kpiCard('audits-kpi-planned')); });
        await flush();
        expect(shownTitles()).toEqual(['Access review audit']);
        // Still the cycle's counts, not the status-filtered ones.
        expect(document.getElementById('audits-kpi-in-progress')).toHaveTextContent('1');
    });
});

describe('the Views menu holds the other audit surfaces', () => {
    async function menuItemIds(): Promise<string[]> {
        await userEvent.setup().click(document.getElementById('audits-views-menu')!);
        await flush();
        return screen.getAllByRole('menuitem').map((el) => el.id);
    }

    it('lists the lifecycle pages, the assessments and the related registers', async () => {
        await renderPage({ hasNis2: true });
        const ids = await menuItemIds();
        for (const id of [
            'audits-cycles-link',
            'audits-readiness-link',
            'audits-evidence-requests-link',
            'audits-workpaper-reviews-link',
            'audits-nis2-gap-link',
            'audits-business-continuity-link',
            'audits-frameworks-link',
            'audits-scans-link',
            'findings-link-btn',
            'audits-incidents-link',
        ]) {
            expect(ids).toContain(id);
        }
        expect(document.getElementById('audits-cycles-link')).toHaveAttribute('href', '/t/acme/audits/cycles');
    });

    it('offers the NIS2 gap assessment only while NIS2 is in use', async () => {
        await renderPage({ hasNis2: false });
        const ids = await menuItemIds();
        expect(ids).not.toContain('audits-nis2-gap-link');
        expect(ids).toContain('audits-business-continuity-link');
    });
});

describe('the empty state', () => {
    it('with no audit at all, sets out the six steps of an audit', async () => {
        await renderPage({ rows: [] });
        const guide = document.getElementById('audit-lifecycle') as HTMLElement;
        expect(guide).not.toBeNull();
        expect(within(guide).getAllByRole('link')).toHaveLength(6);
        expect(document.getElementById('audit-step-1')).toHaveAttribute('href', '/t/acme/audits/cycles');
        expect(document.getElementById('audit-step-6')).toHaveAttribute('href', '/t/acme/tasks');
    });

    it('with audits, shows no guide', async () => {
        await renderPage();
        expect(document.getElementById('audit-lifecycle')).toBeNull();
    });

    it('a filter that matches nothing says so, with the way back, and no guide', async () => {
        currentSearch = new URLSearchParams('status=CANCELLED');
        window.history.replaceState(null, '', '/t/acme/audits?status=CANCELLED');
        await renderPage();
        expect(shownTitles()).toEqual([]);
        expect(screen.getByText('No audits match')).toBeTruthy();
        expect(document.getElementById('audit-lifecycle')).toBeNull();
    });
});
