/**
 * Bounded recent-items model for the command palette.
 *
 * Pure helpers — no React, no `localStorage` calls. The palette
 * binds these via `useLocalStorage` (the project's SSR-safe hook
 * at `src/components/ui/hooks/use-local-storage.ts`); the helpers
 * here just operate on `RecentItem[]` so the model is unit-
 * testable without a DOM.
 *
 * Design choices:
 *
 *   - **Per-workspace, per-person key** (per-person since Inflect
 *     Business P01.2). Switching workspaces doesn't leak the wrong
 *     workspace's entities, and two people on one browser don't see
 *     each other's. The key carries the slug and the user id; the
 *     older per-workspace list is removed (`legacyRecentsStorageKey`).
 *   - **Per-module visibility**. An item under a module the workspace
 *     no longer holds is hidden (`recentsVisibleFor`) and forgotten
 *     (`src/components/modules/module-storage.ts`).
 *   - **FIFO with dedupe-on-touch**. Picking the same entity
 *     again moves it to the top instead of stacking duplicates.
 *     The list stays bounded at `MAX_RECENTS` so a power user
 *     who picks 200 controls in a session doesn't bloat
 *     localStorage.
 *   - **Schema-versioned payload**. The wire shape carries a
 *     `version` field so a future migration (e.g. adding a
 *     `favourite` flag) can detect + reject older blobs without
 *     blowing up. `loadRecents` rejects unknown shapes silently.
 *   - **Type-narrow**. `RecentItem.type` mirrors the search
 *     contract's `SearchHitType` — adding a new entity kind to
 *     search auto-extends recents without a separate touch.
 */

import { SEARCH_TYPE_DEFAULTS, type SearchHit, type SearchHitType } from '@/lib/search/types';
import { uiStorageKey } from '@/lib/ui-storage';
import { moduleOfPathname } from '@/lib/modules/navigation';
import type { GrantedModuleId } from '@/lib/modules/gate';

// ─── Public types ─────────────────────────────────────────────────────

export interface RecentItem {
    type: SearchHitType;
    id: string;
    title: string;
    href: string;
    iconKey: SearchHit['iconKey'];
    /** ms since epoch — for ordering on load + display tooltips. */
    lastVisitedAt: number;
}

interface RecentsBlob {
    version: 1;
    items: RecentItem[];
}

// ─── Tunables ─────────────────────────────────────────────────────────

/** Cap on stored recents per tenant. Keeps localStorage bounded + the palette readable. */
export const MAX_RECENTS = 10;

/** Storage key prefix; the workspace slug and the user id are appended. */
export const RECENTS_STORAGE_PREFIX = uiStorageKey('palette', 'recents');

/** One person's recent items in one workspace. */
export function recentsStorageKey(tenantSlug: string, userId: string): string {
    return `${RECENTS_STORAGE_PREFIX}:${tenantSlug}:${userId}`;
}

/** The per-workspace key used before recents were per person; only ever removed. */
export function legacyRecentsStorageKey(tenantSlug: string): string {
    return `${RECENTS_STORAGE_PREFIX}:${tenantSlug}`;
}

/**
 * The items the palette may show: everything outside a granted module, and a
 * module page only while the workspace holds that module.
 */
export function recentsVisibleFor(
    items: ReadonlyArray<RecentItem>,
    heldModules: ReadonlyArray<GrantedModuleId>,
): RecentItem[] {
    return items.filter((item) => {
        const owner = moduleOfPathname(item.href);
        return owner === null || heldModules.includes(owner);
    });
}

// ─── Pure helpers ─────────────────────────────────────────────────────

/**
 * Append (or move-to-top) an item, dedupe by `(type, id)`, cap at
 * `MAX_RECENTS`. Returns a new array — never mutates the input.
 */
export function addRecent(
    list: ReadonlyArray<RecentItem>,
    item: Omit<RecentItem, 'lastVisitedAt'>,
    nowMs: number = Date.now(),
): RecentItem[] {
    const next: RecentItem = { ...item, lastVisitedAt: nowMs };
    const filtered = list.filter(
        (r) => !(r.type === item.type && r.id === item.id),
    );
    return [next, ...filtered].slice(0, MAX_RECENTS);
}

/**
 * Build a `RecentItem` from a unified-search hit. Lifts the
 * conversion out of the click handler so render-side code stays
 * narrow.
 */
export function recentFromHit(hit: SearchHit): Omit<RecentItem, 'lastVisitedAt'> {
    return {
        type: hit.type,
        id: hit.id,
        title: hit.title,
        href: hit.href,
        iconKey: hit.iconKey,
    };
}

/**
 * Defensive load — the localStorage value may be a stale blob
 * from an older schema, or a value tampered with by another tab.
 * Returns `[]` for any non-conforming input rather than throwing,
 * so a corrupted local store can never break palette open.
 */
export function loadRecents(raw: unknown): RecentItem[] {
    if (!raw || typeof raw !== 'object') return [];
    const blob = raw as Partial<RecentsBlob>;
    if (blob.version !== 1) return [];
    if (!Array.isArray(blob.items)) return [];
    const out: RecentItem[] = [];
    for (const it of blob.items) {
        if (!isValidItem(it)) continue;
        out.push(it);
        if (out.length >= MAX_RECENTS) break;
    }
    return out;
}

/**
 * Serialise to the wire shape `useLocalStorage` will JSON-encode.
 * Centralising the version bump here means the wire shape and
 * `loadRecents`'s expectations can never drift.
 */
export function serializeRecents(items: ReadonlyArray<RecentItem>): RecentsBlob {
    return { version: 1, items: items.slice(0, MAX_RECENTS) };
}

// Derived from the search contract's own table, never listed by hand: a
// hand-kept copy named five of the eight searchable kinds, so an asset, task
// or test opened from the palette was stored and then dropped on every load
// (#5316).
const VALID_TYPES: ReadonlySet<SearchHitType> = new Set(
    Object.keys(SEARCH_TYPE_DEFAULTS) as SearchHitType[],
);

const VALID_ICONS: ReadonlySet<SearchHit['iconKey']> = new Set(
    Object.values(SEARCH_TYPE_DEFAULTS).map((d) => d.iconKey),
);

function isValidItem(value: unknown): value is RecentItem {
    if (!value || typeof value !== 'object') return false;
    const v = value as Partial<RecentItem>;
    return (
        typeof v.type === 'string' &&
        VALID_TYPES.has(v.type as SearchHitType) &&
        typeof v.id === 'string' &&
        v.id.length > 0 &&
        typeof v.title === 'string' &&
        typeof v.href === 'string' &&
        v.href.startsWith('/') &&
        typeof v.iconKey === 'string' &&
        VALID_ICONS.has(v.iconKey as SearchHit['iconKey']) &&
        typeof v.lastVisitedAt === 'number' &&
        Number.isFinite(v.lastVisitedAt)
    );
}
