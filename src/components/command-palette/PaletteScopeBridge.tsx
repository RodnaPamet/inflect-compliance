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
import { heldGrantedModulesOfKey, heldModulesKey, type GrantedModuleId } from '@/lib/modules/gate';
import { isConfinedRole } from '@/lib/roles';
import { setPaletteScope, getPaletteScope } from '@/lib/palette/palette-scope';
import { legacyRecentsStorageKey } from '@/lib/palette/recents';
import { modulesSearchedBy } from '@/lib/search/module-search';

export function PaletteScopeBridge() {
    const { tenantSlug, userId, modules, membershipRole, appPermissions } = useTenantContext();
    // A person kept to pages of their own has no page of the workspace to go to (issue 6845).
    const closed = membershipRole !== undefined && isConfinedRole(membershipRole);
    const held = heldModulesKey(modules);
    // As one string, like `held`: what the effect below depends on.
    const searched = modulesSearchedBy(heldGrantedModulesOfKey(held), appPermissions).join();

    useEffect(() => {
        const heldModules = heldGrantedModulesOfKey(held);
        const asked: readonly string[] = searched.split(',');
        const scope = { tenantSlug, userId, heldModules, searchedModules: heldModules.filter((m: GrantedModuleId) => asked.includes(m)), ...(closed ? { closed } : {}) };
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
