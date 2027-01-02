/** The statistics' activity report out of a year's statements, in whole thousands (Inflect Business P35.1). */
import { activityGroups, groupLeft } from '@/app/t/[tenantSlug]/(app)/erp/year-end/activity-groups';
import { activityCsv } from '@/lib/erp/activity-report/export';
import { ACTIVITY_ROWS_2026, activityFormFor, type ActivityForm } from '@/lib/erp/activity-report/form-2026';
import { activityWorksheet, proposedDetails, sharesOf, statedCodesOf, wholeThousands, type ActivityContent, type ActivityDetails, type ActivityFiguresSource } from '@/lib/erp/activity-report/worksheet';

const form = activityFormFor(2026) as ActivityForm;

/** A services company: 300 of sales, 80 of costs, 22 of tax, a result of 198. */
const NOW = {
    'BS.A.II.2': '40', 'BS.B.II.1': '120', 'BS.B.IV.1': '5', 'BS.B.IV.2': '235', 'BS.X': '2',
    'BS.C.I': '10', 'BS.C.V': '90', 'BS.C.VI': '198', 'BS.E.4': '70', 'BS.E.8': '34', 'BS.E.8.1': '12', 'BS.E.8.3': '22',
    'PL.1': '300', 'PL.11': '30', 'PL.12': '40', 'PL.13': '10', 'PL.PRETAX': '220', 'PL.17': '22', 'PL.RESULT': '198',
};
const source = (now: Record<string, string> = NOW, minor: [string, string] = ['19800000', '19800000']): ActivityFiguresSource => ({ now, before: null, resultMinor: { now: minor, before: null } });
const STATED: ActivityDetails = {
    '05120': { now: '10' }, '05510': { now: '90' }, '15130': { now: '300' }, '03411': { now: '5' }, '03413': { now: '235' }, '03211': { now: '0' }, '10311': { now: '4' }, '10321': { now: '6' },
    '05121': { now: '0' }, '15131': { now: '0' }, '15132': { now: '0' }, '15133': { now: '0' },
    '07402': { now: '0' }, '07802': { now: '0' }, '07812': { now: '0' }, '07832': { now: '0' },
};
const at = (w: ReturnType<typeof activityWorksheet>, code: string) => w.figures.find((f) => f.code === code)?.now;
const codes = (w: ReturnType<typeof activityWorksheet>) => w.findings.map((f) => `${f.code}:${f.subject}`);

describe('the form', () => {
    it('names each code once, and every row it points at', () => {
        const known = new Set(ACTIVITY_ROWS_2026.map((r) => r.code));
        expect(known.size).toBe(ACTIVITY_ROWS_2026.length);
        const pointed = ACTIVITY_ROWS_2026.flatMap(({ rule, parent }) => [
            ...(parent ? [parent] : []), ...(rule.by === 'SUM' ? rule.of : rule.by === 'SHARE' ? [rule.splits] : rule.by === 'WITHIN' ? [rule.within] : rule.by === 'REST' ? [rule.total, rule.less] : []),
        ]);
        expect(pointed.filter((code) => !known.has(code))).toEqual([]);
    });
    it('is there for 2026 alone: no other year is guessed', () => {
        expect(activityFormFor(2025)).toBeNull();
        expect(activityFormFor(2027)).toBeNull();
        expect([form.dueOn, form.correctableUntil]).toEqual(['2027-06-30', '2027-09-30']);
    });
});

describe('the worksheet', () => {
    it('adds the statements up to the same totals on both sides', () => {
        const w = activityWorksheet(form, source(), STATED);
        expect([at(w, '02200'), at(w, '03000'), at(w, '04500'), at(w, '08500')]).toEqual(['40', '360', '402', '402']);
        expect([at(w, '13000'), at(w, '14100'), at(w, '14400'), at(w, '14500'), at(w, '19500')]).toEqual(['80', '220', '198', '300', '300']);
        // What is due within a year is the total less what was stated as later.
        expect([at(w, '07401'), at(w, '07001'), at(w, '07002')]).toEqual(['70', '104', '0']);
        expect(codes(w)).toEqual([]);
        expect(w.figures.find((f) => f.code === '15130')?.from).toBe('STATED');
        expect(w.figures.find((f) => f.code === '02211')?.from).toBe('NOT_STATED');
    });
    it('asks for the parts of a total nobody split, and refuses parts that do not add up', () => {
        const none = activityWorksheet(form, source(), {});
        expect(codes(none)).toEqual(expect.arrayContaining(['ACTIVITY_DETAIL_MISSING:05100', 'ACTIVITY_DETAIL_MISSING:15100', 'ACTIVITY_DETAIL_MISSING:03400']));
        const wrong = activityWorksheet(form, source(), { ...STATED, '15130': { now: '299' } });
        expect(wrong.findings).toEqual([expect.objectContaining({ code: 'ACTIVITY_DETAIL_DOES_NOT_ADD', subject: '15100', values: { column: 'now', total: '300', stated: '299' }, severity: 'BLOCKER' })]);
    });
    it('refuses a part above its total', () => {
        expect(codes(activityWorksheet(form, source(), { ...STATED, '03211': { now: '121' } }))).toEqual(['ACTIVITY_DETAIL_ABOVE_PARENT:03211']);
    });
    it('warns about the parts left open, once for the year', () => {
        const { '10311': _leave, '07402': _later, ...rest } = STATED;
        const w = activityWorksheet(form, source(), rest);
        expect(w.findings.map((f) => [f.code, f.subject, f.severity])).toEqual([['ACTIVITY_DETAIL_NOT_STATED', '10311', 'WARNING'], ['ACTIVITY_MATURITY_NOT_STATED', '07402', 'WARNING']]);
    });
    it('puts a loss on the income side', () => {
        const loss = { 'BS.B.IV.2': '10', 'BS.C.I': '30', 'BS.C.VI': '-20', 'PL.11': '20', 'PL.PRETAX': '-20', 'PL.RESULT': '-20' };
        const w = activityWorksheet(form, source(loss, ['-2000000', '-2000000']), { '05120': { now: '30' }, '05121': { now: '0' }, '03413': { now: '10' } });
        expect([at(w, '14400'), at(w, '19100'), at(w, '19200'), at(w, '05600'), at(w, '14500'), at(w, '19500')]).toEqual(['0', '20', '20', '-20', '20', '20']);
        expect(codes(w)).toEqual([]);
    });
    it('keeps profit paid out before the year ended apart from the year\'s result', () => {
        const w = activityWorksheet(form, source({ ...NOW, 'BS.C.VI': '98', 'BS.B.IV.2': '135' }, ['9800000', '19800000']), { ...STATED, '03413': { now: '135' } });
        expect([at(w, '05600'), at(w, '05601'), at(w, '05700')]).toEqual(['198', '-100', '98']);
        expect(codes(w)).toEqual([]);
    });
    it('says when rounding parted the two statements', () => {
        const w = activityWorksheet(form, source({ ...NOW, 'PL.11': '31' }), STATED);
        expect(codes(w)).toEqual(['ACTIVITY_TOTALS_DIFFER:14500=19500']);
    });
});

describe('what a person states', () => {
    it('is proposed where the statements answer it', () => {
        expect(proposedDetails(source())).toEqual({ '03411': { now: '5' }, '03413': { now: '235' }, '05510': { now: '90' } });
        expect(proposedDetails(source({ 'BS.C.V': '-7' }))).toEqual({ '05520': { now: '-7' } });
    });
    it('is whole thousands, below zero only where the form allows it', () => {
        expect(['12', '-3', '1.5', '', 12].map((v) => wholeThousands(v, false))).toEqual(['12', null, null, null, null]);
        expect(wholeThousands('-3', true)).toBe('-3');
    });
    it('is asked about what the company has, and nothing else', () => {
        const groups = activityGroups(form, activityWorksheet(form, source(), {}).figures);
        expect(groups.map((g) => g.parent.code)).toEqual(expect.arrayContaining(['03210', '03400', '05100', '05500', '15100', '07400']));
        expect(groups.map((g) => g.parent.code)).not.toContain('02300');
        const sales = groups.find((g) => g.parent.code === '15100' && g.adds);
        expect(sales && groupLeft(sales, 'now', (code) => STATED[code]?.now ?? null)).toBe('0');
        expect(sales && groupLeft(sales, 'now', () => null)).toBe('300');
        const offered = new Set(statedCodesOf(form));
        expect(groups.flatMap((g) => g.rows).every((r) => offered.has(r.code))).toBe(true);
        expect(sharesOf(form).get('15100')?.map((r) => r.code)).toEqual(['15110', '15120', '15130']);
    });
});

it('prints one line for each code, and marks a rehearsal', () => {
    const content: ActivityContent = {
        contract: 'inflect-activity-report/1', form: { version: form.version, formCode: form.formCode, year: 2026, status: form.status }, bookCode: 'MAIN', entity: 'Фиктивна ЕООД', fiscalYear: 2026, currency: 'EUR',
        statements: { setId: 's', revision: 1, contentHash: 'a'.repeat(64) }, priorYear: 'NONE', figures: activityWorksheet(form, source(), STATED).figures, notIncluded: form.notIncluded,
    };
    const csv = activityCsv(content, 'bg');
    expect(csv).toContain('15100');
    expect(csv.split('\n').filter((l) => /^"?\d{5}/.test(l))).toHaveLength(form.rows.length);
    expect(activityCsv(content, 'bg', true)).not.toBe(csv);
});
