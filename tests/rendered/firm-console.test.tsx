/**
 * Infleqt Audit 1a — an audit firm's console, as it renders.
 *
 * - The menu offers Clients, Members, the audit log and Settings, and none of
 *   the portfolio views (the server refuses those: edition-route-walk).
 * - The new-client form asks the client's year end, offers no framework, and
 *   sends the client straight to its dashboard.
 */
import * as React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.setTimeout(60_000);

let mockEdition: 'AUDIT' | undefined = 'AUDIT';
const pushMock = jest.fn();

jest.mock('next/navigation', () => ({
    usePathname: () => '/org/firm/tenants',
    useRouter: () => ({ push: pushMock, refresh: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const resolve = (path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const make = (ns: string) => (key: string) => {
        const v = resolve(`${ns}.${key}`);
        return typeof v === 'string' ? v : key;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});
jest.mock('@/lib/org-context-provider', () => ({
    useOrgContext: () => ({
        orgName: 'Firm LLP',
        orgSlug: 'firm',
        role: 'ORG_ADMIN',
        permissions: { canDrillDown: true, canManageMembers: true, canCreateTenants: true },
        edition: mockEdition,
    }),
    useOrgHref: () => (p: string) => `/org/firm${p.startsWith('/') ? p : `/${p}`}`,
    useOrgPermissions: () => ({ canDrillDown: true, canManageMembers: true, canCreateTenants: true }),
}));
jest.mock('@/components/layout/sidebar-collapse-context', () => ({ useSidebarCollapsed: () => false }));
jest.mock('@/components/modules/OrgModuleSwitcher', () => ({ OrgModuleSwitcher: () => <div data-testid="org-switcher" />, orgModuleHref: (o: string, m: string) => `/org/${o}/${m.toLowerCase()}` }));
jest.mock('@/components/ui/tooltip', () => ({
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: () => null,
}));
const refreshClaims = jest.fn(async () => undefined);
jest.mock('@/lib/auth/refresh-session-claims', () => ({ refreshSessionClaims: () => refreshClaims() }));

import { OrgSidebarContent } from '@/components/layout/OrgSidebarNav';
import { NewTenantForm } from '@/app/org/[orgSlug]/(app)/tenants/new/NewTenantForm';

const EN = require('../../messages/en.json') as {
    org: { nav: Record<string, string>; newClient: Record<string, string>; newTenant: Record<string, string> };
    financialYearEnd: Record<string, string>;
};

function menuLinks(): string[] {
    const { container, unmount } = render(
        <OrgSidebarContent user={{ name: 'Ada' }} onLogout={() => {}} onToggleCollapse={() => {}} />,
    );
    const hrefs = Array.from(container.querySelectorAll('a[href^="/org/firm"]')).map((a) => a.getAttribute('href') ?? '');
    unmount();
    return [...new Set(hrefs)].sort();
}

afterEach(() => {
    mockEdition = 'AUDIT';
    pushMock.mockReset();
    delete (globalThis as { fetch?: unknown }).fetch;
});

describe('the firm’s menu', () => {
    it('offers its dashboard, clients, members, the audit log and settings, and no portfolio view', () => {
        // Since 4b the console's home is the firm dashboard (decision 85).
        expect(menuLinks()).toEqual(['/org/firm', '/org/firm/audit', '/org/firm/members', '/org/firm/settings', '/org/firm/tenants']);
    });

    it('calls the home the dashboard, not the portfolio overview', () => {
        render(<OrgSidebarContent user={{ name: 'Ada' }} onLogout={() => {}} onToggleCollapse={() => {}} />);
        expect(screen.getAllByText(EN.org.nav.firmDashboard).length).toBeGreaterThan(0);
        expect(screen.queryByText(EN.org.nav.portfolioOverview)).toBeNull();
    });

    it('calls the workspaces clients', () => {
        render(<OrgSidebarContent user={{ name: 'Ada' }} onLogout={() => {}} onToggleCollapse={() => {}} />);
        expect(screen.getAllByText(EN.org.nav.clients).length).toBeGreaterThan(0);
        expect(screen.queryByText(EN.org.nav.allTenants)).toBeNull();
    });

    it('is unchanged for an organization with no edition', () => {
        mockEdition = undefined;
        const links = menuLinks();
        expect(links).toEqual(expect.arrayContaining(['/org/firm/initiatives', '/org/firm/controls', '/org/firm/tenants']));
    });
});

describe('the new-client form', () => {
    it('asks the year end, offers no framework, and names the act', () => {
        render(<NewTenantForm orgSlug="firm" audit />);
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(EN.org.newClient.title);
        expect(document.getElementById('org-new-client-year-end')).not.toBeNull();
        expect(screen.queryByTestId('org-new-tenant-framework-group')).toBeNull();
        expect(screen.getByTestId('org-new-tenant-submit').textContent).toContain(EN.org.newClient.create);
    });

    it('opens the client and goes straight to its dashboard', async () => {
        const fetchMock = jest.fn(async () => ({ ok: true, status: 201, json: async () => ({ tenant: { slug: 'client-one' } }) }));
        (globalThis as { fetch?: unknown }).fetch = fetchMock as unknown as typeof fetch;
        const user = userEvent.setup();
        render(<NewTenantForm orgSlug="firm" audit />);
        await user.type(screen.getByTestId('org-new-tenant-name'), 'Client One');
        await user.click(screen.getByTestId('org-new-tenant-submit'));
        await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/t/client-one/dashboard'));
        const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
        // No year end chosen: none is sent, and the client starts with it unset.
        expect(body).toEqual({ name: 'Client One', slug: 'client-one' });
    });

    it('keeps the framework choice for an organization with no edition', () => {
        render(<NewTenantForm orgSlug="firm" />);
        expect(screen.getByTestId('org-new-tenant-framework-group')).toBeTruthy();
        expect(document.getElementById('org-new-client-year-end')).toBeNull();
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(EN.org.newTenant.title);
    });
});
