/**
 * What a PM page's text names (Islestone module A26c; Islestone's
 * `tests/rendered/pages/page-references.test.tsx`, sub-phase 4.1c, same
 * licensor), rendered from a stored page and in the editor:
 *
 *   1. A work item, an embed and a page link show their current names and lead
 *      to them; one the reader may not see reads "No access" and never its id;
 *      no axe violations.
 *   2. A person is a chip only once the page has recorded the mention; somebody
 *      who is no member reads "Unknown person".
 *   3. A reader who may not read work items has access to none of them.
 *   4. More than 100 names are read in reads of 100.
 *   5. `/` picks an item to mention and puts its id in the text; `@` lists the
 *      people and puts the chosen one's id in it.
 *   6. Watching a page, and stopping, sends one write each and says so.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import { SWRConfig } from 'swr';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

import { ApiClientError } from '@/lib/api-client';
import en from '../../messages/en.json';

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
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/pages/pg-1',
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => {
    const href = (path: string) => `/t/acme${path}`;
    const api = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantHref: () => href, useTenantApiUrl: () => api };
});
const mockToast = { error: jest.fn(), success: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));
const mockReads: Array<[prefix: string, answer: (url: URL) => unknown]> = [];
const mockReadLog: string[] = [];
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (path: string) => {
        mockReadLog.push(path);
        const url = new URL(path, 'http://x');
        const hit = mockReads.find(([prefix]) => url.pathname === `/api/t/acme/pm${prefix}`);
        if (!hit) throw new Error(`unexpected read ${path}`);
        return hit[1](url);
    },
}));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

import PageEditor from '@/components/pm/pages/editor/PageEditor';
import StoredPageText from '@/components/pm/pages/editor/StoredPageText';
import { refChunks } from '@/components/pm/pages/editor/use-page-references';
import { PageWatchButton } from '@/components/pm/pages/PageWatchButton';

beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    Document.prototype.elementFromPoint = () => null;
});

const copy = en.modules.pm.pages;
const ITEM = { id: 'wi-1', access: 'read', key: 'WEB-7', title: 'Ship the map', stateName: 'In progress', stateCategory: 'STARTED', assigneeId: 'u-ada', dueDate: '2027-01-15', review: null };
const MEMBERS = [
    { id: 'u-ada', name: 'Ada Lovelace', email: 'ada@example.com', role: 'MEMBER' },
    { id: 'u-bob', name: 'Bob Marsh', email: 'bob@example.com', role: 'MEMBER' },
];
const none = (id: string) => ({ id, access: 'none' });
const refsOf = (known: Record<string, unknown>) => (url: URL) => ({ refs: url.searchParams.get('ids')!.split(',').map((id) => known[id] ?? none(id)) });
let content: Record<string, unknown> | null = null;

beforeEach(() => {
    mockReads.splice(0, mockReads.length, ['/pages/pg-1/content', () => ({ content, contentUpdatedAt: '2026-12-20T10:00:00.000Z' })],
        ['/pages/pg-1/mentions', () => ({ mentions: ['u-ada'] })],
        ['/pages/refs', refsOf({ 'pg-2': { id: 'pg-2', access: 'read', title: 'Roadmap', projectId: null } })],
        ['/work-items/refs', refsOf({ 'wi-1': ITEM })],
        ['/work-items', () => ({ items: [{ id: 'wi-1', key: 'WEB-7', title: 'Ship the map' }], nextCursor: null })],
        ['/members', () => MEMBERS]);
    mockReadLog.length = 0;
    jest.clearAllMocks();
});

const fresh = (ui: React.ReactNode) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);
const line = (...inline: Array<Record<string, unknown>>) => ({ type: 'paragraph', content: inline });
const node = (type: string, id: string) => ({ type, attrs: { id } });
const show = (...blocks: Array<Record<string, unknown>>) => {
    content = { type: 'doc', content: blocks };
    return fresh(<StoredPageText pageId="pg-1" />);
};

describe('what a page names', () => {
    it('shows the current names and leads to them, and "No access" for what the reader may not see', async () => {
        const { container } = show(line(node('workItemMention', 'wi-1'), node('workItemMention', 'wi-hidden')), node('workItemEmbed', 'wi-1'), node('workItemEmbed', 'wi-hidden'), line(node('pageLink', 'pg-2'), node('pageLink', 'pg-hidden')));
        const links = await screen.findAllByRole('link', { name: /WEB-7 Ship the map/ });
        expect(links.map((l) => l.getAttribute('href'))).toEqual(['/t/acme/pm/work-items/WEB-7', '/t/acme/pm/work-items/WEB-7']);
        expect(await screen.findByRole('link', { name: 'Roadmap' })).toHaveAttribute('href', '/t/acme/pm/pages/pg-2');
        const embed = container.querySelector<HTMLElement>('[data-work-item-embed]')!;
        expect(embed).toHaveTextContent('In progress');
        await waitFor(() => expect(embed).toHaveTextContent('Assigned to Ada Lovelace'));
        expect(screen.getAllByText(copy.editor.refs.noAccess)).toHaveLength(2);
        expect(screen.getByText(copy.editor.refs.noAccessItem)).toBeInTheDocument();
        expect(container).not.toHaveTextContent('hidden');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('draws a person as a chip only once the page has recorded the mention', async () => {
        const { container } = show(line(node('personMention', 'u-ada'), node('personMention', 'u-bob'), node('personMention', 'u-gone')));
        await waitFor(() => expect(container.querySelectorAll('[data-person-mention="recorded"]')).toHaveLength(1));
        const people = [...container.querySelectorAll('[data-person-mention]')].map((el) => [el.getAttribute('data-person-mention'), el.textContent]);
        expect(people).toEqual([['recorded', '@Ada Lovelace'], ['text', '@Bob Marsh'], ['text', '@Unknown person']]);
    });

    it('gives a reader who may not read work items access to none of them', async () => {
        mockReads.unshift(['/work-items/refs', () => { throw new ApiClientError('No', 'FORBIDDEN', 403); }]);
        show(line(node('workItemMention', 'wi-1')));
        expect(await screen.findByText(copy.editor.refs.noAccess)).toBeInTheDocument();
    });

    it('reads what a page names a hundred at a time', () => {
        const ids = Array.from({ length: 205 }, (_, i) => `wi-${String(i).padStart(3, '0')}`);
        expect(refChunks([...ids, ids[0]!], 100).map((c) => c.length)).toEqual([100, 100, 5]);
        expect(refChunks([], 100)).toEqual([]);
    });
});

describe('naming something while writing', () => {
    const box = () => screen.findByRole('textbox', { name: copy.editor.editorAria });
    const editorOf = (el: HTMLElement) => (el as unknown as { editor: import('@tiptap/react').Editor }).editor;
    function mount() {
        const doc = new Y.Doc();
        const provider = { awareness: new Awareness(doc) } as unknown as HocuspocusProvider;
        fresh(<PageEditor pageId="pg-1" projectId={null} comments={{}} doc={doc} provider={provider} editable />);
        return doc;
    }
    const type = (el: HTMLElement, text: string) => act(() => void editorOf(el).chain().focus('end').insertContent(text).run());

    it('"/" picks a work item and puts its id in the text', async () => {
        const doc = mount();
        const el = await box();
        type(el, '/mention');
        fireEvent.mouseDown(await screen.findByRole('option', { name: copy.editor.slash.mentionWorkItem }));
        const dialog = await screen.findByRole('dialog', { name: copy.editor.refs.title.mention });
        fireEvent.click(within(dialog).getByRole('combobox', { name: copy.editor.refs.item }));
        fireEvent.click(await screen.findByRole('option', { name: /WEB-7/ }));
        fireEvent.click(within(dialog).getByRole('button', { name: copy.editor.refs.insert }));
        await waitFor(() => expect(doc.getXmlFragment('default').toString()).toContain('id="wi-1"'));
        expect(await screen.findByRole('link', { name: 'WEB-7 Ship the map' })).toBeInTheDocument();
        expect(el).not.toHaveTextContent('/mention');
    });

    it('"@" lists the people and puts the chosen one\'s id in the text', async () => {
        const doc = mount();
        const el = await box();
        await waitFor(() => expect(mockReadLog).toContain('/api/t/acme/pm/members'));
        await act(async () => {});
        type(el, '@bo');
        fireEvent.mouseDown(await screen.findByRole('option', { name: 'Bob Marsh' }));
        await waitFor(() => expect(doc.getXmlFragment('default').toString()).toContain('id="u-bob"'));
        await waitFor(() => expect(el).toHaveTextContent('@Bob Marsh'));
    });
});

describe('watching a page', () => {
    it('sends one write to watch and one to stop, and says so', async () => {
        mockReads.push(['/pages/pg-1/watch', () => ({ watching: false, watchers: 1 })]);
        mockSend.mockResolvedValueOnce({ watching: true, watchers: 2 }).mockResolvedValueOnce({ watching: false, watchers: 1 });
        fresh(<PageWatchButton pageId="pg-1" />);
        fireEvent.click(await screen.findByRole('button', { name: copy.watch.start }));
        fireEvent.click(await screen.findByRole('button', { name: copy.watch.stop }));
        expect(await screen.findByRole('button', { name: copy.watch.start })).toBeInTheDocument();
        expect(mockSend.mock.calls.map(([method, url]) => [method, url])).toEqual([['PUT', '/api/t/acme/pm/pages/pg-1/watch'], ['DELETE', '/api/t/acme/pm/pages/pg-1/watch']]);
        expect(mockToast.success.mock.calls).toEqual([[copy.watch.started], [copy.watch.stopped]]);
    });
});
