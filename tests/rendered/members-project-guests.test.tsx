/**
 * A guest of a project on the Members page (module map, 8.4g): how many projects they are
 * in stands beside their role, which is not changed here, and removing them says that it
 * ends every one of them.
 */
import * as React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/members',
    useSearchParams: () => new URLSearchParams(),
}));

import MembersAdminPage from '@/app/t/[tenantSlug]/(app)/admin/members/page';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

const member = (id: string, role: string, extra: Record<string, unknown> = {}) => ({
    id, userId: `u-${id}`, role, customRoleId: null, customRole: null, status: 'ACTIVE', invitedAt: null, deactivatedAt: null, createdAt: '2027-01-01T00:00:00.000Z',
    user: { id: `u-${id}`, name: `Person ${id}`, email: `${id}@example.com`, image: null, createdAt: '2027-01-01' }, invitedBy: null, activeSessionCount: 0, ...extra,
});
const MEMBERS = [member('m-two', 'PROJECT_GUEST', { guestProjects: 2 }), member('m-none', 'PROJECT_GUEST', { guestProjects: 0 }), member('m-editor', 'EDITOR')];
const byId = (id: string) => document.getElementById(id);

function renderPage() {
    global.fetch = jest.fn(async (url: unknown) => {
        const body = String(url).endsWith('/admin/members') ? MEMBERS : [];
        return { ok: true, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
    render(
        <TooltipProvider>
            <TenantProvider
                value={{
                    userId: 'viewer', tenantId: 'tenant-1', tenantSlug: 'acme', tenantName: 'Acme', role: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
                    appPermissions: getPermissionsForRole('ADMIN'), modules: { processCanvas: false, pm: true },
                }}
            >
                <MembersAdminPage />
            </TenantProvider>
        </TooltipProvider>,
    );
}

/** Each fetch that lands remounts the cells, so the menu is opened anew until its item is there. */
const opened = (memberId: string) =>
    waitFor(() => {
        const item = byId(`action-remove-${memberId}`);
        if (item) return item;
        const trigger = byId(`member-menu-${memberId}`);
        if (trigger) fireEvent.click(trigger);
        throw new Error('the menu is not open yet');
    });

describe('a guest of projects on the Members page', () => {
    it('has the number of their projects beside a role that is not changed here', async () => {
        renderPage();
        await waitFor(() => expect(byId('guest-projects-m-two')).toHaveTextContent('2 projects'));
        expect(byId('guest-projects-m-none')).toHaveTextContent('0 projects');
        expect(byId('guest-projects-m-editor')).toBeNull();
        expect(byId('role-badge-m-two')).toHaveAttribute('aria-disabled', 'true');
        expect(byId('role-badge-m-editor')).not.toHaveAttribute('aria-disabled');
    });

    it('is removed with every project they are in, and the question says so', async () => {
        renderPage();
        await waitFor(() => expect(byId('guest-projects-m-two')).not.toBeNull());
        fireEvent.click(await opened('m-two'));
        expect(await screen.findByRole('dialog', { name: 'Remove m-two@example.com?' })).toHaveAccessibleDescription(/This ends their access to every project they are a guest of/);
    });

    it('is not mixed up with a member, who is asked about as before', async () => {
        renderPage();
        await waitFor(() => expect(byId('role-badge-m-editor')).not.toBeNull());
        fireEvent.click(await opened('m-editor'));
        expect(await screen.findByRole('dialog', { name: 'Remove m-editor@example.com?' })).toHaveAccessibleDescription(/^This permanently takes them out of this workspace/);
    });
});
