/**
 * What an approved corporate tax packet states, and its CSV (Inflect Business
 * P19). Pure. It says in both languages that it is a working schedule: the
 * figures are filed on НАП's own form, which this is not.
 */
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import { minorAsText } from '../ledger';
import { CIT_CONTENT_CONTRACT, type CitCloseFacts, type CitComputation, type CitContent, type CitRow } from './contract';
import type { CitRuleset } from './ruleset';
import { CIT_XML_BY_HAND } from './xml/return';

const NOTICE = 'A working schedule prepared in Inflect. It is not the form of the National Revenue Agency and it has not been filed.';
const NOTICE_BG = 'Работна справка, изготвена в Inflect. Не е образецът на НАП и не е подадена.';

/** Parts of form 1010 and its annexes that no figure here fills. */
export const CIT_NOT_INCLUDED = [
    'ROWS_2200_TO_2500', 'ROWS_2610_TO_2650', 'ANNEX_1011', 'ANNEX_1012', 'ANNEX_1013', ...CIT_XML_BY_HAND,
] as const;

export function citContent(input: {
    readonly ruleset: CitRuleset; readonly bookCode: string; readonly entity: string; readonly close: CitCloseFacts; readonly computation: CitComputation;
}): CitContent {
    const { ruleset } = input;
    const { findings: _findings, ...computation } = input.computation;
    return {
        contract: CIT_CONTENT_CONTRACT, document: 'WORKING_SCHEDULE', notice: NOTICE, noticeBg: NOTICE_BG, bookCode: input.bookCode, entity: input.entity,
        taxYear: ruleset.taxYear, currency: ruleset.currency, form: ruleset.form, ruleset: ruleset.version, close: input.close, computation, notIncluded: CIT_NOT_INCLUDED,
    };
}

const cameFrom = (r: CitRow) => r.sources.map((s) => `${s.kind} ${s.about}${s.entryId ? ` ${s.entryId}` : ''} ${minorAsText(BigInt(s.amountMinor))}`).join('; ');

/** Every row with its code, number, amount and where it came from; zero rows too, so a missing one shows. */
export function citScheduleCsv(content: CitContent): string {
    const { computation: c } = content;
    const head = [
        [content.noticeBg], [content.notice],
        ['entity', content.entity], ['book', content.bookCode], ['tax_year', String(content.taxYear)], ['currency', content.currency], ['ruleset', content.ruleset],
        ['form', content.form.number, `row numbers of ${content.form.rowNumbersOf}`, content.form.published ? 'published' : 'not published'],
        ['activity_report', content.close.activityReport?.incomingNumber ?? '', content.close.activityReport?.filedOn ?? ''],
        [], ['code', 'number', 'label', 'article', 'amount', 'source'],
    ];
    const rows = c.rows.map((r) => [r.code, r.number, r.label, r.article, minorAsText(BigInt(r.amountMinor)), cameFrom(r)]);
    const losses = c.losses.years.length === 0 ? [] : [
        [], ['loss_year', 'state', 'last_year', 'opening', 'used', 'left'],
        ...c.losses.years.map((y) => [String(y.year), y.state, y.lastYear === null ? '' : String(y.lastYear), ...[y.openingMinor, y.usedMinor, y.leftMinor].map((m) => minorAsText(BigInt(m)))]),
    ];
    const taxes = !c.expenseTaxes?.lines.length ? [] : [
        [], ['expense_tax', 'article', 'spent', 'less', 'base', 'rate_percent', 'tax'],
        ...c.expenseTaxes.lines.map((l) => [l.kind, l.article, ...[l.spentMinor, l.lessMinor, l.baseMinor].map((m) => minorAsText(BigInt(m))), String(l.rateBp / 100), minorAsText(BigInt(l.taxMinor))]),
    ];
    return csvForLocale(toCsv([...head, ...rows, ...losses, ...taxes]) + '\n', 'bg');
}
