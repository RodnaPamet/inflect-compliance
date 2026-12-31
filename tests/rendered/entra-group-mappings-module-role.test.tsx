/**
 * The Entra group mappings and a role in Islestone (part 8.3b).
 *
 *   1. It appears only where the workspace holds the module, with the rule in
 *      words, in English and Bulgarian.
 *   2. The add row sends the role, and leaves it out when none is chosen.
 *   3. Each mapping's own picker saves at once; a refusal is shown and the
 *      mapping keeps what it had.
 *   4. No option is Owner or Guest. Without the members key nothing changes.
 */
import type { Role } from '@prisma/client';
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));

import { GroupMappingsSection } from '@/app/t/[tenantSlug]/(app)/admin/entra/GroupMappingsSection';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';
import bg from '../../messages/bg.json';
import en from '../../messages/en.json';

const MAPPINGS = [
    { id: 'map-ai', aadGroupId: 'g-ai', aadGroupName: 'AI people', role: 'AI_ADMIN', pmRole: null, priority: 10 },
    { id: 'map-ed', aadGroupId: 'g-ed', aadGroupName: 'Builders', role: 'EDITOR', pmRole: 'MEMBER', priority: 0 },
];
type Call = { url: string; method: string; body: Record<string, unknown> };

function draw(opts: { role?: Extract<Role, 'OWNER' | 'ADMIN'>; pm?: boolean; locale?: 'en' | 'bg'; members?: boolean; refuse?: string } = {}) {
    const { role = 'ADMIN', pm = true, locale = 'en', members = true, refuse } = opts;
    mockLocale = locale;
    const calls: Call[] = [];
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        if (!init?.method) return { ok: true, json: async () => MAPPINGS } as unknown as Response;
        calls.push({ url: String(url), method: init.method, body: JSON.parse(String(init.body)) });
        return (refuse
            ? { ok: false, status: 403, json: async () => ({ error: { code: 'FORBIDDEN', message: refuse } }) }
            : { ok: true, status: 200, json: async () => ({}) }) as unknown as Response;
    }) as unknown as typeof fetch;
    const permissions = getPermissionsForRole(role);
    const view = render(
        <TooltipProvider>
            <TenantProvider
                value={{
                    userId: 'viewer',
                    tenantId: 'tenant-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role,
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
                    appPermissions: { ...permissions, admin: { ...permissions.admin, members } },
                    modules: { processCanvas: false, pm },
                }}
            >
                <GroupMappingsSection apiUrl={(p) => `/api/t/acme${p}`} />
            </TenantProvider>
        </TooltipProvider>,
    );
    return { ...view, calls };
}

const picker = (id: string) => document.getElementById(id) as HTMLButtonElement | null;
const ofMapping = (id: string) => picker(`entra-mapping-module-role-${id}`);
const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
async function open(id: string) {
    return waitFor(() => {
        if (options().length === 0) fireEvent.click(picker(id)!);
        if (options().length === 0) throw new Error('no options rendered');
        return options();
    });
}
const choose = async (id: string, label: string) => {
    fireEvent.click((await open(id)).find((o) => o.textContent?.trim() === label)!);
};
const drawn = () => waitFor(() => expect(ofMapping('map-ed')).not.toBeNull());

describe('Entra group mappings: a role in Islestone', () => {
    it('nothing of it where the workspace does not hold the module', async () => {
        draw({ pm: false });
        await screen.findByText('Builders');
        expect(ofMapping('map-ed')).toBeNull();
        expect(picker('entra-mapping-module-role')).toBeNull();
        expect(document.body.textContent).not.toContain('Islestone');
    });

    it.each(['en', 'bg'] as const)('says the rule beside the form and passes axe (%s)', async (locale) => {
        const { container } = draw({ locale });
        await drawn();
        const words = (locale === 'en' ? en : bg).admin.entra.mappings;
        expect(document.getElementById('entra-mappings-module-rule')).toHaveTextContent(
            words.moduleRoleRule.replaceAll('{module}', 'Islestone'),
        );
        expect(ofMapping('map-ed')).toHaveAccessibleName(
            words.moduleRoleAria.replace('{module}', 'Islestone').replace('{name}', 'Builders'),
        );
        expect(await axe(container)).toHaveNoViolations();
    });

    it('offers no Owner and no Guest', async () => {
        draw({ role: 'OWNER' });
        await drawn();
        expect((await open('entra-mapping-module-role')).map((o) => o.textContent?.trim())).toEqual([
            'No role',
            'Admin',
            'Member',
            'Viewer',
        ]);
    });

    it('the add row sends the role chosen, and nothing of it when none is', async () => {
        const { calls } = draw();
        await drawn();
        const add = async () => {
            fireEvent.change(document.getElementById('entra-mapping-group-id')!, {
                target: { value: '11111111-1111-4111-8111-111111111111' },
            });
            const sent = calls.length;
            fireEvent.click(screen.getByRole('button', { name: 'Add mapping' }));
            await waitFor(() => expect(calls).toHaveLength(sent + 1));
        };
        await add();
        expect(calls[0].body).not.toHaveProperty('pmRole');
        await waitFor(() => expect(document.getElementById('entra-mapping-group-id')).toHaveValue(''));
        await choose('entra-mapping-module-role', 'Viewer');
        await add();
        expect(calls[1]).toMatchObject({ method: 'POST', body: { role: 'READER', pmRole: 'VIEWER' } });
    });

    it("a mapping's own picker saves at once, and to nothing", async () => {
        const { calls } = draw();
        await drawn();
        await choose('entra-mapping-module-role-map-ed', 'No role');
        await waitFor(() => expect(ofMapping('map-ed')).toHaveTextContent('No role'));
        expect(calls).toEqual([
            { url: '/api/t/acme/sso/entra/group-mappings/map-ed', method: 'PATCH', body: { pmRole: null } },
        ]);
    });

    it('a refusal is shown, and the mapping keeps its role', async () => {
        draw({ refuse: 'Only a holder of the members key can set a module role.' });
        await drawn();
        await choose('entra-mapping-module-role-map-ed', 'Admin');
        expect(await screen.findByText('Only a holder of the members key can set a module role.')).toBeInTheDocument();
        expect(ofMapping('map-ed')).toHaveTextContent('Member');
    });

    it('is not open to change without the members key, nor on a mapping only an Owner changes', async () => {
        const { unmount } = draw({ members: false });
        await drawn();
        expect(ofMapping('map-ed')).toBeDisabled();
        expect(picker('entra-mapping-module-role')).toBeDisabled();
        unmount();
        draw();
        await drawn();
        expect(ofMapping('map-ed')).not.toBeDisabled();
        expect(ofMapping('map-ai')).toBeDisabled();
    });
});
