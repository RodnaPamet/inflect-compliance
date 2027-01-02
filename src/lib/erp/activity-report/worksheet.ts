/**
 * A year's worksheet for the national statistics' activity report (Inflect
 * Business P35.1): the approved statements carried over to the survey's own
 * codes, in whole thousands, this year beside the year before.
 *
 * Pure and client-safe. It works in the thousands the statements were approved
 * in, never in the ledger's cents, so the report, the statements and the
 * return say the same. What the accounts do not hold, such as land apart from
 * buildings, a person states; until every share of a figure is stated the
 * worksheet says so and cannot be approved.
 */
import type { FilingFinding } from '../filing/contract';
import type { ActivityForm, ActivityResultFigure, ActivityRow } from './form-2026';

export const ACTIVITY_CONTENT_CONTRACT = 'inflect-activity-report/1';

export type ActivityColumn = 'now' | 'before';
export const ACTIVITY_COLUMNS: readonly ActivityColumn[] = ['now', 'before'];

/** Whole thousands a person states by code. A column left out was not stated. */
export type ActivityDetails = Readonly<Record<string, { readonly now?: string; readonly before?: string }>>;

export interface ActivityFiguresSource {
    /** Thousands by statement line; empty for a company's first year. */
    readonly now: Readonly<Record<string, string>>;
    readonly before: Readonly<Record<string, string>> | null;
    /** The cents behind the result of the year on the two statements: equal when nothing was distributed in advance. */
    readonly resultMinor: { readonly now: readonly [string, string]; readonly before: readonly [string, string] | null };
}

export type ActivityCellFrom = 'STATEMENTS' | 'ADDED_UP' | 'STATED' | 'NOT_STATED';

export interface ActivityFigure {
    readonly code: string;
    readonly section: ActivityRow['section'];
    readonly parent: string | null;
    readonly label: ActivityRow['label'];
    readonly now: string;
    readonly before: string;
    readonly from: ActivityCellFrom;
}

export const ACTIVITY_FINDING_CODES = [
    'ACTIVITY_DETAIL_MISSING', 'ACTIVITY_DETAIL_DOES_NOT_ADD', 'ACTIVITY_DETAIL_ABOVE_PARENT', 'ACTIVITY_TOTALS_DIFFER',
    'ACTIVITY_DETAIL_NOT_STATED', 'ACTIVITY_MATURITY_NOT_STATED', 'ACTIVITY_ROUNDING_DIFFERS', 'ACTIVITY_INVENTORY_NOT_RECORDED',
] as const;
export type ActivityFindingCode = (typeof ACTIVITY_FINDING_CODES)[number];
const BLOCKING: readonly ActivityFindingCode[] = ['ACTIVITY_DETAIL_MISSING', 'ACTIVITY_DETAIL_DOES_NOT_ADD', 'ACTIVITY_DETAIL_ABOVE_PARENT', 'ACTIVITY_TOTALS_DIFFER'];

export function activityFinding(code: ActivityFindingCode, about: { subject?: string; values?: Record<string, string> } = {}): FilingFinding {
    return { code, severity: BLOCKING.includes(code) ? 'BLOCKER' : 'WARNING', ...about };
}

const ZERO = BigInt(0);
const WHOLE = /^-?(0|[1-9][0-9]{0,11})$/;

/** A whole number of thousands as a person types it, or null. */
export function wholeThousands(text: unknown, signed: boolean): string | null {
    if (typeof text !== 'string' || !WHOLE.test(text) || text === '-0') return null;
    return !signed && text.startsWith('-') ? null : text;
}

/** The codes a person may state on this form. */
export function statedCodesOf(form: ActivityForm): readonly string[] {
    return form.rows.filter((r) => r.rule.by === 'SHARE' || r.rule.by === 'WITHIN').map((r) => r.code);
}

/** Every row that is split into shares, with the shares that add up to it. */
export function sharesOf(form: ActivityForm): ReadonlyMap<string, readonly ActivityRow[]> {
    const groups = new Map<string, ActivityRow[]>();
    for (const r of form.rows) {
        if (r.rule.by !== 'SHARE') continue;
        const group = groups.get(r.rule.splits);
        if (group) group.push(r); else groups.set(r.rule.splits, [r]);
    }
    return groups;
}

/** Where the statements themselves answer a share: cash in hand, money at a bank, a profit or a loss brought forward. */
export function proposedDetails(source: ActivityFiguresSource): ActivityDetails {
    const out: Record<string, { now?: string; before?: string }> = {};
    const put = (code: string, column: ActivityColumn, value: bigint) => { out[code] = { ...out[code], [column]: value.toString() }; };
    for (const column of ACTIVITY_COLUMNS) {
        const figures = source[column];
        if (!figures) continue;
        const of = (line: string) => BigInt(figures[line] ?? '0');
        if (of('BS.B.IV.1') !== ZERO || of('BS.B.IV.2') !== ZERO) {
            put('03411', column, of('BS.B.IV.1'));
            put('03413', column, of('BS.B.IV.2'));
        }
        const brought = of('BS.C.V');
        if (brought !== ZERO) put(brought > ZERO ? '05510' : '05520', column, brought);
    }
    return out;
}

const above = (v: bigint): bigint => (v > ZERO ? v : ZERO);

function resultOf(figure: ActivityResultFigure, of: (line: string) => bigint, minor: readonly [string, string]): bigint {
    switch (figure) {
        case 'STOCK_DECREASE': return above(-of('PL.2'));
        case 'STOCK_INCREASE': return above(of('PL.2'));
        case 'PROFIT_BEFORE_TAX': return above(of('PL.PRETAX'));
        case 'LOSS_BEFORE_TAX': return above(-of('PL.PRETAX'));
        case 'NET_PROFIT': return above(of('PL.RESULT'));
        case 'NET_LOSS': return above(-of('PL.RESULT'));
        // The two statements agree to the cent unless part of the profit was paid out before the year ended.
        case 'YEAR_RESULT': return minor[0] === minor[1] ? of('BS.C.VI') : of('PL.RESULT');
        case 'INTERIM_DISTRIBUTED': return minor[0] === minor[1] ? ZERO : of('BS.C.VI') - of('PL.RESULT');
    }
}

function columnOf(form: ActivityForm, figures: Readonly<Record<string, string>>, minor: readonly [string, string], stated: (code: string) => string | undefined): Map<string, bigint> {
    const rules = new Map(form.rows.map((r) => [r.code, r.rule]));
    const line = (code: string): bigint => BigInt(figures[code] ?? '0');
    const done = new Map<string, bigint>();
    const value = (code: string): bigint => {
        const known = done.get(code);
        if (known !== undefined) return known;
        const rule = rules.get(code);
        const v = !rule ? ZERO
            : rule.by === 'LINES' ? rule.lines.reduce((s, l) => s + line(l), ZERO)
            : rule.by === 'SUM' ? rule.of.reduce((s, c) => s + value(c), ZERO)
            : rule.by === 'REST' ? value(rule.total) - value(rule.less)
            : rule.by === 'RESULT' ? resultOf(rule.figure, line, minor)
            : BigInt(stated(code) ?? '0');
        done.set(code, v);
        return v;
    };
    for (const r of form.rows) value(r.code);
    return done;
}

export interface ActivityWorksheet { readonly figures: readonly ActivityFigure[]; readonly findings: readonly FilingFinding[] }

/** The worksheet's figures and what stands in its way. */
export function activityWorksheet(form: ActivityForm, source: ActivityFiguresSource, details: ActivityDetails): ActivityWorksheet {
    const shares = sharesOf(form);
    const findings: FilingFinding[] = [];
    const columns: Record<ActivityColumn, Map<string, bigint>> = { now: new Map(), before: new Map() };
    const openDetail = new Set<string>();
    const openMaturity = new Set<string>();
    for (const column of ACTIVITY_COLUMNS) {
        const figures = source[column] ?? {};
        const values = columnOf(form, figures, source.resultMinor[column] ?? ['0', '0'], (code) => details[code]?.[column]);
        columns[column] = values;
        const at = (code: string): bigint => values.get(code) ?? ZERO;
        for (const [parent, parts] of shares) {
            const stated = parts.filter((p) => details[p.code]?.[column] !== undefined);
            const total = at(parent);
            const added = parts.reduce((s, p) => s + at(p.code), ZERO);
            if (total === added) continue;
            findings.push(stated.length === 0
                ? activityFinding('ACTIVITY_DETAIL_MISSING', { subject: parent, values: { column, total: total.toString() } })
                : activityFinding('ACTIVITY_DETAIL_DOES_NOT_ADD', { subject: parent, values: { column, total: total.toString(), stated: added.toString() } }));
        }
        for (const r of form.rows) {
            if (r.rule.by !== 'WITHIN') continue;
            const parent = at(r.rule.within);
            const stated = details[r.code]?.[column];
            if (stated === undefined) {
                if (parent === ZERO) continue;
                const later = form.rows.some((o) => o.rule.by === 'REST' && o.rule.less === r.code) || r.parent?.startsWith('032');
                (later ? openMaturity : openDetail).add(r.code);
            } else if ((parent >= ZERO ? at(r.code) > parent : at(r.code) < parent)) {
                findings.push(activityFinding('ACTIVITY_DETAIL_ABOVE_PARENT', { subject: r.code, values: { column, total: parent.toString(), stated } }));
            }
        }
        for (const [a, b] of [['04500', '08500'], ['14500', '19500']] as const) {
            if (at(a) !== at(b)) findings.push(activityFinding('ACTIVITY_TOTALS_DIFFER', { subject: `${a}=${b}`, values: { column, left: at(a).toString(), right: at(b).toString() } }));
        }
        const shown = at('14400') - at('19200');
        if (at('05600') !== shown) findings.push(activityFinding('ACTIVITY_ROUNDING_DIFFERS', { subject: '05600', values: { column, balance: at('05600').toString(), income: shown.toString() } }));
    }
    if (openDetail.size) findings.push(activityFinding('ACTIVITY_DETAIL_NOT_STATED', { subject: [...openDetail].sort().join(', ') }));
    if (openMaturity.size) findings.push(activityFinding('ACTIVITY_MATURITY_NOT_STATED', { subject: [...openMaturity].sort().join(', ') }));
    return {
        figures: form.rows.map((r) => {
            const personal = r.rule.by === 'SHARE' || r.rule.by === 'WITHIN';
            return {
                code: r.code, section: r.section, parent: r.parent, label: r.label,
                now: (columns.now.get(r.code) ?? ZERO).toString(), before: (columns.before.get(r.code) ?? ZERO).toString(),
                from: personal ? (details[r.code] ? 'STATED' as const : 'NOT_STATED' as const)
                    : r.rule.by === 'LINES' || r.rule.by === 'RESULT' ? 'STATEMENTS' as const : 'ADDED_UP' as const,
            };
        }),
        findings,
    };
}

/** What a stored worksheet holds. The hash covers all of it. */
export interface ActivityContent {
    readonly contract: typeof ACTIVITY_CONTENT_CONTRACT;
    readonly form: { readonly version: string; readonly formCode: string; readonly year: number; readonly status: string };
    readonly bookCode: string;
    readonly entity: string;
    readonly fiscalYear: number;
    readonly currency: string;
    /** The approved statements it was made from. */
    readonly statements: { readonly setId: string; readonly revision: number; readonly contentHash: string };
    readonly priorYear: 'STATEMENTS' | 'NONE';
    readonly figures: readonly ActivityFigure[];
    readonly notIncluded: ActivityForm['notIncluded'];
}
