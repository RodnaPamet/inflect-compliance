/**
 * What one revision of an export changed in another (Inflect Business P26.3).
 *
 * Both files are read side by side, a row of each at a time. Rows are paired
 * by their key, and only rows still without their pair are kept, so the memory
 * needed follows how far the files differ and not how long they are.
 *
 * @module lib/erp/costing/export/compare
 */
import { columnAt, STOCK_EXPORT_KINDS, STOCK_EXPORT_ROW_KEY, type StockExportKind } from './contract';
import { readExportFile, type ByteChunks } from './csv';
import type { StockExportChanges, StockManifest } from './manifest';

/** Row keys listed of each sort of difference. The counts are always whole. */
export const EXPORT_CHANGES_LISTED = 25;
/** Unpaired rows held at once before the comparison stops at hashes and controls. */
export const EXPORT_UNPAIRED_MAX = 200_000;

type FileChanges = StockExportChanges['files'][number];

const rowKey = (kind: StockExportKind): ((cells: readonly string[]) => string) => {
    const columns = STOCK_EXPORT_ROW_KEY[kind].map((name) => columnAt(kind, name));
    return (cells) => columns.map((i) => cells[i]).join('|');
};

export async function compareExportFiles(
    kind: StockExportKind, before: ByteChunks, after: ByteChunks, limits: { listed?: number; unpaired?: number } = {},
): Promise<FileChanges> {
    const listed = limits.listed ?? EXPORT_CHANGES_LISTED;
    const most = limits.unpaired ?? EXPORT_UNPAIRED_MAX;
    const keyOf = rowKey(kind);
    const [old, fresh] = [readExportFile(kind, before).rows, readExportFile(kind, after).rows];
    const [onlyOld, onlyFresh] = [new Map<string, string>(), new Map<string, string>()];
    const changed: string[] = [];
    let changedCount = 0;
    const pair = (cells: string[], own: Map<string, string>, other: Map<string, string>): void => {
        const key = keyOf(cells);
        const row = JSON.stringify(cells);
        const found = other.get(key);
        if (found === undefined) {
            own.set(key, row);
            return;
        }
        other.delete(key);
        if (found === row) return;
        changedCount += 1;
        if (changed.length < listed) changed.push(key);
    };
    try {
        for (let more = true; more;) {
            const [a, b] = [await old.next(), await fresh.next()];
            if (!a.done) pair(a.value, onlyOld, onlyFresh);
            if (!b.done) pair(b.value, onlyFresh, onlyOld);
            more = !a.done || !b.done;
            if (onlyOld.size + onlyFresh.size > most) {
                return { kind, rows_added: 0, rows_removed: 0, rows_changed: 0, added: [], removed: [], changed: [], rows_compared: false };
            }
        }
    } finally {
        await old.return(undefined);
        await fresh.return(undefined);
    }
    return {
        kind, rows_added: onlyFresh.size, rows_removed: onlyOld.size, rows_changed: changedCount,
        added: [...onlyFresh.keys()].slice(0, listed), removed: [...onlyOld.keys()].slice(0, listed), changed, rows_compared: true,
    };
}

/** Every control that moved from one manifest to the next. */
export function compareControls(before: StockManifest, after: Pick<StockManifest, 'files'>): StockExportChanges['controls'] {
    return STOCK_EXPORT_KINDS.flatMap((kind) => {
        const [was, is] = [before.files.find((f) => f.kind === kind)?.controls ?? {}, after.files.find((f) => f.kind === kind)?.controls ?? {}];
        return Object.keys(is).sort().filter((name) => was[name] !== undefined && was[name] !== is[name]).map((name) => ({ kind, control: name, before: was[name], after: is[name] }));
    });
}
