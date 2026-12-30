/** The dialogs' side of `usecases/leaver-access-views.ts`: where to ask, and one answer out of several parts. Client-safe. */
import { LISTED_MAX, type LeaverAccessGroup, type LeaverAccessItem, type LeaverAccessPreview } from './kinds';

/** Memberships one request names: its address stays well under any proxy's limit. */
const PER_REQUEST = 100;

/** What is about to be done to the members a dialog names. */
export type MemberLeaverAct = 'remove' | 'deactivate';

/** The addresses that ask about these members, for `useTenantApiUrl`. */
export function memberPreviewPaths(act: MemberLeaverAct, membershipIds: readonly string[]): string[] {
    const paths: string[] = [];
    for (let at = 0; at < membershipIds.length; at += PER_REQUEST) {
        const query = new URLSearchParams([['act', act], ...membershipIds.slice(at, at + PER_REQUEST).map((id) => ['membershipId', id])]);
        paths.push(`/admin/members/leaver-access?${query.toString()}`);
    }
    return paths;
}

/** Those in use first, as each part has them. */
const inUseFirst = (a: LeaverAccessItem, b: LeaverAccessItem) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '');

function merged<K extends LeaverAccessGroup['kind']>(lists: ReadonlyArray<ReadonlyArray<LeaverAccessGroup<K>>>): Array<LeaverAccessGroup<K>> {
    const byKind = new Map<K, LeaverAccessGroup<K>>();
    for (const group of lists.flat()) {
        const had = byKind.get(group.kind);
        byKind.set(group.kind, had ? { kind: group.kind, count: had.count + group.count, items: [...had.items, ...group.items].sort(inUseFirst).slice(0, LISTED_MAX) } : group);
    }
    return [...byKind.values()];
}

export function mergePreviews(parts: readonly LeaverAccessPreview[]): LeaverAccessPreview {
    return {
        people: parts.reduce((sum, p) => sum + p.people, 0),
        skipped: parts.reduce((sum, p) => sum + p.skipped, 0),
        stops: merged(parts.map((p) => p.stops)),
        staying: merged(parts.map((p) => p.staying)),
    };
}
