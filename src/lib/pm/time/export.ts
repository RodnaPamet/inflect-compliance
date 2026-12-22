/**
 * The time export's table (Islestone module A20d; Islestone's
 * `src/lib/time/export.ts`, same licensor; its ADR 0012 §7 and owner decision
 * 275): one row an entry, its cells as text. The usecase writes it through the
 * platform's CSV writer (`src/lib/csv/format-csv.ts`), which makes every cell
 * that a spreadsheet would read as a formula harmless.
 *
 *   - **Money only for a rates holder** (decision 274): with no currency given
 *     the rate and amount columns are left out, not blank.
 *   - **The description** only where the caller may read it: their own entries,
 *     or as an approver; the caller passes null otherwise.
 *
 * Pure (no I/O).
 */
import { minorToDecimal } from './money';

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

/** The header and the rows; the money columns only with a currency. */
export function timeExportTable(entries: readonly TimeExportEntry[], currency: string | null, t: TimeExportText): string[][] {
    const money = (minor: number | null) => (minor === null || currency === null ? '' : minorToDecimal(minor, currency));
    return [
        [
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
        ...entries.map((e) => [
            e.workDate,
            e.personName ?? '',
            e.projectKey,
            e.itemLabel,
            e.title ?? '',
            (e.minutes / 60).toFixed(2),
            String(e.minutes),
            e.billable ? t('yes') : t('no'),
            ...(currency ? [money(e.rateMinor), money(e.amountMinor)] : []),
            e.description ?? '',
        ]),
    ];
}
