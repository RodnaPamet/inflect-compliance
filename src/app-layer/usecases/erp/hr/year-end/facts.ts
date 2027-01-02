/**
 * What a person typed for somebody's year, cleaned and checked (Inflect
 * Business P32.3). Nothing here is worked out: it comes from the employee's
 * written statements, another employer's certificate and the papers kept.
 */
import { badRequest } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { DONATION_CODES, MONTHLY_RELIEFS, type AmountRelief, type CountedRelief, type YearFacts } from '@/lib/erp/year-end/contract';
import { isEmployerId } from '@/lib/erp/year-end/settle';
import { invalidField, requireReference } from '../payroll/setup';
import { requireDay } from '../records';

/** Ten million euro: more than any typed amount of a year is. */
const AMOUNT_MAX = 1_000_000_000;

function amount(value: number, field: string): number {
    if (!Number.isSafeInteger(value) || value < 0 || value > AMOUNT_MAX) throw badRequest('Write the amount in whole cents, zero or more.', invalidField(field));
    return value;
}
const day = (value: string | null, field: string) => (value === null ? null : requireDay(value, field));
function words(value: string, field: string, max: number): string {
    const text = sanitizePlainText(value).replace(/\s+/g, ' ').trim();
    if (text.length === 0 || text.length > max) throw badRequest(`Write between 1 and ${max} characters.`, invalidField(field));
    return text;
}
function namePart(value: string, field: string, needed: boolean): string {
    const text = sanitizePlainText(value).replace(/\s+/g, ' ').trim();
    if (text === '' && !needed) return '';
    if (!/^\p{L}[\p{L} '’-]{0,49}$/u.test(text)) throw badRequest('Write the name with letters only.', invalidField(field));
    return text;
}
function counted(r: CountedRelief | null, field: string): CountedRelief | null {
    if (r === null) return null;
    if (!Number.isInteger(r.count) || r.count < 1 || r.count > 20) throw badRequest('Write how many children, from 1 to 20.', invalidField(field));
    return { count: r.count, paperOn: day(r.paperOn, field) };
}
const paid = (r: AmountRelief | null, field: string): AmountRelief | null => (r === null || r.amountMinor === 0 ? null : { amountMinor: amount(r.amountMinor, field), paperOn: day(r.paperOn, field) });

export function cleanFacts(f: YearFacts): YearFacts {
    const donations = f.donations === null ? null : Object.fromEntries(DONATION_CODES.map((c) => [c, amount(f.donations!.amounts[c], 'donations')])) as NonNullable<YearFacts['donations']>['amounts'];
    return {
        firstName: namePart(f.firstName, 'firstName', true), middleName: namePart(f.middleName, 'middleName', false), familyName: namePart(f.familyName, 'familyName', true),
        mainEmployer: f.mainEmployer, statementReference: requireReference(f.statementReference, 'statementReference'), debts: f.debts, debtsPaperOn: day(f.debtsPaperOn, 'debtsPaperOn'),
        capacity: f.capacity === null ? null : { paperOn: day(f.capacity.paperOn, 'capacity') }, insurance: paid(f.insurance, 'insurance'), lifeHealth: paid(f.lifeHealth, 'lifeHealth'), retirement: paid(f.retirement, 'retirement'),
        donations: donations === null || Object.values(donations).every((n) => n === 0) ? null : { amounts: donations, paperOn: day(f.donations!.paperOn, 'donations') },
        children: counted(f.children, 'children'), disabledChildren: counted(f.disabledChildren, 'disabledChildren'),
        otherEmployers: f.otherEmployers.map((o) => {
            if (!isEmployerId(o.employerId)) throw badRequest('Write the other employer\'s identifier as 9 or 10 digits.', invalidField('otherEmployers'));
            return {
                employerId: o.employerId, name: words(o.name, 'otherEmployers', 150), taxableMinor: amount(o.taxableMinor, 'otherEmployers'), contributionsMinor: amount(o.contributionsMinor, 'otherEmployers'),
                abroadMinor: amount(o.abroadMinor, 'otherEmployers'), taxMinor: amount(o.taxMinor, 'otherEmployers'), capacityMinor: amount(o.capacityMinor, 'otherEmployers'),
                insuranceMinor: amount(o.insuranceMinor, 'otherEmployers'), lifeHealthMinor: amount(o.lifeHealthMinor, 'otherEmployers'), reference: requireReference(o.reference, 'otherEmployers'),
            };
        }),
        untaxed: f.untaxed.filter((u) => u.amountMinor !== 0).map((u) => ({ code: u.code, amountMinor: amount(u.amountMinor, 'untaxed') })),
        typedReliefs: f.typedReliefs === null ? null : Object.fromEntries(MONTHLY_RELIEFS.map((r) => [r, amount(f.typedReliefs![r], 'typedReliefs')])) as unknown as NonNullable<YearFacts['typedReliefs']>,
        sickPay: f.sickPay, rounding: f.rounding,
    };
}
