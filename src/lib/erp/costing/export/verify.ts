/**
 * Whether a manifest and its files are one whole, unaltered set (Inflect
 * Business P26.3). Every hash, row count, control and tie is counted again
 * from the bytes given. A receiver needs this and the format's document, and
 * nothing of ERP's.
 *
 * @module lib/erp/costing/export/verify
 */
import { canonicalJson } from '@/lib/canonical-json';
import { columnAt, STOCK_EXPORT_KINDS, type StockExportKind } from './contract';
import { exportDecimals, exportTallies, exportTies, exportTiesHold } from './controls';
import { ExportReadError, readExportFile, type ByteChunks } from './csv';
import { parseStockManifest, type ManifestFailure, type StockManifest } from './manifest';

export type StockExportFailure =
    | ManifestFailure
    /** A file the manifest names was not given, or one it does not name was. */
    | 'FILE_MISSING' | 'FILE_UNKNOWN'
    | 'FILE_NOT_READABLE' | 'FILE_HASH' | 'FILE_ROWS' | 'FILE_CONTROLS' | 'FILE_WAREHOUSE'
    | 'SET_EMPTY' | 'SET_TIES' | 'SET_SCALE';

export type StockExportCheck =
    | { ok: true; manifest: StockManifest }
    | { ok: false; code: StockExportFailure; kind?: StockExportKind; lineNo?: number };

export async function verifyStockExport(manifestTextGiven: string, files: Readonly<Partial<Record<string, ByteChunks>>>): Promise<StockExportCheck> {
    const read = parseStockManifest(manifestTextGiven);
    if ('failure' in read) return { ok: false, code: read.failure };
    const { manifest } = read;
    const missing = STOCK_EXPORT_KINDS.find((kind) => files[kind] === undefined);
    if (missing) return { ok: false, code: 'FILE_MISSING', kind: missing };
    if (Object.keys(files).length !== STOCK_EXPORT_KINDS.length) return { ok: false, code: 'FILE_UNKNOWN' };

    const tallies = exportTallies();
    for (const [i, kind] of STOCK_EXPORT_KINDS.entries()) {
        const named = manifest.files[i];
        const file = readExportFile(kind, files[kind] as ByteChunks);
        const warehouse = columnAt(kind, 'warehouse');
        let stranger = 0;
        try {
            for await (const cells of file.rows) {
                tallies[kind].add(cells);
                if (stranger === 0 && !Object.hasOwn(manifest.warehouse_names, cells[warehouse])) stranger = tallies[kind].rows + 1;
            }
        } catch (err) {
            if (err instanceof ExportReadError) return { ok: false, code: 'FILE_NOT_READABLE', kind, lineNo: err.lineNo };
            throw err;
        }
        if (file.digest().sha256 !== named.sha256) return { ok: false, code: 'FILE_HASH', kind };
        if (tallies[kind].rows !== named.rows) return { ok: false, code: 'FILE_ROWS', kind };
        if (canonicalJson(tallies[kind].controls()) !== canonicalJson(named.controls)) return { ok: false, code: 'FILE_CONTROLS', kind };
        if (stranger > 0) return { ok: false, code: 'FILE_WAREHOUSE', kind, lineNo: stranger };
    }
    // Files with nothing in them prove nothing.
    if (tallies.stock.rows === 0) return { ok: false, code: 'SET_EMPTY' };
    if (!exportTiesHold(tallies) || canonicalJson(exportTies(tallies)) !== canonicalJson(manifest.ties)) return { ok: false, code: 'SET_TIES' };
    if (exportDecimals(tallies) !== manifest.unit_scale) return { ok: false, code: 'SET_SCALE' };
    return { ok: true, manifest };
}
