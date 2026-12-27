/**
 * A withdrawn module never comes back on screen from a cache (Inflect
 * Business P01.2, the regression for "a hidden module remains visible").
 *
 * The client router and the browser's back-forward cache can both put a
 * module page back with no server render. `ModuleFrame` trusts its content
 * only on the render the server just made (a fresh `renderId`); a restored
 * copy stays hidden until the module's access route answers, and a refusal
 * hides it, forgets what the browser kept for the module and returns to the
 * dashboard. The withdrawn-access case is the ERP trial balance: a page that
 * carries figures, so the one whose reappearance would matter.
 */
import * as React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() };
let mockPathname = '/t/acme/erp/ledger';
let mockSearch = 'currency=EUR';
jest.mock('next/navigation', () => ({
    usePathname: () => mockPathname,
    useSearchParams: () => new URLSearchParams(mockSearch),
    useRouter: () => mockRouter,
}));
jest.mock('next-intl', () => ({
    useTranslations: (ns?: string) => (key: string) => (ns ? `${ns}.${key}` : key),
}));

import { ModuleFrame, resetShownModuleRenders } from '@/components/modules/ModuleFrame';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';
import { getPermissionsForRole } from '@/lib/permissions';
import { moduleLocationKey } from '@/lib/modules/navigation';
import { recentsStorageKey } from '@/lib/palette/recents';

import { makeRequestContext } from '../helpers/make-context';

const TENANT: TenantContextValue = {
    userId: 'user-1',
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    role: 'OWNER',
    membershipRole: 'OWNER',
    permissions: makeRequestContext('OWNER').permissions,
    appPermissions: getPermissionsForRole('OWNER'),
    modules: { processCanvas: false, erp: true },
};

const fetchMock = jest.fn();

function mount(renderId: string) {
    return render(
        <TenantProvider value={TENANT}>
            <ModuleFrame module="ERP" renderId={renderId}>
                <h1 data-testid="trial-balance">Trial balance 135,100.00</h1>
            </ModuleFrame>
        </TenantProvider>,
    );
}

/** The access route's answer (jsdom has no `Response`; the frame reads `ok` and `status` only). */
function answer(status: number) {
    fetchMock.mockResolvedValueOnce({
        ok: status >= 200 && status < 300,
        status,
        json: async () => (status === 200 ? { module: 'ERP' } : { error: 'not_found' }),
    });
}

function seedRememberedState() {
    window.sessionStorage.setItem(moduleLocationKey('acme', 'user-1', 'ERP'), '/t/acme/erp/ledger?currency=EUR');
    window.localStorage.setItem(
        recentsStorageKey('acme', 'user-1'),
        JSON.stringify({
            version: 1,
            items: [
                { type: 'control', id: 'erp', title: 'Trial balance', href: '/t/acme/erp/ledger', iconKey: 'shield-check', lastVisitedAt: 2 },
                { type: 'control', id: 'c1', title: 'Access control', href: '/t/acme/controls/c1', iconKey: 'shield-check', lastVisitedAt: 1 },
            ],
        }),
    );
}

beforeAll(() => {
    (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
});
beforeEach(() => {
    resetShownModuleRenders();
    fetchMock.mockReset();
    Object.values(mockRouter).forEach((f) => f.mockReset());
    mockPathname = '/t/acme/erp/ledger';
    mockSearch = 'currency=EUR';
    window.sessionStorage.clear();
    window.localStorage.clear();
});
afterEach(() => cleanup());

describe('the render the server just made', () => {
    it('is shown at once, asks nothing, and remembers where the person is', async () => {
        mount('render-1');
        expect(screen.getByTestId('trial-balance')).toBeTruthy();
        expect(fetchMock).not.toHaveBeenCalled();
        await waitFor(() =>
            expect(window.sessionStorage.getItem(moduleLocationKey('acme', 'user-1', 'ERP'))).toBe('/t/acme/erp/ledger?currency=EUR'),
        );
    });
});

describe('a copy restored from the client router cache', () => {
    it('stays hidden until the access route confirms, then shows', async () => {
        mount('render-1');
        cleanup();
        answer(200);
        mount('render-1');
        expect(screen.queryByTestId('trial-balance')).toBeNull();
        expect(screen.getByTestId('module-frame-checking')).toBeTruthy();
        await waitFor(() => expect(screen.getByTestId('trial-balance')).toBeTruthy());
        expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/erp/access', expect.objectContaining({ cache: 'no-store' }));
    });

    it('withdrawn access: never shows the figures, forgets the module and returns to the dashboard', async () => {
        mount('render-1');
        cleanup();
        seedRememberedState();
        answer(404);
        mount('render-1');
        expect(screen.queryByTestId('trial-balance')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('module-frame-refused')).toBeTruthy());
        expect(screen.queryByTestId('trial-balance')).toBeNull();
        expect(mockRouter.refresh).toHaveBeenCalled();
        expect(mockRouter.replace).toHaveBeenCalledWith('/t/acme/dashboard?notice=module-closed');
        expect(window.sessionStorage.getItem(moduleLocationKey('acme', 'user-1', 'ERP'))).toBeNull();
        const recents = window.localStorage.getItem(recentsStorageKey('acme', 'user-1')) ?? '';
        expect(recents).not.toContain('/erp/');
        expect(recents).toContain('/t/acme/controls/c1');
    });

    it('a network failure keeps the content hidden and offers a retry, never the figures', async () => {
        mount('render-1');
        cleanup();
        fetchMock.mockRejectedValueOnce(new TypeError('offline'));
        mount('render-1');
        await waitFor(() => expect(screen.getByTestId('module-frame-unconfirmed')).toBeTruthy());
        expect(screen.queryByTestId('trial-balance')).toBeNull();
        expect(mockRouter.replace).not.toHaveBeenCalled();
    });

    it('a server error is unconfirmed, not a refusal and not a pass', async () => {
        mount('render-1');
        cleanup();
        answer(500);
        mount('render-1');
        await waitFor(() => expect(screen.getByTestId('module-frame-unconfirmed')).toBeTruthy());
        expect(screen.queryByTestId('trial-balance')).toBeNull();
    });
});

describe('a page restored from the back-forward cache', () => {
    it('is hidden and asked again; a refusal keeps it hidden', async () => {
        mount('render-1');
        expect(screen.getByTestId('trial-balance')).toBeTruthy();
        answer(403);
        act(() => {
            const ev = new Event('pageshow') as Event & { persisted?: boolean };
            Object.defineProperty(ev, 'persisted', { value: true });
            window.dispatchEvent(ev);
        });
        expect(screen.queryByTestId('trial-balance')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('module-frame-refused')).toBeTruthy());
        expect(mockRouter.replace).toHaveBeenCalledWith('/t/acme/dashboard?notice=module-closed');
    });

    it('an ordinary pageshow (not from the cache) asks nothing', () => {
        mount('render-1');
        act(() => {
            window.dispatchEvent(new Event('pageshow'));
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByTestId('trial-balance')).toBeTruthy();
    });
});

describe('a tab coming back into view', () => {
    it('asks in the background and hides the content when the module was withdrawn meanwhile', async () => {
        mount('render-1');
        answer(404);
        act(() => {
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await waitFor(() => expect(screen.getByTestId('module-frame-refused')).toBeTruthy());
        expect(screen.queryByTestId('trial-balance')).toBeNull();
    });

    it('keeps showing the content when the background check cannot reach the server', async () => {
        mount('render-1');
        fetchMock.mockRejectedValueOnce(new TypeError('offline'));
        act(() => {
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(screen.getByTestId('trial-balance')).toBeTruthy();
    });
});
