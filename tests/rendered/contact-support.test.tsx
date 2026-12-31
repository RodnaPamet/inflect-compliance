/**
 * Where a person reaches support (owner decision 867) and sees whether the product is up
 * (870): the account menu, and the pages on which somebody is stuck. What the deployment
 * does not name is not offered.
 */
import * as React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/dashboard',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/components/layout/notifications-bell', () => ({ NotificationsBell: () => null }));
// Each sidebar reads much of the product; the menu is what this test is about.
jest.mock('@/components/layout/SidebarNav', () => ({ SidebarContent: () => null }));
jest.mock('@/components/layout/OrgSidebarNav', () => ({ OrgSidebarContent: () => null }));
jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));

import RootError from '@/app/error';
import AppSectionError from '@/app/t/[tenantSlug]/(app)/error';
import { AppShell } from '@/components/layout/AppShell';
import { SupportProvider } from '@/components/layout/support-email';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ADDRESS = 'help@example.com';
const STATUS = 'https://status.example.com';
const user = { name: 'Ada Lovelace', email: 'ada@example.com', image: null, memberships: [{ slug: 'acme', role: 'EDITOR', tenantId: 'tenant-1' }], orgMemberships: [] };

/** The shell of the app, which takes both from the root layout and hands the bar its links. */
function openMenu(email: string | undefined, statusPage?: string) {
    render(
        <SupportProvider email={email} statusPage={statusPage}>
            <TooltipProvider>
                <TenantProvider
                    value={{
                        userId: 'u-ada', tenantId: 'tenant-1', tenantSlug: 'acme', tenantName: 'Acme', role: 'EDITOR',
                        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
                        appPermissions: getPermissionsForRole('EDITOR'), modules: { processCanvas: false },
                    }}
                >
                    <AppShell user={user} appName="Inflect">page</AppShell>
                </TenantProvider>
            </TooltipProvider>
        </SupportProvider>,
    );
    fireEvent.click(screen.getByTestId('top-chrome-user-menu'));
}

describe('the account menu', () => {
    it('opens a new email to support', () => {
        openMenu(ADDRESS);
        expect(screen.getByRole('menuitem', { name: 'Contact support' })).toHaveAttribute('href', `mailto:${ADDRESS}`);
    });

    it('has no such entry where no address is named', () => {
        openMenu(undefined);
        expect(screen.getByRole('menuitem', { name: 'Your profile' })).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'Contact support' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: 'Service status' })).toBeNull();
    });

    it('opens the status page in a tab of its own, with or without an address', () => {
        openMenu(undefined, STATUS);
        const link = screen.getByRole('menuitem', { name: 'Service status' });
        expect(link).toHaveAttribute('href', STATUS);
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        expect(screen.queryByRole('menuitem', { name: 'Contact support' })).toBeNull();
    });
});

describe.each([
    ['the root error page', RootError],
    ['a workspace page that failed', AppSectionError],
])('%s', (_name, Page) => {
    beforeEach(() => void jest.spyOn(console, 'error').mockImplementation(() => {}));
    afterEach(() => jest.restoreAllMocks());
    const show = (email: string | undefined, digest?: string, statusPage?: string) =>
        render(
            <SupportProvider email={email} statusPage={statusPage}>
                <Page error={Object.assign(new Error('boom'), { digest })} reset={jest.fn()} />
            </SupportProvider>,
        );

    it('leads to support, with the number of the error in the subject and nothing of the error itself', () => {
        show(ADDRESS, '12 & 34');
        expect(screen.getByRole('link', { name: ADDRESS })).toHaveAttribute('href', `mailto:${ADDRESS}?subject=Error%2012%20%26%2034`);
        expect(screen.getByTestId('support-line')).toHaveTextContent(`Need help? Write to ${ADDRESS}`);
    });

    it('leaves the subject out where the error has no number', () => {
        show(ADDRESS);
        expect(screen.getByRole('link', { name: ADDRESS })).toHaveAttribute('href', `mailto:${ADDRESS}`);
    });

    it('names the status page beside the address, and alone where there is no address', () => {
        show(ADDRESS, undefined, STATUS);
        expect(screen.getByRole('link', { name: 'Service status' })).toHaveAttribute('href', STATUS);
        expect(screen.getByTestId('support-line')).toHaveTextContent(`Need help? Write to ${ADDRESS} · Service status`);
        cleanup();
        show(undefined, '12', STATUS);
        expect(screen.getByTestId('support-line').textContent).toBe('Service status');
    });

    it('says nothing of either where neither is named', () => {
        show(undefined, '12');
        expect(screen.queryByTestId('support-line')).toBeNull();
    });
});
