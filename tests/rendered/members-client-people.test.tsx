/**
 * Infleqt Audit 2c — the Client people section of the Members page.
 *
 * In an audit firm's client workspace the page lists the people at the
 * audited company with their level, invites one with a level, and changes a
 * level in place. The same page in an Inflect Compliance workspace shows no
 * such section and never asks the server for it.
 */
import * as React from 'react';
import { render, fireEvent, waitFor, within } from '@testing-library/react';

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

const CLIENT_VIEW = {
    people: [
        {
            membershipId: 'cm-1',
            userId: 'cu-1',
            name: 'Dana CFO',
            email: 'dana@client.example',
            level: 'CONTRIBUTOR',
            status: 'ACTIVE',
        },
    ],
    invites: [{ inviteId: 'ci-1', email: 'clerk@client.example', level: 'MANAGER', expiresAt: '2026-12-31T00:00:00.000Z' }],
};

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];

function renderIn(edition: 'AUDIT' | undefined) {
    calls = [];
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? 'GET';
        calls.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        let body: unknown = [];
        if (u.endsWith('/admin/client-people') && method === 'GET') body = CLIENT_VIEW;
        if (u.endsWith('/admin/client-people') && method === 'POST') body = { url: '/invite/tok', emailSent: true };
        if (u.includes('/admin/client-people/') && method === 'PATCH') body = { membershipId: 'cm-1', level: 'MANAGER', changed: true };
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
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

const section = () => document.querySelector('[data-testid="client-people-section"]') as HTMLElement | null;

describe('members page — Client people (2c)', () => {
    it('an audit firm’s client workspace lists its Clients with their level, and the invitations waiting', async () => {
        renderIn('AUDIT');
        await waitFor(() => expect(section()).not.toBeNull());
        const s = section()!;
        await waitFor(() => expect(within(s).getByText('Dana CFO')).toBeTruthy());
        expect(within(s).getByText('clerk@client.example')).toBeTruthy();
        expect(document.getElementById('client-level-trigger-cm-1')?.textContent).toContain('Client contributor');
        // How long the client's files are kept is set on the same page (owner decision 24).
        expect(document.querySelector('[data-testid="client-file-retention-section"]')).not.toBeNull();
    });

    it('invites a person with the chosen level', async () => {
        renderIn('AUDIT');
        await waitFor(() => expect(document.getElementById('client-people-invite')).not.toBeNull());
        fireEvent.click(document.getElementById('client-people-invite')!);
        await waitFor(() => expect(document.getElementById('client-invite-email')).not.toBeNull());
        fireEvent.change(document.getElementById('client-invite-email')!, { target: { value: 'new@client.example' } });
        fireEvent.click(document.getElementById('client-invite-level-MANAGER')!);
        fireEvent.click(document.getElementById('client-invite-submit')!);
        await waitFor(() => expect(document.querySelector('[data-testid="client-invite-sent"]')).not.toBeNull());
        const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/admin/client-people'));
        expect(post?.body).toEqual({ email: 'new@client.example', level: 'MANAGER' });
    });

    it('changes a Client’s level in place', async () => {
        renderIn('AUDIT');
        await waitFor(() => expect(document.getElementById('client-level-trigger-cm-1')).not.toBeNull());
        // Table cells remount as the page's reads land, which can close the
        // picker or replace the option: choose until the PATCH is sent, with
        // bounded clicks so a page that never sends one fails instead of hanging.
        const patched = () => calls.some((c) => c.method === 'PATCH');
        let clicks = 0;
        await waitFor(
            () => {
                if (patched()) return;
                if (clicks < 20) {
                    clicks += 1;
                    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
                        o.textContent?.includes('Client manager'),
                    );
                    fireEvent.click(option ?? document.getElementById('client-level-trigger-cm-1')!);
                }
                if (!patched()) throw new Error('no level change was sent');
            },
            { timeout: 3000 },
        );
        await waitFor(() =>
            expect(calls.find((c) => c.method === 'PATCH')).toEqual({
                url: expect.stringContaining('/admin/client-people/cm-1'),
                method: 'PATCH',
                body: { level: 'MANAGER' },
            }),
        );
    });

    it('a manager resets a Client’s MFA after confirming (2d)', async () => {
        renderIn('AUDIT');
        await waitFor(() => expect(document.getElementById('client-reset-mfa-cm-1')).not.toBeNull());
        fireEvent.click(document.getElementById('client-reset-mfa-cm-1')!);
        await waitFor(() => expect(document.body.textContent).toContain("Reset this client's MFA?"));
        const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(
            (b) => b.textContent?.trim() === 'Reset MFA',
        );
        fireEvent.click(confirm[confirm.length - 1]);
        await waitFor(() =>
            expect(calls.find((c) => c.method === 'DELETE')).toEqual({
                url: expect.stringContaining('/security/mfa/enroll'),
                method: 'DELETE',
                body: { targetUserId: 'cu-1' },
            }),
        );
    });

    it('an Inflect Compliance workspace has no Client people section and never asks for one', async () => {
        renderIn(undefined);
        await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(3));
        await new Promise((r) => setTimeout(r, 50));
        expect(section()).toBeNull();
        expect(document.querySelector('[data-testid="client-file-retention-section"]')).toBeNull();
        expect(calls.some((c) => c.url.includes('/admin/client-people'))).toBe(false);
    });
});
