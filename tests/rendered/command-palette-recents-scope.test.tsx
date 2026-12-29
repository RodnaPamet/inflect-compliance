/**
 * The command palette's recent items follow the person and the module grant
 * (Inflect Business P01.2).
 *
 * The palette sits above the tenant provider, so the tenant layout publishes
 * whose palette it is (`PaletteScopeBridge` → `palette-scope.ts`). With no
 * scope for the URL's workspace no list is read; with one, the list is the
 * person's own, and an item under a module the workspace does not hold is
 * hidden. The per-workspace list kept before is dropped, since nobody can be
 * named as its owner.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const navigationMock = { pathname: '/t/acme/dashboard' };
jest.mock('next/navigation', () => ({
    usePathname: () => navigationMock.pathname,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), forward: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
}));
jest.mock('next-auth/react', () => ({ signOut: jest.fn(), signIn: jest.fn() }));

import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { __setIsMacForTests } from '@/lib/hooks/keyboard-shortcut-internals';
import { CommandPalette, CommandPaletteProvider } from '@/components/command-palette';
import { PaletteScopeBridge } from '@/components/command-palette/PaletteScopeBridge';
import { setPaletteScope, getPaletteScope } from '@/lib/palette/palette-scope';
import { legacyRecentsStorageKey, recentsStorageKey } from '@/lib/palette/recents';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';
import { getPermissionsForRole } from '@/lib/permissions';
import { CONFINED_ROLES } from '@/lib/roles';

import { makeRequestContext } from '../helpers/make-context';

const ITEMS = [
    { type: 'control', id: 'c1', title: 'Access control policy', href: '/t/acme/controls/c1', iconKey: 'shield-check', lastVisitedAt: 3 },
    { type: 'control', id: 'crm1', title: 'Demo Retail Group', href: '/t/acme/crm/accounts?account=crm-acc-03', iconKey: 'shield-check', lastVisitedAt: 2 },
    { type: 'control', id: 'erp1', title: 'Trial balance', href: '/t/acme/erp/ledger', iconKey: 'shield-check', lastVisitedAt: 1 },
];

function seed(key: string) {
    window.localStorage.setItem(key, JSON.stringify({ version: 1, items: ITEMS }));
}

function openPalette() {
    render(
        <KeyboardShortcutProvider>
            <CommandPaletteProvider>
                <CommandPalette />
            </CommandPaletteProvider>
        </KeyboardShortcutProvider>,
    );
    act(() => {
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    });
}

function recentTitles(): string[] {
    return screen.queryAllByTestId('palette-recent-item').map((el) => el.textContent ?? '');
}

beforeEach(() => {
    __setIsMacForTests(false);
    navigationMock.pathname = '/t/acme/dashboard';
    window.localStorage.clear();
    setPaletteScope(null);
    seed(recentsStorageKey('acme', 'user-1'));
});
afterEach(() => {
    cleanup();
    __setIsMacForTests(null);
});

describe('whose recents the palette shows', () => {
    it('shows none with no scope: nobody to attribute a list to', () => {
        openPalette();
        expect(screen.queryByTestId('palette-recents-group')).toBeNull();
    });

    it('shows none when the scope is another workspace than the URL\'s', () => {
        setPaletteScope({ tenantSlug: 'beta', userId: 'user-1', heldModules: ['CRM', 'ERP'] });
        openPalette();
        expect(screen.queryByTestId('palette-recents-group')).toBeNull();
    });

    it('shows another person nothing of this person\'s list', () => {
        setPaletteScope({ tenantSlug: 'acme', userId: 'user-2', heldModules: ['CRM', 'ERP'] });
        openPalette();
        expect(screen.queryByTestId('palette-recents-group')).toBeNull();
    });

    it('hides every module item for a workspace holding no module', () => {
        setPaletteScope({ tenantSlug: 'acme', userId: 'user-1', heldModules: [] });
        openPalette();
        const titles = recentTitles();
        expect(titles.some((t) => t.includes('Access control policy'))).toBe(true);
        expect(titles.some((t) => t.includes('Demo Retail Group') || t.includes('Trial balance'))).toBe(false);
    });

    it('shows only the held module\'s items', () => {
        setPaletteScope({ tenantSlug: 'acme', userId: 'user-1', heldModules: ['CRM'] });
        openPalette();
        const titles = recentTitles();
        expect(titles.some((t) => t.includes('Demo Retail Group'))).toBe(true);
        expect(titles.some((t) => t.includes('Trial balance'))).toBe(false);
    });
});

describe('the scope bridge', () => {
    function tenant(modules: { crm?: boolean; erp?: boolean; pm?: boolean }): TenantContextValue {
        return {
            userId: 'user-1',
            tenantId: 'tenant-1',
            tenantSlug: 'acme',
            tenantName: 'Acme',
            role: 'OWNER',
            membershipRole: 'OWNER',
            permissions: makeRequestContext('OWNER').permissions,
            appPermissions: getPermissionsForRole('OWNER'),
            modules: { processCanvas: false, ...modules },
        };
    }

    function press(membershipRole: TenantContextValue['membershipRole']) {
        render(
            <TenantProvider value={{ ...tenant({}), membershipRole }}>
                <PaletteScopeBridge />
            </TenantProvider>,
        );
        openPalette();
    }

    it.each(CONFINED_ROLES)('does not open for %s, who has no page of the workspace (issue 6845)', (role) => {
        press(role);
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens for everybody else', () => {
        press('READER');
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('publishes the workspace, person and held modules, and withdraws them on unmount', () => {
        const { unmount } = render(
            <TenantProvider value={tenant({ erp: true })}>
                <PaletteScopeBridge />
            </TenantProvider>,
        );
        expect(getPaletteScope()).toEqual({ tenantSlug: 'acme', userId: 'user-1', heldModules: ['ERP'], searchedModules: [] });
        unmount();
        expect(getPaletteScope()).toBeNull();
    });

    it('names the modules whose search answers this person: CRM for its people, not for an auditor of the workspace', () => {
        const searchedBy = (role: 'EDITOR' | 'AUDITOR') => {
            const { unmount } = render(
                <TenantProvider value={{ ...tenant({ crm: true, pm: true }), role, membershipRole: role, appPermissions: getPermissionsForRole(role) }}>
                    <PaletteScopeBridge />
                </TenantProvider>,
            );
            const { heldModules, searchedModules } = getPaletteScope()!;
            unmount();
            expect(heldModules).toEqual(['CRM', 'PM']);
            return searchedModules;
        };
        expect(getPermissionsForRole('AUDITOR').crm.view).toBe(false);
        expect([searchedBy('EDITOR')?.includes('CRM'), searchedBy('AUDITOR')?.includes('CRM')]).toEqual([true, false]);
    });

    it('drops the per-workspace list kept before recents were per person', () => {
        seed(legacyRecentsStorageKey('acme'));
        render(
            <TenantProvider value={tenant({})}>
                <PaletteScopeBridge />
            </TenantProvider>,
        );
        expect(window.localStorage.getItem(legacyRecentsStorageKey('acme'))).toBeNull();
        expect(window.localStorage.getItem(recentsStorageKey('acme', 'user-1'))).not.toBeNull();
    });
});
