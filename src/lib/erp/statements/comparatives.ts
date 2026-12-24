/**
 * The prior year's figures beside this year's (Inflect Business P18.3).
 *
 * They come from the prior year's approved statements, or, for a year ERP did
 * not keep, from figures a person entered from the filed statements. A year
 * kept in lev is divided by the full 1.95583 line by line, each line rounded
 * once, and every figure keeps its way on a bridge: what was filed, what it
 * converts to, and, for a total, how far the rounded lines are from the total
 * converted by itself. The filed figures are never changed.
 */
import { bgnMinorToEurMinor } from '../books';
import { linesOfStatement, STATEMENT_LINES, STATEMENT_UNIT_MINOR, statementLineOf } from './catalogue';
import { totalsOf, type StatementCheck } from './builder';

const ZERO = BigInt(0);
const AMOUNT = /^-?\d{1,13}(\.\d{1,2})?$/;

export type StatementCurrency = 'BGN' | 'EUR';
export type StatedIn = 'EXACT' | 'THOUSANDS';

/** A year's leaf figures with where they came from. */
export interface PriorFigures {
    readonly source: 'STATEMENTS' | 'FILED_FIGURES';
    readonly sourceId: string;
    readonly sourceHash: string;
    readonly fiscalYear: number;
    readonly currency: StatementCurrency;
    readonly statedIn: StatedIn;
    readonly leaves: ReadonlyMap<string, bigint>;
}

/** One figure's way from the filed currency. Amounts are minor units as text. */
export interface BridgeLine {
    readonly line: string;
    readonly kind: 'LEAF' | 'TOTAL';
    readonly filedMinor: string;
    /** The filed figure converted by itself. */
    readonly convertedMinor: string;
    /** What the statement shows: a total adds up its converted lines. */
    readonly shownMinor: string;
    /** `shownMinor` less `convertedMinor`; always zero on a leaf. */
    readonly adjustmentMinor: string;
}

/** Signed decimal text into minor units, or null. */
export function parseStatementAmount(text: unknown): bigint | null {
    if (typeof text !== 'string' || !AMOUNT.test(text)) return null;
    const negative = text.startsWith('-');
    const [whole, cents = ''] = (negative ? text.slice(1) : text).split('.');
    const minor = BigInt(whole) * BigInt(100) + BigInt(cents.padEnd(2, '0'));
    return negative ? -minor : minor;
}

export interface FiledLine { readonly line: string; readonly minor: string }
export interface FiledFigures { readonly statedIn: StatedIn; readonly lines: readonly FiledLine[] }

export type FiledFiguresProblem =
    | 'LINE_UNKNOWN' | 'LINE_REPEATED' | 'AMOUNT_INVALID' | 'NOT_WHOLE_THOUSANDS' | 'NOT_BALANCED' | 'RESULT_DIFFERS' | 'CASH_DIFFERS';

/**
 * Checks figures typed from filed statements: known lines, once each, whole
 * thousands where the statements were filed in thousands, and statements that
 * agree with themselves.
 */
export function readFiledFigures(
    statedIn: StatedIn, input: readonly { readonly line: string; readonly amount: string }[],
): { readonly figures: FiledFigures } | { readonly problem: FiledFiguresProblem; readonly line?: string } {
    const leaves = new Map<string, bigint>();
    for (const { line, amount } of input) {
        if (statementLineOf(line)?.kind !== 'LEAF') return { problem: 'LINE_UNKNOWN', line };
        if (leaves.has(line)) return { problem: 'LINE_REPEATED', line };
        const minor = parseStatementAmount(amount);
        if (minor === null) return { problem: 'AMOUNT_INVALID', line };
        if (statedIn === 'THOUSANDS' && minor % BigInt(STATEMENT_UNIT_MINOR) !== ZERO) return { problem: 'NOT_WHOLE_THOUSANDS', line };
        leaves.set(line, minor);
    }
    const totals = totalsOf(leaves);
    const of = (code: string) => totals.get(code) ?? ZERO;
    if (of('BS.ASSETS') !== of('BS.FUNDING')) return { problem: 'NOT_BALANCED' };
    if (of('PL.RESULT') !== of('BS.C.VI')) return { problem: 'RESULT_DIFFERS' };
    // The cash flow is optional: a small company files none.
    if ([...leaves.keys()].some((c) => c.startsWith('CF.')) && of('CF.CLOSING') !== of('BS.B.IV')) return { problem: 'CASH_DIFFERS' };
    const lines = STATEMENT_LINES.filter((l) => leaves.has(l.code)).map((l) => ({ line: l.code, minor: (leaves.get(l.code) as bigint).toString() }));
    return { figures: { statedIn, lines } };
}

export interface ConvertedFigures {
    /** In the statements' currency. */
    readonly leaves: ReadonlyMap<string, bigint>;
    /** Totals converted by themselves, for presenting what was filed. */
    readonly bridge: readonly BridgeLine[];
}

/** The prior figures in this year's currency, with the bridge when it differs. */
export function convertPrior(prior: PriorFigures, currency: StatementCurrency): ConvertedFigures {
    if (prior.currency === currency) return { leaves: prior.leaves, bridge: [] };
    if (!(prior.currency === 'BGN' && currency === 'EUR')) throw new Error('Only lev figures are converted, and only into euro.');
    const leaves = new Map([...prior.leaves].map(([code, minor]) => [code, bgnMinorToEurMinor(minor)]));
    const filed = totalsOf(prior.leaves);
    const shown = totalsOf(leaves);
    const bridge: BridgeLine[] = [];
    for (const l of STATEMENT_LINES) {
        const f = filed.get(l.code) ?? ZERO;
        const s = shown.get(l.code) ?? ZERO;
        if (f === ZERO && s === ZERO) continue;
        const converted = bgnMinorToEurMinor(f);
        bridge.push({
            line: l.code, kind: l.kind, filedMinor: f.toString(), convertedMinor: converted.toString(), shownMinor: s.toString(), adjustmentMinor: (s - converted).toString(),
        });
    }
    return { leaves, bridge };
}

/** A balance-sheet line whose opening is not what the prior year closed with. */
export interface OpeningDifference { readonly line: string; readonly priorMinor: string; readonly openingMinor: string }

const TRACED_TOTALS = ['BS.ASSETS', 'BS.C', 'BS.D', 'BS.E', 'BS.F'] as const;

/** The year's result has become an earlier year's by the next opening. */
function asOpening(leaves: ReadonlyMap<string, bigint>): Map<string, bigint> {
    const out = new Map([...leaves].filter(([c]) => c.startsWith('BS.') && c !== 'BS.C.VI'));
    out.set('BS.C.V', (leaves.get('BS.C.V') ?? ZERO) + (leaves.get('BS.C.VI') ?? ZERO));
    return out;
}

/**
 * Whether the year opened with what the prior year closed with. The totals
 * decide; a line that moved inside a total is named, not refused, because a
 * chart may be laid out better from one year to the next. Figures converted
 * line by line differ from accounts converted one by one by a cent each, and
 * figures filed in thousands by up to a thousand, so those are allowed for
 * and nothing else is.
 */
export function traceOpening(
    openingLeaves: ReadonlyMap<string, bigint>, prior: PriorFigures | null, currency: StatementCurrency, accountCount: number,
): { readonly check: StatementCheck; readonly differences: readonly OpeningDifference[] } {
    const now = totalsOf(openingLeaves);
    if (!prior) {
        const nothing = [...openingLeaves.values()].every((v) => v === ZERO);
        return { check: { check: 'OPENING_TRACE', passes: nothing, about: nothing ? [] : ['NO_PRIOR_YEAR'] }, differences: [] };
    }
    const before = totalsOf(asOpening(convertPrior(prior, currency).leaves));
    let allowed = prior.currency === currency ? ZERO : BigInt(accountCount + linesOfStatement('BALANCE_SHEET').length);
    if (prior.statedIn === 'THOUSANDS') allowed += BigInt(STATEMENT_UNIT_MINOR);
    const off = TRACED_TOTALS.filter((code) => {
        const d = (now.get(code) ?? ZERO) - (before.get(code) ?? ZERO);
        return (d < ZERO ? -d : d) > allowed;
    });
    const differences = linesOfStatement('BALANCE_SHEET')
        .filter((l) => l.kind === 'LEAF' && (now.get(l.code) ?? ZERO) !== (before.get(l.code) ?? ZERO))
        .map((l) => ({ line: l.code, priorMinor: (before.get(l.code) ?? ZERO).toString(), openingMinor: (now.get(l.code) ?? ZERO).toString() }));
    return { check: { check: 'OPENING_TRACE', passes: off.length === 0, about: off }, differences };
}
