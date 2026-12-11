/**
 * Infleqt Audit 1c — the members page in an audit firm's workspace.
 *
 * Roles read in the firm's words (Partner, Manager, Auditor), and the invite
 * and role-change pickers offer only Manager and Auditor (Partner is the
 * owner's own move, as before). The same page in an Inflect Compliance
 * workspace is rendered beside it, on the same path, so a picker that
 * rendered nothing would fail here too.
 */
import * as React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/members',
    useSearchParams: () => new URLSearchParams(),
}));

import MembersAdminPage from '@/app/t/[tenantSlug]/(app)/admin/members/page';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPermissionsForRole } from '@/lib/permissions';

const member = (id: string, role: string) => ({
    id,
    userId: `u-${id}`,
    role,
    customRoleId: null,
    customRole: null,
    status: 'ACTIVE',
    invitedAt: null,
    deactivatedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    user: { id: `u-${id}`, name: `Person ${id}`, email: `${id}@example.com`, image: null, createdAt: '2026-01-01' },
    invitedBy: null,
    activeSessionCount: 0,
});

const MEMBERS = [member('m-owner', 'OWNER'), member('m-admin', 'ADMIN'), member('m-auditor', 'AUDITOR')];

function renderIn(edition: 'AUDIT' | undefined) {
    global.fetch = jest.fn(async (url: unknown) => {
        const u = String(url);
        const body = u.includes('view=invites') ? [] : u.endsWith('/admin/members') ? MEMBERS : [];
        return { ok: true, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
    render(
        <TooltipProvider>
            <TenantProvider
                value={{
                    userId: 'viewer',
                    tenantId: 'tenant-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'OWNER',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
                    appPermissions: getPermissionsForRole('OWNER'),
                    modules: { processCanvas: false },
                    ...(edition ? { edition } : {}),
                }}
            >
                <MembersAdminPage />
            </TenantProvider>
        </TooltipProvider>,
    );
}

const byId = (id: string) => document.getElementById(id);

/** Let the page's fetches land; cells remount, so every helper re-queries. */
async function settled() {
    await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(3));
    await new Promise((r) => setTimeout(r, 50));
}

const badgeText = async (id: string) => {
    await settled();
    return waitFor(() => {
        const el = byId(`role-badge-${id}`);
        if (!el) throw new Error(`role-badge-${id} never rendered`);
        return el.textContent?.trim() ?? '';
    });
};

const optionLabels = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).map((o) => o.textContent?.trim() ?? '');

async function openPicker(triggerId: string): Promise<string[]> {
    return waitFor(() => {
        const el = byId(triggerId);
        if (!el) throw new Error(`${triggerId} never rendered`);
        if (optionLabels().length === 0) fireEvent.click(el);
        const labels = optionLabels();
        if (labels.length === 0) throw new Error('no options rendered');
        return labels;
    });
}

async function roleChangeOptions(id: string): Promise<string[]> {
    await settled();
    await waitFor(() => {
        if (byId(`role-select-${id}`)) return;
        const el = byId(`role-badge-${id}`);
        if (!el) throw new Error(`role-badge-${id} never rendered`);
        fireEvent.click(el);
        if (!byId(`role-select-${id}`)) throw new Error('the editor did not open');
    });
    return openPicker(`role-select-${id}`);
}

async function inviteOptions(): Promise<string[]> {
    await settled();
    await waitFor(() => {
        if (byId('invite-role-select')) return;
        const btn = byId('invite-member-btn');
        if (!btn) throw new Error('invite-member-btn never rendered');
        fireEvent.click(btn);
        if (!byId('invite-role-select')) throw new Error('the invite form did not open');
    });
    return openPicker('invite-role-select');
}

describe('members page — an audit firm’s workspace', () => {
    it('names the roles Partner, Manager and Auditor', async () => {
        renderIn('AUDIT');
        expect(await badgeText('m-owner')).toContain('Partner');
        expect(await badgeText('m-admin')).toContain('Manager');
        expect(await badgeText('m-auditor')).toContain('Auditor');
    });

    it('an Inflect Compliance workspace keeps Owner and Admin', async () => {
        renderIn(undefined);
        expect(await badgeText('m-owner')).toContain('Owner');
        expect(await badgeText('m-admin')).toContain('Admin');
    });

    it('the role-change picker offers Manager and Auditor only, even to an owner', async () => {
        renderIn('AUDIT');
        expect((await roleChangeOptions('m-auditor')).sort()).toEqual(['Auditor', 'Manager']);
    });

    it('the same picker in a Compliance workspace offers every role', async () => {
        renderIn(undefined);
        expect((await roleChangeOptions('m-auditor')).sort()).toEqual(['AI admin', 'Admin', 'Auditor', 'Editor', 'Reader']);
    });

    it('the invite picker offers Manager and Auditor, and starts on Auditor', async () => {
        renderIn('AUDIT');
        const options = await inviteOptions();
        expect([...options].sort()).toEqual(['Auditor', 'Manager']);
        expect(byId('invite-role-select')?.textContent).toContain('Auditor');
    });
});
