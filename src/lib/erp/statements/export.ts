/**
 * A stored statement set as a CSV file (Inflect Business P18.3), from the
 * stored content alone. Cells go through the shared writer, which keeps a
 * spreadsheet from reading one as a formula.
 */
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import { markedRows } from '../cutover/test-mark';
import { minorAsText } from '../ledger';
import type { StoredComparatives, StoredStatements } from './content';
import type { StatementLabel } from './catalogue';

export type StatementLanguage = 'bg' | 'en';

const HEAD: Readonly<Record<StatementLanguage, readonly string[]>> = {
    bg: ['Отчет', 'Код', 'Показател', 'Валута', 'Текуща година', 'Текуща година (хил.)', 'Предходна година', 'Предходна година (хил.)'],
    en: ['Statement', 'Code', 'Line', 'Currency', 'Current year', 'Current year (thousands)', 'Prior year', 'Prior year (thousands)'],
};
const TITLES: Readonly<Record<'balanceSheet' | 'incomeStatement' | 'cashFlow' | 'equity', StatementLabel>> = {
    balanceSheet: { bg: 'Счетоводен баланс', en: 'Balance sheet' },
    incomeStatement: { bg: 'Отчет за приходите и разходите', en: 'Income statement' },
    cashFlow: { bg: 'Отчет за паричните потоци', en: 'Cash flow statement' },
    equity: { bg: 'Отчет за собствения капитал', en: 'Statement of changes in equity' },
};

export function statementsCsv(statements: StoredStatements, comparatives: StoredComparatives, currency: string, lang: StatementLanguage, rehearsal = false): string {
    const prior = new Map(comparatives.lines.map((l) => [l.line, l]));
    const rows: (string | null)[][] = [[...HEAD[lang]]];
    for (const part of ['balanceSheet', 'incomeStatement', 'cashFlow'] as const) {
        const given = part !== 'cashFlow' || comparatives.cashFlowGiven;
        for (const l of statements[part]) {
            const p = given ? prior.get(l.line) : undefined;
            rows.push([TITLES[part][lang], l.line, l.label[lang], currency, minorAsText(BigInt(l.minor)), l.thousands, p ? minorAsText(BigInt(p.minor)) : null, p?.thousands ?? null]);
        }
    }
    const columnLabel = new Map(statements.equity.columns.map((c) => [c.column, c.label[lang]]));
    for (const r of statements.equity.rows) {
        for (const c of r.cells) {
            rows.push([TITLES.equity[lang], `${r.row}/${c.column}`, `${r.label[lang]}: ${columnLabel.get(c.column) ?? c.column}`, currency, minorAsText(BigInt(c.minor)), null, null, null]);
        }
    }
    return csvForLocale(toCsv(markedRows(rows, rehearsal)), lang);
}
