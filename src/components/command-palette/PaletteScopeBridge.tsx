'use client';

/**
 * Publishes the workspace, person and held modules to the command palette
 * (Inflect Business P01.2; see `src/lib/palette/palette-scope.ts`). Rendered
 * once by the tenant layout, inside the tenant provider. Renders nothing.
 *
 * It also removes the recent-items list this browser kept per workspace
 * before the list was per person: that list cannot be attributed to anybody,
 * so it is dropped rather than shown to whoever signs in next.
 */
import { useEffect } from 'react';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { heldGrantedModulesOfKey, heldModulesKey } from '@/lib/modules/gate';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import { MODULE_SEARCH_PERMISSION } from '@/lib/search/module-search';
import { isConfinedRole } from '@/lib/roles';
import { setPaletteScope, getPaletteScope } from '@/lib/palette/palette-scope';
import { legacyRecentsStorageKey } from '@/lib/palette/recents';

export function PaletteScopeBridge() {
    const { tenantSlug, userId, modules, membershipRole, appPermissions } = useTenantContext();
    // A person kept to pages of their own has no page of the workspace to go to (issue 6845).
    const closed = membershipRole !== undefined && isConfinedRole(membershipRole);
    const held = heldModulesKey(modules);
    // Not to ask a module's search for somebody it would refuse (`MODULE_SEARCH_PERMISSION`).
    const searched = heldGrantedModulesOfKey(held)
        .filter((m) => {
            const keys = MODULE_SEARCH_PERMISSION[m];
            return keys === undefined || keys.some((key) => holdsDottedKey(appPermissions, key));
        })
        .join(',');

    useEffect(() => {
        const scope = { tenantSlug, userId, heldModules: heldGrantedModulesOfKey(held), searchedModules: heldGrantedModulesOfKey(held).filter((m) => searched.split(',').includes(m)), ...(closed ? { closed } : {}) };
        setPaletteScope(scope);
        try {
            window.localStorage.removeItem(legacyRecentsStorageKey(tenantSlug));
        } catch {
            /* storage refused: nothing kept to remove */
        }
        return () => {
            const now = getPaletteScope();
            if (now && now.tenantSlug === tenantSlug && now.userId === userId) setPaletteScope(null);
        };
    }, [tenantSlug, userId, held, searched, closed]);

    return null;
}
