/**
 * The time export's table (Islestone module A20d and A20g; Islestone's
 * `src/lib/time/export.ts`, same licensor; its ADR 0012 §7 and owner decision
 * 275): one row an entry.
 *
 *   - **One table, two writers.** The cells are typed, so that a workbook
 *     (`export-xlsx.ts`, server only) holds numbers and dates as such, and the
 *     platform's CSV writer (`src/lib/csv/format-csv.ts`) the same cells as
 *     text. Both make a text that a spreadsheet would read as a formula
 *     harmless.
 *   - **Money only for a rates holder** (decision 274): with no currency given
 *     the rate and amount columns are left out, not blank.
 *   - **The description** only where the caller may read it: their own entries,
 *     or as an approver; the caller passes null otherwise.
 *
 * Pure (no I/O).
 */
import { minorDigits, minorToDecimal } from './money';

/** The formats the export is written in. */
export const TIME_EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export type TimeExportFormat = (typeof TIME_EXPORT_FORMATS)[number];

/** One cell, typed so that neither writer has to guess; null: nothing to say. */
export type TimeExportCell = { kind: 'text'; value: string } | { kind: 'number'; value: number; decimals: number } | { kind: 'date'; value: string } | null;

export interface TimeExportTable {
    header: string[];
    rows: TimeExportCell[][];
}

/** One entry as the export writes it, every lookup already made. */
export interface TimeExportEntry {
    /** `YYYY-MM-DD`. */
    workDate: string;
    personName: string | null;
    projectKey: string;
    /** `ISL-12`, or what stands for a deleted item or one the caller cannot see. */
    itemLabel: string;
    title: string | null;
    minutes: number;
    billable: boolean;
    /** Minor units per hour; null: no rate (or not billable). Written only with a currency. */
    rateMinor: number | null;
    amountMinor: number | null;
    description: string | null;
}

/** The wording of the header and of a yes or no, in the exporter's language. */
export type TimeExportText = (key: `col.${'date' | 'person' | 'project' | 'item' | 'title' | 'hours' | 'minutes' | 'billable' | 'rateIn' | 'amountIn' | 'description'}` | 'yes' | 'no', values?: { currency: string }) => string;

const text = (value: string | null): TimeExportCell => (value ? { kind: 'text', value } : null);

/** The header and the rows; the money columns only with a currency. */
export function timeExportTable(entries: readonly TimeExportEntry[], currency: string | null, t: TimeExportText): TimeExportTable {
    const decimals = currency ? minorDigits(currency) : 0;
    const money = (minor: number | null): TimeExportCell => (minor === null || currency === null ? null : { kind: 'number', value: Number(minorToDecimal(minor, currency)), decimals });
    return {
        header: [
            t('col.date'),
            t('col.person'),
            t('col.project'),
            t('col.item'),
            t('col.title'),
            t('col.hours'),
            t('col.minutes'),
            t('col.billable'),
            ...(currency ? [t('col.rateIn', { currency }), t('col.amountIn', { currency })] : []),
            t('col.description'),
        ],
        rows: entries.map((e) => [
            { kind: 'date', value: e.workDate },
            text(e.personName),
            text(e.projectKey),
            text(e.itemLabel),
            text(e.title),
            { kind: 'number', value: Math.round((e.minutes / 60) * 100) / 100, decimals: 2 },
            { kind: 'number', value: e.minutes, decimals: 0 },
            text(e.billable ? t('yes') : t('no')),
            ...(currency ? [money(e.rateMinor), money(e.amountMinor)] : []),
            text(e.description),
        ]),
    };
}

/** The table as the platform's CSV writer takes it: every cell its text. */
export function timeExportLines(table: TimeExportTable): string[][] {
    return [table.header, ...table.rows.map((row) => row.map((cell) => (cell === null ? '' : cell.kind === 'number' ? cell.value.toFixed(cell.decimals) : cell.value)))];
}
