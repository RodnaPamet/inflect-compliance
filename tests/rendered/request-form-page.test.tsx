/**
 * Infleqt Audit 4Uc (#6446; owner decisions 109-111) — the evidence-request
 * form on its own page, for creating and for editing.
 *
 *   • a new request picks its audit among the open ones, newest first, unless
 *     the person started from an audit, which is then fixed;
 *   • Save as draft sends nobody anything and returns to where the person
 *     started; "Add another" keeps the audit and the people and clears the rest;
 *   • Request with nobody to ask is refused before anything is sent;
 *   • editing fills the form from the request and saves with a PATCH only what
 *     the person changed, measured against the request the form was filled from
 *     (4UH): a colleague's change that arrives meanwhile is never undone, and a
 *     save the server refuses as stale keeps what was typed;
 *   • the return address is held to this workspace.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    return {
        useTranslations: (ns: string) => {
            const hit = cache.get(ns);
            if (hit) return hit;
            const t = (key: string, params?: Record<string, unknown>) => {
                let v = walk(walk(en, ns), key);
                if (typeof v !== 'string') return key;
                for (const [p, val] of Object.entries(params ?? {})) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
                return v as string;
            };
            cache.set(ns, t);
            return t;
        },
        useLocale: () => 'en',
    };
});

const mockBegin = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/lib/upload/upload-queue', () => ({ beginUpload: (...args: unknown[]) => mockBegin(...args) }));

const push = jest.fn();
/** Asks the router to forget the pages it keeps, so the page gone back to is read again. */
const refresh = jest.fn();
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => push }));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh, prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/new',
    useSearchParams: () => new URLSearchParams(),
}));
const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => swr(key) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    // An audit firm's client workspace; Inflect Compliance's form is request-edition-surfaces.test.tsx's.
    useStoredEdition: () => 'AUDIT',
}));
const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => toast }));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1024, height: 768, isMobile: false, isDesktop: true }),
}));
// The people pickers as buttons that pick one fixed person.
jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: (props: { id: string; placeholder?: string; onChange: (ids: string[]) => void }) => (
        <button type="button" data-testid={props.id} data-placeholder={props.placeholder} onClick={() => props.onChange(['client-1'])} />
    ),
}));
// The audit picker as plain buttons, one per offered option, in order.
jest.mock('@/components/ui/combobox', () => ({
    Combobox: (props: { id: string; options?: { value: string; label: string }[]; setSelected: (o: { value: string; label: string }) => void }) => (
        <div data-testid={props.id}>
            {(props.options ?? []).map((o) => (
                <button key={o.value} type="button" data-testid={`option-${o.value}`} onClick={() => props.setSelected(o)}>
                    {o.label}
                </button>
            ))}
        </div>
    ),
}));

import {
    RequestFormPage,
    editBody,
    nextRequestForm,
    openAuditChoices,
    requestFormHref,
    safeBackHref,
} from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormPage';

const AUDITS = [
    { id: 'old', title: 'FY2024', status: 'IN_PROGRESS', createdAt: '2024-01-10T00:00:00Z' },
    { id: 'done', title: 'FY2025 (closed)', status: 'COMPLETED', createdAt: '2025-01-10T00:00:00Z' },
    { id: 'new', title: 'FY2026', status: 'PLANNED', createdAt: '2026-01-10T00:00:00Z' },
];

let fetchMock: jest.Mock;
beforeEach(() => {
    jest.clearAllMocks();
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ id: 'r-9', label: 'R-9' }) }));
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
    swr.mockImplementation((key: string | null) => {
        if (key === '/audits') return { data: AUDITS };
        if (key?.startsWith('/audits/') && !key.includes('evidence-requests')) return { data: { id: key.split('/')[2], title: 'FY2026', checklist: [] } };
        return { data: undefined };
    });
});
afterEach(cleanup);

const title = () => document.getElementById('evidence-request-title') as HTMLInputElement;

describe('the rules', () => {
    it('offers the open audits, newest first', () => {
        expect(openAuditChoices(AUDITS).map((a) => a.id)).toEqual(['new', 'old']);
    });

    it('returns only within this workspace', () => {
        expect(safeBackHref('acme', '/t/acme/audits?selected=a-1')).toBe('/t/acme/audits?selected=a-1');
        for (const bad of [undefined, '', 'https://evil.test/', '//evil.test/t/acme/', '/t/other/audits', '/t/acme\\..', '/t/acmex/audits']) {
            expect(safeBackHref('acme', bad)).toBe('/t/acme/audits/requests');
        }
    });

    it('builds the form addresses', () => {
        expect(requestFormHref('acme', {})).toBe('/t/acme/audits/requests/new');
        expect(requestFormHref('acme', { auditId: 'a 1', back: '/t/acme/audits' })).toBe('/t/acme/audits/requests/new?audit=a+1&back=%2Ft%2Facme%2Faudits');
        expect(requestFormHref('acme', { requestId: 'r-1' })).toBe('/t/acme/audits/requests/r-1/edit');
    });

    it('"Add another" keeps the people and their primaries, and clears the request itself', () => {
        expect(
            nextRequestForm({
                title: 'x',
                description: 'y',
                dueDate: '2026-12-31',
                requesterIds: ['a'],
                requesteeIds: ['b'],
                primaryRequesterId: 'a',
                primaryRequesteeId: 'b',
                auditChecklistItemId: 'c',
                firmValues: { '1': 'v-1', '2': '', '3': '' },
                tags: ['Stock'],
                release: { on: '2027-03-15', notifyByEmail: false },
                restrictions: { visibility: true, downloads: false, colleagues: true },
            }),
        ).toEqual({
            title: '',
            description: '',
            dueDate: '',
            requesterIds: ['a'],
            requesteeIds: ['b'],
            // The people's primaries stay with them (4Ui).
            primaryRequesterId: 'a',
            primaryRequesteeId: 'b',
            auditChecklistItemId: '',
            // The firm's field values are about the request, so they clear too (4Ug).
            firmValues: { '1': '', '2': '', '3': '' },
            // So are its tags (4Uh).
            tags: [],
            // And its release date (4Uj): each request is scheduled on its own.
            release: { on: null, notifyByEmail: true },
            // And its restrictions on the client (4Ul): each request is restricted on its own.
            restrictions: { visibility: false, downloads: false, colleagues: false },
        });
    });
});

describe('a new request', () => {
    it('chooses its audit among the open ones, and cannot be saved before one is chosen', async () => {
        render(<RequestFormPage tenantSlug="acme" />);
        expect(screen.getAllByTestId(/^option-/).map((el) => el.textContent)).toEqual(['FY2026', 'FY2024']);
        fireEvent.change(title(), { target: { value: 'Leaver list' } });
        expect((document.getElementById('evidence-request-save-draft') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId('option-old'));
        expect((document.getElementById('evidence-request-save-draft') as HTMLButtonElement).disabled).toBe(false);
    });

    it('says what to choose in each people field, and never grows past a phone for a long name (4UH)', () => {
        render(<RequestFormPage tenantSlug="acme" />);
        // The picker's own words for "nobody" say "Unassigned", which is not what an empty field means here.
        expect(screen.getByTestId('evidence-request-requesters')).toHaveAttribute('data-placeholder', 'Add more people…');
        expect(screen.getByTestId('evidence-request-requestees')).toHaveAttribute('data-placeholder', 'Choose people…');
        // A fieldset is otherwise as wide as its widest one-line content, here the chosen people.
        expect(title().closest('fieldset')).toHaveClass('min-w-0');
    });

    it('started from an audit, keeps that audit fixed', () => {
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" />);
        expect(document.getElementById('evidence-request-audit-fixed')).toHaveTextContent('FY2026');
        expect(screen.queryByTestId('evidence-requests-new-audit')).toBeNull();
    });

    it('starts with the words of the page it was opened from, and sends them as they are then', async () => {
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" initialText={{ title: 'Selling prices', description: 'Please send the price list.' }} />);
        expect(title().value).toBe('Selling prices');
        fireEvent.change(title(), { target: { value: 'Selling prices of 2025' } });
        await act(async () => void fireEvent.click(document.getElementById('evidence-request-save-draft')!));
        expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toMatchObject({ title: 'Selling prices of 2025', description: 'Please send the price list.' });
    });

    it('saves a draft with nobody asked yet, and returns to where it started', async () => {
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" back="/t/acme/audits?selected=a-1" />);
        fireEvent.change(title(), { target: { value: 'Leaver list' } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-save-draft')!);
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/evidence-requests');
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
            auditId: 'a-1',
            title: 'Leaver list',
            requesteeIds: [],
            requesterIds: [],
            open: false,
        });
        expect(push).toHaveBeenCalledWith('/t/acme/audits?selected=a-1');
        // After the push: the page gone back to may be one kept from before.
        expect(refresh.mock.invocationCallOrder[0]).toBeGreaterThan(push.mock.invocationCallOrder[0]);
    });

    it('with "Add another", stays, keeps the people, and clears the title', async () => {
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" />);
        fireEvent.click(screen.getByTestId('evidence-request-requestees'));
        fireEvent.change(title(), { target: { value: 'Leaver list' } });
        fireEvent.click(document.getElementById('evidence-request-add-another')!);
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-save-draft')!);
        });
        expect(push).not.toHaveBeenCalled();
        await waitFor(() => expect(title().value).toBe(''));
        fireEvent.change(title(), { target: { value: 'Joiner list' } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-save-draft')!);
        });
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ auditId: 'a-1', title: 'Joiner list', requesteeIds: ['client-1'] });
    });

    it('begins a large template file on the saved draft, says it is still being sent, then opens the request', async () => {
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" />);
        fireEvent.click(screen.getByTestId('evidence-request-requestees'));
        fireEvent.change(title(), { target: { value: 'Leaver list' } });
        const workbook = new File(['x'], 'workbook.xlsx');
        Object.defineProperty(workbook, 'size', { value: 26 * 1024 * 1024 });
        fireEvent.change(document.getElementById('evidence-request-form-template-file')!, { target: { files: [workbook] } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-request')!);
        });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-email-skip')!);
        });
        await waitFor(() => expect(mockBegin).toHaveBeenCalledWith('/api/t/acme/audits/evidence-requests/template-uploads', workbook, { purpose: 'REQUEST_TEMPLATE_FILE', targetId: 'r-9' }));
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ open: false });
        await waitFor(() => expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/t/acme/audits/evidence-requests/open'));
        expect(toast.info).toHaveBeenCalledWith(expect.stringMatching(/^A large template is still being sent/));
        expect(toast.error).not.toHaveBeenCalled();
    });

    it('will not Request with nobody to ask, and sends nothing', () => {
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" />);
        fireEvent.change(title(), { target: { value: 'Leaver list' } });
        fireEvent.click(document.getElementById('evidence-request-request')!);
        expect(screen.getByRole('alert').textContent).toContain('Choose at least one person to ask');
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('editing a request', () => {
    const existing = {
        id: 'r-1',
        auditId: 'a-1',
        auditTitle: 'FY2026',
        label: 'R-1',
        title: 'Leaver list',
        description: 'All of them',
        dueDate: '2026-12-31T00:00:00.000Z',
        requesters: [{ id: 'auditor-1', name: 'Ana' }],
        requestees: [{ id: 'client-1', name: 'Ben' }],
        checklistItem: null,
        updatedAt: '2026-12-01T10:00:00.000Z',
        actions: { edit: true, link: false, transitions: [] },
    };
    const mutate = jest.fn();
    /** The request as the page reads it; the row object is kept stable, as SWR keeps it. */
    const reads = (row: Record<string, unknown>) =>
        swr.mockImplementation((key: string | null) =>
            key === '/audits/evidence-requests/r-1'
                ? { data: row, mutate }
                : { data: key === '/audits/evidence-requests/firm-fields' ? { fields: [] } : key ? { id: 'a-1', title: 'FY2026', checklist: [] } : undefined },
        );
    const save = () => act(async () => { fireEvent.click(document.getElementById('evidence-request-save')!); });
    const loadLatest = () => act(async () => { fireEvent.click(document.getElementById('evidence-request-form-load-latest')!); });
    const stale = () => document.getElementById('evidence-request-form-stale');
    const answer = (body: unknown, ok = true) => ({ ok, json: async () => body });
    const changedMeanwhile = answer({ error: { message: 'changed', details: { reason: 'EVIDENCE_REQUEST_CHANGED' } } }, false);
    const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(init.body));
    beforeEach(() => mutate.mockReset());

    it('fills the form from the request and saves with a PATCH, then returns', async () => {
        reads(existing);
        const saved = { ...existing, title: 'Leaver list, Q4', updatedAt: '2026-12-01T11:00:00.000Z' };
        fetchMock.mockResolvedValueOnce(answer(saved));
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" back="/t/acme/audits/requests/r-1" />);
        await waitFor(() => expect(title().value).toBe('Leaver list'));
        expect(document.getElementById('evidence-request-add-another')).toBeNull();
        fireEvent.change(title(), { target: { value: 'Leaver list, Q4' } });
        await save();
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/evidence-requests/r-1');
        // Only what changed, and the version it was changed from.
        expect(patches()).toEqual([{ title: 'Leaver list, Q4', expectedUpdatedAt: '2026-12-01T10:00:00.000Z' }]);
        // The page's own copy is what was saved, so the next edit starts from it.
        expect(mutate).toHaveBeenCalledWith(saved, { revalidate: false });
        expect(push).toHaveBeenCalledWith('/t/acme/audits/requests/r-1');
    });

    it("starts from the newest read, and never undoes a colleague's change that arrived before anything was typed (4UH)", async () => {
        const restricted = (visibility: boolean) => ({ set: { visibility, downloads: false, colleagues: false }, editable: true });
        const before = { ...existing, status: 'DRAFT', release: { on: '2027-01-11', notifyByEmail: true }, clientRestrictions: restricted(false) };
        reads(before);
        const { rerender } = render(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        await waitFor(() => expect(title().value).toBe('Leaver list'));
        // The page's copy was old: the read that follows has a restriction, no date and a second person.
        reads({
            ...before,
            title: 'Leaver list, all sites',
            updatedAt: '2026-12-01T11:00:00.000Z',
            release: null,
            clientRestrictions: restricted(true),
            requestees: [...existing.requestees, { id: 'client-2', name: 'Cy' }],
        });
        rerender(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        expect(title().value).toBe('Leaver list, all sites');
        expect(stale()).toBeNull();
        fireEvent.change(title(), { target: { value: 'Leaver list, Q4' } });
        fetchMock.mockResolvedValueOnce(answer({ ...before, title: 'Leaver list, Q4', updatedAt: '2026-12-01T12:00:00.000Z' }));
        await save();
        // This person changed the title alone: no restriction, no date, no people.
        expect(patches()).toEqual([{ title: 'Leaver list, Q4', expectedUpdatedAt: '2026-12-01T11:00:00.000Z' }]);
    });

    it('says so at once when the request changes under what was typed, and keeps it', async () => {
        reads(existing);
        const { rerender } = render(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        await waitFor(() => expect(title().value).toBe('Leaver list'));
        fireEvent.change(title(), { target: { value: 'My wording' } });
        reads({ ...existing, title: 'Their wording', updatedAt: '2026-12-01T11:00:00.000Z' });
        rerender(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        expect(stale()).not.toBeNull();
        expect(title().value).toBe('My wording');
    });

    it('keeps what was typed when the save is refused as stale, and loads the latest when asked', async () => {
        reads(existing);
        const theirs = { ...existing, title: 'Their wording', updatedAt: '2026-12-01T11:00:00.000Z' };
        fetchMock.mockResolvedValueOnce(changedMeanwhile).mockResolvedValueOnce(answer(theirs));
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        await waitFor(() => expect(title().value).toBe('Leaver list'));
        fireEvent.change(title(), { target: { value: 'My wording' } });
        await save();
        expect(stale()).not.toBeNull();
        expect(document.getElementById('evidence-request-form-error')).toBeNull();
        expect(title().value).toBe('My wording');
        expect(push).not.toHaveBeenCalled();

        // The read fails: nothing typed is lost, and the notice stays.
        fetchMock.mockResolvedValueOnce(answer({}, false));
        await loadLatest();
        expect(title().value).toBe('My wording');
        expect(stale()).not.toBeNull();
        expect(document.getElementById('evidence-request-form-error')).not.toBeNull();

        fetchMock.mockResolvedValueOnce(answer(theirs));
        await loadLatest();
        expect(title().value).toBe('Their wording');
        expect(stale()).toBeNull();
        fireEvent.change(title(), { target: { value: 'Agreed wording' } });
        fetchMock.mockResolvedValueOnce(answer({ ...theirs, title: 'Agreed wording', updatedAt: '2026-12-01T12:00:00.000Z' }));
        await save();
        expect(patches()[1]).toEqual({ title: 'Agreed wording', expectedUpdatedAt: '2026-12-01T11:00:00.000Z' });
    });

    it('a save whose answer was lost is done when it is tried again', async () => {
        reads(existing);
        const mine = { ...existing, title: 'My wording', updatedAt: '2026-12-01T11:00:00.000Z' };
        fetchMock.mockRejectedValueOnce(new Error('offline'));
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" back="/t/acme/audits/requests/r-1" />);
        await waitFor(() => expect(title().value).toBe('Leaver list'));
        fireEvent.change(title(), { target: { value: 'My wording' } });
        await save();
        expect(document.getElementById('evidence-request-form-error')).not.toBeNull();
        // The first save reached the server after all: the request holds what was typed.
        fetchMock.mockResolvedValueOnce(changedMeanwhile).mockResolvedValueOnce(answer(mine));
        await save();
        expect(stale()).toBeNull();
        expect(push).toHaveBeenCalledWith('/t/acme/audits/requests/r-1');
    });

    it('offers the restrictions only as the request it was filled from has them', async () => {
        // Filled from a copy without them, they would show as off and a tick would be dropped.
        reads(existing);
        const { rerender } = render(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        await waitFor(() => expect(title().value).toBe('Leaver list'));
        expect(screen.queryByTestId('evidence-request-form-restrictions')).toBeNull();
        reads({ ...existing, clientRestrictions: { set: { visibility: true, downloads: false, colleagues: false }, editable: true } });
        rerender(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        expect(screen.queryByTestId('evidence-request-form-restrictions')).not.toBeNull();
    });

    it('sends nothing for the request when nothing about it changed', async () => {
        reads(existing);
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" back="/t/acme/audits/requests/r-1" />);
        await waitFor(() => expect(title().value).toBe('Leaver list'));
        await save();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(push).toHaveBeenCalledWith('/t/acme/audits/requests/r-1');
    });

    it('sends the people and a moved primary only when the person moved them', () => {
        const row = {
            ...existing,
            requesters: [{ id: 'auditor-1', name: 'Ana', primary: true }, { id: 'auditor-2', name: 'Di', primary: false }],
        } as unknown as Parameters<typeof editBody>[1];
        const form = {
            title: 'Leaver list',
            description: 'All of them',
            dueDate: '2026-12-31',
            requesterIds: ['auditor-1', 'auditor-2'],
            requesteeIds: ['client-1'],
            primaryRequesterId: 'auditor-1',
            primaryRequesteeId: 'client-1',
            auditChecklistItemId: '',
            firmValues: { '1': '', '2': '', '3': '' },
            tags: [],
            release: { on: null, notifyByEmail: true },
            restrictions: { visibility: false, downloads: false, colleagues: false },
        };
        const OFFERED = { restrictions: false, primaries: true };
        expect(editBody(form, row, [], OFFERED)).toBeNull();
        expect(editBody({ ...form, primaryRequesterId: 'auditor-2' }, row, [], OFFERED)).toMatchObject({ primaryRequesterId: 'auditor-2' });
        expect(editBody({ ...form, requesteeIds: [] }, row, [], OFFERED)).toEqual({ requesteeIds: [], expectedUpdatedAt: existing.updatedAt });
        expect(editBody({ ...form, dueDate: '' }, row, [], OFFERED)).toEqual({ dueDate: null, expectedUpdatedAt: existing.updatedAt });
        // The first person taken off moves the side's primary by itself, sent only by a form that shows primaries (decision 168).
        const withoutFirst = { ...form, requesterIds: ['auditor-2'] };
        expect(editBody(withoutFirst, row, [], OFFERED)).toMatchObject({ primaryRequesterId: 'auditor-2' });
        expect(editBody(withoutFirst, row, [], { ...OFFERED, primaries: false })).toEqual({
            requesterIds: ['auditor-2'],
            expectedUpdatedAt: existing.updatedAt,
        });
    });

    it('says so when the request can no longer be edited', () => {
        swr.mockImplementation((key: string | null) =>
            key === '/audits/evidence-requests/r-1' ? { data: { ...existing, actions: { ...existing.actions, edit: false } } } : { data: undefined },
        );
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        expect(document.getElementById('evidence-request-form-unavailable')).not.toBeNull();
        expect(document.getElementById('evidence-request-form')).toBeNull();
    });
});
