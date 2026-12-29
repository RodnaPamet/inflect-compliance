/** The dialogs' side of `usecases/leaver-access-views.ts`: where to ask, and one answer out of several parts. Client-safe. */
import { NAMES_SHOWN, type LeaverAccessGroup, type LeaverAccessKind, type LeaverAccessPreview } from './kinds';

/** Memberships one request names: its address stays well under any proxy's limit. */
const PER_REQUEST = 100;

/** The addresses that ask about these members, for `useTenantApiUrl`. */
export function memberPreviewPaths(membershipIds: readonly string[]): string[] {
    const paths: string[] = [];
    for (let at = 0; at < membershipIds.length; at += PER_REQUEST) {
        const query = new URLSearchParams(membershipIds.slice(at, at + PER_REQUEST).map((id) => ['membershipId', id]));
        paths.push(`/admin/members/leaver-access?${query.toString()}`);
    }
    return paths;
}

function merged<K extends LeaverAccessKind>(lists: ReadonlyArray<ReadonlyArray<LeaverAccessGroup<K>>>): Array<LeaverAccessGroup<K>> {
    const byKind = new Map<K, LeaverAccessGroup<K>>();
    for (const group of lists.flat()) {
        const had = byKind.get(group.kind);
        byKind.set(group.kind, had ? { kind: group.kind, count: had.count + group.count, names: [...had.names, ...group.names].slice(0, NAMES_SHOWN) } : group);
    }
    return [...byKind.values()];
}

export function mergePreviews(parts: readonly LeaverAccessPreview[]): LeaverAccessPreview {
    return {
        people: parts.reduce((sum, p) => sum + p.people, 0),
        stops: merged(parts.map((p) => p.stops)),
        staying: merged(parts.map((p) => p.staying)),
    };
}
