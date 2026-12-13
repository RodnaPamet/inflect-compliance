'use client';

/**
 * The granted modules this workspace holds, from the tenant context
 * (Inflect Business P01.2).
 *
 * Its own file, apart from `ModuleNavigation.tsx`, because the sidebar of
 * every workspace asks it on every page, and the answer is almost always
 * "none". The switcher, the rail, the manifests and their glyphs are loaded
 * only when it is not (`SidebarNav.tsx`), so a workspace holding no module
 * carries none of them in its first load.
 */
import { useMemo } from 'react';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { heldGrantedModules, type GrantedModuleId } from '@/lib/modules/gate';

export function useHeldModules(): GrantedModuleId[] {
    const { modules } = useTenantContext();
    const crm = modules.crm === true;
    const erp = modules.erp === true;
    return useMemo(() => heldGrantedModules({ crm, erp }), [crm, erp]);
}
