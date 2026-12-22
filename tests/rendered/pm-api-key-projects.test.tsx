/**
 * The Islestone half of the API keys page (Islestone module A37a; Islestone's
 * `tests/rendered/api-keys-settings.test.tsx`, its scopes and projects, same
 * licensor):
 *
 *   - its scopes are offered only where the workspace holds the module, and
 *     only those the person's own role in it holds;
 *   - the projects appear with the first such scope, are sent as the key's
 *     limit, and are left out of the request when none is chosen;
 *   - projects that could not be read say so, never an empty list;
 *   - a limited key's row names its projects, and says when they are gone.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => {
    const manual = jest.requireActual('../../__mocks__/next-intl.js');
    const cache = new Map<string, unknown>();
    return {
        ...manual,
        useTranslations: (ns: string) => {
            if (!cache.has(ns)) cache.set(ns, manual.useTranslations(ns));
            return cache.get(ns);
        },
    };
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/admin/api-keys',
    useSearchParams: () => new URLSearchParams(),
}));

import { SWRConfig } from 'swr';

import ApiKeysPage from '@/app/t/[tenantSlug]/(app)/admin/api-keys/page';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

const en = require('../../messages/en.json');
const K = en.admin.apiKeys;

const PROJECTS = [
    { id: 'p1', name: 'Login revamp', keyPrefix: 'ENG' },
    { id: 'p2', name: 'Billing', keyPrefix: 'BIL' },
];
const KEY = {
    id: 'key-1',
    name: 'Sync',
    keyPrefix: 'iflk_1a2b3c4d',
    scopes: ['pm_work_items:read'],
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    lastUsedIp: null,
    createdById: 'u1',
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: { id: 'u1', name: 'Olive', email: 'olive@example.com' },
    agentId: null,
    maxAutonomyLevel: null,
    agent: null,
};

let posted: Array<Record<string, unknown>> = [];

function mount({ pm = true, pmRole = 'OWNER', projects = true, keys = [KEY] as unknown[] } = {}) {
    posted = [];
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        let status = 200;
        let body: unknown = {};
        if (u.includes('/pm/projects')) {
            status = projects ? 200 : 500;
            body = projects ? PROJECTS : { error: { code: 'INTERNAL', message: 'No answer.' } };
        } else if (u.includes('/admin/agents')) body = { agents: [] };
        else if (init?.method === 'POST') {
            posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
            body = { ...KEY, id: 'key-2', plaintext: 'iflk_secret' };
        } else if (u.endsWith('/admin/api-keys')) body = keys;
        return { ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
    }) as unknown as typeof fetch;
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
            <TooltipProvider>
                <TenantProvider
                    value={{
                        userId: 'u1',
                        tenantId: 'tenant-1',
                        tenantSlug: 'acme',
                        tenantName: 'Acme',
                        role: 'ADMIN',
                        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
                        appPermissions: withModuleRoles(getPermissionsForRole('ADMIN'), pm ? { PM: pmRole } : {}),
                        modules: { processCanvas: false, pm },
                    }}
                >
                    <ApiKeysPage />
                </TenantProvider>
            </TooltipProvider>
        </SWRConfig>,
    );
}

const byId = (id: string) => document.getElementById(id);
const shown = (id: string) =>
    waitFor(() => {
        const el = byId(id);
        if (!el) throw new Error(`#${id} not shown`);
        return el;
    });
const PM_SCOPE_IDS = ['scope-pm-read', 'scope-pm_work_items-read', 'scope-pm_work_items-write', 'scope-pm_comments-write', 'scope-pm_work_items-delete'];
const offered = () => PM_SCOPE_IDS.filter((id) => byId(id) !== null);

async function openForm() {
    fireEvent.click(await shown('create-api-key-btn'));
    await shown('create-key-form');
}
async function submit(name = 'Sync key') {
    fireEvent.change(await shown('key-name-input'), { target: { value: name } });
    fireEvent.click(await shown('key-submit-btn'));
    await waitFor(() => expect(posted).toHaveLength(1));
}

describe('the API keys page, for Islestone', () => {
    it('offers an Owner every scope of the module', async () => {
        mount();
        await openForm();
        expect(offered()).toEqual(PM_SCOPE_IDS);
    });

    it('offers a Member everything but deleting', async () => {
        mount({ pmRole: 'MEMBER' });
        await openForm();
        expect(offered()).toEqual(PM_SCOPE_IDS.filter((id) => id !== 'scope-pm_work_items-delete'));
    });

    it('offers none of them where the workspace does not hold the module', async () => {
        mount({ pm: false });
        await openForm();
        expect(offered()).toEqual([]);
        expect(byId('key-projects-select')).toBeNull();
    });

    it('asks for projects with the first such scope, and sends the chosen ones as the key’s limit', async () => {
        mount();
        await openForm();
        expect(byId('key-projects-select')).toBeNull();
        fireEvent.click(await shown('scope-pm_work_items-read'));
        const trigger = await shown('key-projects-select');
        expect(trigger).toHaveTextContent(K.projectsPlaceholder);
        fireEvent.click(trigger);
        fireEvent.click(await screen.findByText('ENG · Login revamp'));
        await submit();
        expect(posted[0]).toMatchObject({ scopes: ['pm_work_items:read'], moduleLimits: { PM: { projectIds: ['p1'] } } });
    });

    it('sends no limit when none is chosen', async () => {
        mount();
        await openForm();
        fireEvent.click(await shown('scope-pm-read'));
        await shown('key-projects-select');
        await submit();
        expect(posted[0]).not.toHaveProperty('moduleLimits');
    });

    it('says that the projects could not be loaded, instead of offering none', async () => {
        mount({ projects: false });
        await openForm();
        fireEvent.click(await shown('scope-pm-read'));
        expect(await shown('key-projects-load-failed')).toHaveTextContent(K.projectsLoadFailed);
    });

    it('names a limited key’s projects in its row, and says when they are gone', async () => {
        mount({
            keys: [
                { ...KEY, moduleLimits: { PM: { projects: PROJECTS, hiddenProjectCount: 1 } } },
                { ...KEY, id: 'key-3', name: 'Old sync', moduleLimits: { PM: { projects: [], hiddenProjectCount: 2 } } },
                { ...KEY, id: 'key-4', name: 'Open sync', moduleLimits: {} },
            ],
        });
        const rows = await screen.findAllByTestId('key-projects');
        expect(rows.map((r) => r.textContent)).toEqual(['Only ENG, BIL and 1 more', K.projectsNone]);
    });
});
