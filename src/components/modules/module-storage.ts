/**
 * What the browser keeps for a module, and how it is forgotten (Inflect
 * Business P01.2).
 *
 * Two things only, both keyed by workspace AND person:
 *   - each module's remembered location (path and query: its filters and the
 *     record it had open), in `sessionStorage`, one key per module;
 *   - the command palette's recent items, in `localStorage`, one list per
 *     workspace and person, which may hold a module page.
 *
 * `forgetModule` drops both for one module. It runs when a module turns out
 * not to be held any more (the switcher, on every page, for every module the
 * workspace does not hold; the module guard, the moment the server refuses),
 * so a withdrawn module leaves no title, filter or link behind to reappear.
 *
 * Every storage call is wrapped: a browser that refuses storage (private
 * mode, a full quota) loses the memory, never the page.
 */
import { loadRecents, recentsStorageKey, serializeRecents } from '@/lib/palette/recents';
import { moduleLocationKey, rememberedHref } from '@/lib/modules/navigation';
import { moduleOwningPathname, type GrantedModuleId } from '@/lib/modules/gate';

function session(): Storage | null {
    try {
        return typeof window === 'undefined' ? null : window.sessionStorage;
    } catch {
        return null;
    }
}

function local(): Storage | null {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
}

/** Remember `href` (a full `/t/<slug>/…` path, query included) as `module`'s location. */
export function rememberModuleLocation(tenantSlug: string, userId: string, module: GrantedModuleId, href: string): void {
    if (rememberedHref(href, tenantSlug, module) === null) return;
    try {
        session()?.setItem(moduleLocationKey(tenantSlug, userId, module), href);
    } catch {
        /* storage refused: nothing remembered */
    }
}

/** The workspace-relative location `module` was last left at, or `null`. */
export function readModuleLocation(tenantSlug: string, userId: string, module: GrantedModuleId): string | null {
    try {
        return rememberedHref(session()?.getItem(moduleLocationKey(tenantSlug, userId, module)) ?? null, tenantSlug, module);
    } catch {
        return null;
    }
}

/** Drop everything the browser keeps for `module` in this workspace, for this person. */
export function forgetModule(tenantSlug: string, userId: string, module: GrantedModuleId): void {
    try {
        session()?.removeItem(moduleLocationKey(tenantSlug, userId, module));
    } catch {
        /* nothing to forget */
    }
    const store = local();
    if (!store) return;
    try {
        const key = recentsStorageKey(tenantSlug, userId);
        const raw = store.getItem(key);
        if (raw === null) return;
        const items = loadRecents(JSON.parse(raw));
        const kept = items.filter((item) => moduleOwningPathname(item.href) !== module);
        if (kept.length !== items.length) store.setItem(key, JSON.stringify(serializeRecents(kept)));
    } catch {
        /* an unreadable list is left for loadRecents to reject */
    }
}
