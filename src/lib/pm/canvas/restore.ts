/**
 * Putting a canvas back to one of its versions (Islestone module A30b, A34d;
 * Islestone's `src/lib/canvas/restore.ts`, sub-phases 4.2d and 4.6a, same
 * licensor; its ADR 0016 §5, owner decision 395).
 *
 * A canvas's version keeps its Yjs state and its validated projection
 * (`PageVersion.yjsState`, `contentJson`). A restore is a change forward, never a
 * rewind of the live document: `canvasVersionRecords` reads the version's
 * records (its state in a scratch document, carried to this schema revision and
 * projected over the canvas schema; the stored projection's when there is no
 * state, or it cannot be read), and `applyCanvasRestore` writes, in ONE Yjs
 * transaction, every record the version holds that the live canvas lacks or
 * holds differently, and removes every record the version lacks. The live
 * document's `meta` stays, so its editors go on editing and see one change. A
 * version whose records cannot be read changes nothing (`null`).
 *
 * Pure apart from the documents it is given.
 */
import * as Y from 'yjs';

import { projectCanvasDoc } from './projection';
import { CANVAS_RECORDS_MAP, parseCanvasRecord, type CanvasKind, type CanvasRecord } from './schema';
import { upgradeCanvasDoc } from './schema-upgrade';

/**
 * A version's records by id, from its state when it has one, else from its stored
 * projection. The state is projected over the canvas's own kind, so an electrical
 * design's symbols survive its restore.
 */
export function canvasVersionRecords(version: { yjsState: string | null; contentJson: string }, kind: CanvasKind = 'whiteboard'): Map<string, CanvasRecord> | null {
    if (version.yjsState) {
        const scratch = new Y.Doc();
        try {
            Y.applyUpdate(scratch, Uint8Array.from(atob(version.yjsState), (c) => c.charCodeAt(0)));
            upgradeCanvasDoc(scratch);
            const projected = projectCanvasDoc(scratch, kind);
            if (projected.over) return null;
            return new Map(projected.content.records.map((r) => [r.id, r] as const));
        } catch {
            // Fall through to the stored projection.
        } finally {
            scratch.destroy();
        }
    }
    return canvasContentRecords(version.contentJson);
}

/** A stored canvas projection's records by id, each through the canvas schema; `null` when it does not parse. */
export function canvasContentRecords(contentJson: string): Map<string, CanvasRecord> | null {
    let raw: unknown;
    try {
        raw = JSON.parse(contentJson);
    } catch {
        return null;
    }
    const list = raw && typeof raw === 'object' ? (raw as { records?: unknown }).records : undefined;
    if (!Array.isArray(list)) return null;
    const out = new Map<string, CanvasRecord>();
    for (const value of list) {
        const parsed = parseCanvasRecord(value);
        if (!parsed.ok) return null;
        out.set(parsed.record.id, parsed.record);
    }
    return out;
}

/** A value's JSON with its object keys sorted, so two equal records compare equal whatever their key order. */
export function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (value && typeof value === 'object') {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

export interface CanvasRestoreCounts {
    /** Records the version holds that the live canvas did not. */
    added: number;
    /** Records both hold, written because they differ. */
    changed: number;
    /** Records the live canvas held that the version does not. */
    removed: number;
}

/** Put the live canvas's records to `target`, in one transaction (see the header). */
export function applyCanvasRestore(doc: Y.Doc, target: ReadonlyMap<string, CanvasRecord>, origin: unknown): CanvasRestoreCounts {
    const records = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
    const counts: CanvasRestoreCounts = { added: 0, changed: 0, removed: 0 };
    doc.transact(() => {
        for (const key of [...records.keys()]) {
            if (target.has(key)) continue;
            records.delete(key);
            counts.removed += 1;
        }
        for (const [id, record] of target) {
            const live = records.get(id);
            if (live === undefined) counts.added += 1;
            else if (stableJson(live) === stableJson(record)) continue;
            else counts.changed += 1;
            records.set(id, record);
        }
    }, origin);
    return counts;
}
