/**
 * The PM module's schedule: which items are summaries, and which leaves a
 * blocks relation between two of them means (Islestone module A14; its owner
 * decision 186). Taken out of the engine (`engine.ts`, its rule 2) so that what
 * explains a date (`why.ts`, 7.5a) reads the relations as the engine did, and
 * not by a rule of its own. Pure and client-safe.
 */
import type { ScheduleEdge, ScheduleItem } from './types';

export interface ItemTree {
    /** The sub-items in the input, by their parent: an item that is a key here is a summary. */
    readonly children: ReadonlyMap<string, readonly string[]>;
    /** Its parent, that one's parent and so on, as far as they are in the input. */
    ancestorsOf(id: string): ReadonlySet<string>;
    /** The items under it that have no sub-items; itself when it has none. */
    leavesOf(id: string): readonly string[];
    /** A relation between an item and one of its own sub-items: it means nothing in a schedule. */
    withinFamily(e: ScheduleEdge): boolean;
}

/** The leaves a leaf waits for, or is waited for by, each with the first relation that says so. */
export interface LeafNeighbours {
    before(id: string): ReadonlyMap<string, ScheduleEdge>;
    after(id: string): ReadonlyMap<string, ScheduleEdge>;
}

/** The blocks relations as they hold the leaves: an item's own first, then its parents'. Each question costs what it finds. */
export function leafNeighbours(tree: ItemTree, edges: readonly ScheduleEdge[]): LeafNeighbours {
    const into = new Map<string, ScheduleEdge[]>();
    const outOf = new Map<string, ScheduleEdge[]>();
    for (const e of edges) {
        if (tree.withinFamily(e)) continue;
        for (const [side, id] of [[into, e.to], [outOf, e.from]] as const) {
            const list = side.get(id);
            if (list) list.push(e);
            else side.set(id, [e]);
        }
    }
    const across = (id: string, side: ReadonlyMap<string, readonly ScheduleEdge[]>, end: 'from' | 'to'): ReadonlyMap<string, ScheduleEdge> => {
        const out = new Map<string, ScheduleEdge>();
        for (const at of [id, ...tree.ancestorsOf(id)]) {
            for (const e of side.get(at) ?? []) for (const leaf of tree.leavesOf(e[end])) if (!out.has(leaf)) out.set(leaf, e);
        }
        return out;
    };
    return { before: (id) => across(id, into, 'from'), after: (id) => across(id, outOf, 'to') };
}

/** Throws on parents that form a loop: a programmer error, refused where a parent is set. */
export function itemTree(items: readonly ScheduleItem[]): ItemTree {
    const ids = new Set(items.map((i) => i.id));
    const parents = new Map<string, string>();
    for (const item of items) if (item.parentId !== null && ids.has(item.parentId)) parents.set(item.id, item.parentId);
    const parentOf = (id: string): string | null => parents.get(id) ?? null;
    const children = new Map<string, string[]>();
    for (const item of items) {
        const p = parentOf(item.id);
        if (p === null) continue;
        const list = children.get(p);
        if (list) list.push(item.id);
        else children.set(p, [item.id]);
    }
    const ancestorMemo = new Map<string, ReadonlySet<string>>();
    const NONE: ReadonlySet<string> = new Set();
    const ancestorsOf = (id: string): ReadonlySet<string> => {
        const memo = ancestorMemo.get(id);
        if (memo) return memo;
        if (parentOf(id) === null) return NONE;
        const out = new Set<string>();
        let p = parentOf(id);
        while (p !== null) {
            if (out.has(p) || p === id) throw new Error(`computeSchedule: the parents of ${id} form a loop`);
            out.add(p);
            p = parentOf(p);
        }
        ancestorMemo.set(id, out);
        return out;
    };
    const leafMemo = new Map<string, string[]>();
    const leavesOf = (id: string): string[] => {
        const memo = leafMemo.get(id);
        if (memo) return memo;
        const kids = children.get(id);
        const leaves = kids ? kids.flatMap((k) => leavesOf(k)) : [id];
        leafMemo.set(id, leaves);
        return leaves;
    };
    // Every chain of parents ends (a loop throws).
    for (const item of items) ancestorsOf(item.id);
    return { children, ancestorsOf, leavesOf, withinFamily: (e) => ancestorsOf(e.to).has(e.from) || ancestorsOf(e.from).has(e.to) };
}
