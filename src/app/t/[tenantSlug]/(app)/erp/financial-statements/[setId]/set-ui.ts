/** What the parts of a statement set's page share (Inflect Business P18.3). */
import { statementExact, statementThousands, type StatementLineRow, type StatementSetWire } from '@/lib/erp/statements/statements-ui';

/** Whole thousands, as the statement is presented, or the exact figures behind them. */
export const STATEMENT_UNITS = ['thousands', 'exact'] as const;
export type StatementUnit = (typeof STATEMENT_UNITS)[number];

/** A line's figure in the unit on screen. */
export function statementFigure(figure: { minor: string | number; thousands: string | number } | null, unit: StatementUnit, locale: string): string {
    if (!figure) return '—';
    return unit === 'thousands' ? statementThousands(figure.thousands, locale) : statementExact(figure.minor, locale);
}

/** Every line of the three statements that have lines, by its code. */
export function linesOf(set: StatementSetWire): Map<string, StatementLineRow> {
    const { balanceSheet, incomeStatement, cashFlow } = set.statements;
    return new Map([...balanceSheet, ...incomeStatement, ...cashFlow].map((l) => [l.line, l]));
}

/** The statement a line belongs to. */
export function statementOf(set: StatementSetWire, line: string): StatementLineRow[] {
    const { balanceSheet, incomeStatement, cashFlow } = set.statements;
    return [balanceSheet, incomeStatement, cashFlow].find((s) => s.some((l) => l.line === line)) ?? [];
}

/** The day in Bulgaria a moment falls on, which is how the server reads "not before it was prepared". */
export const sofiaDayOf = (at: string | Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date(at));
