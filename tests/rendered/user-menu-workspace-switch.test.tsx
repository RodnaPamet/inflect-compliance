/**
 * On a phone, the account menu lists the organizations and workspaces.
 *
 * Both top-bar switch pills are hidden below `sm`, so without these rows a
 * person on an upright phone could not leave the workspace they were in. Above
 * `sm` the pill is there and the rows are not mounted at all, which also keeps
 * them out of the menu's arrow-key order.
 */
import * as React from 'react';
import { render, fireEvent, screen, within } from '@testing-library/react';

let mockParams: Record<string, string> = { tenantSlug: 'acme' };
jest.mock('next/navigation', () => ({
    useParams: () => mockParams,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/dashboard',
    useSearchParams: () => new URLSearchParams(),
}));
// The bell polls and opens an event stream; neither is what this test is about.
jest.mock('@/components/layout/notifications-bell', () => ({ NotificationsBell: () => null }));

import { TopChrome } from '@/components/layout/TopChrome';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { OrgProvider } from '@/lib/org-context-provider';
import { getOrgPermissions, getPermissionsForRole } from '@/lib/permissions';

const user = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    image: null,
    memberships: [
        { slug: 'acme', role: 'EDITOR', tenantId: 'tenant-1' },
        { slug: 'globex', role: 'READER', tenantId: 'tenant-2' },
    ],
    orgMemberships: [{ slug: 'holding', role: 'ORG_ADMIN', organizationId: 'org-1' }],
};

/** Each chrome under the provider its real layout mounts: tenant or org, never both. */
function renderChrome(variant: 'tenant' | 'org') {
    const chrome = <TopChrome variant={variant} user={user} onMobileMenuClick={jest.fn()} onLogout={jest.fn()} />;
    render(
        <TooltipProvider>
            {variant === 'tenant' ? (
                <TenantProvider
                    value={{
                        userId: 'u-ada',
                        tenantId: 'tenant-1',
                        tenantSlug: 'acme',
                        tenantName: 'Acme',
                        role: 'EDITOR',
                        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
                        appPermissions: getPermissionsForRole('EDITOR'),
                        modules: { processCanvas: false },
                    }}
                >
                    {chrome}
                </TenantProvider>
            ) : (
                <OrgProvider
                    value={{
                        organizationId: 'org-1',
                        orgSlug: 'holding',
                        orgName: 'Holding',
                        role: 'ORG_ADMIN',
                        permissions: getOrgPermissions('ORG_ADMIN'),
                    }}
                >
                    {chrome}
                </OrgProvider>
            )}
        </TooltipProvider>,
    );
    fireEvent.click(screen.getByTestId('top-chrome-user-menu'));
}

/** Answer `min-width` queries as a screen of this width would. */
function screenWidth(px: number) {
    jest.spyOn(window, 'matchMedia').mockImplementation(
        (query: string) =>
            ({
                matches: px >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity),
                media: query,
                addListener: jest.fn(),
                removeListener: jest.fn(),
                addEventListener: jest.fn(),
                removeEventListener: jest.fn(),
            }) as unknown as MediaQueryList,
    );
}

describe('account menu: switching workspace on a phone', () => {
    afterEach(() => {
        jest.restoreAllMocks();
        mockParams = { tenantSlug: 'acme' };
    });

    it('offers the organization and the other workspace from a workspace', () => {
        screenWidth(390);
        renderChrome('tenant');

        const orgs = screen.getByRole('group', { name: 'Organizations' });
        const org = within(orgs).getByRole('menuitem', { name: /holding/ });
        expect(org).toHaveAttribute('href', '/org/holding');
        expect(org).toHaveTextContent('Org admin');
        expect(org).not.toHaveAttribute('aria-current');

        const workspaces = screen.getByRole('group', { name: 'Workspaces' });
        expect(within(workspaces).getByRole('menuitem', { name: /globex/ })).toHaveAttribute('href', '/t/globex/dashboard');
        expect(within(workspaces).getByRole('menuitem', { name: /acme/ })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByTestId('user-menu-manage-workspaces')).toHaveAttribute('href', '/tenants');
    });

    it('offers the workspaces from an organization, and marks the organization', () => {
        mockParams = { orgSlug: 'holding' };
        screenWidth(390);
        renderChrome('org');
        expect(screen.getByTestId('user-menu-org-holding')).toHaveAttribute('aria-current', 'page');
        expect(screen.getByTestId('user-menu-workspace-acme')).toHaveAttribute('href', '/t/acme/dashboard');
        expect(screen.getByTestId('user-menu-workspace-acme')).not.toHaveAttribute('aria-current');
    });

    it.each([640, 1280])('leaves switching to the pill at %d px', (width) => {
        screenWidth(width);
        renderChrome('tenant');
        expect(screen.getByRole('menuitem', { name: 'Account security' })).toBeInTheDocument();
        expect(screen.queryByTestId('user-menu-org-holding')).toBeNull();
        expect(screen.queryByTestId('user-menu-manage-workspaces')).toBeNull();
        expect(screen.getByTestId('top-chrome-tenant-switcher')).toBeInTheDocument();
    });
});
