/**
 * What a statement set stores (Inflect Business P18.3): the statements laid
 * out line by line with this year's and the prior year's figures, exact and in
 * thousands, the accounts behind each line, every rounding difference, the
 * checks, and what changed from the prior revision.
 *
 * Amounts are minor units as text (no JSON number carries money) and
 * thousands are whole numbers. The set is hashed over all of it, so a stored
 * set is read back and downloaded, never computed again.
 */
import {
    EQUITY_COLUMNS, EQUITY_ROWS, linesOfStatement, STATEMENT_CATALOGUE_STATUS, STATEMENT_CATALOGUE_VERSION, STATEMENT_LINES, STATEMENT_NOTES,
    STATEMENT_UNIT_MINOR, statementLineOf, type StatementKind, type StatementLabel,
} from './catalogue';
import { totalsOf, type BuiltFigures, type StatementCheck } from './builder';
import { convertPrior, traceOpening, type BridgeLine, type OpeningDifference, type PriorFigures, type StatementCurrency } from './comparatives';
import { presentInUnits, roundToUnit } from './rounding';

const ZERO = BigInt(0);
const UNIT = BigInt(STATEMENT_UNIT_MINOR);

/** A group whose lines are presented so that they add up to its total. */
const ROUNDING_GROUPS = ['BS.ASSETS', 'BS.FUNDING', 'PL.INCOME', 'PL.EXPENSE', 'PL.17', 'PL.18', 'CF.NET', 'CF.OPENING'] as const;

/** Pairs two statements present, which must read the same. */
const TIES: readonly (readonly [string, string])[] = [
    ['BS.ASSETS', 'BS.FUNDING'], ['PL.RESULT', 'BS.C.VI'], ['CF.CLOSING', 'BS.B.IV'],
];

export interface StoredShare { readonly accountId: string; readonly code: string; readonly label: string; readonly minor: string }

export interface StoredLine {
    readonly line: string;
    readonly parent: string | null;
    readonly kind: 'LEAF' | 'TOTAL';
    readonly label: StatementLabel;
    readonly minor: string;
    readonly thousands: string;
    readonly accounts: readonly StoredShare[];
    /** On a cash-flow line: money in and money out. */
    readonly inMinor?: string;
    readonly outMinor?: string;
}

export interface StoredRounding {
    /** The line, or two lines two statements share, joined by `=`. */
    readonly line: string;
    readonly roundedAlone: string;
    readonly presented: string;
}

export interface StoredEquityCell { readonly column: string; readonly minor: string }

export interface StoredStatements {
    readonly catalogue: string;
    readonly catalogueStatus: string;
    readonly unitMinor: number;
    readonly balanceSheet: readonly StoredLine[];
    readonly incomeStatement: readonly StoredLine[];
    readonly cashFlow: readonly StoredLine[];
    readonly equity: {
        readonly columns: readonly { readonly column: string; readonly label: StatementLabel }[];
        readonly rows: readonly { readonly row: string; readonly label: StatementLabel; readonly cells: readonly StoredEquityCell[]; readonly totalMinor: string }[];
    };
    readonly notes: readonly { readonly code: string; readonly label: StatementLabel }[];
    /** Where thousands do not read as each figure rounded by itself. */
    readonly roundings: readonly StoredRounding[];
}

export interface StoredComparatives {
    /** NONE: the book had no earlier year. */
    readonly source: 'NONE' | 'STATEMENTS' | 'FILED_FIGURES';
    readonly sourceId: string | null;
    readonly sourceHash: string | null;
    readonly fiscalYear: number | null;
    readonly filedCurrency: string | null;
    readonly statedIn: string | null;
    readonly cashFlowGiven: boolean;
    readonly lines: readonly { readonly line: string; readonly minor: string; readonly thousands: string }[];
    readonly roundings: readonly StoredRounding[];
    readonly openingDifferences: readonly OpeningDifference[];
}

export interface StoredUnmapped {
    readonly accountId: string; readonly code: string; readonly label: string; readonly statementLine: string | null; readonly why: string;
    readonly openingMinor: string; readonly closingMinor: string;
}

export interface StoredDifference { readonly line: string; readonly priorMinor: string; readonly minor: string; readonly changeMinor: string }

/** Thousands per line, lines adding to totals, and where that moved a figure. */
export function inThousands(leaves: ReadonlyMap<string, bigint>): { readonly thousands: Map<string, bigint>; readonly roundings: StoredRounding[] } {
    const exact = totalsOf(leaves);
    const shown = new Map<string, bigint>();
    const underGroup = (code: string, group: string): boolean => {
        for (let at: string | null = code; at; at = statementLineOf(at)?.parent ?? null) if (at === group) return true;
        return false;
    };
    for (const group of ROUNDING_GROUPS) {
        const members = STATEMENT_LINES.filter((l) => l.kind === 'LEAF' && underGroup(l.code, group));
        const units = presentInUnits(members.map((l) => exact.get(l.code) ?? ZERO), UNIT);
        members.forEach((l, i) => shown.set(l.code, units[i]));
    }
    const thousands = totalsOf(shown);
    const roundings: StoredRounding[] = [];
    for (const l of STATEMENT_LINES) {
        const alone = roundToUnit(exact.get(l.code) ?? ZERO, UNIT);
        const presented = thousands.get(l.code) ?? ZERO;
        if (alone !== presented) roundings.push({ line: l.code, roundedAlone: alone.toString(), presented: presented.toString() });
    }
    for (const [a, b] of TIES) {
        const left = thousands.get(a) ?? ZERO;
        const right = thousands.get(b) ?? ZERO;
        if (left !== right) roundings.push({ line: `${a}=${b}`, roundedAlone: left.toString(), presented: right.toString() });
    }
    return { thousands, roundings };
}

function storedLines(statement: StatementKind, built: BuiltFigures, exact: ReadonlyMap<string, bigint>, thousands: ReadonlyMap<string, bigint>): StoredLine[] {
    return linesOfStatement(statement).map((l) => {
        const sides = built.cashSides.get(l.code);
        return {
            line: l.code, parent: l.parent, kind: l.kind, label: l.label, minor: (exact.get(l.code) ?? ZERO).toString(), thousands: (thousands.get(l.code) ?? ZERO).toString(),
            accounts: (built.shares.get(l.code) ?? []).map((s) => ({ accountId: s.accountId, code: s.code, label: s.label, minor: s.minor.toString() })),
            ...(sides ? { inMinor: sides.inMinor.toString(), outMinor: sides.outMinor.toString() } : {}),
        };
    });
}

function storedStatements(built: BuiltFigures): StoredStatements {
    const exact = totalsOf(built.leaves);
    const { thousands, roundings } = inThousands(built.leaves);
    return {
        catalogue: STATEMENT_CATALOGUE_VERSION, catalogueStatus: STATEMENT_CATALOGUE_STATUS, unitMinor: STATEMENT_UNIT_MINOR,
        balanceSheet: storedLines('BALANCE_SHEET', built, exact, thousands),
        incomeStatement: storedLines('INCOME_STATEMENT', built, exact, thousands),
        cashFlow: storedLines('CASH_FLOW', built, exact, thousands),
        equity: {
            columns: EQUITY_COLUMNS.map((c) => ({ column: c, label: statementLineOf(c)?.label ?? { bg: c, en: c } })),
            rows: EQUITY_ROWS.map((r) => {
                const cells = EQUITY_COLUMNS.map((c) => ({ column: c, minor: (built.equity.get(r.code)?.get(c) ?? ZERO) }));
                return {
                    row: r.code, label: r.label, cells: cells.map((c) => ({ column: c.column, minor: c.minor.toString() })),
                    totalMinor: cells.reduce((s, c) => s + c.minor, ZERO).toString(),
                };
            }),
        },
        notes: STATEMENT_NOTES, roundings,
    };
}

export interface StatementContent {
    readonly statements: StoredStatements;
    readonly comparatives: StoredComparatives;
    readonly bridge: readonly BridgeLine[];
    readonly unmapped: readonly StoredUnmapped[];
    readonly checks: readonly StatementCheck[];
    readonly blockerCount: number;
}

/** The whole content of a set. `outside` are the checks the ledger alone cannot answer. */
export function statementContent(
    built: BuiltFigures, prior: PriorFigures | null, currency: StatementCurrency, accountCount: number, outside: readonly StatementCheck[],
): StatementContent {
    const trace = traceOpening(built.openingLeaves, prior, currency, accountCount);
    const converted = prior ? convertPrior(prior, currency) : { leaves: new Map<string, bigint>(), bridge: [] };
    const exact = totalsOf(converted.leaves);
    const shown = inThousands(converted.leaves);
    const checks = [...built.checks, trace.check, ...outside];
    return {
        statements: storedStatements(built),
        comparatives: {
            source: prior?.source ?? 'NONE', sourceId: prior?.sourceId ?? null, sourceHash: prior?.sourceHash ?? null, fiscalYear: prior?.fiscalYear ?? null,
            filedCurrency: prior?.currency ?? null, statedIn: prior?.statedIn ?? null,
            cashFlowGiven: prior !== null && [...prior.leaves.keys()].some((c) => c.startsWith('CF.')),
            lines: prior ? STATEMENT_LINES.map((l) => ({
                line: l.code, minor: (exact.get(l.code) ?? ZERO).toString(), thousands: (shown.thousands.get(l.code) ?? ZERO).toString(),
            })) : [],
            roundings: prior ? shown.roundings : [], openingDifferences: trace.differences,
        },
        bridge: converted.bridge,
        unmapped: built.unmapped.map((u) => ({ ...u, openingMinor: u.openingMinor.toString(), closingMinor: u.closingMinor.toString() })),
        checks, blockerCount: checks.filter((c) => !c.passes).length,
    };
}

/** Every line of a stored set, by code. */
export function storedMinors(statements: StoredStatements): Map<string, bigint> {
    return new Map([...statements.balanceSheet, ...statements.incomeStatement, ...statements.cashFlow].map((l) => [l.line, BigInt(l.minor)]));
}

/** The leaf figures of a stored set, as the next year's comparatives. */
export function storedLeaves(statements: StoredStatements): Map<string, bigint> {
    return new Map([...statements.balanceSheet, ...statements.incomeStatement, ...statements.cashFlow]
        .filter((l) => l.kind === 'LEAF').map((l) => [l.line, BigInt(l.minor)]));
}

/** What changed from the prior revision, line by line; empty when nothing did. */
export function statementDifferences(now: StoredStatements, before: StoredStatements | null): StoredDifference[] {
    if (!before) return [];
    const a = storedMinors(before);
    const b = storedMinors(now);
    return [...new Set([...b.keys(), ...a.keys()])].flatMap((line) => {
        const from = a.get(line) ?? ZERO;
        const to = b.get(line) ?? ZERO;
        return from === to ? [] : [{ line, priorMinor: from.toString(), minor: to.toString(), changeMinor: (to - from).toString() }];
    });
}
