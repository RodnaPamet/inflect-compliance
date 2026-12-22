/**
 * Infleqt Audit 4Ue (#6448) — the firm's notes beside a request's description
 * (owner decisions 116-119).
 *
 *   - the list, oldest first, each with its author and time, marked when edited;
 *   - adding sends the text and reads the list again;
 *   - only one's own note offers Edit and Delete; Delete goes through the undo
 *     toast, so nothing is deleted until its window closes, and a note added
 *     meanwhile neither shows the deleted one nor is lost by Undo;
 *   - a closed audit's notes are read only;
 *   - the request page's body lays it beside the description, and draws the
 *     description alone when the page passes nothing (a client's page, or a
 *     caller who may not see notes).
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/r-1',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => swr(key),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
const undo = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
    useToastWithUndo: () => undo,
}));

import { RequestPageBody } from '@/components/evidence-requests/RequestPageBody';
import { RequestNotesPanel } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestNotesPanel';
import type { RequestNotesPayload } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import en from '../../messages/en.json';

const m = en.audits.evidenceRequests.notes;
const NOTES_KEY = '/audits/evidence-requests/r-1/notes';

const PAYLOAD: RequestNotesPayload = {
    writable: true,
    notes: [
        {
            id: 'n-1',
            authorUserId: 'u-me',
            authorName: 'Paula Partner',
            text: 'Client said the list comes from HR.',
            createdAt: '2026-12-17T09:00:00.000Z',
            editedAt: null,
            mine: true,
        },
        {
            id: 'n-2',
            authorUserId: 'u-other',
            authorName: 'Ana Auditor',
            text: 'Check against payroll.',
            createdAt: '2026-12-18T09:00:00.000Z',
            editedAt: '2026-12-18T10:00:00.000Z',
            mine: false,
        },
    ],
};

let mutate: jest.Mock;

function serve(data: RequestNotesPayload | undefined) {
    mutate = jest.fn(async () => undefined);
    swr.mockImplementation((key: string | null) =>
        key === NOTES_KEY ? { data, error: undefined, isLoading: !data, mutate } : { data: undefined, isLoading: false, mutate: jest.fn() },
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn(async () => ({ ok: true, status: 201, json: async () => ({}) })) as unknown as typeof fetch;
});
afterEach(cleanup);

const shownIds = () =>
    within(screen.getByRole('list'))
        .getAllByRole('listitem')
        .map((li) => li.getAttribute('data-note-id'));

describe('RequestNotesPanel', () => {
    it('lists the notes oldest first, with author, and marks an edited one', () => {
        serve(PAYLOAD);
        render(<RequestNotesPanel requestId="r-1" />);
        const items = within(screen.getByRole('list')).getAllByRole('listitem');
        expect(items.map((li) => li.getAttribute('data-note-id'))).toEqual(['n-1', 'n-2']);
        expect(within(items[0]).getByText('Paula Partner')).toBeInTheDocument();
        expect(within(items[1]).getByText(m.edited)).toBeInTheDocument();
        expect(within(items[0]).queryByText(m.edited)).toBeNull();
        expect(screen.getByText(m.firmOnly)).toBeInTheDocument();
    });

    it('offers Edit and Delete on one’s own note only', () => {
        serve(PAYLOAD);
        render(<RequestNotesPanel requestId="r-1" />);
        expect(document.getElementById('evidence-request-note-edit-button-n-1')).not.toBeNull();
        expect(document.getElementById('evidence-request-note-delete-n-1')).not.toBeNull();
        expect(document.getElementById('evidence-request-note-edit-button-n-2')).toBeNull();
        expect(document.getElementById('evidence-request-note-delete-n-2')).toBeNull();
    });

    it('adds a note and reads the list again', async () => {
        serve(PAYLOAD);
        render(<RequestNotesPanel requestId="r-1" />);
        const add = document.getElementById('evidence-request-note-add') as HTMLButtonElement;
        expect(add).toBeDisabled();
        fireEvent.change(document.getElementById('evidence-request-note-new')!, { target: { value: 'A new note' } });
        await act(async () => {
            fireEvent.click(add);
        });
        expect(global.fetch).toHaveBeenCalledWith(
            '/api/t/acme/audits/evidence-requests/r-1/notes',
            expect.objectContaining({ method: 'POST', body: JSON.stringify({ text: 'A new note' }) }),
        );
        await waitFor(() => expect(mutate).toHaveBeenCalled());
    });

    it('edits one’s own note with PATCH', async () => {
        serve(PAYLOAD);
        render(<RequestNotesPanel requestId="r-1" />);
        fireEvent.click(document.getElementById('evidence-request-note-edit-button-n-1')!);
        fireEvent.change(document.getElementById('evidence-request-note-edit-n-1')!, { target: { value: 'Reworded' } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-note-save-n-1')!);
        });
        expect(global.fetch).toHaveBeenCalledWith(
            '/api/t/acme/audits/evidence-requests/r-1/notes/n-1',
            expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ text: 'Reworded' }) }),
        );
    });

    it('deletes through the undo window, sending nothing at once', () => {
        serve(PAYLOAD);
        render(<RequestNotesPanel requestId="r-1" />);
        fireEvent.click(document.getElementById('evidence-request-note-delete-n-1')!);
        expect(undo).toHaveBeenCalledWith(expect.objectContaining({ message: m.deleted, undoMessage: m.undo }));
        expect(global.fetch).not.toHaveBeenCalled();
        // Shown removed at once; Undo puts it back.
        expect(shownIds()).toEqual(['n-2']);
        act(() => undo.mock.calls[0][0].undoAction());
        expect(shownIds()).toEqual(['n-1', 'n-2']);
    });

    it('a note added during another’s undo window does not bring it back, and Undo keeps the new one', async () => {
        let stored: RequestNotesPayload = PAYLOAD;
        const third = { ...PAYLOAD.notes[0], id: 'n-3', text: 'Asked again on Monday.', createdAt: '2026-12-19T09:00:00.000Z' };
        global.fetch = jest.fn(async (_url: string, init?: { method?: string }) => {
            if (init?.method === 'POST') stored = { ...stored, notes: [...stored.notes, third] };
            if (init?.method === 'DELETE') stored = { ...stored, notes: stored.notes.filter((n) => n.id !== 'n-1') };
            return { ok: true, status: 200, json: async () => ({}) };
        }) as unknown as typeof fetch;
        // A read that answers what the server holds each time it is asked again.
        swr.mockImplementation((key: string | null) => {
            const [data, setData] = React.useState(stored);
            return key === NOTES_KEY
                ? { data, error: undefined, isLoading: false, mutate: async () => setData(stored) }
                : { data: undefined, isLoading: false, mutate: jest.fn() };
        });
        render(<RequestNotesPanel requestId="r-1" />);
        fireEvent.click(document.getElementById('evidence-request-note-delete-n-1')!);
        fireEvent.change(document.getElementById('evidence-request-note-new')!, { target: { value: third.text } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-note-add')!);
        });
        expect(shownIds()).toEqual(['n-2', 'n-3']);

        act(() => undo.mock.calls[0][0].undoAction());
        expect(shownIds()).toEqual(['n-1', 'n-2', 'n-3']);

        // Deleted again and left to run out, it is gone for good and the new note stays.
        fireEvent.click(document.getElementById('evidence-request-note-delete-n-1')!);
        await act(async () => {
            await undo.mock.calls[1][0].action();
        });
        expect(shownIds()).toEqual(['n-2', 'n-3']);
    });

    it('is read only on a closed audit', () => {
        serve({ ...PAYLOAD, writable: false });
        render(<RequestNotesPanel requestId="r-1" />);
        expect(document.getElementById('evidence-request-note-new')).toBeNull();
        expect(document.getElementById('evidence-request-note-edit-button-n-1')).toBeNull();
        expect(screen.getByText(m.readOnly)).toBeInTheDocument();
    });

    it('says so when there are none', () => {
        serve({ writable: true, notes: [] });
        render(<RequestNotesPanel requestId="r-1" />);
        expect(document.getElementById('evidence-request-notes-empty')).toHaveTextContent(m.empty);
    });

    it('folds away', () => {
        serve(PAYLOAD);
        render(<RequestNotesPanel requestId="r-1" />);
        const toggle = screen.getByRole('button', { name: new RegExp(m.heading) });
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByRole('list')).toBeNull();
    });
});

describe('RequestPageBody', () => {
    const base = { idPrefix: 'evidence-request', facts: [], description: 'What we need.', tabs: [] };

    it('lays the notes beside the description', () => {
        serve(PAYLOAD);
        render(<RequestPageBody {...base} besideDescription={<RequestNotesPanel requestId="r-1" />} />);
        const description = document.getElementById('evidence-request-description')!;
        const notes = screen.getByTestId('evidence-request-notes');
        expect(description.closest('section')!.parentElement).toBe(notes.parentElement);
    });

    it('draws the description alone when there are no notes to show', () => {
        serve(PAYLOAD);
        render(<RequestPageBody {...base} />);
        expect(document.getElementById('evidence-request-description')).toHaveTextContent('What we need.');
        expect(screen.queryByTestId('evidence-request-notes')).toBeNull();
    });
});
