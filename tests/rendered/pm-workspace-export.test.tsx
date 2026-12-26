/**
 * The PM module's settings, Export everything (Islestone module 8.3a), in English and
 * Bulgarian: what an export holds and leaves out, the button that asks for one and why it
 * does not when it does not, each export with its files or what became of it, read again
 * while one is under way, and nothing read while the deployment lets no export out.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/export',
    useSearchParams: () => new URLSearchParams(),
}));

import { EXPORT_POLL_MS, WorkspaceExport } from '@/components/pm/settings/WorkspaceExport';
import type { WorkspaceExportData, WorkspaceExportsData } from '@/lib/pm/export/types';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

const MB = 1_048_576;
const one = (id: string, more: Partial<WorkspaceExportData>): WorkspaceExportData => ({
    id,
    status: 'READY',
    requestedByName: 'Ana',
    requestedAt: '2027-03-01T09:00:00.000Z',
    finishedAt: '2027-03-01T09:04:00.000Z',
    keptUntil: null,
    failure: null,
    records: 0,
    parts: [],
    ...more,
});
const EVERY: WorkspaceExportsData = {
    keptDays: 7,
    wait: { reason: 'DAILY', until: '2027-03-06T09:00:00.000Z' },
    exports: [
        one('e5', { records: 81_234, keptUntil: '2027-03-12T09:04:00.000Z', parts: [{ number: 1, byteCount: 6 * MB }, { number: 2, byteCount: MB }] }),
        one('e4', { status: 'FAILED', failure: 'NOT_ALLOWED', requestedByName: null }),
        one('e3', { status: 'FAILED', failure: 'GAVE_UP' }),
        one('e2', { status: 'FAILED', failure: 'STOPPED' }),
        one('e1', { status: 'EXPIRED', records: 1 }),
    ],
};
const NONE: WorkspaceExportsData = { exports: [], wait: null, keptDays: 7 };
const UNDER_WAY: WorkspaceExportsData = { exports: [one('e6', { status: 'RUNNING', finishedAt: null, records: 400 })], wait: { reason: 'UNDER_WAY', until: null }, keptDays: 7 };

/** Each GET answers the next of `lists`, the last one from then on. */
function installFetch(lists: WorkspaceExportsData[], post: { status: number; body: unknown } = { status: 202, body: { id: 'e6' } }): string[] {
    const calls: string[] = [];
    let read = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${path}`);
        const { status, body } = method === 'POST' ? post : { status: 200, body: lists[Math.min(read++, lists.length - 1)] };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

function renderPage(open = true) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'OWNER',
                    membershipRole: 'OWNER',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                    appPermissions: getPermissionsForRole('OWNER'),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <main>
                    <WorkspaceExport open={open} />
                </main>
            </TenantProvider>
        </SWRConfig>,
    );
}

beforeEach(() => {
    mockLocale = 'en';
});
afterEach(() => {
    jest.useRealTimers();
});

describe('settings, Export everything', () => {
    it('says what an export holds and leaves out, and offers one', async () => {
        installFetch([NONE]);
        const { container } = renderPage();
        expect(screen.getByRole('heading', { level: 1, name: 'Export everything' })).toBeInTheDocument();
        expect(screen.getByText(/leaves out what was deleted, what belongs to one person alone/)).toBeInTheDocument();
        expect(screen.getByText(/Attached files are listed, not included/)).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: 'Make an export' })).toBeEnabled();
        expect(screen.getByText('No export has been made yet.')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('lists every export with its files, or with what became of it', async () => {
        installFetch([EVERY]);
        const { container } = renderPage();
        const links = await screen.findAllByRole('link', { name: /^Download file/ });
        expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
            ['Download file 1 of 2 (6.0 MB)', '/api/t/acme/pm/exports/e5/parts/1'],
            ['Download file 2 of 2 (1.0 MB)', '/api/t/acme/pm/exports/e5/parts/2'],
        ]);
        expect(screen.getByText(/^81,?234 records\. The files are deleted on /)).toBeInTheDocument();
        expect(screen.getByText(/may no longer export this workspace/)).toBeInTheDocument();
        expect(screen.getByText(/failed several times in a row/)).toBeInTheDocument();
        expect(screen.getByText(/not finished in time/)).toBeInTheDocument();
        expect(screen.getByText('1 record. Files are deleted after 7 days.')).toBeInTheDocument();
        // Somebody who left has no name here, and no hole in its place.
        expect(screen.getAllByText(/asked for by Ana$/)).toHaveLength(4);
        expect(screen.getByRole('button', { name: 'Make an export' })).toBeDisabled();
        expect(screen.getByRole('status')).toHaveTextContent(/^One export can be made a day\. The next one can be asked for from /);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('asks for one, then reads again until it is made', async () => {
        jest.useFakeTimers();
        const calls = installFetch([NONE, UNDER_WAY, UNDER_WAY, EVERY]);
        renderPage();
        const button = await screen.findByRole('button', { name: 'Make an export' });
        fireEvent.click(button);
        await screen.findByText('400 records so far.');
        expect(calls).toEqual(['GET /pm/exports', 'POST /pm/exports', 'GET /pm/exports']);
        expect(button).toBeDisabled();
        expect(screen.getByRole('status')).toHaveTextContent('An export is being made. This page updates by itself.');
        await act(async () => void (await jest.advanceTimersByTimeAsync(2 * EXPORT_POLL_MS)));
        await waitFor(() => expect(screen.getAllByRole('link', { name: /^Download file/ })).toHaveLength(2));
        const read = calls.length;
        await act(async () => void (await jest.advanceTimersByTimeAsync(5 * EXPORT_POLL_MS)));
        expect(calls).toHaveLength(read);
    });

    it('shows why one was refused, and reads the list again', async () => {
        const calls = installFetch([NONE, UNDER_WAY], { status: 409, body: { error: { code: 'CONFLICT', message: 'An export is already being made.', details: { reason: 'EXPORT_UNDER_WAY' } } } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Make an export' }));
        expect(await screen.findByText('An export is already being made.')).toBeInTheDocument();
        await waitFor(() => expect(calls).toEqual(['GET /pm/exports', 'POST /pm/exports', 'GET /pm/exports']));
    });

    it('reads nothing while the deployment lets no export out', async () => {
        const calls = installFetch([NONE]);
        const { container } = renderPage(false);
        expect(screen.getByText(/Exports are not switched on for this deployment/)).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        expect(calls).toEqual([]);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('reads in Bulgarian', async () => {
        mockLocale = 'bg';
        installFetch([EVERY]);
        const { container } = renderPage();
        expect(await screen.findByRole('heading', { level: 1, name: 'Експортиране на всичко' })).toBeInTheDocument();
        expect(await screen.findAllByRole('link', { name: /2 \(6,0 MB\)|2 \(1,0 MB\)/ })).toHaveLength(2);
        expect(container.textContent).not.toMatch(/modules\.pm|\{|[A-Z]{4,}_/);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('folds on a phone: every row of controls wraps, and a file is a finger’s size', async () => {
        installFetch([EVERY]);
        renderPage();
        const link = (await screen.findAllByRole('link', { name: /^Download file/ }))[0]!;
        expect(link).toHaveClass('min-h-11');
        expect(link.closest('ul')).toHaveClass('flex-wrap');
        expect(screen.getByTestId('pm-export-list').querySelectorAll('[class*="min-w-["], [class*="w-["], table')).toHaveLength(0);
    });
});
