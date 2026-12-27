/** @jest-environment jsdom */

/**
 * #6037 — the discussion on an item (`CommentThread`).
 *
 *   • threads oldest first, each with its replies under it;
 *   • a removed comment reads "Comment removed", its replies kept;
 *   • Edit and Remove follow the server's own per-comment flags;
 *   • a reader who may not comment sees no box, and is told so;
 *   • a post and a reply reach the wire as the server expects them;
 *   • removal goes through the undo toast, never a direct DELETE.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const make = (ns: string) => (key: string, params?: Record<string, unknown>) => {
        let v = walk(walk(en, ns), key);
        if (typeof v !== 'string') return key;
        if (params)
            for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
        return v as string;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path.startsWith('/') ? path : `/${path}`}`,
}));

const swrState: { data: unknown; error?: unknown; mutate: jest.Mock } = { data: undefined, mutate: jest.fn() };
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => swrState,
}));

const toast = { success: jest.fn(), error: jest.fn() };
interface Undoable {
    removedFrom?: Array<{ key: unknown; without: (answer: CommentListResponse) => CommentListResponse }>;
    action: () => Promise<unknown>;
}
const undoCalls: Undoable[] = [];
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
    useToastWithUndo: () => (input: Undoable) => {
        undoCalls.push(input);
        return 'toast-1';
    },
}));

import { CommentThread, type CommentListResponse } from '@/components/comments/CommentThread';

const comment = (over: Record<string, unknown>) => ({
    id: 'c-1',
    parentId: null,
    body: 'Is this fixed?',
    author: { id: 'u-1', name: 'Ana' },
    createdAt: '2026-11-30T10:00:00.000Z',
    editedAt: null,
    removed: false,
    canEdit: false,
    canRemove: false,
    ...over,
});

const list = (over: Partial<CommentListResponse> = {}): CommentListResponse => ({
    threads: [
        {
            ...comment({ id: 't-1', canEdit: true, canRemove: true }),
            replies: [comment({ id: 'r-1', parentId: 't-1', body: 'Yes, in October.', author: { id: 'u-2', name: 'Ben' }, editedAt: '2026-11-30T11:00:00.000Z' })],
        },
        {
            ...comment({ id: 't-2', body: null, removed: true }),
            replies: [comment({ id: 'r-2', parentId: 't-2', body: 'Still answering.' })],
        },
    ],
    truncated: false,
    canComment: true,
    ...over,
});

let fetchMock: jest.Mock;
beforeEach(() => {
    jest.clearAllMocks();
    undoCalls.length = 0;
    swrState.data = list();
    swrState.error = undefined;
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({}) }));
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
});
afterEach(cleanup);

const renderThread = () => render(<CommentThread targetType="FINDING" targetId="f-1" idPrefix="fc" />);

describe('CommentThread', () => {
    it('shows threads with their replies, and a removed comment as removed with its replies kept', () => {
        renderThread();
        expect(screen.getAllByTestId('comment-thread')).toHaveLength(2);
        expect(screen.getByText('Is this fixed?')).toBeTruthy();
        expect(screen.getByText('Yes, in October.')).toBeTruthy();
        expect(screen.getByText(/edited/)).toBeTruthy();
        expect(document.getElementById('fc-comment-t-2')?.textContent).toBe('Comment removed');
        expect(screen.getByText('Still answering.')).toBeTruthy();
    });

    it('lets a long name with no spaces break, so a phone cuts nothing off (4UH)', () => {
        renderThread();
        expect(screen.getByText('Is this fixed?')).toHaveClass('wrap-anywhere');
    });

    it('offers Edit and Remove only where the server says so', () => {
        renderThread();
        expect(document.getElementById('fc-edit-btn-t-1')).not.toBeNull();
        expect(document.getElementById('fc-remove-t-1')).not.toBeNull();
        expect(document.getElementById('fc-edit-btn-r-1')).toBeNull();
        expect(document.getElementById('fc-remove-r-1')).toBeNull();
    });

    it('a reader who may not comment sees no box and is told so', () => {
        swrState.data = list({ canComment: false });
        renderThread();
        expect(document.getElementById('fc-new')).toBeNull();
        expect(document.getElementById('fc-reply-t-1')).toBeNull();
        expect(document.getElementById('fc-read-only')).not.toBeNull();
    });

    it('posts a comment and a reply as the server expects', async () => {
        renderThread();
        fireEvent.change(document.getElementById('fc-new')!, { target: { value: 'New point' } });
        await act(async () => {
            fireEvent.click(document.getElementById('fc-post')!);
        });
        expect(fetchMock).toHaveBeenCalledWith(
            '/api/t/acme/comments',
            expect.objectContaining({ method: 'POST' }),
        );
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ targetType: 'FINDING', targetId: 'f-1', body: 'New point', parentId: null });

        fireEvent.click(document.getElementById('fc-reply-t-1')!);
        fireEvent.change(document.getElementById('fc-reply-text-t-1')!, { target: { value: 'Agreed' } });
        await act(async () => {
            fireEvent.submit(document.getElementById('fc-reply-text-t-1')!.closest('form')!);
        });
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ targetType: 'FINDING', targetId: 'f-1', body: 'Agreed', parentId: 't-1' });
    });

    it('removal waits behind the undo toast, and only its action sends the DELETE', async () => {
        renderThread();
        fireEvent.click(document.getElementById('fc-remove-t-1')!);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(undoCalls).toHaveLength(1);
        // Meanwhile it reads as removed, in this list and nowhere else, its replies kept.
        const [removal] = undoCalls[0].removedFrom!;
        expect(removal.key).toBe('/api/t/acme/comments?targetType=FINDING&targetId=f-1');
        const [thread] = removal.without(list()).threads;
        expect(thread).toMatchObject({ id: 't-1', removed: true, body: null, canEdit: false, canRemove: false });
        expect(thread.replies[0]).toMatchObject({ id: 'r-1', removed: false, body: 'Yes, in October.' });
        await act(async () => {
            await undoCalls[0].action();
        });
        expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/comments/t-1', { method: 'DELETE' });
    });
});
