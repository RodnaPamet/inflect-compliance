/**
 * A versioned text draft follows the server only while unchanged (Islestone
 * module A3; Islestone's `draft-basis.ts`, same licensor): a title the person
 * is editing is not overwritten by another person's save, and the save names
 * the version the draft started from, so a real conflict is reported rather
 * than silently overwriting.
 */
import type { WorkItemRow } from '@/lib/pm/work-items/types';

export interface DraftBase<T = string> {
    text: T;
    version: number;
}

/** The next base and what the editor should show, given the server's latest. */
export function followDraft<T>(base: DraftBase<T> | null, draft: T, server: DraftBase<T>, same: (a: T, b: T) => boolean = Object.is): { base: DraftBase<T>; text: T | null; adopted: boolean } {
    if (base === null || same(draft, base.text)) {
        const adopted = !same(server.text, draft);
        return { base: server, text: adopted ? server.text : null, adopted };
    }
    if (same(draft, server.text)) return { base: server, text: null, adopted: false };
    return { base, text: null, adopted: false };
}

/** The row a title draft's save is based on: the version and text the draft started from. */
export function draftBasis(row: WorkItemRow, base: DraftBase | null): WorkItemRow {
    if (!base || base.version === row.version) return row;
    return { ...row, version: base.version, title: base.text };
}
