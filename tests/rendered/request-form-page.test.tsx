/**
 * Infleqt Audit 4Uc (#6446; owner decisions 109-111) — the evidence-request
 * form on its own page, for creating and for editing.
 *
 *   • a new request picks its audit among the open ones, newest first, unless
 *     the person started from an audit, which is then fixed;
 *   • Save as draft sends nobody anything and returns to where the person
 *     started; "Add another" keeps the audit and the people and clears the rest;
 *   • Request with nobody to ask is refused before anything is sent;
 *   • editing fills the form from the request and saves with a PATCH;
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

const push = jest.fn();
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => push }));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/new',
    useSearchParams: () => new URLSearchParams(),
}));
const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => swr(key) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    // The workspace's edition (4Ul offers restrictions only in an audit firm's client workspace).
    useStoredEdition: () => undefined,
}));
const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => toast }));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1024, height: 768, isMobile: false, isDesktop: true }),
}));
// The people pickers as buttons that pick one fixed person.
jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: (props: { id: string; onChange: (ids: string[]) => void }) => (
        <button type="button" data-testid={props.id} onClick={() => props.onChange(['client-1'])} />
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

    it('started from an audit, keeps that audit fixed', () => {
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" />);
        expect(document.getElementById('evidence-request-audit-fixed')).toHaveTextContent('FY2026');
        expect(screen.queryByTestId('evidence-requests-new-audit')).toBeNull();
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
        actions: { edit: true, link: false, transitions: [] },
    };

    it('fills the form from the request and saves with a PATCH, then returns', async () => {
        swr.mockImplementation((key: string | null) =>
            key === '/audits/evidence-requests/r-1' ? { data: existing } : { data: key ? { id: 'a-1', title: 'FY2026', checklist: [] } : undefined },
        );
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" back="/t/acme/audits/requests/r-1" />);
        await waitFor(() => expect(title().value).toBe('Leaver list'));
        expect(document.getElementById('evidence-request-add-another')).toBeNull();
        fireEvent.change(title(), { target: { value: 'Leaver list, Q4' } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-save')!);
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/evidence-requests/r-1');
        expect(fetchMock.mock.calls[0][1].method).toBe('PATCH');
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ title: 'Leaver list, Q4', requesterIds: ['auditor-1'], requesteeIds: ['client-1'] });
        expect(push).toHaveBeenCalledWith('/t/acme/audits/requests/r-1');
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
