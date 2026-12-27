/**
 * The stored content of a SAF-T packet read for a page (Inflect Business
 * P19). A packet outlives the version that wrote it, so everything here is
 * looked at before it is used.
 */
import { SAFT_SECTION_ORDER, SAFT_TIE_SECTIONS, SAFT_TIES, saftTieUnit, type SaftTieSection } from '@/lib/erp/saft/saft-ui';
import { taxMoney } from '@/lib/erp/tax-ui';

export interface SaftTieWire {
    readonly code: string;
    readonly file: string;
    readonly books: string;
}
export type SaftValidationWord = 'VALID' | 'INVALID' | 'UNRESOLVED';
export interface SaftContentRead {
    readonly fileWritten: boolean;
    readonly ties: readonly SaftTieWire[];
    readonly counts: Readonly<Record<string, number>>;
    readonly validation: SaftValidationWord | null;
}

const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const WHOLE = /^-?\d{1,30}$/;

export function readSaftContent(content: unknown): SaftContentRead | null {
    const c = record(content);
    if (!c || typeof c.contract !== 'string' || !c.contract.startsWith('inflect-erp-saft-file/')) return null;
    const ties = (Array.isArray(c.ties) ? c.ties : []).flatMap((v: unknown): SaftTieWire[] => {
        const tie = record(v);
        const [file, books] = [String(tie?.file ?? ''), String(tie?.books ?? '')];
        return tie && typeof tie.code === 'string' && WHOLE.test(file) && WHOLE.test(books) ? [{ code: tie.code, file, books }] : [];
    });
    const validation = record(c.validation);
    const counts = Object.fromEntries(Object.entries(record(validation?.counts) ?? {}).flatMap(([k, v]) => (typeof v === 'number' ? [[k, v]] : [])));
    return {
        fileWritten: c.fileWritten !== false,
        ties,
        counts,
        validation: (['VALID', 'INVALID', 'UNRESOLVED'] as const).find((s) => s === validation?.status) ?? null,
    };
}

export type SectionKey = SaftTieSection | 'other';

/** The comparisons under the part of the file they belong to; one this build does not know stands last. */
export function groupedTies(ties: readonly SaftTieWire[]): Array<{ section: SectionKey; ties: Array<SaftTieWire & { known: string | null }> }> {
    const of = (codes: readonly string[]) => codes.flatMap((code) => ties.filter((tie) => tie.code === code).map((tie) => ({ ...tie, known: code })));
    const known = SAFT_SECTION_ORDER.map((section) => ({ section: section as SectionKey, ties: of(SAFT_TIE_SECTIONS[section]) as Array<SaftTieWire & { known: string | null }> }));
    const other = ties.filter((tie) => !SAFT_TIES.includes(tie.code)).map((tie) => ({ ...tie, known: null }));
    return [...known, { section: 'other' as const, ties: other }].filter((g) => g.ties.length > 0);
}

/** A figure in the unit its comparison is in. Quantities are kept in millionths. */
export function tieFigure(code: string, value: string, currency: string, locale: string): string {
    // A comparison this build does not know has no unit it can name.
    if (!SAFT_TIES.includes(code)) return value;
    const unit = saftTieUnit(code);
    if (unit === 'MONEY') return taxMoney(Number(value), currency, locale);
    const number = unit === 'QUANTITY' ? Number(value) / 1_000_000 : Number(value);
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(number);
}
