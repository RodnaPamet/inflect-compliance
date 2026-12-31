/**
 * The PM module's pages (Islestone module A24b; the 4.1a cases of Islestone's
 * `tests/rendered/pages.test.tsx`, same licensor), rendered:
 *
 *   1. A tree's top level with its links; "Expand" reads a page's subpages;
 *      no axe violations.
 *   2. A viewer and an archived project are offered no write.
 *   3. Deleting goes through the undo toast: nothing is sent before its
 *      window closes, and Undo sends nothing.
 *   4. "Down" is one POST naming the neighbour; a page created from the tree
 *      is then opened; a deleted page is restored from the Deleted list.
 *   5. A page's breadcrumb, its actions and its body's place; a rename sends
 *      the version it was based on; no subpage is offered past ten levels.
 *   6. A canvas (A29b) is created from the tree in its own words; its page has
 *      the canvas's body, its versions and comments on the whole of it.
 *   7. A move names the tree and the parent found by its title, and a refusal
 *      is shown in the dialog.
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
// messages ("Expand Spec (2 subpages)") as well.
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
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/pages',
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

// The body is A25's: `pm-page-body.test.tsx`.
jest.mock('@/components/pm/pages/editor/PageBodySlot', () => ({ PageBodySlot: ({ pageId, kind, canvasKind }: { pageId: string; kind: string; canvasKind: string | null }) => <div data-testid="body" data-page={pageId} data-kind={kind} data-canvas-kind={canvasKind} /> }));

import { PageTreeView } from '@/components/pm/pages/PageTreeView';
import { PageView } from '@/components/pm/pages/PageView';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { DeletedPageData, PageAffordances, PageChildren, PageDetail, PageNode, PageScope, PageTreeOption } from '@/lib/pm/pages/types';

const at = '2026-11-20T10:00:00.000Z';
const node = (id: string, title: string, childCount = 0, parentId: string | null = null): PageNode => ({
    id,
    projectId: null,
    parentId,
    kind: 'TEXT',
    canvasKind: null,
    title,
    version: 1,
    createdByUserId: 'u-ada',
    createdAt: at,
    updatedAt: at,
    contentUpdatedAt: null,
    childCount,
});
const SPEC = node('pg-1', 'Spec', 2);
const NOTES = node('pg-2', 'Meeting minutes');
const TOP: PageChildren = { pages: [SPEC, NOTES], nextAfter: null };
const UNDER_SPEC: PageChildren = { pages: [node('pg-3', 'Goals', 0, 'pg-1'), node('pg-4', 'Risks', 0, 'pg-1')], nextAfter: null };
const ALL: PageAffordances = { view: true, create: true, edit: true, delete: true };
const READ: PageAffordances = { view: true, create: false, edit: false, delete: false };
const TREES: PageTreeOption[] = [
    { key: { kind: 'workspace' }, label: 'Workspace pages' },
    { key: { kind: 'project', projectId: 'p-1' }, label: 'Website' },
];
const WORKSPACE: PageScope = { kind: 'workspace' };
const PAGES = '/api/t/acme/pm/pages';
const TOP_READ = `${PAGES}?scope=workspace`;

const DETAIL: PageDetail = {
    page: { ...node('pg-3', 'Goals', 0, 'pg-1'), projectId: 'p-1', version: 4 },
    scope: { kind: 'project', projectId: 'p-1', keyPrefix: 'WEB', name: 'Website', archived: false },
    ancestors: [{ id: 'pg-1', title: 'Spec' }],
    level: 2,
    subpageFits: true,
    children: { pages: [], nextAfter: null },
    affordances: ALL,
};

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
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
    mockReadLog.length = 0;
});

const show = (ui: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{ui}</SWRConfig>);

describe('a PM page tree', () => {
    it('lists the top level, links each page and reads the subpages when expanded, with no axe violations', async () => {
        mockReads[TOP_READ] = TOP;
        mockReads[`${TOP_READ}&parentId=pg-1`] = UNDER_SPEC;
        const { container } = show(<PageTreeView scope={WORKSPACE} initialChildren={TOP} affordances={ALL} trees={TREES} />);
        const list = screen.getByRole('list', { name: 'Workspace pages' });
        expect(within(list).getByRole('link', { name: 'Spec' })).toHaveAttribute('href', '/t/acme/pm/pages/pg-1');
        expect(within(list).getByRole('link', { name: 'Meeting minutes' })).toBeInTheDocument();
        const expand = screen.getByRole('button', { name: 'Expand Spec (2 subpages)' });
        expect(expand).toHaveAttribute('aria-expanded', 'false');
        // A page without subpages offers no expand.
        expect(screen.queryByRole('button', { name: /Expand Meeting minutes/ })).toBeNull();
        expect(mockReadLog).not.toContain(`${TOP_READ}&parentId=pg-1`);
        fireEvent.click(expand);
        const sub = await screen.findByRole('list', { name: 'Subpages of Spec' });
        await waitFor(() => expect(within(sub).getAllByRole('link').map((a) => a.textContent)).toEqual(['Goals', 'Risks']));
        expect(screen.getByRole('button', { name: 'Move Spec up' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move Meeting minutes down' })).toBeDisabled();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('loads the next page of a long list where the last one ended', async () => {
        const first: PageChildren = { pages: [SPEC], nextAfter: 'pg-1' };
        mockReads[TOP_READ] = first;
        mockReads[`${TOP_READ}&after=pg-1`] = { pages: [NOTES], nextAfter: null };
        show(<PageTreeView scope={WORKSPACE} initialChildren={first} affordances={READ} trees={TREES} />);
        fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
        expect(await screen.findByRole('link', { name: 'Meeting minutes' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    });

    it('offers no write to a viewer, nor in an archived project', () => {
        mockReads[TOP_READ] = TOP;
        mockReads[`${PAGES}?projectId=p-1`] = TOP;
        const { unmount } = show(<PageTreeView scope={WORKSPACE} initialChildren={TOP} affordances={READ} trees={TREES} />);
        expect(screen.queryByRole('button', { name: /^(Page|Canvas)$/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^(Rename|Move|Delete|New subpage) / })).toBeNull();
        expect(screen.queryByRole('heading', { name: 'Deleted pages' })).toBeNull();
        unmount();
        show(
            <PageTreeView
                scope={{ kind: 'project', projectId: 'p-1', keyPrefix: 'WEB', name: 'Website', archived: true }}
                initialChildren={TOP}
                affordances={READ}
                trees={TREES}
                back={{ smart: true }}
            />,
        );
        expect(screen.getByText('This project is archived: its pages can be read, not changed.')).toBeInTheDocument();
        expect(screen.getByRole('list', { name: 'Website pages' })).toBeInTheDocument();
    });

    it('deletes through the undo toast: nothing is sent, and Undo sends nothing', async () => {
        mockReads[TOP_READ] = TOP;
        show(<PageTreeView scope={WORKSPACE} initialChildren={TOP} affordances={ALL} trees={TREES} />);
        fireEvent.click(screen.getByRole('button', { name: 'Delete Meeting minutes' }));
        await waitFor(() => expect(customCalls.length).toBeGreaterThan(0));
        expect(fetchMock).not.toHaveBeenCalled();
        const last = customCalls[customCalls.length - 1]!;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const toastView = render(last.factory(last.id), { container: host });
        expect(toastView.getByText('Deleted Meeting minutes and the pages below it')).toBeInTheDocument();
        await act(async () => {
            fireEvent.click(toastView.getByRole('button', { name: 'Undo' }));
        });
        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('moves a page down by naming its neighbour, and creates a page then opens it', async () => {
        mockReads[TOP_READ] = TOP;
        fetchMock.mockImplementation(async (url: string) => (url === PAGES ? answer(node('pg-9', 'Untitled'), 201) : answer(SPEC)));
        show(<PageTreeView scope={WORKSPACE} initialChildren={TOP} affordances={ALL} trees={TREES} />);
        fireEvent.click(screen.getByRole('button', { name: 'Move Spec down' }));
        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ url: `${PAGES}/pg-1/move`, method: 'POST', body: { projectId: null, parentId: null, afterId: 'pg-2' } });
        fireEvent.click(screen.getByRole('button', { name: 'Page' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create page' }));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/pages/pg-9'));
        expect(sent()[1]).toMatchObject({ url: PAGES, method: 'POST', body: { projectId: null, parentId: null } });
    });

    it('creates a canvas in its own words and opens it', async () => {
        mockReads[TOP_READ] = TOP;
        fetchMock.mockResolvedValue(answer({ ...node('pg-8', 'Board'), kind: 'CANVAS' }, 201));
        show(<PageTreeView scope={WORKSPACE} initialChildren={TOP} affordances={ALL} trees={TREES} />);
        fireEvent.click(screen.getByRole('button', { name: 'Canvas' }));
        const dialog = await screen.findByRole('dialog', { name: 'New canvas' });
        expect(within(dialog).queryByRole('radio')).toBeNull();
        fireEvent.change(within(dialog).getByLabelText(/Title/), { target: { value: 'Board' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create canvas' }));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/pages/pg-8'));
        expect(sent()[0]).toMatchObject({ url: PAGES, method: 'POST', body: { projectId: null, parentId: null, kind: 'CANVAS', title: 'Board' } });
    });

    it.each([
        ['Electrical design', '/t/acme/pm/pages/pg-8'],
        ['Solar single-line diagram', '/t/acme/pm/pages/pg-8?starter=solar-sld'],
    ])('asks a new canvas its kind where electrical design is on: %s', async (kind, opened) => {
        mockReads[TOP_READ] = TOP;
        fetchMock.mockResolvedValue(answer({ ...node('pg-8', 'Roof'), kind: 'CANVAS' }, 201));
        show(<PageTreeView scope={WORKSPACE} initialChildren={TOP} affordances={ALL} trees={TREES} electricalDesign />);
        fireEvent.click(screen.getByRole('button', { name: 'Canvas' }));
        const dialog = await screen.findByRole('dialog', { name: 'New canvas' });
        expect(await within(dialog).findByRole('radio', { name: 'Whiteboard' })).toBeChecked();
        fireEvent.click(within(dialog).getByRole('radio', { name: kind }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create canvas' }));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith(opened));
        expect(sent()[0]).toMatchObject({ body: { kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' } });
    });

    it('reads the Deleted list when it is opened and restores a page from it', async () => {
        const gone: DeletedPageData = { id: 'pg-7', projectId: null, parentId: null, title: 'Old plan', deletedAt: at, deletedByUserId: 'u-ada', deletionId: 'd-1', groupSize: 3 };
        mockReads[TOP_READ] = TOP;
        mockReads[`${PAGES}/deleted?scope=workspace`] = { pages: [gone] };
        fetchMock.mockResolvedValue(answer(node('pg-7', 'Old plan')));
        show(<PageTreeView scope={WORKSPACE} initialChildren={TOP} affordances={ALL} trees={TREES} />);
        expect(mockReadLog).not.toContain(`${PAGES}/deleted?scope=workspace`);
        fireEvent.click(screen.getByRole('button', { name: 'Show deleted pages' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Restore Old plan' }));
        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ url: `${PAGES}/pg-7/restore`, method: 'POST' });
    });
});

describe('a PM page', () => {
    const ONE = `${PAGES}/pg-3`;

    it("shows its breadcrumb, its actions and its body's place, and renames with its version", async () => {
        mockReads[ONE] = DETAIL;
        fetchMock.mockResolvedValue(answer({ ...DETAIL.page, title: 'Aims', version: 5 }));
        const { container } = show(<PageView initialDetail={DETAIL} trees={TREES} />);
        expect(screen.getByRole('link', { name: 'Website pages' })).toHaveAttribute('href', '/t/acme/pm/projects/WEB/pages');
        expect(screen.getByRole('link', { name: 'Spec' })).toHaveAttribute('href', '/t/acme/pm/pages/pg-1');
        expect(within(screen.getByRole('region', { name: 'Content' })).getByTestId('body')).toHaveAttribute('data-page', 'pg-3');
        expect(screen.getByText('No subpages')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/Title/), { target: { value: '  Aims  ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Rename page' }));
        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toEqual({ url: ONE, method: 'PATCH', body: { title: 'Aims' }, ifMatch: '"4"' });
    });

    it("a canvas has the canvas's body, its versions, and its text to download or print", async () => {
        const canvas: PageDetail = { ...DETAIL, page: { ...DETAIL.page, kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' } };
        mockReads[ONE] = canvas;
        show(<PageView initialDetail={canvas} trees={TREES} />);
        expect(screen.getByTestId('body')).toHaveAttribute('data-kind', 'CANVAS');
        expect(screen.getByTestId('body')).toHaveAttribute('data-canvas-kind', 'ELECTRICAL_DESIGN');
        expect(screen.getByRole('link', { name: 'Versions' })).toHaveAttribute('href', '/t/acme/pm/pages/pg-3/versions');
        expect(screen.getByRole('link', { name: 'Download Markdown' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Print (opens in a new tab)' })).toBeInTheDocument();
    });

    it("puts what a phone's header has no room for in its menu, and deleting is not there", async () => {
        mockReads[ONE] = DETAIL;
        const opened = jest.spyOn(window, 'open').mockReturnValue(null);
        show(<PageView initialDetail={DETAIL} trees={TREES} />);
        const menuOf = async () => {
            fireEvent.click(await screen.findByTestId('page-actions-more'));
            return screen.getByTestId('page-actions-menu');
        };
        const menu = await menuOf();
        expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Rename', 'Move…', 'Versions', 'Download Markdown', 'Print']);
        expect(within(menu).getByRole('menuitem', { name: 'Versions' })).toHaveAttribute('href', '/t/acme/pm/pages/pg-3/versions');
        fireEvent.click(within(menu).getByText('Print'));
        expect(opened).toHaveBeenCalledWith('/t/acme/pm/pages/pg-3/print', '_blank', 'noopener');
        fireEvent.click(within(await menuOf()).getByText('Rename'));
        expect(await screen.findByLabelText(/Title/)).toHaveValue('Goals');
        opened.mockRestore();
    });

    it('stays on the page when a subpage is created under it', async () => {
        mockReads[ONE] = DETAIL;
        fetchMock.mockResolvedValue(answer(node('pg-9', 'Untitled', 0, 'pg-3'), 201));
        show(<PageView initialDetail={DETAIL} trees={TREES} />);
        fireEvent.click(screen.getByRole('button', { name: 'New subpage' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create page' }));
        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ url: PAGES, body: { projectId: 'p-1', parentId: 'pg-3' } });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(mockPush).not.toHaveBeenCalled();
    });

    it('offers nothing to change to a reader, and no subpage past ten levels', () => {
        const readOnly = { ...DETAIL, affordances: READ };
        mockReads[ONE] = readOnly;
        const { unmount } = show(<PageView initialDetail={readOnly} trees={[]} />);
        expect(screen.queryByRole('button', { name: /^(Rename|Move…|Delete|New subpage)$/ })).toBeNull();
        // Its versions, its Markdown file and its print view are every reader's (A27).
        expect(['Versions', 'Download Markdown', 'Print (opens in a new tab)'].map((name) => screen.getByRole('link', { name }).getAttribute('href'))).toEqual([
            '/t/acme/pm/pages/pg-3/versions',
            '/api/t/acme/pm/pages/pg-3/export?format=md',
            '/t/acme/pm/pages/pg-3/print',
        ]);
        unmount();
        const deep = { ...DETAIL, level: 10, subpageFits: false };
        mockReads[ONE] = deep;
        show(<PageView initialDetail={deep} trees={TREES} />);
        expect(screen.queryByRole('button', { name: 'New subpage' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument();
    });

    it('moves within its own tree by default, and shows the refusal in the dialog', async () => {
        mockReads[ONE] = DETAIL;
        fetchMock.mockResolvedValue(answer({ error: { code: 'BAD_REQUEST', message: 'A page can hold ten levels' } }, 400));
        show(<PageView initialDetail={DETAIL} trees={TREES} />);
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        const dialog = await screen.findByRole('dialog', { name: 'Move Goals' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move page' }));
        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ url: `${ONE}/move`, method: 'POST', body: { projectId: 'p-1', parentId: null } });
        expect(await within(dialog).findByText('A page can hold ten levels')).toBeInTheDocument();
    });

    it('asks in the dialog where the move changes who sees the page, and sends it again once that is said (8.4d)', async () => {
        mockReads[ONE] = DETAIL;
        const sight = { reason: 'MOVE_CHANGES_WHO_SEES', losing: { count: 2, names: ['Ana', 'Boris'] }, gaining: 0, held: { PAGE_WATCHER: 1 } };
        fetchMock.mockResolvedValueOnce(answer({ error: { code: 'CONFLICT', message: 'This move changes who can see it. Confirm it to go on.', details: sight } }, 409));
        fetchMock.mockResolvedValue(answer(node('pg-3', 'Goals')));
        show(<PageView initialDetail={DETAIL} trees={TREES} />);
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        const dialog = await screen.findByRole('dialog', { name: 'Move Goals' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move page' }));
        expect(await within(dialog).findByText('2 people will no longer see it: Ana, Boris')).toBeInTheDocument();
        expect(within(dialog).getByText('Pages they watch: 1')).toBeInTheDocument();
        expect(sent()).toHaveLength(1);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move anyway' }));
        await waitFor(() => expect(sent()).toHaveLength(2));
        expect(sent()[1]).toMatchObject({ url: `${ONE}/move`, body: { projectId: 'p-1', parentId: null, confirmWhoSees: true } });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });
});
