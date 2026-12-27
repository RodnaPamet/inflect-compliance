/**
 * A PM page's versions in the browser (Islestone module A27b; Islestone's
 * `tests/rendered/pages/page-versions.test.tsx` and
 * `page-version-diff.test.tsx`, sub-phase 4.1e, same licensor):
 *
 *   1. "Current" first, then the versions; the chosen one is drawn read-only;
 *      people are named only when the server named them, else counted, never by
 *      id; no axe violations.
 *   2. "Save version" sends the name and shows the version it made; a refusal
 *      is said in the dialog, and the name stays.
 *   3. A restore goes through the undo toast: nothing is sent by the click
 *      itself; once sent, the reader sees "Current".
 *   4. No write is offered where the server offered none.
 *   5. The compare: added, removed and unchanged lines, two like sides named,
 *      one side picked twice, and a side that cannot be read.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import { SWRConfig } from 'swr';

import type { PageVersionContentData, PageVersionsData, PageVersionWriteData } from '@/lib/pm/pages/versions';

jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType | { default: React.ComponentType }>) => {
    const Lazy = React.lazy(async () => {
        const m = await load();
        return 'default' in m ? m : { default: m };
    });
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});
// The shared mock leaves an ICU plural as written; this one reads the counted
// messages ("2 people edited") as well.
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
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/pages/pg-1/versions',
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => {
    const href = (path: string) => `/t/acme${path}`;
    const api = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantHref: () => href, useTenantApiUrl: () => api };
});
const mockToast = { error: jest.fn(), success: jest.fn() };
interface Undoable {
    message: string;
    action: () => Promise<PageVersionWriteData>;
    onCommit: (answer: PageVersionWriteData) => void;
    onError: (err: unknown) => void;
}
const mockUndo = jest.fn<void, [Undoable]>();
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast, useToastWithUndo: () => mockUndo }));
const mockReads = new Map<string, unknown>();
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (path: string) => {
        const answer = [...mockReads].find(([suffix]) => path.endsWith(suffix))?.[1];
        if (answer === undefined) throw new Error(`unexpected read ${path}`);
        return answer;
    },
}));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

import PageVersionDiff from '@/components/pm/pages/versions/PageVersionDiff';
import { PageVersionsView } from '@/components/pm/pages/versions/PageVersionsView';
import { ApiClientError } from '@/lib/pm/data/api-client';

const VERSIONS = '/api/t/acme/pm/pages/pg-1/versions';
const DATA: PageVersionsData = {
    page: { id: 'pg-1', title: 'Launch plan' } as PageVersionsData['page'],
    currentAt: '2027-01-10T10:00:00.000Z',
    versions: [
        { id: 'v2', number: 2, origin: 'SAVED', name: 'Draft one', createdAt: '2027-01-10T09:30:00.000Z', createdByUserId: 'u-ada', contributorIds: ['u-bob'] },
        { id: 'v1', number: 1, origin: 'AUTOMATIC', name: null, createdAt: '2027-01-10T09:00:00.000Z', createdByUserId: null, contributorIds: ['u-bob', 'u-cy'] },
    ],
    truncated: false,
    people: { 'u-ada': 'Ada Lovelace', 'u-bob': 'Bob Byte' },
    affordances: { save: true, restore: true },
};
const content = (id: string, text: string, markdown = `${text}\n`): PageVersionContentData => ({
    id,
    number: id === 'current' ? null : Number(id.slice(1)),
    content: { type: 'doc', content: [text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' }] },
    markdown,
});

function answer(data: PageVersionsData = DATA) {
    mockReads.clear();
    mockReads.set('/versions', data);
    mockReads.set('/versions/current', content('current', 'the page now', 'Line A\n\nLine B, edited\n\nLine C\n'));
    mockReads.set('/versions/v2', content('v2', 'the saved draft', 'Line A\n\nLine B, edited\n\nLine C\n'));
    mockReads.set('/versions/v1', content('v1', '', 'Line A\n\nLine B\n\nLine C\n'));
}
const mount = (node: React.ReactNode) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{node}</SWRConfig>);
const view = (data: PageVersionsData = DATA) => {
    answer(data);
    return mount(<PageVersionsView initial={data} />);
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
});
beforeEach(() => jest.clearAllMocks());

describe('the list and a version', () => {
    it('leads with Current, draws the chosen version read-only, and names only whom the server named', async () => {
        const { container } = view();
        const drawn = await screen.findByRole('document', { name: 'Current' });
        expect(drawn).toHaveTextContent('the page now');
        expect(drawn).toHaveAttribute('contenteditable', 'false');
        const rows = within(screen.getByTestId('pm-page-versions-list')).getAllByRole('button');
        expect(rows.map((r) => [r.firstChild?.textContent, r.getAttribute('aria-current')])).toEqual([['Current', 'true'], ['Version 2: Draft one', null], ['Version 1', null]]);
        expect(rows[1]).toHaveTextContent(/Saved · .* · by Ada Lovelace/);
        expect(rows[1]).toHaveTextContent('Edited by Bob Byte');
        // Somebody the server did not name: counted, never an id.
        expect(rows[2]).toHaveTextContent('2 people edited');
        expect(container).not.toHaveTextContent('u-cy');
        expect(await axe(container)).toHaveNoViolations();

        click(/Version 2: Draft one/);
        expect(await screen.findByRole('document', { name: 'Version 2: Draft one' })).toHaveTextContent('the saved draft');
        click(/^Version 1/);
        expect(await screen.findByText('This version is empty')).toBeInTheDocument();
    });

    it("never shows one version's text under another's name while it loads", async () => {
        view();
        await screen.findByRole('document', { name: 'Current' });
        let arrive: (data: PageVersionContentData) => void = () => undefined;
        mockReads.set('/versions/v2', new Promise((resolve) => (arrive = resolve)));
        click(/Version 2: Draft one/);
        expect(screen.getByRole('heading', { name: 'Version 2: Draft one' })).toBeInTheDocument();
        expect(screen.queryByText('the page now')).toBeNull();
        await act(async () => arrive(content('v2', 'the saved draft')));
        expect(await screen.findByRole('document', { name: 'Version 2: Draft one' })).toHaveTextContent('the saved draft');
    });

    it('says so when there is none, and offers no compare', () => {
        view({ ...DATA, currentAt: null, versions: [] });
        expect(screen.getByText('No versions yet')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
    });

    it('offers no write where the server offered none', async () => {
        view({ ...DATA, people: {}, affordances: { save: false, restore: false } });
        click(/Version 2: Draft one/);
        await screen.findByRole('document', { name: 'Version 2: Draft one' });
        expect(screen.queryByRole('button', { name: 'Save version' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull();
        expect(screen.getByText('1 person edited')).toBeInTheDocument();
        expect(screen.getByTestId('page-header-actions')).toContainElement(screen.getByRole('button', { name: 'Compare' }));
    });

    it('keeps no line in the header for a reader with nothing to compare', () => {
        view({ ...DATA, versions: [], affordances: { save: false, restore: false } });
        expect(screen.getByRole('button', { name: /^Current/ })).toBeInTheDocument();
        expect(screen.queryByTestId('page-header-actions')).toBeNull();
    });
});

describe('the writes', () => {
    it('saves a version with a name; a refusal is said and the name stays', async () => {
        view();
        click('Save version');
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: ' Before launch ' } });
        mockSend.mockRejectedValueOnce(new ApiClientError('Unavailable', 'COLLABORATION_UNAVAILABLE', 503, undefined, undefined, 'The page editor service is unavailable.'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save version' }));
        expect(await within(dialog).findByText('The page editor service is unavailable.')).toBeInTheDocument();
        expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue(' Before launch ');

        const saved = { ...DATA.versions[0]!, id: 'v3', number: 3, name: 'Before launch' };
        mockReads.set('/versions', { ...DATA, versions: [saved, ...DATA.versions] });
        mockReads.set('/versions/v3', content('v3', 'the third'));
        mockSend.mockResolvedValueOnce({ version: { id: 'v3', number: 3 } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save version' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Saved as version 3.'));
        expect(mockSend).toHaveBeenLastCalledWith('POST', VERSIONS, { name: 'Before launch' });
        expect(await screen.findByRole('document', { name: 'Version 3: Before launch' })).toHaveTextContent('the third');
    });

    it('restores through the undo toast: the click sends nothing, and the reader is shown Current after', async () => {
        view();
        click(/Version 2: Draft one/);
        click('Restore this version');
        expect(mockSend).not.toHaveBeenCalled();
        const undoable = mockUndo.mock.calls[0]![0];
        expect(undoable.message).toBe('Restoring version 2');

        mockSend.mockResolvedValueOnce({ version: { id: 'v2', number: 2 }, beforeRestoreVersion: { id: 'v3', number: 3 } });
        await act(async () => undoable.onCommit(await undoable.action()));
        expect(mockSend).toHaveBeenCalledWith('POST', `${VERSIONS}/v2/restore`);
        expect(mockToast.success).toHaveBeenCalledWith('Restored version 2. What the page held before is version 3.');
        expect(await screen.findByRole('document', { name: 'Current' })).toBeInTheDocument();

        act(() => undoable.onError(new ApiClientError('Archived', 'CONFLICT', 409, undefined, undefined, 'The project is archived.')));
        expect(mockToast.error).toHaveBeenCalledWith('The project is archived.');
    });
});

describe('the compare', () => {
    const OPTIONS = [
        { value: 'current', label: 'Current' },
        { value: 'v2', label: 'Version 2' },
        { value: 'v1', label: 'Version 1' },
    ];
    const diff = (fromId: string, toId: string) => {
        answer();
        return mount(<PageVersionDiff pageId="pg-1" canvasKind={null} options={OPTIONS} fromId={fromId} toId={toId} onChange={jest.fn()} />);
    };

    it('opens on the chosen version against Current', async () => {
        view();
        click(/^Version 1/);
        click('Compare');
        const body = await screen.findByRole('region', { name: 'Changes from Version 1 to Current' });
        expect(within(body).getAllByTestId('version-diff-added').map((n) => n.textContent)).toEqual(['+Line B, edited']);
        click('Close comparison');
        expect(screen.queryByRole('region', { name: 'Changes from Version 1 to Current' })).toBeNull();
    });

    it('shows what was removed, added and kept, with labelled pickers', async () => {
        const { container } = diff('v1', 'v2');
        const body = await screen.findByTestId('version-diff-body');
        expect(within(body).getAllByTestId('version-diff-removed').map((n) => n.textContent)).toEqual(['−Line B']);
        expect(within(body).getAllByTestId('version-diff-added').map((n) => n.textContent)).toEqual(['+Line B, edited']);
        expect(within(body).getAllByTestId('version-diff-unchanged').length).toBe(2);
        expect(screen.getByRole('combobox', { name: 'From: Version 1' })).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'To: Version 2' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says two like sides are alike, by name, and asks for two different ones', async () => {
        const first = diff('v2', 'current');
        expect(await screen.findByText('No changes between Version 2 and Current')).toBeInTheDocument();
        first.unmount();
        diff('v1', 'v1');
        expect(screen.getByText('Pick two different versions to see what changed.')).toBeInTheDocument();
    });

    it('says a side cannot be read', async () => {
        diff('v9', 'current');
        expect(await screen.findByRole('alert')).toHaveTextContent('The versions could not be compared.');
    });
});
