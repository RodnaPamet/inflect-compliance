/**
 * The form of one person's year as typed text, and what it sends (Inflect
 * Business P32.3). A field left empty is an amount of nothing; a relief that is
 * ticked says what it needs. Pure.
 */
import { DONATION_CODES, MONTHLY_RELIEFS, UNTAXED_SORTS, type DonationCode, type MonthlyRelief, type UntaxedSort, type YearFacts } from '@/lib/erp/hr/year-end/contract';
import type { YearPersonView } from '@/app-layer/usecases/erp/hr/year-end/views';
import { decimalUnits, unitsAsText } from '../payroll-ui';

/** Reliefs that are an amount somebody paid. */
export const PAID_RELIEFS = ['insurance', 'lifeHealth', 'retirement'] as const;
/** Reliefs that count children. */
export const COUNTED_RELIEFS = ['children', 'disabledChildren'] as const;
export type DraftRelief = 'capacity' | 'donations' | (typeof PAID_RELIEFS)[number] | (typeof COUNTED_RELIEFS)[number];
export const DRAFT_RELIEFS = ['capacity', 'insurance', 'lifeHealth', 'retirement', 'donations', 'children', 'disabledChildren'] as const satisfies readonly DraftRelief[];
export const OTHER_AMOUNTS = ['taxableMinor', 'contributionsMinor', 'abroadMinor', 'taxMinor', 'capacityMinor', 'insuranceMinor', 'lifeHealthMinor'] as const;
export type OtherAmount = (typeof OTHER_AMOUNTS)[number];

export interface ReliefDraft { readonly on: boolean; readonly paperOn: string; readonly amount: string; readonly count: string; readonly donations: Readonly<Record<DonationCode, string>> }
export interface OtherDraft { readonly key: number; readonly employerId: string; readonly name: string; readonly reference: string; readonly amounts: Readonly<Record<OtherAmount, string>> }
export interface YearDraft {
    readonly firstName: string;
    readonly middleName: string;
    readonly familyName: string;
    readonly mainEmployer: '' | 'YES' | 'NO';
    readonly statementReference: string;
    readonly debts: '' | 'NONE' | 'WILL_FILE_RETURN';
    readonly debtsPaperOn: string;
    readonly reliefs: Readonly<Record<DraftRelief, ReliefDraft>>;
    readonly others: readonly OtherDraft[];
    readonly untaxed: Readonly<Record<UntaxedSort, string>>;
    readonly typed: Readonly<Record<MonthlyRelief, string>>;
    readonly sickPay: '' | 'TAXED' | 'EXEMPT';
    readonly rounding: '' | 'WHOLE_EURO' | 'EXACT';
}

const table = <K extends string, V>(keys: readonly K[], of: (key: K) => V) => Object.fromEntries(keys.map((k) => [k, of(k)])) as Record<K, V>;
const text = (minor: number | undefined): string => (minor ? unitsAsText(minor, 2) : '');
export const emptyOther = (key: number): OtherDraft => ({ key, employerId: '', name: '', reference: '', amounts: table(OTHER_AMOUNTS, () => '') });

/** Starts from what was typed the last time, else from the name payroll holds. */
export function draftOf(person: YearPersonView): YearDraft {
    const f = person.lastFacts;
    // A name of three words is a first, a father's and a family name; whoever fills the form corrects any other.
    const [first = '', ...rest] = (person.statutoryName ?? '').split(/\s+/).filter(Boolean);
    const reliefOf = (relief: DraftRelief): ReliefDraft => {
        const held: { readonly paperOn: string | null; readonly amountMinor?: number; readonly count?: number; readonly amounts?: Readonly<Record<DonationCode, number>> } | null = f?.[relief] ?? null;
        return { on: held !== null, paperOn: held?.paperOn ?? '', amount: text(held?.amountMinor), count: held?.count === undefined ? '' : String(held.count), donations: table(DONATION_CODES, (c) => text(held?.amounts?.[c])) };
    };
    return {
        firstName: f?.firstName ?? first, middleName: f?.middleName ?? rest.slice(0, -1).join(' '), familyName: f?.familyName ?? rest.slice(-1).join(' '),
        mainEmployer: f ? (f.mainEmployer ? 'YES' : 'NO') : '', statementReference: f?.statementReference ?? '', debts: f?.debts ?? '', debtsPaperOn: f?.debtsPaperOn ?? '', reliefs: table(DRAFT_RELIEFS, reliefOf),
        others: (f?.otherEmployers ?? []).map((o, key) => ({ key, employerId: o.employerId, name: o.name, reference: o.reference, amounts: table(OTHER_AMOUNTS, (a) => text(o[a])) })),
        untaxed: table(UNTAXED_SORTS, (c) => text(f?.untaxed.find((u) => u.code === c)?.amountMinor)), typed: table(MONTHLY_RELIEFS, (r) => text(f?.typedReliefs?.[r])), sickPay: f?.sickPay ?? '', rounding: f?.rounding ?? '',
    };
}

/** What is missing or cannot be read, by the key of its sentence; else what is sent. */
export function factsOf(d: YearDraft, payroll: YearPersonView['payroll']): { readonly facts: YearFacts } | { readonly problem: string } {
    if (!d.firstName.trim() || !d.familyName.trim()) return { problem: 'nameMissing' };
    if (d.mainEmployer === '') return { problem: 'mainEmployerMissing' };
    if (!d.statementReference.trim()) return { problem: 'referenceMissing' };
    const main = d.mainEmployer === 'YES';
    let unread = false;
    const minor = (raw: string): number => {
        const units = raw.trim() === '' ? 0 : decimalUnits(raw, 2);
        if (units === null) unread = true;
        return units ?? 0;
    };
    // What only a main employer settles is not sent for another one, whatever was typed before the answer changed.
    const claimed = (relief: DraftRelief): ReliefDraft | null => (d.reliefs[relief].on && (main || relief === 'donations') ? d.reliefs[relief] : null);
    const day = (r: ReliefDraft) => ({ paperOn: r.paperOn || null });
    const paid = (relief: DraftRelief) => { const r = claimed(relief); return r && { amountMinor: minor(r.amount), ...day(r) }; };
    const counted = (relief: DraftRelief) => { const r = claimed(relief); return r && { count: /^\d{1,2}$/.test(r.count.trim()) ? Number(r.count) : 0, ...day(r) }; };
    const capacity = claimed('capacity');
    const donated = claimed('donations');
    const facts: YearFacts = {
        firstName: d.firstName.trim(), middleName: d.middleName.trim(), familyName: d.familyName.trim(), mainEmployer: main, statementReference: d.statementReference.trim(),
        debts: main && d.debts !== '' ? d.debts : null, debtsPaperOn: main ? d.debtsPaperOn || null : null, capacity: capacity && day(capacity), insurance: paid('insurance'), lifeHealth: paid('lifeHealth'), retirement: paid('retirement'),
        donations: donated && { amounts: table(DONATION_CODES, (c) => minor(donated.donations[c])), ...day(donated) }, children: counted('children'), disabledChildren: counted('disabledChildren'),
        otherEmployers: main ? d.others.map((o) => ({ employerId: o.employerId.trim(), name: o.name.trim(), reference: o.reference.trim(), ...table(OTHER_AMOUNTS, (a) => minor(o.amounts[a])) })) : [],
        untaxed: payroll.exemptMinor === 0 ? [] : UNTAXED_SORTS.map((code) => ({ code, amountMinor: minor(d.untaxed[code]) })).filter((u) => u.amountMinor > 0),
        typedReliefs: payroll.typedReliefMinor === 0 ? null : table(MONTHLY_RELIEFS, (r) => minor(d.typed[r])), sickPay: payroll.sickPayMinor > 0 && d.sickPay !== '' ? d.sickPay : null, rounding: main && d.rounding !== '' ? d.rounding : null,
    };
    if (unread) return { problem: 'amountUnread' };
    if (PAID_RELIEFS.some((r) => facts[r]?.amountMinor === 0) || (facts.donations && Object.values(facts.donations.amounts).every((n) => n === 0))) return { problem: 'reliefAmountMissing' };
    if (COUNTED_RELIEFS.some((r) => facts[r] !== null && (facts[r]!.count < 1 || facts[r]!.count > 20))) return { problem: 'childrenMissing' };
    if (facts.otherEmployers.some((o) => !/^\d{9,10}$/.test(o.employerId) || !o.name || !o.reference)) return { problem: 'otherMissing' };
    return { facts };
}
