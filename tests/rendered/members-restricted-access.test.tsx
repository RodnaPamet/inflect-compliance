/**
 * The members page and a person's payroll, bank and treasury access
 * (Inflect Business P02.1c, U20; the column for
 * `PUT /admin/members/:membershipId/restricted-access`).
 *
 *   1. IT APPEARS ONLY WHERE ERP IS HELD. A workspace without ERP has no
 *      payroll or bank data, so the page shows no column for it.
 *   2. AN OWNER CHANGES IT, and the page PUTs exactly `{ keys }`, in the
 *      catalogue's order.
 *   3. NOBODY ELSE IS OFFERED IT. An ADMIN reads what each member holds and
 *      gets no Change button: the usecase refuses anybody but an owner.
 *
 * Each "not offered" assertion is paired with an "offered" one on the same
 * render, so a column that rendered nothing at all would fail here.
 */
import type { Role } from '@prisma/client';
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

const member = (id: string, role: string, restrictedAccess: string[], userId = `u-${id}`) => ({
    id,
    userId,
    role,
    customRoleId: null,
    customRole: null,
    status: 'ACTIVE',
    invitedAt: null,
    deactivatedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    user: { id: userId, name: `Person ${id}`, email: `${id}@example.com`, image: null, createdAt: '2026-01-01' },
    invitedBy: null,
    activeSessionCount: 0,
    lineOfDefence: null,
    restrictedAccess,
});

const MEMBERS = [
    member('m-self', 'OWNER', [], 'viewer'),
    member('m-payroll', 'ADMIN', ['erp.payroll_view']),
    member('m-none', 'EDITOR', []),
];

type Call = { url: string; method?: string; body: unknown };

function renderAs(role: Extract<Role, 'OWNER' | 'ADMIN'>, opts: { erp: boolean }) {
    const calls: Call[] = [];
    // The server's state: a PUT changes what a later list read returns.
    const server = MEMBERS.map((m) => ({ ...m }));
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url: u, method: init?.method, body });
        let answer: unknown;
        if (init?.method === 'PUT') {
            const keys = (body as { keys: string[] }).keys;
            const id = u.split('/members/')[1].split('/')[0];
            const row = server.find((m) => m.id === id);
            if (row) row.restrictedAccess = keys;
            answer = { changed: true, restrictedAccess: keys };
        } else {
            answer = u.includes('view=invites') ? [] : u.endsWith('/admin/members') ? server : [];
        }
        return { ok: true, json: async () => answer } as unknown as Response;
    }) as unknown as typeof fetch;
    render(
        <TooltipProvider>
            <TenantProvider
                value={{
                    userId: 'viewer',
                    tenantId: 'tenant-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role,
                    membershipRole: role,
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
                    appPermissions: getPermissionsForRole(role),
                    modules: { processCanvas: false, erp: opts.erp },
                }}
            >
                <MembersAdminPage />
            </TenantProvider>
        </TooltipProvider>,
    );
    return calls;
}

const byId = (id: string) => document.getElementById(id);

/** Let the page's fetches land; each re-derives the column defs and remounts cells. */
async function settled() {
    await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(3));
    await new Promise((r) => setTimeout(r, 50));
}

const rendered = (id: string) =>
    waitFor(() => {
        const el = byId(id);
        if (!el) throw new Error(`${id} never rendered`);
        return el;
    });

const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT');

/** Open a member's dialog, re-clicking while a re-derived column remounts the cell. */
async function openDialog(memberId: string) {
    await waitFor(() => {
        if (!byId(`restricted-access-save-${memberId}`)) {
            const edit = byId(`restricted-access-edit-${memberId}`);
            if (!edit) throw new Error(`restricted-access-edit-${memberId} never rendered`);
            fireEvent.click(edit);
        }
        if (!byId(`restricted-access-save-${memberId}`)) throw new Error('dialog not open yet');
    });
}

describe('a workspace that holds ERP', () => {
    it('shows what each member holds, by label', async () => {
        renderAs('OWNER', { erp: true });
        await settled();
        expect(await rendered('restricted-access-m-payroll')).toHaveTextContent('Payroll');
        expect(byId('restricted-access-m-none')).toHaveTextContent('None');
    });

    it("lets an OWNER change a member's access, PUTting exactly { keys } in catalogue order", async () => {
        const calls = renderAs('OWNER', { erp: true });
        await settled();
        await openDialog('m-payroll');
        // Treasury first, then bank: the body still lists them in the
        // catalogue's order, payroll kept.
        fireEvent.click(await rendered('restricted-access-m-payroll-treasury_view'));
        fireEvent.click(await rendered('restricted-access-m-payroll-bank_view'));
        fireEvent.click(await rendered('restricted-access-save-m-payroll'));

        await waitFor(() => expect(puts(calls)).toHaveLength(1));
        expect(puts(calls)[0]).toEqual({
            url: '/api/t/acme/admin/members/m-payroll/restricted-access',
            method: 'PUT',
            body: { keys: ['erp.payroll_view', 'erp.bank_view', 'erp.treasury_view'] },
        });
        await waitFor(() =>
            expect(document.body).toHaveTextContent('Payroll and bank access changed for m-payroll@example.com.'),
        );
        await waitFor(() =>
            expect(byId('restricted-access-m-payroll')).toHaveTextContent('Payroll, Bank details, Treasury'),
        );
    });

    it('offers an ADMIN no change, only the reading', async () => {
        renderAs('ADMIN', { erp: true });
        await settled();
        expect(await rendered('restricted-access-m-payroll')).toHaveTextContent('Payroll');
        expect(byId('restricted-access-edit-m-payroll')).toBeNull();
        expect(byId('restricted-access-edit-m-none')).toBeNull();
    });
});

describe('a workspace without ERP', () => {
    it('shows no payroll and bank column at all', async () => {
        renderAs('OWNER', { erp: false });
        await settled();
        // The table rendered (another column's cell is there) and this one is not.
        await waitFor(() => expect(document.body).toHaveTextContent('m-payroll@example.com'));
        expect(byId('restricted-access-m-payroll')).toBeNull();
        expect(document.body).not.toHaveTextContent('Payroll and bank access');
    });
});
