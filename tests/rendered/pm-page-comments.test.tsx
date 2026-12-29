/**
 * A PM page's comments panel and its place in the text (Islestone module
 * A26d; Islestone's `tests/rendered/pages/page-comments.test.tsx`, sub-phase
 * 4.1d, same licensor), rendered beside a real editor over a Yjs document:
 *
 *   1. Conversations with their replies, what each is on and the buttons the
 *      server offered; a reader who may not comment gets none; no axe
 *      violations.
 *   2. "Comment on selection" sends the text's place, never the text; without
 *      a selection it says what to do.
 *   3. An open conversation's text is highlighted and quoted as it reads now; a
 *      click on it shows the conversation; text since removed is said to be.
 *   4. A reply, an edit and a resolution are one write each; a refusal is said
 *      and the text stays.
 *   5. A delete goes through the undo toast: hidden at once, sent only when its
 *      window closes.
 *   6. `?comment=<id>` opens that conversation, a resolved one too.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import { SWRConfig } from 'swr';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

import type { CommentAnchor, PageCommentData } from '@/lib/pm/pages/comments';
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
let mockQuery = '';
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/pages/pg-1',
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(mockQuery),
}));
jest.mock('@/lib/tenant-context-provider', () => {
    const href = (path: string) => `/t/acme${path}`;
    const api = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantHref: () => href, useTenantApiUrl: () => api };
});
const mockToast = { error: jest.fn(), success: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));
jest.mock('sonner', () => jest.requireActual('../helpers/undo-toasts').sonnerDouble);
let mockComments: { comments: PageCommentData[]; truncated: boolean; mayComment: boolean };
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (path: string) => {
        if (path.endsWith('/pm/pages/pg-1/comments')) return mockComments;
        if (path.endsWith('/pm/members')) return [{ id: 'u-ada', name: 'Ada Lovelace', email: 'ada@example.com', role: 'MEMBER' }];
        throw new Error(`unexpected read ${path}`);
    },
}));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

import type { CommentBridgeSlot } from '@/components/pm/pages/comments/comment-bridge';
import PageCommentsPanel from '@/components/pm/pages/comments/PageCommentsPanel';
import PageEditor from '@/components/pm/pages/editor/PageEditor';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { closeUndoWindows, pressUndo, undoToasts } from '../helpers/undo-toasts';

beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    Document.prototype.elementFromPoint = () => null;
});
beforeEach(() => {
    jest.clearAllMocks();
    mockQuery = '';
    mockSend.mockResolvedValue({});
});

const copy = en.modules.pm.pages.comments;
const COMMENTS = '/api/t/acme/pm/pages/pg-1/comments';
const say = (text: string) => ({ type: 'doc' as const, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const comment = (id: string, text: string, over: Partial<PageCommentData> = {}): PageCommentData => ({
    id,
    pageId: 'pg-1',
    parentCommentId: null,
    authorUserId: 'u-ada',
    body: say(text) as PageCommentData['body'],
    mentions: [],
    anchor: null,
    resolvedAt: null,
    resolvedByUserId: null,
    editedAt: null,
    attachments: [],
    createdAt: '2026-12-20T10:00:00.000Z',
    affordances: { edit: false, deleteBasis: null },
    ...over,
});
const answer = (comments: PageCommentData[], mayComment = true) => {
    mockComments = { comments, truncated: false, mayComment };
};

/** The panel, alone or beside the page's editor. */
function mount({ text, canvas = false }: { text?: string; /** A canvas's panel is given no bridge. */ canvas?: boolean } = {}) {
    const slot: CommentBridgeSlot = {};
    const doc = new Y.Doc();
    const provider = { awareness: new Awareness(doc) } as unknown as HocuspocusProvider;
    if (text) {
        const p = new Y.XmlElement('paragraph');
        const t = new Y.XmlText();
        t.insert(0, text);
        p.insert(0, [t]);
        doc.getXmlFragment('default').insert(0, [p]);
    }
    const view = render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            {text && <PageEditor pageId="pg-1" projectId={null} comments={slot} doc={doc} provider={provider} editable />}
            <PageCommentsPanel pageId="pg-1" projectId={null} bridge={canvas ? null : slot} />
        </SWRConfig>,
    );
    return { ...view, slot };
}
const editorOf = async () => ((await screen.findByRole('textbox', { name: en.modules.pm.pages.editor.editorAria })) as unknown as { editor: Editor }).editor;
const button = (name: string) => screen.findByRole('button', { name });
/** Write in the open comment box. */
const write = async (label: string, text: string) => {
    const box = (await screen.findByRole('textbox', { name: label })) as unknown as { editor: Editor };
    act(() => void box.editor.commands.setContent(say(text), { emitUpdate: true }));
};
/** Where `word` stands in the editor's text, as the panel sends it. */
async function anchorOf(slot: CommentBridgeSlot, word: string): Promise<CommentAnchor> {
    const editor = await editorOf();
    const from = editor.state.doc.textContent.indexOf(word) + 1;
    act(() => void editor.commands.setTextSelection({ from, to: from + word.length }));
    const chosen = slot.bridge!.editor()!.selectionAnchor();
    if ('refused' in chosen) throw new Error(chosen.refused);
    return chosen.anchor;
}

describe("a page's comments", () => {
    it('shows conversations with their replies and only the buttons the server offered', async () => {
        answer([comment('c-1', 'Is this right?', { affordances: { edit: true, deleteBasis: 'author' } }), comment('c-2', 'It is', { parentCommentId: 'c-1', authorUserId: 'u-gone' })]);
        const { container } = mount();
        const talk = within(await screen.findByRole('article', { name: 'Conversation started by Ada Lovelace' }));
        expect(talk.getByText('It is')).toBeInTheDocument();
        expect(talk.getByText(copy.aMember)).toBeInTheDocument();
        expect(talk.getByText(copy.wholePage)).toBeInTheDocument();
        expect(talk.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
            'Edit the comment by Ada Lovelace',
            'Delete the comment by Ada Lovelace',
            'Reply to the comment by Ada Lovelace',
            'Resolve the conversation started by Ada Lovelace',
        ]);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('on a canvas (A29b), are on the whole of it: no selection is offered and none is named', async () => {
        answer([comment('c-1', 'Tidy this')]);
        mount({ canvas: true });
        expect(await screen.findByText('Tidy this')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: copy.onSelection })).toBeNull();
        expect(screen.queryByText(copy.wholePage)).toBeNull();
        fireEvent.click(await button(copy.onCanvas));
        await write(copy.newLabel, 'And that');
        fireEvent.click(await button(copy.comment));
        await waitFor(() => expect(mockSend.mock.calls).toEqual([['POST', COMMENTS, { body: say('And that') }]]));
    });

    it('offers a reader who may not comment nothing to press', async () => {
        answer([comment('c-1', 'Read me')], false);
        mount();
        expect(await screen.findByText('Read me')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
    });

    it("sends the selected text's place, never the text, and asks for a selection when there is none", async () => {
        answer([]);
        const { slot } = mount({ text: 'The secret launch date' });
        fireEvent.click(await button(copy.onSelection));
        expect(mockToast.error).toHaveBeenCalledWith(copy.selectFirst);
        const anchor = await anchorOf(slot, 'launch');
        fireEvent.click(await button(copy.onSelection));
        expect(screen.getByText('launch', { selector: 'blockquote' })).toBeInTheDocument();
        await write(copy.newLabel, 'Which day?');
        fireEvent.click(await button(copy.comment));
        await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
        expect(mockSend.mock.calls[0]).toEqual(['POST', COMMENTS, { body: say('Which day?'), anchor }]);
        expect(JSON.stringify(mockSend.mock.calls[0])).not.toContain('launch');
    });

    it('highlights and quotes the text as it reads now, shows its conversation on a click, and says when it was removed', async () => {
        answer([]);
        const first = mount({ text: 'The launch date' });
        const anchor = await anchorOf(first.slot, 'launch');
        answer([comment('c-1', 'Which day?', { anchor })]);
        fireEvent.click(await button(copy.onWholePage));
        await write(copy.newLabel, 'Anything');
        // The write's re-read brings the anchored conversation.
        fireEvent.click(await button(copy.comment));
        const talk = await screen.findByRole('article');
        const mark = await waitFor(() => first.container.querySelector<HTMLElement>('[data-comment-id="c-1"]')!);
        expect(mark).toHaveTextContent('launch');
        const editor = await editorOf();
        act(() => void editor.commands.insertContentAt(5, 'big '));
        await waitFor(() => expect(within(talk).getByText(/launch/, { selector: 'blockquote' })).toBeInTheDocument());
        expect(talk).not.toHaveFocus();
        act(() => first.slot.bridge!.showConversation('c-1'));
        await waitFor(() => expect(talk).toHaveFocus());
        act(() => void editor.commands.clearContent());
        expect(await screen.findByText(copy.anchorRemoved)).toBeInTheDocument();
    });

    it('replies, edits and resolves with one write each, and keeps the text a refusal left unsaved', async () => {
        answer([comment('c-1', 'Is this right?', { affordances: { edit: true, deleteBasis: 'author' } })]);
        mount();
        fireEvent.click(await button('Reply to the comment by Ada Lovelace'));
        await write(copy.replyLabel, 'Yes');
        mockSend.mockRejectedValueOnce(new ApiClientError('Archived', 'CONFLICT', 409, undefined, undefined, 'The project is archived.'));
        fireEvent.click(await button(copy.reply));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('The project is archived.'));
        expect(await screen.findByRole('textbox', { name: copy.replyLabel })).toHaveTextContent('Yes');
        fireEvent.click(await button(copy.reply));
        fireEvent.click(await button('Edit the comment by Ada Lovelace'));
        await write(copy.editLabel, 'Is this still right?');
        fireEvent.click(await button(copy.save));
        fireEvent.click(await button('Resolve the conversation started by Ada Lovelace'));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(copy.resolved));
        expect(mockSend.mock.calls.slice(1)).toEqual([
            ['POST', COMMENTS, { body: say('Yes'), parentCommentId: 'c-1' }],
            ['PATCH', `${COMMENTS}/c-1`, { body: say('Is this still right?') }],
            ['PUT', `${COMMENTS}/c-1/resolution`, { resolved: true }],
        ]);
    });

    it('hides a deleted conversation at once and sends the delete only when its undo window closes', async () => {
        answer([comment('c-1', 'Old news', { affordances: { edit: true, deleteBasis: 'author' } }), comment('c-2', 'Indeed', { parentCommentId: 'c-1' })]);
        mount();
        fireEvent.click(await button('Delete the comment by Ada Lovelace'));
        await waitFor(() => expect(screen.queryByText('Indeed')).toBeNull());
        expect(screen.getByText(copy.none)).toBeInTheDocument();
        expect(mockSend).not.toHaveBeenCalled();
        expect(undoToasts.at(-1)!.message).toBe(copy.deleted);
        await pressUndo();
        expect(await screen.findByText('Indeed')).toBeInTheDocument();
        fireEvent.click(await button('Delete the comment by Ada Lovelace'));
        answer([]);
        await closeUndoWindows();
        expect(mockSend.mock.calls).toEqual([['DELETE', `${COMMENTS}/c-1`]]);
        await waitFor(() => expect(screen.queryByText('Indeed')).toBeNull());
    });

    it('opens the conversation a link names, a resolved one too, by its reply', async () => {
        mockQuery = 'comment=c-2';
        answer([comment('c-0', 'Another'), comment('c-1', 'Settled', { resolvedAt: '2026-12-21T10:00:00.000Z', resolvedByUserId: 'u-ada' }), comment('c-2', 'Thanks', { parentCommentId: 'c-1' })]);
        mount();
        const thanks = await screen.findByText('Thanks');
        await waitFor(() => expect(thanks.closest('article')).toHaveFocus());
        expect(screen.getByRole('button', { name: 'Reopen the conversation started by Ada Lovelace' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Hide resolved (1)' }));
        expect(screen.queryByText('Thanks')).toBeNull();
    });
});
