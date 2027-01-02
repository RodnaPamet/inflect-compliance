/**
 * The yearly settlement of income tax from employment (ЗДДФЛ чл. 49; Inflect
 * Business P32.3). Pure.
 *
 * Only the main employer on 31 December settles. The year starts from the
 * taxable income before any relief, so a relief payroll used in advance is
 * never counted twice: the year's own takes its place, or its tax comes back.
 * A relief counts only with papers that came between 30 November and
 * 31 December and a statement about public debts (ал. 4).
 */
import {
    DONATION_CODES, MONTHLY_RELIEFS, NO_MONTHLY_RELIEF, sumOf, UNTAXED_CODES,
    type DonationCode, type IncomeRow, type MonthlyReliefAmounts, type PayrollYear, type SettledYear, type UntaxedCode, type YearBlocker, type YearFacts, type YearFigures, type YearFinding, type YearRelief, type YearWarning,
} from './contract';
import { yearDays, type YearRules } from './rules';

export interface SettleInput {
    readonly rules: YearRules;
    readonly today: string;
    readonly facts: YearFacts;
    readonly payroll: PayrollYear;
    readonly employer: { readonly id: string | null; readonly name: string };
    /** The person as their statutory record names them; null when there is none. */
    readonly person: { readonly statutoryName: string; readonly identType: 0 | 1; readonly identifier: string } | null;
    readonly employedAtYearEnd: boolean;
    /** What the year's pay runs say beside the figures. */
    readonly runs: { readonly waiting: boolean; readonly leftOut: boolean; readonly datesSplit: boolean; readonly unposted: boolean; readonly count: number;
        /** A month of the year they were employed in, and no approved pay run holds them: pay given elsewhere would be left out. */
        readonly monthsMissing: boolean;
        /** The same for December, this one or the one before, which may have been paid in the year or not. */
        readonly decemberMissing: boolean;
    };
    /** The difference of an earlier settlement was withheld or returned already. */
    readonly settledBefore: boolean;
}

export interface Settlement {
    readonly findings: readonly YearFinding[];
    /** Null while anything blocks. */
    readonly figures: YearFigures | null;
}

const tenth = (minor: number, bp: number) => Math.floor((minor * bp + 5_000) / 10_000);
const spaced = (name: string) => name.trim().replace(/\s+/g, ' ').toUpperCase();
export const isEmployerId = (id: string | null): id is string => id !== null && /^\d{9,10}$/.test(id);
const NO_DONATIONS: Readonly<Record<DonationCode, number>> = { '01': 0, '02': 0, '03': 0 };
/** Чл. 22, ал. 1 and 2, of the yearly base. */
const DONATION_BP: Readonly<Record<DonationCode, number>> = { '01': 500, '02': 1_500, '03': 5_000 };
const DONATIONS_BP = 6_500;
const PAID_RELIEF_BP = 1_000;

export function settleYear(input: SettleInput): Settlement {
    const { facts, payroll, rules, employer, person, runs } = input;
    const days = yearDays(rules.taxYear);
    const findings: YearFinding[] = [];
    const block = (code: YearBlocker, about?: YearFinding['about']) => findings.push({ code, severity: 'BLOCKER', ...(about ? { about } : {}) });
    const warn = (code: YearWarning, about?: YearFinding['about']) => findings.push({ code, severity: 'WARNING', ...(about ? { about } : {}) });

    if (runs.waiting) block('RUN_WAITING');
    if (runs.leftOut) block('LEFT_OUT_OF_PAYROLL');
    if (runs.monthsMissing) block('MONTHS_NOT_IN_PAYROLL');
    if (runs.datesSplit) block('PAID_AND_TAXED_IN_DIFFERENT_YEARS');
    if (runs.count === 0) block('NOTHING_PAID');
    if ([payroll.taxableMinor, payroll.contributionsMinor, payroll.taxMinor, payroll.sickPayMinor, payroll.untaxedSickPayMinor, payroll.exemptMinor, payroll.vouchersMinor, payroll.typedReliefMinor, ...Object.values(payroll.reliefs)].some((n) => n < 0)) {
        block('TAKEN_BACK_MORE_THAN_PAID');
    }
    if (!isEmployerId(employer.id)) block('EMPLOYER_ID_MISSING');
    if (person === null || !/^[0-9A-Z]{9,10}$/.test(person.identifier)) block('IDENTIFIER_MISSING');
    else if (spaced([facts.firstName, facts.middleName, facts.familyName].filter((n) => n !== '').join(' ')) !== spaced(person.statutoryName)) block('NAME_DIFFERS');
    if (runs.unposted) warn('RUN_NOT_POSTED');
    if (runs.decemberMissing) warn('DECEMBER_NOT_IN_PAYROLL');

    // ─── What payroll holds without saying what it is ─────────────────────
    const typed = facts.typedReliefs ?? NO_MONTHLY_RELIEF;
    if (sumOf(typed) !== payroll.typedReliefMinor) block('TYPED_RELIEF_NOT_SORTED');
    const monthly = Object.fromEntries(MONTHLY_RELIEFS.map((r) => [r, payroll.reliefs[r] + typed[r]])) as unknown as MonthlyReliefAmounts;
    if (facts.untaxed.reduce((n, u) => n + u.amountMinor, 0) !== payroll.exemptMinor) block('UNTAXED_NOT_SORTED');
    if (payroll.sickPayMinor > 0) {
        if (facts.sickPay === null) block('SICK_PAY_NOT_DECIDED');
        else warn(facts.sickPay === 'EXEMPT' ? 'SICK_PAY_EXEMPTED' : 'SICK_PAY_TAXED');
    }
    const exemptSickMinor = facts.sickPay === 'EXEMPT' ? payroll.sickPayMinor : 0;
    const untaxedBy = new Map<UntaxedCode, number>([['104', payroll.vouchersMinor], ['107', exemptSickMinor + payroll.untaxedSickPayMinor]]);
    for (const u of facts.untaxed) untaxedBy.set(u.code, (untaxedBy.get(u.code) ?? 0) + u.amountMinor);
    const untaxed = UNTAXED_CODES.flatMap((code) => ((untaxedBy.get(code) ?? 0) > 0 ? [{ code, amountMinor: untaxedBy.get(code)! }] : []));

    const own: IncomeRow = {
        employerId: employer.id ?? '', name: employer.name, taxableMinor: payroll.taxableMinor - exemptSickMinor, contributionsMinor: payroll.contributionsMinor, abroadMinor: 0, taxMinor: payroll.taxMinor,
        capacityMinor: monthly.capacity, insuranceMinor: monthly.insurance, lifeHealthMinor: monthly.lifeHealth,
    };
    const claims = claimsOf(facts);
    const figuresOf = (incomes: readonly IncomeRow[], settled: SettledYear | null): YearFigures => ({
        person: { firstName: facts.firstName, middleName: facts.middleName, familyName: facts.familyName, identType: person?.identType ?? 0, identifier: person?.identifier ?? '' },
        mainEmployer: facts.mainEmployer, incomes, untaxed, monthly, donationsWithheld: facts.mainEmployer ? NO_DONATIONS : (facts.donations?.amounts ?? NO_DONATIONS), settled,
        withheldMinor: incomes.reduce((n, i) => n + i.taxMinor, 0), payroll,
    });
    const done = (figures: () => YearFigures): Settlement => ({ findings, figures: findings.some((f) => f.severity === 'BLOCKER') ? null : figures() });

    if (!facts.mainEmployer) {
        // Donations withheld are stated on the certificate; every other relief and income is the main employer's to settle.
        // So is a difference an earlier settlement moved already: no paper of another employer could state it.
        if (input.settledBefore || claims.some((c) => c.relief !== 'donations') || facts.otherEmployers.length > 0) block('ONLY_MAIN_EMPLOYER_SETTLES');
        return done(() => figuresOf([own], null));
    }

    // ─── The main employer settles ────────────────────────────────────────
    if (!input.employedAtYearEnd) block('NOT_EMPLOYED_AT_YEAR_END');
    if (input.today < days.yearEnd) block('YEAR_NOT_OVER');
    if (input.today > days.settleBy) warn('AFTER_31_JANUARY');
    const inTerm = (day: string) => day >= days.papersFrom && day <= days.yearEnd;
    for (const c of claims) {
        if (c.paperOn === null) block('RELIEF_PAPER_MISSING', c.relief);
        else if (!inTerm(c.paperOn)) block('RELIEF_PAPER_OUTSIDE_TERM', c.relief);
    }
    if (claims.length > 0) {
        if (facts.debts === null || facts.debtsPaperOn === null) block('DEBTS_STATEMENT_MISSING', 'debts');
        else if (!inTerm(facts.debtsPaperOn)) block('RELIEF_PAPER_OUTSIDE_TERM', 'debts');
    }
    if (facts.otherEmployers.some((o) => o.employerId === employer.id)) block('OTHER_EMPLOYER_IS_THIS_ONE');
    if (facts.rounding === null) block('ROUNDING_NOT_CHOSEN');
    else warn('ROUNDING_NOT_CONFIRMED');
    if (input.settledBefore) warn('DIFFERENCE_ALREADY_SETTLED');

    const incomes = [own, ...otherRows(facts)];
    const settled = reckon(rules, facts, incomes, (relief) => warn('RELIEF_LIMITED', relief));
    for (const r of MONTHLY_RELIEFS) if (monthly[r] > settled.reliefs[r]) warn('MONTHLY_RELIEF_TAKEN_BACK', r);
    return done(() => figuresOf(incomes, settled));
}

function claimsOf(f: YearFacts): Array<{ readonly relief: YearRelief; readonly paperOn: string | null }> {
    const made: ReadonlyArray<readonly [YearRelief, { readonly paperOn: string | null } | null]> = [
        ['capacity', f.capacity], ['insurance', f.insurance], ['lifeHealth', f.lifeHealth], ['retirement', f.retirement], ['donations', f.donations], ['children', f.children], ['disabledChildren', f.disabledChildren],
    ];
    return made.flatMap(([relief, claim]) => (claim === null ? [] : [{ relief, paperOn: claim.paperOn }]));
}

/** One row an employer: the forms state an employer's income with one code together. */
function otherRows(facts: YearFacts): IncomeRow[] {
    const rows = new Map<string, IncomeRow>();
    for (const { reference: _reference, ...o } of facts.otherEmployers) {
        const r = rows.get(o.employerId);
        rows.set(o.employerId, r === undefined ? o : {
            employerId: r.employerId, name: r.name, taxableMinor: r.taxableMinor + o.taxableMinor, contributionsMinor: r.contributionsMinor + o.contributionsMinor, abroadMinor: r.abroadMinor + o.abroadMinor,
            taxMinor: r.taxMinor + o.taxMinor, capacityMinor: r.capacityMinor + o.capacityMinor, insuranceMinor: r.insuranceMinor + o.insuranceMinor, lifeHealthMinor: r.lifeHealthMinor + o.lifeHealthMinor,
        });
    }
    return [...rows.values()];
}

function reckon(rules: YearRules, facts: YearFacts, incomes: readonly IncomeRow[], limited: (relief: YearRelief) => void): SettledYear {
    // Чл. 25, ал. 1: taxable income less the person's own contributions.
    const baseMinor = Math.max(0, incomes.reduce((n, i) => n + i.taxableMinor - i.contributionsMinor - i.abroadMinor, 0));
    let leftMinor = baseMinor;
    const share = (bp: number) => Math.floor((baseMinor * bp) / 10_000);
    const take = (relief: YearRelief, askedMinor: number, capMinor = askedMinor): number => {
        const taken = Math.min(askedMinor, capMinor, leftMinor);
        if (taken < askedMinor) limited(relief);
        leftMinor -= taken;
        return taken;
    };
    const capacity = take('capacity', facts.capacity ? rules.capacityMinor : 0);
    const insurance = take('insurance', facts.insurance?.amountMinor ?? 0, share(PAID_RELIEF_BP));
    const lifeHealth = take('lifeHealth', facts.lifeHealth?.amountMinor ?? 0, share(PAID_RELIEF_BP));
    const retirement = take('retirement', facts.retirement?.amountMinor ?? 0);
    let donationsLeft = share(DONATIONS_BP);
    const donations = Object.fromEntries(DONATION_CODES.map((code) => {
        const taken = take('donations', facts.donations?.amounts[code] ?? 0, Math.min(share(DONATION_BP[code]), donationsLeft));
        donationsLeft -= taken;
        return [code, taken];
    })) as Record<DonationCode, number>;
    const children = take('children', facts.children ? rules.childrenMinor[Math.min(facts.children.count, 3) - 1] : 0);
    const disabledChildren = take('disabledChildren', (facts.disabledChildren?.count ?? 0) * rules.disabledChildMinor);
    const taxMinor = tenth(leftMinor, rules.incomeTaxBp);
    const exact = taxMinor - incomes.reduce((n, i) => n + i.taxMinor, 0);
    // The published forms drop the part below a whole unit: 1000.95 is written 1000.
    const differenceMinor = facts.rounding === 'WHOLE_EURO' ? Math.trunc(exact / 100) * 100 : exact;
    return { baseMinor, reliefs: { capacity, insurance, lifeHealth, retirement, children, disabledChildren }, donations, reducedBaseMinor: leftMinor, taxMinor, differenceMinor: differenceMinor === 0 ? 0 : differenceMinor };
}
