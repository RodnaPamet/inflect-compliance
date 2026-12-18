/**
 * The members page and a member's role within a role-layered module (owner
 * decisions 802 and 817 to 820; the column for
 * `PUT /admin/members/:membershipId/module-roles`; today only PM).
 *
 *   1. IT APPEARS ONLY WHERE THE MODULE IS HELD.
 *   2. A HOLDER OF admin.members CHANGES IT, and the page PUTs exactly
 *      `{ module, role, version }`; the default option PUTs `role: null`.
 *   3. THE MODULE'S OWNER ROLE is offered only with admin.owner_management.
 *   4. THE WORKSPACE OWNER is always the module's owner, and is offered no
 *      picker; a member with no row shows the default from their role.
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

const member = (id: string, role: string, moduleRoles: { module: string; role: string; version: number }[], userId = `u-${id}`) => ({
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
    restrictedAccess: [],
    moduleRoles,
});

const MEMBERS = [
    member('m-owner', 'OWNER', [], 'viewer'),
    member('m-editor', 'EDITOR', []),
    member('m-viewer', 'READER', [{ module: 'PM', role: 'ADMIN', version: 3 }]),
];

type Call = { url: string; method?: string; body: unknown };

function renderAs(role: Extract<Role, 'OWNER' | 'ADMIN'>, opts: { pm: boolean }) {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url: u, method: init?.method, body });
        let answer: unknown;
        if (init?.method === 'PUT') {
            const b = body as { module: string; role: string | null; version: number | null };
            answer = { changed: true, module: b.module, role: b.role, version: b.role === null ? null : (b.version ?? 0) + 1 };
        } else {
            answer = u.includes('view=invites') ? [] : u.endsWith('/admin/members') ? MEMBERS : [];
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
                    modules: { processCanvas: false, pm: opts.pm },
                }}
            >
                <MembersAdminPage />
            </TenantProvider>
        </TooltipProvider>,
    );
    return calls;
}

const byId = (id: string) => document.getElementById(id);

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

/**
 * Open a picker and act in the same pass: a re-derived column remounts the
 * cell and closes an open list, so the click re-opens it until it holds.
 */
async function withOptions(triggerId: string, act: (labels: (string | undefined)[], options: HTMLElement[]) => void) {
    await waitFor(() => {
        const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
        if (options().length === 0) {
            const el = byId(triggerId);
            if (!el) throw new Error(`${triggerId} never rendered`);
            fireEvent.click(el);
        }
        act(options().map((o) => o.textContent?.trim()), options());
    });
}

async function choose(triggerId: string, label: string) {
    await withOptions(triggerId, (_labels, options) => {
        const option = options.find((o) => o.textContent?.trim() === label);
        if (!option) throw new Error(`option ${label} not offered`);
        fireEvent.click(option);
    });
}

const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT');

it('shows no column where the workspace does not hold the module', async () => {
    renderAs('OWNER', { pm: false });
    await settled();
    await rendered('lod-select-m-editor');
    expect(byId('module-role-select-PM-m-editor')).toBeNull();
    expect(document.body).not.toHaveTextContent('Islestone role');
});

describe('a workspace that holds PM', () => {
    it('shows the workspace owner as the module owner, with no picker', async () => {
        renderAs('OWNER', { pm: true });
        await settled();
        await rendered('module-role-select-PM-m-editor');
        expect(byId('module-role-select-PM-m-owner')).toBeNull();
        expect(await rendered('module-role-PM-m-owner')).toHaveTextContent('Owner');
    });

    it('an ADMIN sets a role, PUTting exactly { module, role, version }', async () => {
        const calls = renderAs('ADMIN', { pm: true });
        await settled();
        await choose('module-role-select-PM-m-editor', 'Viewer');
        await waitFor(() => expect(puts(calls)).toHaveLength(1));
        expect(puts(calls)[0]).toEqual({
            url: '/api/t/acme/admin/members/m-editor/module-roles',
            method: 'PUT',
            body: { module: 'PM', role: 'VIEWER', version: null },
        });
        await waitFor(() => expect(document.body).toHaveTextContent('Islestone role changed for m-editor@example.com'));
    });

    it('the default option removes the row, naming its version', async () => {
        const calls = renderAs('ADMIN', { pm: true });
        await settled();
        await choose('module-role-select-PM-m-viewer', 'Default: Viewer');
        await waitFor(() => expect(puts(calls)).toHaveLength(1));
        expect(puts(calls)[0].body).toEqual({ module: 'PM', role: null, version: 3 });
    });

    it('offers the module owner role to an OWNER and not to an ADMIN', async () => {
        renderAs('ADMIN', { pm: true });
        await settled();
        await withOptions('module-role-select-PM-m-editor', (labels) =>
            expect(labels).toEqual(['Default: Member', 'Admin', 'Member', 'Viewer']),
        );
    });

    it('an OWNER is offered it', async () => {
        renderAs('OWNER', { pm: true });
        await settled();
        await withOptions('module-role-select-PM-m-editor', (labels) =>
            expect(labels).toEqual(['Default: Member', 'Owner', 'Admin', 'Member', 'Viewer']),
        );
    });
});
