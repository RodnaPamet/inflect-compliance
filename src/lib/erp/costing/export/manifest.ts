/**
 * The manifest that binds the five files together (Inflect Business P26.3).
 *
 * It is one exact text: keys sorted, two spaces, a newline at the end. An
 * approval names the hash of that text, so nothing about an approval is in
 * it: who approved, and when, is kept by the system that released the set.
 *
 * @module lib/erp/costing/export/manifest
 */
import { z } from 'zod';
import { STOCK_EXPORT_KINDS, STOCK_EXPORT_SCHEMA, stockExportFileName } from './contract';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().regex(/^-?\d+\.\d{2}$/);
const quantity = z.union([z.number().int(), z.string().regex(/^-?\d+(\.\d{1,6})?$/)]);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().nonnegative();
const kind = z.enum(STOCK_EXPORT_KINDS);
const effectTotal = z.strictObject({ effect: z.string(), booked: z.enum(['by_period_end', 'after_period_end']), entries: count, value_change: money });

export const stockExportChangesSchema = z.strictObject({
    /** The earlier revision this one was compared with: the last one released, else the last one completed. */
    compared_revision: z.number().int().positive(),
    compared_export_id: z.string(),
    compared_manifest_sha256: sha256,
    /** What the books valued between the two, by effect. It explains every difference below. */
    entries_since: z.array(effectTotal),
    files: z.array(z.strictObject({
        kind, rows_added: count, rows_removed: count, rows_changed: count,
        /** The first rows of each, by their key. */
        added: z.array(z.string()), removed: z.array(z.string()), changed: z.array(z.string()),
        /** False when so many rows differ that only the hashes and the controls were compared. */
        rows_compared: z.boolean(),
    })),
    controls: z.array(z.strictObject({ kind, control: z.string(), before: quantity, after: quantity })),
});
export type StockExportChanges = z.infer<typeof stockExportChangesSchema>;

export const stockManifestSchema = z.strictObject({
    schema: z.literal(STOCK_EXPORT_SCHEMA),
    status: z.literal('prepared'),
    export_id: z.string().min(1),
    export_number: z.number().int().positive(),
    series_id: z.string().min(1),
    revision: z.number().int().positive(),
    source_company: z.string().min(1),
    target_client: z.string(),
    audit_id: z.string(),
    request_ref: z.string(),
    period: z.strictObject({ start_inclusive: day, end_exclusive: day, time_zone: z.string().min(1) }),
    /** The last journal posted in the books when the export was pinned. Empty when none was. */
    ledger_cutoff: z.string(),
    /** The last value entry the files know of. */
    value_entry_cutoff: z.number().int().positive(),
    warehouse_names: z.record(z.string(), z.string()),
    cost_policy: z.enum(['weighted_average', 'fifo', 'mixed']),
    cost_policies: z.array(z.strictObject({ cost_class: z.string(), revision: z.number().int().positive(), effective_from: day, method: z.enum(['weighted_average', 'fifo']) })).min(1),
    currency: z.literal('EUR'),
    money_scale: z.literal(2),
    unit_scale: z.number().int().min(0).max(6),
    rounding: z.literal('ROUND_HALF_UP'),
    /** What the prices in the files are: no invoice and no price list stands behind them. */
    price_basis: z.literal('sales_order'),
    ties: z.strictObject({
        stock: z.strictObject({ opening_qty: quantity, change_qty: quantity, closing_qty: quantity, opening_value: money, change_value: money, closing_value: money }),
        movements_by_kind: z.record(z.string(), z.strictObject({ rows: count, signed_qty: quantity, value_change: money })),
        late: z.strictObject({ rows: count, value_change: money }),
        purchases: z.strictObject({ period_receipts_cost: money, period_returns_qty: quantity, period_returns_cost: money, period_changes_cost: money }),
    }),
    /** What a reader of the files alone would miss. None of it is in a total above. */
    outside_the_files: z.strictObject({
        booked_after_period: z.strictObject({ entries: count, value_change: money }),
        held_after_period: z.strictObject({ movements: count }),
        in_transit: z.strictObject({ transfer_lines: count, value: money }),
    }),
    changes: stockExportChangesSchema.nullable(),
    files: z.array(z.strictObject({
        kind, name: z.string(), revision: z.number().int().positive(), rows: count, controls: z.record(z.string(), quantity), sha256,
    })),
});
export type StockManifest = z.infer<typeof stockManifestSchema>;

function sorted(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sorted);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, sorted(v)]));
}

export const manifestText = (manifest: StockManifest): string => `${JSON.stringify(sorted(manifest), null, 2)}\n`;

export type ManifestFailure = 'MANIFEST_UNREADABLE' | 'MANIFEST_SCHEMA' | 'MANIFEST_NOT_CANONICAL' | 'FILE_LIST';

/** Read a manifest, refusing one that is not this version, not its exact text, or not of all five files in order. */
export function parseStockManifest(text: string): { manifest: StockManifest } | { failure: ManifestFailure } {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return { failure: 'MANIFEST_UNREADABLE' };
    }
    const parsed = stockManifestSchema.safeParse(raw);
    if (!parsed.success) return { failure: 'MANIFEST_SCHEMA' };
    const manifest = parsed.data;
    if (manifestText(manifest) !== text) return { failure: 'MANIFEST_NOT_CANONICAL' };
    const whole = manifest.files.length === STOCK_EXPORT_KINDS.length
        && STOCK_EXPORT_KINDS.every((k, i) => manifest.files[i].kind === k && manifest.files[i].name === stockExportFileName(k) && manifest.files[i].revision === manifest.revision);
    return whole ? { manifest } : { failure: 'FILE_LIST' };
}
