/**
 * "No" to the owner's question 40 (Islestone module 8.4e): with the constant
 * `PUBLIC_LINKS_OFFERED` turned to `false`, and a deployment and a workspace that have
 * everything switched on, no address opens, no picture is served, no link is made, no page
 * speaks of one and there is no settings page. Nothing reaches the database: each answer is
 * given before anything is read.
 */
jest.mock('@/lib/pm/public-links/config', () => ({ ...jest.requireActual('@/lib/pm/public-links/config'), PUBLIC_LINKS_OFFERED: false }));
const mockDatabase = jest.fn(() => {
    throw new Error('the database was asked');
});
jest.mock('@/lib/db/rls-middleware', () => ({ ...jest.requireActual('@/lib/db/rls-middleware'), runWithoutRls: mockDatabase }));
jest.mock('@/lib/pm/db-context', () => ({ ...jest.requireActual('@/lib/pm/db-context'), runInPmContext: mockDatabase, runInPmReadContext: mockDatabase }));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/_lib/admin-page-gate', () => ({ gateAdminPage: async () => ({ allowed: true }) }));
jest.mock('@/components/pm/settings/PublicLinksSettings', () => ({ PublicLinksSettings: () => null }));

import { getPublicLinkSettings, getPublicLinkState, makePublicLink, setPublicLinksOn } from '@/app-layer/usecases/pm/public-link';
import { openPublicLink, openPublicPicture } from '@/app-layer/usecases/pm/public-link-read';
import type { RequestContext } from '@/app-layer/types';
import PublicLinksPage from '@/app/t/[tenantSlug]/(app)/admin/pm/public-links/page';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';

import { makeRequestContext } from '../../helpers/make-context';

const moduleRoles = { PM: 'OWNER' } as const;
const owner = makeRequestContext('OWNER', { heldModules: ['PM'], moduleRoles, appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never) } as never) as RequestContext;
const saved = process.env.PM_PUBLIC_LINKS;

describe('public links that the product does not have', () => {
    beforeAll(() => {
        process.env.PM_PUBLIC_LINKS = '1';
    });
    afterAll(() => {
        if (saved === undefined) delete process.env.PM_PUBLIC_LINKS;
        else process.env.PM_PUBLIC_LINKS = saved;
    });

    it('open nothing and are made by nobody, with every switch on', async () => {
        expect(await openPublicLink('k'.repeat(43))).toBeNull();
        expect(await openPublicPicture('k'.repeat(43), 'r'.repeat(22))).toBeNull();
        expect(await getPublicLinkState(owner, { projectId: 'p1' })).toBeNull();
        for (const act of [makePublicLink(owner, { projectId: 'p1' }, { lastDay: '2099-01-01' }), getPublicLinkSettings(owner), setPublicLinksOn(owner, true)]) {
            await expect(act).rejects.toMatchObject({ status: 404, message: 'Public links are not available.' });
        }
        expect(mockDatabase).not.toHaveBeenCalled();
    });

    it('have no settings page, whoever asks', async () => {
        await expect(PublicLinksPage({ params: Promise.resolve({ tenantSlug: 'acme' }) })).rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
    });
});
