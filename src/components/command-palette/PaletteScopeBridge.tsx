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
import { heldGrantedModules } from '@/lib/modules/navigation';
import { setPaletteScope, getPaletteScope } from '@/lib/palette/palette-scope';
import { legacyRecentsStorageKey } from '@/lib/palette/recents';

export function PaletteScopeBridge() {
    const { tenantSlug, userId, modules } = useTenantContext();
    const crm = modules.crm === true;
    const erp = modules.erp === true;

    useEffect(() => {
        const scope = { tenantSlug, userId, heldModules: heldGrantedModules({ crm, erp }) };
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
    }, [tenantSlug, userId, crm, erp]);

    return null;
}
