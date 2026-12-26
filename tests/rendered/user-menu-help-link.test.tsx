/**
 * The account menu's Help row (Infleqt Audit 5b, owner decision 187).
 *
 * An audit firm's people open their guides from the account menu. The row is
 * the host's to give: a frame that passes no address shows no Help row, so
 * Inflect Compliance's menu is unchanged. The guides are on the public help
 * site, so the row opens a new tab and keeps the product open.
 */
import * as React from 'react';
import { render, fireEvent, screen } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/dashboard',
    useSearchParams: () => new URLSearchParams(),
}));
// The bell polls and opens an event stream; neither is what this test is about.
jest.mock('@/components/layout/notifications-bell', () => ({ NotificationsBell: () => null }));

import { TopChrome } from '@/components/layout/TopChrome';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPermissionsForRole } from '@/lib/permissions';
import { auditFirmHelpUrl, frameHelpHref } from '@/lib/edition/help-links';

const user = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    image: null,
    memberships: [{ slug: 'acme', role: 'EDITOR', tenantId: 'tenant-1' }],
    orgMemberships: [],
};

function openMenu(helpHref: string | undefined) {
    render(
        <TooltipProvider>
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
                <TopChrome
                    variant="tenant"
                    user={user}
                    onMobileMenuClick={jest.fn()}
                    onLogout={jest.fn()}
                    helpHref={helpHref}
                />
            </TenantProvider>
        </TooltipProvider>,
    );
    fireEvent.click(screen.getByTestId('top-chrome-user-menu'));
}

describe('account menu — Help', () => {
    it.each(['en', 'bg'])('opens the audit firm guides in the reader’s language in a new tab (%s)', (locale) => {
        openMenu(frameHelpHref('AUDIT', locale));
        const row = screen.getByRole('menuitem', { name: 'Help' });
        expect(row).toHaveAttribute('href', auditFirmHelpUrl(locale));
        expect(row).toHaveAttribute('target', '_blank');
        expect(row).toHaveAttribute('rel', 'noopener noreferrer');
    });

    it('shows no Help row in an Inflect Compliance frame', () => {
        openMenu(frameHelpHref('COMPLIANCE', 'en'));
        expect(screen.getByRole('menuitem', { name: 'Your profile' })).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'Help' })).toBeNull();
    });
});
