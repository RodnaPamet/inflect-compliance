/**
 * The PM module's settings, Electrical design (Islestone module A34e; Islestone's
 * `tests/rendered/electrical-design-settings.test.tsx`, sub-phase 4.6a, same
 * licensor; its owner decision 411): the switch reads the workspace's setting, is
 * sent on the version read (`If-Match`, none while nothing is saved), says what
 * turning it off keeps, and offers no write to a caller the server says may not
 * manage.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/electrical-design',
    useSearchParams: () => new URLSearchParams(),
}));

import { ElectricalDesignSettings } from '@/components/pm/settings/ElectricalDesignSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

interface Call {
    method: string;
    path: string;
    body: unknown;
    ifMatch: string | null;
}
type Answers = Record<string, { status?: number; body: unknown }>;
function installFetch(answers: Answers): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const method = init?.method ?? 'GET';
        calls.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const { status = 200, body } = answers[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: `no answer for ${method} ${path}` } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const sent = (calls: Call[], method: string) => calls.filter((c) => c.method === method);

function renderPage(canManage = true) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'ADMIN',
                    membershipRole: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                    appPermissions: getPermissionsForRole('ADMIN'),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <main>
                    <ElectricalDesignSettings canManage={canManage} />
                </main>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}

const PATH = '/pm/electrical-design-settings';
const toggle = () => screen.findByRole('switch', { name: 'Offer electrical design' });

describe('Settings, Electrical design', () => {
    it('reads off, says what turning it off keeps, and axe finds nothing', async () => {
        installFetch({ [`GET ${PATH}`]: { body: { enabled: false, version: 0 } } });
        const { container } = renderPage();
        expect(screen.getByRole('heading', { level: 1, name: 'Electrical design' })).toBeInTheDocument();
        expect(await toggle()).not.toBeChecked();
        expect(screen.getByText(/Turning it off makes nothing disappear/)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('turns it on with no version while nothing is saved', async () => {
        const calls = installFetch({ [`GET ${PATH}`]: { body: { enabled: false, version: 0 } }, [`PUT ${PATH}`]: { body: { enabled: true, version: 1 } } });
        renderPage();
        fireEvent.click(await toggle());
        await waitFor(() => expect(sent(calls, 'PUT')).toEqual([{ method: 'PUT', path: PATH, body: { enabled: true }, ifMatch: null }]));
        expect(await screen.findByText('Electrical design is on.')).toBeInTheDocument();
    });

    it('turns it off on the version it read, and says when it was not saved', async () => {
        const calls = installFetch({ [`GET ${PATH}`]: { body: { enabled: true, version: 4 } }, [`PUT ${PATH}`]: { status: 500, body: { error: { code: 'INTERNAL', message: '' } } } });
        renderPage();
        expect(await toggle()).toBeChecked();
        fireEvent.click(await toggle());
        await waitFor(() => expect(sent(calls, 'PUT')).toEqual([{ method: 'PUT', path: PATH, body: { enabled: false }, ifMatch: '"4"' }]));
        expect(await screen.findByText('The setting was not saved.')).toBeInTheDocument();
        await waitFor(async () => expect(await toggle()).toBeChecked());
    });

    it('offers no write to a caller who may not manage', async () => {
        const calls = installFetch({ [`GET ${PATH}`]: { body: { enabled: true, version: 2 } } });
        renderPage(false);
        expect(await toggle()).toBeDisabled();
        expect(screen.getByText('Only an admin can change this setting.')).toBeInTheDocument();
        fireEvent.click(await toggle());
        expect(sent(calls, 'PUT')).toEqual([]);
    });
});
