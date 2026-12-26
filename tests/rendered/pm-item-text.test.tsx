/**
 * The PM module's item text in the browser (Islestone module A12d).
 *
 *   1. Shown (`ItemRichText`): the document's own blocks and marks; a mention
 *      is a chip only for a person the source records, a name as text for any
 *      other member and "Unknown person" for nobody's; a known project's key
 *      links to its item, not inside code; a link whose target the module
 *      refuses is its text; a node outside the set shows nothing. An agent is
 *      a chip only where the server says the comment asked it (6.3d).
 *   2. Written (`ItemTextEditor`, for real, in jsdom): `@` lists the members by
 *      the name typed so far, the text box names the selected one, arrows move,
 *      Enter puts the person in the text by id, Escape closes the list and it
 *      stays closed; not in a code block nor inside a word or an address. An
 *      agent pasted into a text that may not hold it is left out.
 *   3. The comments panel loads the editor only when a person starts writing,
 *      and sends its document.
 */
import * as Dialog from '@radix-ui/react-dialog';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params: Record<string, unknown> = {}) => {
            const v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en);
            if (typeof v !== 'string') return key;
            return Object.entries(params).reduce((s, [p, val]) => s.replaceAll(`{${p}}`, String(val)), v);
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});
// The editor's own chunk, loaded at once.
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType>) => {
    const Lazy = React.lazy(async () => ({ default: await load() }));
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});
const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => ({ data: path ? mockReads[path] : undefined, error: undefined, isLoading: false, mutate: jest.fn() }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useCurrentUserId: () => 'u-ana',
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { ItemRichText } from '@/components/pm/item-text/ItemRichText';
import { ItemTextEditor } from '@/components/pm/item-text/ItemTextEditor';
import { findPeople, mentionQueryAt } from '@/components/pm/item-text/person-suggestion';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { CommentsPanel } from '@/components/pm/work-items/detail/collab-panels';
import type { ItemTextDocument, ItemTextNode } from '@/lib/pm/item-text';
import { segmentKeys } from '@/lib/pm/keys-in-text';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [],
    types: [],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [],
};
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };
const PEOPLE = [
    { id: 'u-ana', label: 'Ana Petrova' },
    { id: 'u-anton', label: 'Anton Stone' },
    { id: 'u-bob', label: 'bob@example.test' },
];
const doc = (...content: ItemTextNode[]): ItemTextDocument => ({ type: 'doc', content });
const p = (...content: ItemTextNode[]): ItemTextNode => ({ type: 'paragraph', content });
const text = (t: string, ...marks: Array<{ type: string; attrs?: Record<string, unknown> }>): ItemTextNode => ({ type: 'text', text: t, ...(marks.length ? { marks } : {}) });
const at = (id: string): ItemTextNode => ({ type: 'personMention', attrs: { id } });
const agent = (id: string): ItemTextNode => ({ type: 'agentMention', attrs: { id } });

const inModule = (ui: React.ReactElement) => (
    <WorkConfigProvider config={CONFIG} affordances={ALL}>
        {ui}
    </WorkConfigProvider>
);

// jsdom lays nothing out, so a Range has no boxes; the editor asks for them to scroll to the caret.
beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
});

const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    mockReads['/pm/members'] = [
        { id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null },
        { id: 'u-anton', name: 'Anton Stone', email: 'anton@example.test', image: null },
        { id: 'u-bob', name: null, email: 'bob@example.test', image: null },
    ];
});

describe('item text, shown', () => {
    const show = (document: ItemTextDocument, mentions?: string[]) => render(inModule(<ItemRichText document={document} mentions={mentions} />)).container;

    it('a mention is a chip only for a recorded person; another member is a name, a stranger nobody', () => {
        const box = show(doc(p(at('u-ana'), text(' and '), at('u-bob'), text(' and '), at('u-gone'))), ['u-ana', 'u-gone']);
        const said = [...box.querySelectorAll('[data-person-mention]')].map((el) => [el.textContent, el.getAttribute('data-person-mention')]);
        expect(said).toEqual([
            ['@Ana Petrova', 'recorded'],
            ['@bob@example.test', 'text'],
            ['@Unknown person', 'text'],
        ]);
    });

    it('an agent is a chip by its name only where the server says the comment asked it', () => {
        const said = (askedAgent?: { id: string; name: string | null; sessionId: string }) => {
            const { container, unmount } = render(inModule(<ItemRichText document={doc(p(agent('ag-1'), text(' and '), agent('ag-2')))} askedAgent={askedAgent} />));
            const chips = [...container.querySelectorAll('[data-agent-chip]')].map((el) => [el.textContent, el.getAttribute('data-agent-chip')]);
            unmount();
            return chips;
        };
        expect(said({ id: 'ag-1', name: 'Helper', sessionId: 's' })).toEqual([['@Helper', 'asked'], ['@Unknown agent', 'text']]);
        expect(said({ id: 'ag-1', name: null, sessionId: 's' })[0]).toEqual(['@Removed agent', 'asked']);
        expect(said()).toEqual([['@Unknown agent', 'text'], ['@Unknown agent', 'text']]);
    });

    it('a known project’s key links to its item; an unknown one, one in code and one in a longer word stay text', () => {
        show(doc(p(text('See WEB-12, ZZZ-3 and XWEB-12a, '), text('WEB-7', { type: 'code' }))));
        const links = screen.getAllByRole('link');
        expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([['WEB-12', '/t/acme/pm/work-items/WEB-12']]);
        expect(segmentKeys('WEB-1 WEB-2', () => false)).toEqual([{ kind: 'text', text: 'WEB-1 WEB-2' }]);
    });

    it('blocks and marks are their elements; a refused link is its text, an unknown node nothing', () => {
        const box = show(
            doc(
                { type: 'heading', attrs: { level: 1 }, content: [text('Plan')] },
                { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('one', { type: 'bold' }))] }] },
                p(text('ok', { type: 'link', attrs: { href: 'https://example.test/a' } }), text('no', { type: 'link', attrs: { href: 'javascript:alert(1)' } })),
                { type: 'iframe', attrs: { src: 'https://example.test' }, content: [text('hidden')] },
            ),
        );
        expect(within(box).getByRole('heading', { name: 'Plan' })).toBeInTheDocument();
        expect(box.querySelector('ul > li strong')).toHaveTextContent('one');
        const [link, ...others] = screen.getAllByRole('link');
        expect(others).toEqual([]);
        expect(link).toHaveAttribute('href', 'https://example.test/a');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
        expect(box).toHaveTextContent('okno');
        expect(box).not.toHaveTextContent('hidden');
    });
});

describe('the people @ offers', () => {
    it('a name’s start, any of its words, or a part of an address, at most eight', () => {
        expect(findPeople(PEOPLE, 'an').map((x) => x.id)).toEqual(['u-ana', 'u-anton']);
        expect(findPeople(PEOPLE, 'STO').map((x) => x.id)).toEqual(['u-anton']);
        expect(findPeople(PEOPLE, 'example').map((x) => x.id)).toEqual(['u-bob']);
        expect(findPeople(Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, label: `P${i}` })), '')).toHaveLength(8);
    });

    it('an @ at a word’s start is a mention being written; one inside an address is not', () => {
        expect(mentionQueryAt('Ask @Ana Pe')).toEqual({ at: 4, query: 'Ana Pe' });
        expect(mentionQueryAt('@')).toEqual({ at: 0, query: '' });
        expect(mentionQueryAt('(@b')).toEqual({ at: 1, query: 'b' });
        expect(mentionQueryAt('ana@example')).toBeNull();
        expect(mentionQueryAt('Ask @ana\nthen')).toBeNull();
        expect(mentionQueryAt(`@${'x'.repeat(61)}`)).toBeNull();
    });
});

/** The editor behind a text box, as Tiptap leaves it on its element. */
const editorOf = (box: HTMLElement) => (box as HTMLElement & { editor: Editor }).editor;
const press = (box: HTMLElement, key: string, init: Record<string, unknown> = {}) => act(async () => void fireEvent.keyDown(box, { key, ...init }));
const write = (box: HTMLElement, said: string) => act(async () => void editorOf(box).commands.insertContent(said));

describe('item text, written', () => {
    const onChange = jest.fn();
    const onSubmit = jest.fn();
    beforeEach(() => {
        onChange.mockReset();
        onSubmit.mockReset();
    });
    const open = async (initial: ItemTextDocument | null = null, agents?: Array<{ id: string; label: string }>) => {
        render(<ItemTextEditor initial={initial} onChange={onChange} onSubmit={onSubmit} people={PEOPLE} agents={agents} label="Comment" />);
        return screen.findByRole('textbox', { name: 'Comment' });
    };
    const offered = () => screen.queryAllByRole('option').map((o) => [o.textContent, o.getAttribute('aria-selected')]);

    it('@ lists people as the name is typed, the arrows move and Enter puts the person in the text', async () => {
        const box = await open();
        await write(box, 'Ask @an');
        expect(offered()).toEqual([['Ana Petrova', 'true'], ['Anton Stone', 'false']]);
        await press(box, 'ArrowDown');
        expect(offered()).toEqual([['Ana Petrova', 'false'], ['Anton Stone', 'true']]);
        const selected = screen.getByRole('option', { selected: true });
        expect(box).toHaveAttribute('aria-activedescendant', selected.id);
        expect(box).toHaveAttribute('aria-controls', screen.getByRole('listbox', { name: 'People to mention' }).id);
        await press(box, 'Enter');
        expect(offered()).toEqual([]);
        expect(box).not.toHaveAttribute('aria-activedescendant');
        expect(onChange).toHaveBeenLastCalledWith(doc(p(text('Ask '), at('u-anton'), text(' '))));
        expect(box).toHaveTextContent('Ask @Anton Stone');
    });

    it('a click chooses too', async () => {
        const box = await open();
        await write(box, '@bob');
        await act(async () => void fireEvent.mouseDown(screen.getByRole('option', { name: 'bob@example.test' })));
        expect(onChange).toHaveBeenLastCalledWith(doc(p(at('u-bob'), text(' '))));
    });

    it('Escape closes the list for that @, and the next one opens it', async () => {
        const box = await open();
        await write(box, '@a');
        await press(box, 'Escape');
        expect(offered()).toEqual([]);
        await write(box, 'n');
        expect(offered()).toEqual([]);
        await write(box, ' and @an');
        expect(offered()).toHaveLength(2);
    });

    it('Escape with the list open leaves the window around the editor open; the next one is the window’s', async () => {
        const setOpen = jest.fn();
        render(
            <Dialog.Root open onOpenChange={setOpen}>
                <Dialog.Content aria-describedby={undefined}>
                    <Dialog.Title>New item</Dialog.Title>
                    <ItemTextEditor initial={null} onChange={onChange} people={PEOPLE} label="Description" />
                </Dialog.Content>
            </Dialog.Root>,
        );
        const box = await screen.findByRole('textbox', { name: 'Description' });
        await write(box, 'Ask @an');
        expect(offered()).toHaveLength(2);
        await press(box, 'Escape');
        expect(offered()).toEqual([]);
        expect(setOpen).not.toHaveBeenCalled();
        expect(box).toHaveTextContent('Ask @an');
        await press(box, 'Escape');
        expect(setOpen).toHaveBeenCalledWith(false);
    });

    it('nobody in a code block, and nobody whose name nobody has', async () => {
        const box = await open(doc({ type: 'codeBlock', content: [text('x ')] }));
        await act(async () => void editorOf(box).commands.focus('end'));
        await write(box, '@an');
        expect(offered()).toEqual([]);
        await act(async () => void editorOf(box).commands.setContent('<p></p>'));
        await write(box, '@zed');
        expect(offered()).toEqual([]);
    });

    it('the agent a comment asked stays in its edit by name; one pasted in is kept there alone, and the words around it everywhere', async () => {
        const html = '<ul><li><p>Ask <span data-agent-mention="" data-id="ag-1"></span><span data-agent-mention="" data-id="ag-2"></span> now</p></li></ul>';
        // jsdom has no ClipboardEvent, which the editor would make itself.
        const paste = (box: HTMLElement, copied = html) => act(async () => void editorOf(box).view.pasteHTML(copied, new Event('paste') as ClipboardEvent));
        const list = (...content: ItemTextNode[]) => doc({ type: 'bulletList', content: [{ type: 'listItem', content: [p(...content)] }] });
        const box = await open(doc(p(agent('ag-1'))), [{ id: 'ag-1', label: 'Helper' }]);
        expect(box).toHaveTextContent('@Helper');
        await act(async () => void editorOf(box).commands.clearContent());
        await paste(box);
        expect(onChange.mock.lastCall[0]).toMatchObject({ content: list(text('Ask '), agent('ag-1'), text(' now')).content });
        cleanup();
        const plain = await open();
        await paste(plain);
        expect(JSON.stringify(onChange.mock.lastCall[0])).not.toContain('agentMention');
        expect(plain).toHaveTextContent('Ask now');
        // What a posted comment shows is copied as its words.
        await act(async () => void editorOf(plain).commands.clearContent());
        await paste(plain, '<p><span data-agent-chip="asked">@Helper</span> look</p>');
        expect(onChange).toHaveBeenLastCalledWith(doc(p(text('@Helper look'))));
    });

    it('Mod-Enter submits; what it holds comes back as it was', async () => {
        const initial = doc({ type: 'heading', attrs: { level: 2 }, content: [text('Plan')] }, p(at('u-ana')));
        const box = await open(initial);
        expect(editorOf(box).getJSON()).toEqual(initial);
        await press(box, 'Enter', { ctrlKey: true });
        await press(box, 'Enter', { ctrlKey: true, repeat: true });
        expect(onSubmit).toHaveBeenCalledTimes(1);
        expect(editorOf(box).getJSON()).toEqual(initial);
    });
});

describe('the comments panel', () => {
    it('opens the editor when asked, posts its document and closes it', async () => {
        mockReads['/pm/work-items/w-1/comments'] = { items: [], pageInfo: { hasNextPage: false } };
        // `@` offers the people of the item's project (8.4d), whom the page asks for where its configuration does not call the project open.
        mockReads['/pm/members?projectId=p-1'] = [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null }];
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => '{}' });
        render(inModule(<CommentsPanel item={{ id: 'w-1', projectId: 'p-1', assigneeId: null, stateCategory: 'STARTED' }} canComment answer={{ commentId: null, onMark: jest.fn() }} />));
        expect(screen.queryByRole('textbox')).toBeNull();
        const post = document.getElementById('comment-post-w-1') as HTMLButtonElement;
        expect(post).toBeDisabled();
        await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Write a comment' })));
        const box = await screen.findByRole('textbox', { name: 'Write a comment' });
        await write(box, 'Over to @ana');
        await press(box, 'Tab');
        expect(post).toBeEnabled();
        await act(async () => void fireEvent.click(post));
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect([url, init.method]).toEqual(['/api/t/acme/pm/work-items/w-1/comments', 'POST']);
        expect(JSON.parse(init.body as string)).toEqual({ body: doc(p(text('Over to '), at('u-ana'), text(' '))) });
        await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    });
});
