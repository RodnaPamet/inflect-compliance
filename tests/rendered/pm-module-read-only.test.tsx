/**
 * The Islestone module while the workspace may only read it (module map, 8.1b), in
 * English and Bulgarian: every page of the module and of its settings says that it can be
 * read and not changed, why, and who can see to it; a guest is told without the module's
 * name or the plan; and no line sends an Owner to look for a role they already have.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockPathname = '/t/acme/admin/pm';
jest.mock('next/navigation', () => ({
    redirect: jest.fn(),
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => mockPathname,
    useSearchParams: () => new URLSearchParams(),
}));
// The layouts ask the server these; what they draw is asked here.
jest.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'u-ana' } }) }));
jest.mock('@/lib/modules/module-page', () => ({ modulePageRefusalTarget: async () => null }));
jest.mock('@/lib/server/external-auditor-frame.server', () => ({ refusedPageHome: async (_who: unknown, to: string) => to }));
jest.mock('@/components/pm/live/live-updates', () => ({ LiveUpdatesProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>, useLiveUpdatesStatus: () => ({ paused: false }) }));

import PMModuleLayout from '@/app/t/[tenantSlug]/(app)/pm/layout';
import PmAdminSectionLayout from '@/app/t/[tenantSlug]/(app)/admin/pm/layout';
import { GuestView } from '@/components/guest/guest-view';
import { SettingsOverview } from '@/components/pm/settings/SettingsOverview';
import type { PmSettingsAffordances } from '@/components/pm/settings/settings-data';
import { WebhooksSettings } from '@/components/pm/webhooks/WebhooksSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';

const MAY_NOTHING: PmSettingsAffordances = { manageWorkConfig: false, createProject: false, editProject: false, archiveProject: false, manageCustomFields: false };
const params = Promise.resolve({ tenantSlug: 'acme' });
/** The addresses asked for. */
let asked: string[] = [];

function show(children: React.ReactNode, readOnlyModules?: TenantContextValue['readOnlyModules']) {
    asked = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        asked.push(String(input));
        const body = /timer/.test(String(input)) ? { timer: null } : [];
        return { ok: true, status: 200, url: String(input), headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) } as Response;
    }) as unknown as typeof fetch;
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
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
                    readOnlyModules,
                }}
            >
                <main>{children}</main>
            </TenantProvider>
        </SWRConfig>,
    );
}

beforeEach(() => {
    mockLocale = 'en';
});

describe('the notice above every page', () => {
    it.each([
        ['the module', PMModuleLayout],
        ['its settings', PmAdminSectionLayout],
    ])('%s: says that it can be read and not changed, that nothing is lost, and who sees to it', async (_where, Layout) => {
        const { container } = show(await Layout({ children: <h1>A page</h1>, params }), ['PM']);
        const said = await screen.findByTestId('module-read-only');
        expect(said).toHaveTextContent(/^Islestone can be read but not changed for now: its plan or trial has run out or is on hold\. Nothing is lost\. The organization's owners find its plan under Modules and plans\.$/);
        expect(said).toHaveTextContent('Modules and plans');
        expect(said).toHaveAttribute('role', 'status');
        expect(screen.getByRole('heading', { level: 1, name: 'A page' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('in Bulgarian', async () => {
        mockLocale = 'bg';
        show(await PMModuleLayout({ children: null, params }), ['PM']);
        expect(await screen.findByTestId('module-read-only')).toHaveTextContent(/^Засега Islestone може да се чете, но не и да се променя: .*„Модули и планове“\.$/);
    });

    it('nothing of it while the module is held in full, or while another one may only be read', async () => {
        for (const readOnly of [undefined, [], ['CRM'] as const]) {
            const { unmount } = show(await PMModuleLayout({ children: <h1>A page</h1>, params }), readOnly);
            expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
            expect(screen.queryByTestId('module-read-only')).toBeNull();
            unmount();
        }
    });

    it("a guest of a project is told, without the module's name or the plan", async () => {
        show(<GuestView>{await PMModuleLayout({ children: null, params })}</GuestView>, ['PM']);
        const said = await screen.findByTestId('module-read-only');
        expect(said).toHaveTextContent('This can be read but not changed for now. Whoever invited you can tell you more.');
        expect(said).not.toHaveTextContent(/Islestone|plan/);
    });
});

describe('what a page says of whom may change it', () => {
    it('the settings do not send an Owner to look for a role while nobody may change them', async () => {
        const { unmount } = show(<SettingsOverview affordances={MAY_NOTHING} />);
        expect(screen.getByText(/Changing them needs Islestone's admin role/)).toBeInTheDocument();
        unmount();
        show(<SettingsOverview affordances={MAY_NOTHING} />, ['PM']);
        expect(screen.getByRole('heading', { level: 1, name: 'Islestone settings' })).toBeInTheDocument();
        expect(screen.queryByText(/admin role/)).toBeNull();
    });

    it('a page that shows nothing without the key says that what is on it is kept', async () => {
        const { unmount } = show(<WebhooksSettings canManage={false} />);
        expect(screen.getByText('Only Owners and Admins can see and change webhooks.')).toBeInTheDocument();
        unmount();
        show(<WebhooksSettings canManage={false} />, ['PM']);
        expect(screen.queryByText(/Only Owners and Admins/)).toBeNull();
        expect(screen.getByText(/^What is on this page cannot be seen while the module may only be read\. It is kept,/)).toBeInTheDocument();
    });
});
