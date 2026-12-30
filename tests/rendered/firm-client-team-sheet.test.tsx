/**
 * Infleqt Audit 1b — a client's Team panel, as it renders.
 *
 * - It lists the staff on the client and offers the firm's other staff.
 * - Assigning a staff member POSTs their id and moves them onto the team.
 * - Taking one off leaves the list at once but sends nothing until the undo
 *   window closes; Undo puts them back, and a refusal does too, with the
 *   server's sentence.
 * - The Clients table offers the panel only to a partner or manager.
 */
import * as React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.setTimeout(60_000);

type UndoInput = { action: () => Promise<unknown>; undoAction?: () => void; onError?: (e: unknown) => void };
const undoCalls: UndoInput[] = [];
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }), usePathname: () => '/org/firm/tenants' }));
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToastWithUndo: () => (input: UndoInput) => {
        undoCalls.push(input);
    },
}));
jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const resolve = (path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const make = (ns: string) => (key: string, params?: Record<string, unknown>) => {
        const v = resolve(`${ns}.${key}`);
        if (typeof v !== 'string') return key;
        return v.replace(/\{(\w+)\}/g, (_, k: string) => String(params?.[k] ?? `{${k}}`));
    };
    // Stable per namespace, as next-intl's own `t` is: the panel loads in an
    // effect keyed on it.
    const cache = new Map<string, ReturnType<typeof make>>();
    const stable = (ns: string) => {
        if (!cache.has(ns)) cache.set(ns, make(ns));
        return cache.get(ns)!;
    };
    return { useTranslations: (ns: string) => stable(ns), useLocale: () => 'en' };
});
let mockCanManage = true;
jest.mock('@/lib/org-context-provider', () => ({
    useOrgPermissions: () => ({ canManageMembers: mockCanManage, canCreateTenants: true }),
}));

import ClientTeamSheet from '@/app/org/[orgSlug]/(app)/tenants/ClientTeamSheet';
import { ClientsTable } from '@/app/org/[orgSlug]/(app)/tenants/ClientsTable';

const ALICE = { userId: 'u-alice', name: 'Alice Auditor', email: 'alice@firm.test' };
const BOB = { userId: 'u-bob', name: null, email: 'bob@firm.test' };
const BASE = '/api/org/firm/tenants/t-acme/team';

type Call = { url: string; method: string; body?: string };
let calls: Call[] = [];
/** What the person made in the client's workspace, as the server answers. */
let leaves: { status: number; body: unknown };
const NOTHING = { status: 200, body: { people: 1, skipped: 0, stops: [], staying: [] } };

function mockFetch(handler: (call: Call) => { status: number; body: unknown }) {
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const call = { url, method: init?.method ?? 'GET', body: init?.body as string | undefined };
        const asksWhatStops = url.includes('/members/leaver-access');
        if (!asksWhatStops) calls.push(call);
        const { status, body } = asksWhatStops ? leaves : handler(call);
        return {
            ok: status >= 200 && status < 300,
            status,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => body,
            text: async () => JSON.stringify(body),
        } as Response;
    });
}

function renderSheet() {
    return render(<ClientTeamSheet orgSlug="firm" tenantId="t-acme" clientName="Acme" onClose={() => {}} />);
}

beforeEach(() => {
    calls = [];
    leaves = NOTHING;
    undoCalls.length = 0;
    mockCanManage = true;
});
afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
});

describe('the Team panel', () => {
    it('lists the staff on the client', async () => {
        mockFetch(() => ({ status: 200, body: { tenantId: 't-acme', clientName: 'Acme', assigned: [ALICE], available: [BOB] } }));
        renderSheet();
        const list = await screen.findByTestId('client-team-assigned');
        expect(within(list).getByText('Alice Auditor')).toBeTruthy();
        expect(within(list).queryByText('bob@firm.test')).toBeNull();
        expect(calls[0]).toMatchObject({ url: BASE, method: 'GET' });
    });

    it('assigns the chosen staff member and moves them onto the team', async () => {
        mockFetch((c) =>
            c.method === 'POST'
                ? { status: 201, body: { assigned: true } }
                : { status: 200, body: { tenantId: 't-acme', clientName: 'Acme', assigned: [], available: [BOB] } },
        );
        const user = userEvent.setup();
        renderSheet();
        expect(await screen.findByTestId('client-team-none')).toBeTruthy();
        const assign = screen.getByTestId('client-team-assign') as HTMLButtonElement;
        expect(assign.disabled).toBe(true);
        await user.click(screen.getByRole('combobox', { name: 'Add a staff member' }));
        await user.click(await screen.findByRole('option', { name: /bob@firm\.test/ }));
        await user.click(assign);
        await waitFor(() => expect(screen.getByTestId('client-team-assigned')).toBeTruthy());
        expect(calls.find((c) => c.method === 'POST')).toEqual({ url: BASE, method: 'POST', body: JSON.stringify({ userId: 'u-bob' }) });
        expect(screen.getByTestId('client-team-no-staff')).toBeTruthy();
    });

    it('takes a staff member off at once, and sends the removal only when the window closes', async () => {
        mockFetch((c) =>
            c.method === 'DELETE'
                ? { status: 200, body: { removed: true } }
                : { status: 200, body: { tenantId: 'acme', clientName: 'Acme', assigned: [ALICE], available: [] } },
        );
        const user = userEvent.setup();
        renderSheet();
        await user.click(await screen.findByTestId('client-team-remove-u-alice'));
        expect(screen.getByTestId('client-team-none')).toBeTruthy();
        expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
        expect(undoCalls).toHaveLength(1);
        await undoCalls[0].action();
        expect(calls.find((c) => c.method === 'DELETE')?.url).toBe(`${BASE}?userId=u-alice`);
    });

    it('says first what stops there, when something does or it cannot be read', async () => {
        mockFetch(() => ({ status: 200, body: { tenantId: 't-acme', clientName: 'Acme', assigned: [ALICE], available: [] } }));
        const user = userEvent.setup();
        renderSheet();
        for (const [answer, says] of [
            [{ status: 200, body: { people: 1, skipped: 0, stops: [{ kind: 'AUDIT_PACK_LINK', count: 1, items: [{ name: 'Year end', hint: null, workspace: null, lastUsedAt: null, makerUnknown: false }] }], staying: [] } }, 'Year end'],
            [{ status: 500, body: { error: { code: 'INTERNAL', message: 'no' } } }, 'We could not check'],
        ] as const) {
            leaves = answer;
            await user.click(await screen.findByTestId('client-team-remove-u-alice'));
            expect((await screen.findAllByText('Remove Alice Auditor from Acme?')).length).toBeGreaterThan(0);
            expect(await screen.findByText(new RegExp(says))).toBeTruthy();
            expect(undoCalls).toHaveLength(0);
            await user.click(screen.getByRole('button', { name: 'Cancel' }));
        }
        leaves = { status: 200, body: { people: 1, skipped: 0, stops: [{ kind: 'API_KEY', count: 1, items: [{ name: 'Backup', hint: null, workspace: null, lastUsedAt: null, makerUnknown: false }] }], staying: [] } };
        await user.click(await screen.findByTestId('client-team-remove-u-alice'));
        await screen.findByText(/Backup/);
        await user.click(screen.getByRole('button', { name: 'Remove' }));
        expect(undoCalls).toHaveLength(1);
        expect(screen.getByTestId('client-team-none')).toBeTruthy();
    });

    it('Undo puts the staff member back, and so does a refusal, with the server’s sentence', async () => {
        mockFetch(() => ({ status: 200, body: { tenantId: 't-acme', clientName: 'Acme', assigned: [ALICE], available: [] } }));
        const user = userEvent.setup();
        renderSheet();
        await user.click(await screen.findByTestId('client-team-remove-u-alice'));
        React.act(() => undoCalls[0].undoAction?.());
        expect(within(screen.getByTestId('client-team-assigned')).getByText('Alice Auditor')).toBeTruthy();

        await user.click(screen.getByTestId('client-team-remove-u-alice'));
        const { ApiClientError } = jest.requireActual('@/lib/api-client') as typeof import('@/lib/api-client');
        React.act(() =>
            undoCalls[1].onError?.(new ApiClientError('x', 'NOT_FOUND', 404, undefined, undefined, 'That person is not assigned to this client.')),
        );
        expect(within(screen.getByTestId('client-team-assigned')).getByText('Alice Auditor')).toBeTruthy();
        expect(screen.getByText('That person is not assigned to this client.')).toBeTruthy();
    });
});

describe('the Clients table', () => {
    const rows = [
        { tenantId: 't-acme', name: 'Acme', slug: 'acme', financialYearEnd: null, createdAt: new Date('2026-01-01').toISOString() },
    ] as never;

    it('offers a Team action to a partner or manager', () => {
        render(<ClientsTable rows={rows} truncated={false} orgSlug="firm" />);
        expect(screen.getByTestId('org-client-team-t-acme')).toBeTruthy();
    });

    it('offers none to a staff member', () => {
        mockCanManage = false;
        render(<ClientsTable rows={rows} truncated={false} orgSlug="firm" />);
        expect(screen.queryByTestId('org-client-team-t-acme')).toBeNull();
    });
});
