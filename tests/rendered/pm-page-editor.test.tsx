/**
 * The PM page editor (Islestone module A25c; the 4.1b cases of Islestone's
 * `tests/rendered/pages/page-editor.test.tsx`, same licensor), rendered over a
 * real Yjs document:
 *
 *   1. The text box and its toolbar are named; no axe violations.
 *   2. What another client wrote appears, and what is typed lands in the
 *      shared document; undo takes back a person's own change, never another's.
 *   3. A read-only editor shows the content and offers no toolbar.
 *   4. A link outside the schema's schemes is refused with a sentence.
 *   5. `/` opens the block list, which the keyboard moves through, chooses
 *      from and closes, and which the text box names for a screen reader.
 *   6. A callout's tone; the table of contents lists the headings.
 *   7. Another person's caret is drawn with the name the server sent, as text.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { absolutePositionToRelativePosition, ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';

const mockToastError = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => ({ error: mockToastError, success: jest.fn() }),
}));

// What the text names is `pm-page-references.test.tsx`; nothing here names anything.
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: () => ({ data: undefined, mutate: jest.fn() }) }));
jest.mock('@/lib/tenant-context-provider', () => ({ ...jest.requireActual('@/lib/tenant-context-provider'), useTenantApiUrl: () => (path: string) => path }));

import PageEditor from '@/components/pm/pages/editor/PageEditor';
import { filterSlashItems, SLASH_ITEMS, slashQueryAt } from '@/components/pm/pages/editor/slash-menu';
import en from '../../messages/en.json';

// jsdom lays nothing out: the editor asks a Range for its boxes to scroll to the caret, and the document for the element at a point.
beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    Document.prototype.elementFromPoint = () => null;
});
beforeEach(() => mockToastError.mockReset());

const copy = en.modules.pm.pages.editor;

function mount(editable = true) {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const provider = { awareness } as unknown as HocuspocusProvider;
    const view = render(<PageEditor pageId="pg-1" projectId={null} comments={{}} doc={doc} provider={provider} editable={editable} />);
    return { doc, awareness, provider, ...view };
}

/** A paragraph another client's update wrote. */
function writeParagraph(doc: Y.Doc, text: string, node = 'paragraph', attrs: Record<string, unknown> = {}) {
    const p = new Y.XmlElement(node);
    for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v as string);
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
    const fragment = doc.getXmlFragment('default');
    doc.transact(() => fragment.insert(0, [p]), 'another client');
}

const box = () => screen.findByRole('textbox', { name: copy.editorAria });
/** The editor behind the text box. */
const editorOf = (el: HTMLElement) => (el as unknown as { editor: import('@tiptap/react').Editor }).editor;

describe('the page editor', () => {
    it('names its text box and its toolbar, and has no axe violations', async () => {
        const { container } = mount();
        expect(await box()).toHaveAttribute('aria-multiline', 'true');
        const toolbar = screen.getByRole('toolbar', { name: 'Formatting' });
        for (const label of ['Bold', 'Heading 3', 'Code block', 'Divider', 'Table', 'Toggle', 'Callout', 'Add a link']) {
            expect(within(toolbar).getByRole('button', { name: label })).toBeInTheDocument();
        }
        expect(await axe(container)).toHaveNoViolations();
    });

    it('shows what another client wrote, writes into the shared document, and undoes only its own changes', async () => {
        const { doc } = mount();
        const el = await box();
        act(() => writeParagraph(doc, 'From another browser'));
        await waitFor(() => expect(el).toHaveTextContent('From another browser'));
        fireEvent.click(screen.getByRole('button', { name: 'Divider' }));
        await waitFor(() => expect(el.querySelector('hr')).not.toBeNull());
        expect(doc.getXmlFragment('default').toString().toLowerCase()).toContain('horizontalrule');
        act(() => void editorOf(el).commands.undo());
        await waitFor(() => expect(el.querySelector('hr')).toBeNull());
        act(() => void editorOf(el).commands.undo());
        expect(el).toHaveTextContent('From another browser');
    });

    it('read-only: shows the content, offers no toolbar, and follows a change of access', async () => {
        const { doc, provider, rerender } = mount(false);
        const el = await box();
        act(() => writeParagraph(doc, 'Read me'));
        await waitFor(() => expect(el).toHaveTextContent('Read me'));
        expect(el).toHaveAttribute('contenteditable', 'false');
        expect(screen.queryByRole('toolbar')).toBeNull();
        rerender(<PageEditor pageId="pg-1" projectId={null} comments={{}} doc={doc} provider={provider} editable />);
        await waitFor(() => expect(el).toHaveAttribute('contenteditable', 'true'));
        expect(screen.getByRole('toolbar')).toBeInTheDocument();
    });

    it("refuses a link outside the page schema's schemes", async () => {
        const { doc } = mount();
        await box();
        act(() => writeParagraph(doc, 'link text'));
        const prompt = jest.spyOn(window, 'prompt').mockReturnValue('javascript:alert(1)');
        fireEvent.click(screen.getByRole('button', { name: 'Add a link' }));
        expect(mockToastError).toHaveBeenCalledWith(copy.linkRefused);
        expect(doc.getXmlFragment('default').toString()).not.toContain('javascript');
        prompt.mockRestore();
    });

    it("a callout's tone is one of four, and pressing Callout again takes it off", async () => {
        const { doc } = mount();
        const el = await box();
        act(() => writeParagraph(doc, 'Mind the gap'));
        act(() => void editorOf(el).commands.setTextSelection(3));
        fireEvent.click(screen.getByRole('button', { name: 'Callout' }));
        await waitFor(() => expect(el.querySelector('[data-callout]')).toHaveAttribute('data-tone', 'info'));
        const tones = await screen.findByRole('radiogroup', { name: copy.calloutTone });
        expect(within(tones).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Information', 'Success', 'Warning', 'Danger']);
        fireEvent.click(within(tones).getByRole('radio', { name: 'Danger' }));
        await waitFor(() => expect(el.querySelector('[data-callout]')).toHaveAttribute('data-tone', 'danger'));
        fireEvent.click(screen.getByRole('button', { name: 'Callout' }));
        await waitFor(() => expect(el.querySelector('[data-callout]')).toBeNull());
        expect(el).toHaveTextContent('Mind the gap');
    });

    it('the table of contents lists the headings, and says so when there are none', async () => {
        const { doc } = mount();
        const el = await box();
        act(() => void editorOf(el).commands.insertContent({ type: 'tableOfContents' }));
        const toc = await within(el).findByRole('navigation', { name: copy.toc.label });
        expect(toc).toHaveTextContent(copy.toc.empty);
        act(() => writeParagraph(doc, 'Risks', 'heading', { level: 2 }));
        await waitFor(() => expect(within(toc).getByRole('link', { name: 'Risks' })).toBeInTheDocument());
    });

    it("draws another person's caret with the name the server sent, as text and never as markup", async () => {
        const { doc, awareness } = mount();
        const el = await box();
        act(() => writeParagraph(doc, 'Shared line'));
        await waitFor(() => expect(el).toHaveTextContent('Shared line'));
        const { type, mapping } = ySyncPluginKey.getState(editorOf(el).state)!.binding!;
        const at = absolutePositionToRelativePosition(3, type, mapping);
        const remote = new Awareness(new Y.Doc());
        remote.setLocalState({ user: { id: 'u-2', name: '<b>Mia</b>', color: '#c32222' }, cursor: { anchor: at, head: at } });
        act(() => applyAwarenessUpdate(awareness, encodeAwarenessUpdate(remote, [remote.clientID]), 'server'));
        await waitFor(() => expect(el.querySelector('.pm-page-caret-label')).toHaveTextContent('<b>Mia</b>'));
        expect(el.querySelector('.pm-page-caret')).toHaveStyle({ borderColor: '#c32222' });
        remote.destroy();
    });
});

describe('the slash menu', () => {
    const label = (id: string) => (copy.slash as Record<string, string>)[id] ?? id;

    it("lists decision 351's blocks and no checkbox list, and filters them by label or keyword", () => {
        expect(SLASH_ITEMS.map((i) => label(i.id))).toEqual([
            'Text', 'Heading 1', 'Heading 2', 'Heading 3', 'Bulleted list', 'Numbered list', 'Quote', 'Code block', 'Divider', 'Table', 'Toggle', 'Callout', 'Image', 'Table of contents',
            'Work item', 'Mention work item', 'Link to page', 'Mention person',
        ]);
        expect(filterSlashItems('head', label).map((i) => i.id)).toEqual(['heading1', 'heading2', 'heading3']);
        expect(filterSlashItems('toc', label).map((i) => i.id)).toEqual(['tableOfContents']);
        expect(filterSlashItems('checkbox', label)).toEqual([]);
        // "Image" is listed only where the page takes images (`pm-page-images.test.tsx`).
        expect(filterSlashItems('', label).map((i) => i.id)).not.toContain('image');
        expect(filterSlashItems('', label, true)).toHaveLength(SLASH_ITEMS.length);
    });

    it("opens at a line's start or after a space, never inside a word, an address or a path", () => {
        expect(slashQueryAt('/')).toEqual({ at: 0, query: '' });
        expect(slashQueryAt('see /hea')).toEqual({ at: 4, query: 'hea' });
        expect(['and/or', 'https://a', '/a/b', '/ a', '/two  words', '/two\nwords', 'none'].filter((before) => slashQueryAt(before) !== null)).toEqual([]);
    });

    it('finds an entry by the words of its name, and closes on words that name none', () => {
        const found = (before: string) => {
            const q = slashQueryAt(before);
            return q && filterSlashItems(q.query, label).map((i) => i.id);
        };
        expect(slashQueryAt('see /code\u00a0bl')).toEqual({ at: 4, query: 'code bl' });
        expect(found('/heading ')).toEqual(['heading1', 'heading2', 'heading3']);
        expect(found('/heading 2')).toEqual(['heading2']);
        expect(found('/bulleted li')).toEqual(['bulletList']);
        expect(found('/quote ')).toEqual([]);
        expect(found('/two words')).toEqual([]);
    });

    it('is moved through, chosen from and closed by the keyboard, and named by the text box', async () => {
        mount();
        const el = await box();
        const editor = editorOf(el);
        act(() => void editor.chain().focus().insertContent('/head').run());
        const list = await screen.findByRole('listbox', { name: copy.slash.label });
        const options = within(list).getAllByRole('option');
        expect(options.map((o) => o.textContent)).toEqual(['Heading 1', 'Heading 2', 'Heading 3']);
        await waitFor(() => expect(el).toHaveAttribute('aria-activedescendant', options[0]!.id));
        expect(el).toHaveAttribute('aria-controls', list.id);
        fireEvent.keyDown(el, { key: 'ArrowDown' });
        await waitFor(() => expect(within(list).getByRole('option', { name: 'Heading 2' })).toHaveAttribute('aria-selected', 'true'));
        fireEvent.keyDown(el, { key: 'Enter' });
        await waitFor(() => expect(el.querySelector('h2')).not.toBeNull());
        expect(el).not.toHaveTextContent('/head');
        expect(screen.queryByRole('listbox')).toBeNull();

        act(() => void editor.chain().focus().insertContent('/ta').run());
        await screen.findByRole('listbox', { name: copy.slash.label });
        fireEvent.keyDown(el, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
        // It stays closed for this slash while the person writes on.
        act(() => void editor.commands.insertContent('b'));
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(el).toHaveTextContent('/tab');
    });
});
