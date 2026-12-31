/**
 * The vendor page's Client controls tab (#6017).
 *
 *   - Without `vendors.edit` there is no add, edit or remove.
 *   - An unlinked row says "Not linked"; a row whose control was deleted says
 *     "Control deleted"; the summary counts only live links.
 *   - With nothing recorded the tab shows the empty state, never a summary
 *     that could read as "all covered".
 *   - A refused save keeps the form and what was typed, and shows the reason.
 */
import * as React from 'react';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.setTimeout(60_000);
configure({ asyncUtilTimeout: 10_000 });

jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (p: string) => `/api/t/acme${p.startsWith('/') ? p : `/${p}`}`;
    const href = (p: string) => `/t/acme${p}`;
    return {
        useTenantApiUrl: () => apiUrl,
        useTenantHref: () => href,
    };
});

const mockToastError = jest.fn();
const mockUndo = jest.fn();
jest.mock('@/components/ui/hooks', () => {
    const toast = { error: (...a: unknown[]) => mockToastError(...a), success: jest.fn(), info: jest.fn(), warning: jest.fn() };
    return {
        ...jest.requireActual('@/components/ui/hooks'),
        useToast: () => toast,
        useToastWithUndo: () => mockUndo,
    };
});

jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return {
        useRouter: () => router,
        usePathname: () => '/t/acme/vendors/v1',
        useSearchParams: () => new URLSearchParams('tab=client-controls'),
        useParams: () => ({ tenantSlug: 'acme', vendorId: 'v1' }),
    };
});

// The picker fetches its candidates; a plain input stands in for it.
jest.mock('@/components/ui/entity-picker', () => ({
    EntityPicker: ({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) => (
        <input data-testid={id} value={value} onChange={(e) => onChange(e.target.value)} />
    ),
}));

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const walk = (root: unknown, path: string) =>
        path.split('.').reduce(
            (o: unknown, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const cache = new Map<string, unknown>();
    const make = (ns: string) => {
        const t = (key: string, params?: Record<string, unknown>) => {
            const v = walk(walk(en, ns), key);
            if (typeof v !== 'string') return key;
            let s = v;
            if (params) for (const [p, val] of Object.entries(params)) s = s.split(`{${p}}`).join(String(val));
            return s;
        };
        t.rich = (key: string) => walk(walk(en, ns), key) ?? key;
        t.has = (key: string) => typeof walk(walk(en, ns), key) === 'string';
        return t;
    };
    return {
        useTranslations: (ns: string) => {
            if (!cache.has(ns)) cache.set(ns, make(ns));
            return cache.get(ns);
        },
        useLocale: () => 'en',
        useFormatter: () => ({ dateTime: (d: Date) => d.toISOString(), number: (n: number) => String(n) }),
    };
});

import { holdRemovals } from '@/lib/hooks/pending-removals';
import { VendorClientControlsPanel } from '@/app/t/[tenantSlug]/(app)/vendors/[vendorId]/_components/VendorClientControlsPanel';

const ROWS = [
    {
        id: 'cc-1',
        reference: 'CUEC 1',
        description: 'Review user access each quarter',
        createdAt: '2026-12-01T00:00:00.000Z',
        document: { id: 'd-1', title: 'FY26 report', type: 'SOC1_TYPE2' },
        control: { id: 'c-1', code: 'AC-1', name: 'Access review', status: 'IMPLEMENTED' },
        controlDeleted: false,
    },
    {
        id: 'cc-2',
        reference: 'CUEC 2',
        description: 'Notify the vendor of leavers',
        createdAt: '2026-12-01T00:00:00.000Z',
        document: null,
        control: null,
        controlDeleted: false,
    },
    {
        id: 'cc-3',
        reference: 'CUEC 3',
        description: 'Protect the API keys issued to you',
        createdAt: '2026-12-01T00:00:00.000Z',
        document: null,
        control: null,
        controlDeleted: true,
    },
];

let listBody: unknown;
let postStatus = 201;
let postBody: unknown = {};

function json(status: number, body: unknown) {
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
}

beforeEach(() => {
    mockToastError.mockReset();
    mockUndo.mockReset();
    listBody = { rows: ROWS, summary: { total: 3, linked: 1, truncated: false } };
    postStatus = 201;
    postBody = {};
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn((input: string, init?: RequestInit) => {
        if (input.endsWith('/client-controls') && (!init || !init.method || init.method === 'GET')) {
            return json(200, listBody);
        }
        if (input.endsWith('/client-controls') && init?.method === 'POST') return json(postStatus, postBody);
        if (input.endsWith('/documents')) {
            return json(200, [
                { id: 'd-1', type: 'SOC1_TYPE2', title: 'FY26 report' },
                { id: 'd-2', type: 'BRIDGE_LETTER', title: 'Bridge' },
            ]);
        }
        return json(404, {});
    });
});

describe('VendorClientControlsPanel', () => {
    it('shows the summary, links a live control, and badges unlinked and deleted ones', async () => {
        render(<VendorClientControlsPanel tenantSlug="acme" vendorId="v1" canWrite />);
        expect(await screen.findByText('1 of 3 linked to one of your controls')).toBeTruthy();
        expect(screen.getByText('AC-1 — Access review').closest('a')?.getAttribute('href')).toBe('/t/acme/controls/c-1');
        expect(screen.getByText('Not linked')).toBeTruthy();
        expect(screen.getByText('Control deleted')).toBeTruthy();
    });

    it('offers no add, edit or remove without vendors.edit', async () => {
        render(<VendorClientControlsPanel tenantSlug="acme" vendorId="v1" canWrite={false} />);
        await screen.findByText('1 of 3 linked to one of your controls');
        expect(document.getElementById('add-client-control-btn')).toBeNull();
        expect(screen.queryByText('Edit')).toBeNull();
        expect(screen.queryByText('Remove')).toBeNull();
    });

    it('shows the empty state, and no summary, when nothing is recorded', async () => {
        listBody = { rows: [], summary: { total: 0, linked: 0, truncated: false } };
        render(<VendorClientControlsPanel tenantSlug="acme" vendorId="v1" canWrite />);
        expect(await screen.findByText('No client-side controls recorded')).toBeTruthy();
        expect(document.getElementById('vendor-client-controls-summary')).toBeNull();
    });

    it('removes through the undo toast', async () => {
        render(<VendorClientControlsPanel tenantSlug="acme" vendorId="v1" canWrite />);
        await screen.findByText('1 of 3 linked to one of your controls');
        fireEvent.click(screen.getByLabelText('Remove client-side control CUEC 2'));
        expect(mockUndo).toHaveBeenCalledTimes(1);
        // The toast is a double here; what it would hold while it is open is held by hand.
        let letGo = () => {};
        act(() => void (letGo = holdRemovals(mockUndo.mock.calls[0][0].removedFrom)));
        expect(screen.queryByText('Notify the vendor of leavers')).toBeNull();
        expect(screen.getByText('1 of 2 linked to one of your controls')).toBeTruthy();
        act(letGo);
        expect(screen.getByText('Notify the vendor of leavers')).toBeTruthy();
    });

    it('keeps the form and what was typed when a save is refused', async () => {
        postStatus = 400;
        postBody = { error: { message: 'Only a SOC 1 or SOC 2 report lists client-side controls.' } };
        render(<VendorClientControlsPanel tenantSlug="acme" vendorId="v1" canWrite />);
        await screen.findByText('1 of 3 linked to one of your controls');
        fireEvent.click(document.getElementById('add-client-control-btn')!);
        const description = (await waitFor(() => {
            const el = document.getElementById('client-control-description');
            if (!el) throw new Error('form not open');
            return el;
        })) as HTMLTextAreaElement;
        fireEvent.change(description, { target: { value: 'Rotate shared keys' } });
        fireEvent.click(document.getElementById('client-control-save')!);
        expect(await screen.findByText('Only a SOC 1 or SOC 2 report lists client-side controls.')).toBeTruthy();
        expect((document.getElementById('client-control-description') as HTMLTextAreaElement).value).toBe(
            'Rotate shared keys',
        );
    });
});
