/**
 * The admin console's module sections on its landing page (U24, P04.2c).
 *
 * A module's settings are a section of the one admin console, never a
 * console of its own. The landing offers each link a module declares in its
 * manifest (`adminNavigation`) only where the workspace holds the module and
 * the person holds the key the section's routes take, so nobody is shown a
 * link the server would refuse. The section's pages and routes ask the
 * module gate and the key again; this decides only what is offered.
 *
 * Pure and client-safe: the caller passes the workspace's held modules and a
 * reader of the person's keys.
 */
import { GRANTED_MODULES, type GrantedModuleId } from './gate';
import type { ModuleAdminNavItem } from './manifest-types';
import { GRANTED_MODULE_MANIFESTS } from './registry';

export interface ModuleAdminSection {
    readonly module: GrantedModuleId;
    readonly items: readonly ModuleAdminNavItem[];
}

/**
 * The sections to offer, in module order. A module the workspace does not
 * hold, or whose every link names a key the person lacks, is left out; an
 * absent list of held modules holds none.
 */
export function moduleAdminSections(
    held: readonly GrantedModuleId[] | null | undefined,
    holdsKey: (key: string) => boolean,
): ModuleAdminSection[] {
    const sections: ModuleAdminSection[] = [];
    for (const id of GRANTED_MODULES) {
        if (!held?.includes(id)) continue;
        const items = GRANTED_MODULE_MANIFESTS[id].adminNavigation.filter((item) => holdsKey(item.permission));
        if (items.length > 0) sections.push({ module: id, items });
    }
    return sections;
}
