/**
 * The shell's module navigation, as data (Inflect Business P01.2).
 *
 * The switcher lists the workspace's own product (GRC or Audit, by edition)
 * and each granted module the workspace holds, and nothing else. Inside a
 * module the sidebar swaps the product's sections for that module's own rail,
 * read from its manifest. Each module remembers where the person last was in
 * it (path and query, so its filters and the record it had open), per
 * workspace, per person, per module, so a round trip through another module
 * comes back to the same filtered list.
 *
 * Pure and client-safe: no storage, no React. The components in
 * `src/components/modules/` bind it.
 *
 * Whether a workspace HOLDS a module is the server's answer
 * (`tenant-modules.ts`), threaded through the tenant context as
 * `modules.crm` / `modules.erp`. Absent reads as not held: the switcher and the
 * rail never offer a module on a missing answer, and the server refuses its
 * paths whatever the client offers.
 */
import type { ProductEdition } from '@/lib/edition/edition';
import { uiStorageKey } from '@/lib/ui-storage';
import { GRANTED_MODULES, classifyModulePath, type GrantedModuleId } from './gate';
import { GRANTED_MODULE_MANIFESTS } from './registry';
import type { ModuleId, ModuleNavItem } from './manifest-types';

/** One switcher entry: the module and the workspace-relative page it opens. */
export interface SwitcherEntry {
    /** A module, or `WORKSPACE`: the Platform pages, where the workspace has no product of its own. */
    readonly id: ModuleId | 'WORKSPACE';
    /** A path after `/t/<slug>`, starting with `/`, query included. */
    readonly href: string;
}

/**
 * The switcher's entries. EMPTY when the workspace holds no granted module, so
 * the shell of every existing workspace is unchanged: nothing to switch to,
 * nothing drawn. Otherwise the workspace's own product first, at its
 * dashboard, then each held module at its remembered location or its home.
 *
 * An EXPLICIT module workspace reaches neither product (`offersOwn` false): its
 * first entry is the Platform's own pages, at the mode's home
 * (`explicitPolicyHome`), so a person on a module's rail still has a way back.
 */
export function switcherEntries(
    edition: ProductEdition,
    held: readonly GrantedModuleId[],
    remembered: (module: GrantedModuleId) => string | null = () => null,
    offersOwn = true,
): SwitcherEntry[] {
    if (held.length === 0) return [];
    const own: SwitcherEntry = offersOwn
        ? { id: edition === 'AUDIT' ? 'AUDIT' : 'GRC', href: '/dashboard' }
        : { id: 'WORKSPACE', href: '/tasks' };
    return [
        own,
        ...GRANTED_MODULES.filter((m) => held.includes(m)).map((m) => ({
            id: m,
            href: remembered(m) ?? `/${GRANTED_MODULE_MANIFESTS[m].home}`,
        })),
    ];
}

/** The rail a module page shows in place of the product's sections. */
export function moduleRail(module: GrantedModuleId): readonly ModuleNavItem[] {
    return GRANTED_MODULE_MANIFESTS[module].navigation;
}

/** One group of a rail: its heading key (`null`: under the module's name) and its entries. */
export interface ModuleRailGroup {
    readonly sectionKey: string | null;
    readonly items: readonly ModuleNavItem[];
}

/**
 * A rail as the person sees it: the entries whose `permission` they hold (an
 * entry with none is everyone's), grouped by `sectionKey` in the order each
 * group's first entry appears, empty groups left out.
 */
export function railGroups(items: readonly ModuleNavItem[], holds: (permission: string) => boolean): ModuleRailGroup[] {
    const groups = new Map<string | null, ModuleNavItem[]>();
    for (const item of items) {
        if (item.permission !== undefined && !holds(item.permission)) continue;
        const key = item.sectionKey ?? null;
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    return [...groups].map(([sectionKey, entries]) => ({ sectionKey, items: entries }));
}

/** Whether a permission set holds `domain.action` (a dotted key from a manifest). */
export function holdsDottedKey(permissions: unknown, key: string): boolean {
    const [domain, action, ...rest] = key.split('.');
    if (!domain || !action || rest.length > 0) return false;
    const set = (permissions as Record<string, Record<string, unknown> | undefined> | null | undefined)?.[domain];
    return set?.[action] === true;
}

// ─── Remembered location, per workspace, person and module ───

/** Prefix of every remembered-location key. */
export const MODULE_LOCATION_PREFIX = uiStorageKey('modules', 'location');

/**
 * The storage key of one module's remembered location. Keyed by workspace,
 * person AND module, so nothing one module remembers is read by another, and
 * nothing one person remembers is read by another on a shared browser.
 */
export function moduleLocationKey(tenantSlug: string, userId: string, module: GrantedModuleId): string {
    return `${MODULE_LOCATION_PREFIX}:${tenantSlug}:${userId}:${GRANTED_MODULE_MANIFESTS[module].root}`;
}

const MAX_REMEMBERED_LENGTH = 2048;

/**
 * A remembered location the switcher may link to: the workspace-relative part
 * (`/crm/accounts?q=acme`) of a path under `module` in THIS workspace, or
 * `null`. Storage is the browser's, so anything else it holds is ignored:
 * another workspace, another module, a scheme, a protocol-relative or
 * backslashed path, a fragment, or an over-long value.
 */
export function rememberedHref(stored: unknown, tenantSlug: string, module: GrantedModuleId): string | null {
    if (typeof stored !== 'string' || stored.length === 0 || stored.length > MAX_REMEMBERED_LENGTH) return null;
    if (stored.includes('\\') || stored.includes('#') || stored.startsWith('//')) return null;
    const prefix = `/t/${tenantSlug}/`;
    if (!stored.startsWith(prefix)) return null;
    const [pathname] = stored.split('?');
    if (pathname.includes('//')) return null;
    const path = classifyModulePath(pathname);
    if (path.kind !== 'module' || path.adminSection || path.module !== module || path.api) return null;
    if (path.tenantSlug !== tenantSlug) return null;
    return stored.slice(prefix.length - 1);
}
