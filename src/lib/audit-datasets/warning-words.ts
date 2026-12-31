/**
 * What an import said of a file, in one sentence (Infleqt Audit 6b, and 7c beside the
 * figures that were worked out from it). A page and an Excel file say the same. Pure.
 */
import { isDatasetKind } from './kinds';
import type { DatasetWarning } from './refusals';

type CodeOf<W> = W extends `${infer Code}:${string}` ? Code : W;
/** Every code, so that a new one is worded or does not compile. */
const CODES: Readonly<Record<CodeOf<DatasetWarning>, true>> = {
    AMOUNTS_WORKED_OUT: true,
    VALUES_MISSING: true,
    VALUES_ROUNDED: true,
    ROWS_LEFT_OUT: true,
    LEV_AFTER_CHANGEOVER: true,
    SAME_FILE_ALREADY_IMPORTED: true,
    ENCODING_GUESSED: true,
    HIDDEN_ROWS: true,
    AMOUNT_SIGN_DIFFERS: true,
    AMOUNT_FAR_FROM_PRICE: true,
    OUT_ABOVE_ZERO: true,
    IN_BELOW_ZERO: true,
    LAST_ROW_IS_THE_SUM: true,
    HEADER_SAYS_OTHER_CURRENCY: true,
    HEADER_SAYS_OTHER_VAT: true,
    DAYS_OF_TWO_KINDS: true,
    ZERO_COLUMN: true,
};
/** Said in figures beside the totals of the data, or of the run made from it, already. */
const SAID_IN_FIGURES: readonly string[] = ['AMOUNTS_WORKED_OUT', 'VALUES_MISSING', 'ROWS_LEFT_OUT'];

/** Those that are worth a sentence, each with everything it says: how many cells were rounded is kept apart from its code. */
export const warningsToSay = ({ warnings, roundedCells }: { warnings: readonly string[]; roundedCells: unknown }): string[] => {
    const rounded = typeof roundedCells === 'object' && roundedCells !== null ? Object.values(roundedCells as Record<string, number>).reduce((sum, n) => sum + n, 0) : 0;
    return warnings.filter((warning) => !SAID_IN_FIGURES.includes(warning)).map((warning) => (warning === 'VALUES_ROUNDED' ? `${warning}:${rounded}` : warning));
};

const OWN_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = { SALES_LINES: { amount: 'salesAmount' }, PURCHASE_COSTS: { amount: 'purchaseAmount', unitCost: 'purchaseUnitCost' } };
/** The word for a field, as its kind of data calls it: the amount of a sale is not a cost. */
export const fieldWordOf = (field: string, kind?: string | null) => (kind && isDatasetKind(kind) && OWN_NAMES[kind]?.[field]) || field;

/** `t`: of `auditDatasets`. */
export function warningSaid(warning: string, { t, field }: { t: (key: string, values?: Record<string, string | number>) => string; field: (field: string) => string }): string {
    const [code = '', about = '', own, texts] = warning.split(':');
    if (!Object.hasOwn(CODES, code)) return t('warning.OTHER');
    return t(`warning.${code}`, { count: Number(about) || 0, field: about && Number.isNaN(Number(about)) ? field(about) : '', own: Number(own) || 0, texts: Number(texts) || 0 });
}
