/**
 * THE ORGANIZATION'S SEATS SECTION OFFERS WHAT THE SEAT ROUTES TAKE, AND
 * ASKS BEFORE A SEAT IS RELEASED (Inflect Business P12.3a2; owner decision
 * 2026-12-19: a named seat per person per module).
 *
 *   1. Counts: each granted module shows the seats taken of the seats its
 *      plans buy (or that they are not counted) and the seats held for invitations; a module
 *      the organization was not granted is not shown, and with none granted
 *      the section renders nothing.
 *   2. "Seat" is offered only where the server would give one: the module in
 *      full use and a seat free. Otherwise the page says why.
 *   3. Giving a seat reads the server's people for that module, sends the
 *      module and the person picked, and reads the page again; a refusal is
 *      the server's sentence in the dialog, and an empty list says so.
 *   4. Releasing asks first, naming the module and the holder (or the
 *      invitation), sends nothing when cancelled, and otherwise posts to the
 *      seat's release route and reads the page again.
 */
import * as React from 'react';
import { render, screen, within, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.setTimeout(60_000);

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const resolve = (path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const make = (ns: string) => (key: string, params?: Record<string, unknown>) => {
        const v = resolve(`${ns}.${key}`);
        return typeof v === 'string'
            ? v.replace(/\{(\w+)\}/g, (m: string, name: string) => (params && name in params ? String(params[name]) : m))
            : key;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/acme/modules',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/org-context-provider', () => {
    const apiUrl = (path: string) => `/api/org/acme${path.startsWith('/') ? path : `/${path}`}`;
    return {
        useOrgApiUrl: () => apiUrl,
        useOrgContext: () => ({ orgName: 'Acme Group', orgSlug: 'acme' }),
    };
});

import { ModuleSeatsSection } from '@/app/org/[orgSlug]/(app)/modules/ModuleSeatsSection';
import type {
    ModuleSeatCandidates,
    OrgModuleSeatRow,
    OrgModuleSeatSummary,
    OrgModuleSeats,
} from '@/app-layer/usecases/module-seats';

type Words = Record<string, string>;
const EN = (
    require('../../messages/en.json') as {
        org: { modules: { seats: Words & { releaseConfirm: Words } } };
    }
).org.modules.seats;

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];

function stubFetch(answer: (call: Call) => { ok: boolean; body: unknown }): void {
    calls = [];
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
        calls.push(call);
        const a = answer(call);
        return { ok: a.ok, json: async () => a.body };
    }) as unknown as typeof fetch;
}

afterEach(() => {
    cleanup();
    mockRefresh.mockClear();
    delete (globalThis as { fetch?: unknown }).fetch;
});

function summary(over: Partial<OrgModuleSeatSummary> = {}): OrgModuleSeatSummary {
    return { module: 'CRM', granted: true, access: 'FULL', seats: 3, claimed: 1, reserved: 1, ...over };
}

const CLAIMED: OrgModuleSeatRow = {
    id: 'seat-1',
    module: 'CRM',
    state: 'CLAIMED',
    holder: { userId: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' },
    inviteId: null,
    reservedUntil: null,
    claimedAt: '2026-12-01T10:00:00.000Z',
};
const RESERVED: OrgModuleSeatRow = {
    id: 'seat-2',
    module: 'CRM',
    state: 'RESERVED',
    holder: null,
    inviteId: 'inv-1',
    reservedUntil: '2026-12-26T10:00:00.000Z',
    claimedAt: null,
};

function seats(over: Partial<OrgModuleSeats> = {}): OrgModuleSeats {
    return {
        modules: [summary(), summary({ module: 'ERP', granted: false, access: 'NONE', seats: null, claimed: 0, reserved: 0 })],
        seats: [CLAIMED, RESERVED],
        truncated: false,
        canManage: true,
        ...over,
    };
}

const CANDIDATES: ModuleSeatCandidates = {
    module: 'CRM',
    candidates: [
        { userId: 'u-boris', name: 'Boris Ivanov', email: 'boris@example.test' },
        { userId: 'u-cveta', name: null, email: 'cveta@example.test' },
    ],
    truncated: false,
};

describe('the organization seats section', () => {
    it('renders nothing when no module is granted', () => {
        const { container } = render(
            <ModuleSeatsSection seats={seats({ modules: [summary({ granted: false })], seats: [] })} />,
        );
        expect(container).toBeEmptyDOMElement();
    });

    it('shows each granted module with its count and seats, and leaves an ungranted one out', () => {
        render(<ModuleSeatsSection seats={seats()} />);
        expect(screen.getByTestId('org-module-seats')).toBeInTheDocument();
        expect(screen.queryByTestId('org-module-seats-ERP')).not.toBeInTheDocument();
        expect(screen.getByTestId('org-module-seats-CRM-count')).toHaveTextContent(
            'Seats taken: 1 of 3. Held for invitations: 1.',
        );
        const held = screen.getByTestId('org-module-seat-seat-1');
        expect(held).toHaveAttribute('data-state', 'CLAIMED');
        expect(held).toHaveTextContent('Ana Petrova');
        expect(held).toHaveTextContent('ana@example.test');
        const waiting = screen.getByTestId('org-module-seat-seat-2');
        expect(waiting).toHaveAttribute('data-state', 'RESERVED');
        expect(waiting.textContent).toMatch(/^Held for an invitation until /);
        expect(document.getElementById('org-module-seat-assign-CRM')).not.toBeNull();
    });

    it('says when seats are unlimited, and when none is taken', () => {
        render(
            <ModuleSeatsSection
                seats={seats({ modules: [summary({ seats: null, claimed: 0, reserved: 0 })], seats: [] })}
            />,
        );
        expect(screen.getByTestId('org-module-seats-CRM-count')).toHaveTextContent(
            'Seats taken: 0. The plan does not count them, so nobody needs one for now. Held for invitations: 0.',
        );
        expect(screen.getByTestId('org-module-seats-CRM-empty')).toHaveTextContent(EN.empty);
        expect(document.getElementById('org-module-seat-assign-CRM')).not.toBeNull();
    });

    it('offers no seat while the module is not in full use, and says why', () => {
        render(<ModuleSeatsSection seats={seats({ modules: [summary({ access: 'READ_ONLY', seats: null })] })} />);
        expect(document.getElementById('org-module-seat-assign-CRM')).toBeNull();
        expect(screen.getByTestId('org-module-seats-CRM-not-full')).toHaveTextContent(
            'Seats can be given while CRM is in full use.',
        );
    });

    // The server sends no number for a plan that is not in full use, whatever it counts.
    it.each([
        ['has lapsed or is suspended', 'READ_ONLY'],
        ['has ended', 'NONE'],
    ] as const)('does not call seats uncounted where the plan %s, on the page and in the question', async (_when, access) => {
        const user = userEvent.setup();
        render(<ModuleSeatsSection seats={seats({ modules: [summary({ access, seats: null })] })} />);
        expect(screen.getByTestId('org-module-seats-CRM-count').textContent).toBe('Seats taken: 1. Held for invitations: 1.');
        await user.click(document.getElementById('org-module-seat-release-seat-1')!);
        expect(await screen.findByRole('dialog')).toHaveTextContent(
            'CRM is not in full use now, so nothing changes for Ana Petrova yet. When it is again, Ana Petrova needs a seat if the plan counts them.',
        );
    });

    it('offers no seat when every seat is taken, and says so', () => {
        render(<ModuleSeatsSection seats={seats({ modules: [summary({ seats: 2 })] })} />);
        expect(document.getElementById('org-module-seat-assign-CRM')).toBeNull();
        expect(screen.getByTestId('org-module-seats-CRM-full')).toHaveTextContent(EN.allTaken);
    });

    it('gives a seat to the person picked from the server’s list, then reads the page again', async () => {
        stubFetch((call) =>
            call.method === 'GET'
                ? { ok: true, body: CANDIDATES }
                : { ok: true, body: { module: 'CRM', userId: 'u-boris', outcome: 'CLAIMED' } },
        );
        const user = userEvent.setup();
        render(<ModuleSeatsSection seats={seats()} />);
        await user.click(document.getElementById('org-module-seat-assign-CRM')!);

        const dialog = await screen.findByTestId('org-module-seat-dialog');
        expect(dialog).toHaveAttribute('data-module', 'CRM');
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0]).toEqual({ url: '/api/org/acme/module-seats/candidates?module=CRM', method: 'GET', body: undefined });
        expect(document.getElementById('org-module-seat-submit')).toBeDisabled();

        await user.click(document.getElementById('org-module-seat-person')!);
        await user.click(await screen.findByRole('option', { name: 'Boris Ivanov' }));
        await user.click(document.getElementById('org-module-seat-submit')!);

        await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
        expect(calls[1]).toEqual({
            url: '/api/org/acme/module-seats',
            method: 'POST',
            body: { module: 'CRM', userId: 'u-boris' },
        });
        await waitFor(() => expect(screen.queryByTestId('org-module-seat-dialog')).not.toBeInTheDocument());
    });

    it('shows the server’s refusal in the dialog and keeps it open', async () => {
        stubFetch((call) =>
            call.method === 'GET'
                ? { ok: true, body: CANDIDATES }
                : { ok: false, body: { error: { message: 'Every seat of CRM is taken.' } } },
        );
        const user = userEvent.setup();
        render(<ModuleSeatsSection seats={seats()} />);
        await user.click(document.getElementById('org-module-seat-assign-CRM')!);
        await user.click(document.getElementById('org-module-seat-person')!);
        await user.click(await screen.findByRole('option', { name: 'cveta@example.test' }));
        await user.click(document.getElementById('org-module-seat-submit')!);

        expect(await screen.findByTestId('org-module-seat-error')).toHaveTextContent('Every seat of CRM is taken.');
        expect(screen.getByTestId('org-module-seat-dialog')).toBeInTheDocument();
        expect(mockRefresh).not.toHaveBeenCalled();
    });

    it('says so when nobody can be given a seat, and when the people cannot be read', async () => {
        stubFetch(() => ({ ok: true, body: { module: 'CRM', candidates: [], truncated: false } }));
        const user = userEvent.setup();
        render(<ModuleSeatsSection seats={seats()} />);
        await user.click(document.getElementById('org-module-seat-assign-CRM')!);
        expect(await screen.findByTestId('org-module-seat-no-candidates')).toHaveTextContent(EN.candidatesEmpty);
        expect(document.getElementById('org-module-seat-person')).toBeNull();
        expect(document.getElementById('org-module-seat-submit')).toBeDisabled();
        cleanup();

        stubFetch(() => ({ ok: false, body: {} }));
        render(<ModuleSeatsSection seats={seats()} />);
        await user.click(document.getElementById('org-module-seat-assign-CRM')!);
        expect(await screen.findByTestId('org-module-seat-candidates-error')).toHaveTextContent(EN.candidatesFailed);
    });

    it('asks before releasing a held seat, sends nothing when cancelled, and otherwise releases it', async () => {
        stubFetch(() => ({ ok: true, body: { seatId: 'seat-1', outcome: 'RELEASED' } }));
        const user = userEvent.setup();
        render(<ModuleSeatsSection seats={seats()} />);

        await user.click(document.getElementById('org-module-seat-release-seat-1')!);
        let dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('Release a seat of CRM?');
        expect(dialog).toHaveTextContent('Ana Petrova loses CRM at once and keeps the rest of the product.');
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(calls).toHaveLength(0);

        await user.click(document.getElementById('org-module-seat-release-seat-1')!);
        dialog = await screen.findByRole('dialog');
        await user.click(within(dialog).getByRole('button', { name: EN.releaseConfirm.confirm }));
        await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
        expect(calls).toEqual([{ url: '/api/org/acme/module-seats/seat-1/release', method: 'POST', body: undefined }]);
    });

    it('does not say that somebody loses the module while its plan counts no seats', async () => {
        const user = userEvent.setup();
        render(<ModuleSeatsSection seats={seats({ modules: [summary({ seats: null })], seats: [CLAIMED] })} />);
        expect(screen.getByTestId('org-module-seats')).toHaveTextContent('Where a plan counts seats, each person who uses the module needs one.');
        await user.click(document.getElementById('org-module-seat-release-seat-1')!);
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('Ana Petrova keeps CRM for now, because the plan does not count seats.');
        expect(dialog).not.toHaveTextContent(/loses/);
    });

    it('names the invitation when releasing a reserved seat, and shows a refused release', async () => {
        stubFetch(() => ({ ok: false, body: { error: { message: 'That seat is no longer held.' } } }));
        const user = userEvent.setup();
        render(<ModuleSeatsSection seats={seats()} />);

        await user.click(document.getElementById('org-module-seat-release-seat-2')!);
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('The invitation no longer holds a seat of CRM.');
        await user.click(within(dialog).getByRole('button', { name: EN.releaseConfirm.confirm }));

        expect(await screen.findByTestId('org-module-seats-error')).toHaveTextContent('That seat is no longer held.');
        expect(mockRefresh).not.toHaveBeenCalled();
        expect(calls).toEqual([{ url: '/api/org/acme/module-seats/seat-2/release', method: 'POST', body: undefined }]);
    });
});
