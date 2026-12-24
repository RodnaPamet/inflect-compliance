/**
 * Infleqt Audit 4Ui (#6452) — a primary owner among a request's requesters
 * and a primary requestee among its requestees (owner decisions 132-135), on
 * the screens.
 *
 *   - the request page lists each side primary first and marks the primary;
 *     "Make primary" is offered beside the others only where a handler is
 *     given (the firm's page, to whoever may edit), never on the client's;
 *   - the form offers each side's primary once there is a choice, sends the
 *     one chosen, and leaves the request's own alone when editing;
 *   - the list filters by primary owner and primary requestee.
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
    usePathname: () => '/t/acme/audits/requests/r-1/edit',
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
// The people pickers as buttons: a list picker leaves its people as they are,
// a primary picker chooses the side's other person.
jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: (props: { id: string; multiple?: boolean; selectedIds?: string[]; onChange: (v: unknown) => void }) => (
        <button
            type="button"
            data-testid={props.id}
            onClick={() => (props.multiple ? props.onChange(props.selectedIds ?? []) : props.onChange('client-1'))}
        />
    ),
}));
jest.mock('@/components/ui/combobox', () => ({ Combobox: () => null }));

import { RequestPeople, primaryFirst } from '@/components/evidence-requests/RequestPeople';
import { RequestFormPage, effectivePrimary } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormPage';
import { filterRequests, primaryOf, rowPrimaries } from '@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import en from '../../messages/en.json';

const m = en.requestPeople;
const SIDE = [
    { id: 'client-1', name: 'Ben', primary: false },
    { id: 'client-2', name: 'Cleo', primary: true },
];

afterEach(cleanup);
beforeEach(() => jest.clearAllMocks());

describe('the request page’s people', () => {
    it('lists the primary first and marks it', () => {
        render(<RequestPeople people={SIDE} idPrefix="side" />);
        const names = Array.from(document.querySelectorAll('#side > li')).map((li) => li.id);
        expect(names).toEqual(['side-client-2', 'side-client-1']);
        expect(document.getElementById('side-client-2-primary')?.textContent).toBe(m.primary);
        expect(document.getElementById('side-client-1-primary')).toBeNull();
    });

    it('offers nothing to change without a handler: the client’s page', () => {
        render(<RequestPeople people={SIDE} idPrefix="side" />);
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('offers "Make primary" beside the others only, and hands over the person', () => {
        const onMakePrimary = jest.fn();
        render(<RequestPeople people={SIDE} idPrefix="side" onMakePrimary={onMakePrimary} />);
        expect(document.getElementById('side-client-2-make-primary')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: m.makePrimary.replace('{name}', 'Ben') }));
        expect(onMakePrimary).toHaveBeenCalledWith(SIDE[0]);
    });

    it('says nobody on an empty side', () => {
        render(<RequestPeople people={[]} idPrefix="side" />);
        expect(screen.getByText(m.nobody)).toBeTruthy();
    });

    it('orders a side primary first and keeps the rest in their order', () => {
        expect(primaryFirst([{ id: 'a', name: null }, { id: 'b', name: null, primary: true }, { id: 'c', name: null }]).map((p) => p.id)).toEqual([
            'b',
            'a',
            'c',
        ]);
    });
});

describe('the form', () => {
    it('sends the chosen primary while it is on the side, else the side’s first', () => {
        expect(effectivePrimary('b', ['a', 'b'])).toBe('b');
        expect(effectivePrimary('gone', ['a', 'b'])).toBe('a');
        expect(effectivePrimary('', [])).toBeNull();
    });

    const existing = {
        id: 'r-1',
        auditId: 'a-1',
        auditTitle: 'FY2026',
        label: 'R-1',
        title: 'Leaver list',
        description: null,
        dueDate: null,
        requesters: [{ id: 'auditor-1', name: 'Ana', primary: true }],
        requestees: SIDE.slice().reverse(),
        checklistItem: null,
        actions: { edit: true, link: false, transitions: [] },
    };

    function renderEdit() {
        swr.mockImplementation((key: string | null) =>
            key === '/audits/evidence-requests/r-1' ? { data: existing, mutate: jest.fn() } : { data: key ? { id: 'a-1', title: 'FY2026', checklist: [] } : undefined },
        );
        const fetchMock: jest.Mock = jest.fn(async () => ({ ok: true, json: async () => existing }));
        (global as unknown as { fetch: unknown }).fetch = fetchMock;
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" back="/t/acme/audits/requests/r-1" />);
        return fetchMock;
    }

    const save = async () =>
        act(async () => {
            fireEvent.click(document.getElementById('evidence-request-save')!);
        });

    it('keeps the request’s own primaries when editing', async () => {
        const fetchMock = renderEdit();
        await waitFor(() => expect((document.getElementById('evidence-request-title') as HTMLInputElement).value).toBe('Leaver list'));
        // One requester: no choice to make there; two requestees: a choice.
        expect(screen.queryByTestId('evidence-request-primary-requester')).toBeNull();
        expect(screen.getByTestId('evidence-request-primary-requestee')).toBeTruthy();
        fireEvent.change(document.getElementById('evidence-request-title')!, { target: { value: 'Leaver list 2026' } });
        await save();
        // An edit sends what changed (4UH), so a primary nobody moved is not sent.
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ title: 'Leaver list 2026' });
    });

    it('sends the primary chosen in the form', async () => {
        const fetchMock = renderEdit();
        await waitFor(() => expect(screen.getByTestId('evidence-request-primary-requestee')).toBeTruthy());
        fireEvent.click(screen.getByTestId('evidence-request-primary-requestee'));
        await save();
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ primaryRequesteeId: 'client-1' });
    });
});

describe('the list', () => {
    const row = (id: string, owner: string, requestee: string | null): EvidenceRequestRow =>
        ({
            id,
            auditId: 'a-1',
            auditTitle: 'FY2026',
            label: id,
            title: id,
            description: null,
            status: 'OPEN',
            overdue: false,
            requesters: [
                { id: 'helper', name: 'Helper', primary: false },
                { id: owner, name: owner.toUpperCase(), primary: true },
            ],
            requestees: requestee ? [{ id: requestee, name: requestee.toUpperCase(), primary: true }] : [],
            evidence: [],
        }) as unknown as EvidenceRequestRow;
    const rows = [row('r-1', 'ana', 'ben'), row('r-2', 'dan', 'cleo'), row('r-3', 'ana', null)];

    it('takes a side’s primary as the one marked', () => {
        expect(primaryOf(rows[0].requesters)?.id).toBe('ana');
        expect(primaryOf([])).toBeUndefined();
    });

    it('offers the primary owners and requestees the rows carry, each once, by name', () => {
        expect(rowPrimaries(rows, 'Someone')).toEqual({
            owners: [
                { id: 'ana', name: 'ANA' },
                { id: 'dan', name: 'DAN' },
            ],
            requestees: [
                { id: 'ben', name: 'BEN' },
                { id: 'cleo', name: 'CLEO' },
            ],
        });
    });

    it('filters by primary owner and by primary requestee, never by the others on a side', () => {
        expect(filterRequests(rows, { owner: ['ana'] }, '', 'me').map((r) => r.id)).toEqual(['r-1', 'r-3']);
        expect(filterRequests(rows, { requestee: ['cleo'] }, '', 'me').map((r) => r.id)).toEqual(['r-2']);
        expect(filterRequests(rows, { owner: ['helper'] }, '', 'me')).toEqual([]);
    });
});
