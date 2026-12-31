/**
 * Whose palette this is (Inflect Business P01.2).
 *
 * The command palette is mounted once at the app root, ABOVE the tenant
 * provider, so it cannot read the tenant context. Its recent items are scoped
 * by workspace, person and module, so it needs the person and the modules the
 * workspace holds: the tenant layout publishes them here
 * (`PaletteScopeBridge`), and the palette subscribes.
 *
 * No scope, or a scope for another workspace than the URL's, means the
 * palette shows and records no recent items: a list it cannot attribute to a
 * person is a list it must not read.
 */
import { useSyncExternalStore } from 'react';
import type { GrantedModuleId } from '@/lib/modules/gate';

export interface PaletteScope {
    readonly tenantSlug: string;
    readonly userId: string;
    /** The granted modules the workspace holds; recents under any other are hidden. */
    readonly heldModules: readonly GrantedModuleId[];
    /** The held modules the palette asks for this person (`MODULE_SEARCH_PERMISSION`); absent reads as all of them. */
    readonly searchedModules?: readonly GrantedModuleId[];
    /** Somebody kept to pages of their own (an External auditor, a Client, a guest of a project): what the palette searches and opens is closed to them, so it does not open. */
    readonly closed?: boolean;
}

function sameModules(a: readonly GrantedModuleId[] = [], b: readonly GrantedModuleId[] = []): boolean {
    return a.length === b.length && a.every((m, i) => b[i] === m);
}

let current: PaletteScope | null = null;
const listeners = new Set<() => void>();

function sameScope(a: PaletteScope | null, b: PaletteScope | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return (
        a.tenantSlug === b.tenantSlug &&
        a.userId === b.userId &&
        a.closed === b.closed &&
        sameModules(a.heldModules, b.heldModules) &&
        (a.searchedModules === undefined) === (b.searchedModules === undefined) &&
        sameModules(a.searchedModules, b.searchedModules)
    );
}

/** Publish the scope (or `null` when the tenant tree unmounts). */
export function setPaletteScope(next: PaletteScope | null): void {
    if (sameScope(current, next)) return;
    current = next;
    for (const listener of listeners) listener();
}

export function getPaletteScope(): PaletteScope | null {
    return current;
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** The published scope; `null` on the server and outside a workspace. */
export function usePaletteScope(): PaletteScope | null {
    return useSyncExternalStore(subscribe, getPaletteScope, () => null);
}
