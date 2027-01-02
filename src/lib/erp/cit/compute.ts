/**
 * The year's corporate tax, row by row (Inflect Business P19). Pure: the
 * usecases read the closed year, and everything here follows from it.
 *
 * An amount goes on a row once: what the books and the register say, plus
 * what a person stated. A parent row adds its parts; nothing is netted. Every
 * figure is exact to the cent and only the tax itself is rounded, half up.
 */
import type { FilingFinding } from '../filing/contract';
import { advanceCheck, divideHalfUp, nextAdvances } from './advances';
import { citFinding, type CitComputation, type CitFacts, type CitRow, type CitRowSource } from './contract';
import { expenseTaxes, type CitExpenseBase } from './expense-tax';
import { donationLimit, interestLimit } from './limits';
import { planLosses, type CitLoss } from './losses';
import { CIT_ROW_OF, type CitRowRule } from './rows';
import type { CitRuleset } from './ruleset';

const ZERO = BigInt(0);

export interface CitStatedEntry {
    readonly id: string;
    readonly code: string;
    readonly amountMinor: bigint;
}

export interface CitInput {
    readonly ruleset: CitRuleset;
    readonly taxYear: number;
    /** Income, and expense before current and deferred tax. */
    readonly incomeMinor: bigint;
    readonly netSalesMinor: bigint;
    readonly expenseMinor: bigint;
    /** An income or expense account moved in the year, opening balances aside. */
    readonly resultMoved: boolean;
    readonly financialExpenseMinor: bigint;
    /** Computed from the asset register, by row code. */
    readonly assets: ReadonlyArray<{ readonly code: '7010' | '7020' | '7030' | '8010' | '8020'; readonly about: string; readonly amountMinor: bigint }>;
    readonly adjustments: readonly CitStatedEntry[];
    readonly losses: readonly CitLoss[];
    readonly advances: readonly CitStatedEntry[];
    readonly expenseBases: readonly CitExpenseBase[];
    readonly facts: CitFacts | null;
}

const NOTHING_STATED: CitFacts = {
    activity: 'ACTIVE', lossElection: null, advanceRegime: null, advancesDetermined: null, overpaidUse: null, donations: null, interest: null, nextYear: null,
};

/** The sheet being filled: sources per row, added up only when it is read. */
class Sheet {
    private readonly sources = new Map<string, CitRowSource[]>();

    constructor(private readonly rules: readonly CitRowRule[], private readonly numbersOf: 2024 | 2025) {}

    add(code: string, amountMinor: bigint, source: Omit<CitRowSource, 'amountMinor'>): void {
        // A zero somebody stated is kept where it answers the row; any other says nothing.
        if (amountMinor === ZERO && !(source.kind === 'ENTRY' && CIT_ROW_OF.get(code)?.zeroAnswers)) return;
        const held = this.sources.get(code) ?? [];
        held.push({ ...source, amountMinor: amountMinor.toString() });
        this.sources.set(code, held);
    }

    has(code: string): boolean {
        return this.sources.has(code);
    }

    /** A row's own amounts and its parts'. The "of which" rows of the head and of the loss add nothing. */
    amount(code: string): bigint {
        const own = (this.sources.get(code) ?? []).reduce((sum, s) => sum + BigInt(s.amountMinor), ZERO);
        return this.rules.filter((r) => r.parent === code && r.kind === 'PART' && code !== '8210').reduce((sum, r) => sum + this.amount(r.code), own);
    }

    /** The whole of a column: every row that is nobody's part. */
    column(column: 'INCREASE' | 'DECREASE', without: readonly string[] = []): bigint {
        return this.rules.filter((r) => r.column === column && r.parent === null && r.kind !== 'COMPUTED' && !without.includes(r.code)).reduce((sum, r) => sum + this.amount(r.code), ZERO);
    }

    rows(): CitRow[] {
        return this.rules.map((r) => ({
            code: r.code, number: r.numbers[this.numbersOf] ?? '', label: r.label, article: r.article, column: r.column, parent: r.parent,
            amountMinor: this.amount(r.code).toString(), sources: this.sources.get(r.code) ?? [],
        }));
    }
}

const RULE = (about: string) => ({ kind: 'RULE' as const, about });
const FACTS = (about: string) => ({ kind: 'FACTS' as const, about });

function statedOnAnnex(sheet: Sheet): FilingFinding[] {
    const needed = [
        ['1011', ['1600', '8240']], ['1012', ['0900', '1000', '1100', '1500']], ['1013', ['7070', '8080']],
    ] as const;
    return needed.filter(([, codes]) => codes.some((c) => sheet.has(c))).map(([form]) => citFinding('CIT_ANNEX_NEEDED', { subject: form }));
}

export function computeCit(input: CitInput): CitComputation {
    const { ruleset, taxYear } = input;
    const facts = input.facts ?? NOTHING_STATED;
    const sheet = new Sheet(ruleset.rows, ruleset.form.rowNumbersOf);
    const findings: FilingFinding[] = [];
    if (!input.facts) findings.push(citFinding('CIT_FACTS_MISSING'));

    const accounting = input.incomeMinor - input.expenseMinor;
    sheet.add('0100', input.incomeMinor, { kind: 'LEDGER', about: 'PL.1-PL.5' });
    sheet.add('0111', input.netSalesMinor, { kind: 'LEDGER', about: 'PL.1' });
    sheet.add('0200', input.expenseMinor, { kind: 'LEDGER', about: 'PL.10-PL.16' });
    sheet.add(accounting >= ZERO ? '0310' : '0320', accounting >= ZERO ? accounting : -accounting, RULE('0100-0200'));

    for (const a of input.assets) sheet.add(a.code, a.amountMinor, { kind: 'ASSETS', about: a.about });
    for (const e of input.adjustments) sheet.add(e.code, e.amountMinor, { kind: 'ENTRY', about: e.code, entryId: e.id });
    if (facts.donations) sheet.add('7096', donationLimit(ruleset, accounting, facts.donations).refusedMinor, RULE('DONATIONS'));

    const counted = accounting - sheet.amount('0400') + sheet.amount('0500');
    sheet.add(counted >= ZERO ? '0610' : '0620', counted >= ZERO ? counted : -counted, RULE('ROWS_1_TO_5'));
    const foreign = sheet.amount('0900') - sheet.amount('1000') - sheet.amount('1100');

    if (facts.interest) {
        // чл. 43а counts the result before чл. 43, so what чл. 43(2) gives back is left out as well.
        const taxResultMinor = counted + sheet.column('INCREASE') - sheet.column('DECREASE', ['8070']) + foreign;
        const limit = interestLimit(ruleset, facts.interest, { accountingResultMinor: accounting, taxResultMinor, taxDepreciationMinor: sheet.amount('8010') });
        if (limit.appliedCode) sheet.add(limit.appliedCode, limit.refusedMinor, RULE(limit.appliedCode === '7060' ? 'THIN_CAPITALISATION' : 'INTEREST_LIMIT'));
        if (limit.thinMinor && limit.excessMinor) {
            findings.push(citFinding('CIT_INTEREST_BOTH_RULES', { subject: limit.appliedCode as string, values: { thinMinor: limit.thinMinor.toString(), excessMinor: limit.excessMinor.toString() } }));
        }
    } else if (input.financialExpenseMinor > ZERO) {
        findings.push(citFinding('CIT_INTEREST_NOT_STATED', { values: { financialExpenseMinor: input.financialExpenseMinor.toString() } }));
    }

    const beforeLosses = counted + sheet.column('INCREASE') - sheet.column('DECREASE') + foreign;
    const losses = planLosses({
        taxYear, rule: ruleset.losses, nextYear: ruleset.lossesNextYear, resultMinor: beforeLosses, election: facts.lossElection, losses: input.losses,
    });
    const deducted = BigInt(losses.deductedMinor);
    sheet.add('8210', deducted, RULE('LOSSES'));
    sheet.add('8211', deducted, RULE('LOSSES'));
    findings.push(...lossFindings(input, facts, beforeLosses, losses.years));

    const result = beforeLosses - deducted;
    sheet.add('0700', sheet.column('INCREASE'), RULE('INCREASES'));
    sheet.add('0800', sheet.column('DECREASE'), RULE('DECREASES'));
    sheet.add(result >= ZERO ? '1210' : '1220', result >= ZERO ? result : -result, RULE('ROWS_6_TO_11'));
    const tax = result > ZERO ? divideHalfUp(result * BigInt(ruleset.rateBp), BigInt(10_000)) : ZERO;
    sheet.add('1400', tax, RULE('RATE'));

    const afterForeign = sheet.has('1500') ? sheet.amount('1500') : tax;
    if (afterForeign > tax) findings.push(citFinding('CIT_CREDIT_ABOVE_TAX', { subject: '1500' }));
    const ceded = sheet.amount('1600');
    if (ceded > afterForeign) findings.push(citFinding('CIT_REDUCTION_ABOVE_TAX', { subject: '1600' }));
    const due = afterForeign > ceded ? afterForeign - ceded : ZERO;
    sheet.add('1700', due, RULE('ROWS_14_TO_16'));

    for (const e of input.advances) sheet.add('1800', e.amountMinor, { kind: 'ENTRY', about: e.code, entryId: e.id });
    const paid = sheet.amount('1800');
    const balance = due - paid;
    if (balance > ZERO) sheet.add('1910', balance, RULE('ROWS_17_AND_18'));
    if (balance < ZERO) {
        sheet.add('1920', -balance, RULE('ROWS_17_AND_18'));
        if (facts.overpaidUse) sheet.add(facts.overpaidUse === 'REFUND' ? '2010' : '2020', -balance, FACTS('overpaidUse'));
        else findings.push(citFinding('CIT_OVERPAID_USE_MISSING', { values: { overpaidMinor: (-balance).toString() } }));
    }

    const check = facts.advanceRegime === 'MONTHLY' || facts.advanceRegime === 'QUARTERLY'
        ? advanceCheck(ruleset, facts.advanceRegime, due, facts.advancesDetermined === null ? paid : BigInt(facts.advancesDetermined)) : null;
    if (check && BigInt(check.excessMinor) > ZERO) {
        sheet.add(check.regime === 'MONTHLY' ? '2710' : '2720', BigInt(check.excessMinor), RULE('ADVANCES_TOO_LOW'));
        findings.push(citFinding('CIT_ADVANCE_INTEREST', { subject: check.regime, values: { excessMinor: check.excessMinor, days: String(check.interestDays) } }));
    }
    if (input.facts && facts.advanceRegime === null) findings.push(citFinding('CIT_ADVANCE_REGIME_MISSING'));
    if (check && input.advances.length === 0) findings.push(citFinding('CIT_ADVANCES_NOT_STATED', { subject: check.regime }));

    if (input.facts?.activity === 'NONE') {
        if (input.resultMoved) findings.push(citFinding('CIT_ACTIVITY_CONTRADICTED'));
        else if (due === ZERO) findings.push(citFinding('CIT_NO_RETURN_NEEDED'));
    }
    // Rows the form has no line of its own for, or whose place no source confirms.
    for (const code of ['7096', '7210', '8220', '7030']) if (sheet.has(code)) findings.push(citFinding('CIT_ROW_TO_CONFIRM', { subject: code }));
    findings.push(...statedOnAnnex(sheet));
    if (!ruleset.form.published) findings.push(citFinding('CIT_FORM_NOT_PUBLISHED', { subject: String(ruleset.form.year) }));

    return {
        rows: sheet.rows(), accountingResultMinor: accounting.toString(), resultBeforeLossesMinor: beforeLosses.toString(), taxResultMinor: result.toString(),
        taxDueMinor: due.toString(), advancesMinor: paid.toString(), balanceMinor: balance.toString(), losses, advanceCheck: check,
        nextAdvances: facts.nextYear ? nextAdvances(ruleset, taxYear, facts.nextYear) : null, expenseTaxes: expenseTaxes(ruleset, input.expenseBases), findings,
    };
}

function lossFindings(input: CitInput, facts: CitFacts, beforeLosses: bigint, years: CitComputation['losses']['years']): FilingFinding[] {
    const out: FilingFinding[] = [];
    const usable = years.some((y) => y.state !== 'EXPIRED' && y.state !== 'ARISING' && y.openingMinor !== '0');
    if (usable && beforeLosses > ZERO && facts.lossElection === null) out.push(citFinding('CIT_LOSS_ELECTION_MISSING'));
    for (const y of years) {
        if (y.state === 'EXPIRED') out.push(citFinding('CIT_LOSS_EXPIRED', { subject: String(y.year), values: { openingMinor: y.openingMinor, usedMinor: y.usedMinor } }));
        if (y.state === 'RIGHT_LOST') out.push(citFinding('CIT_LOSS_RIGHT_LOST', { subject: String(y.year), values: { openingMinor: y.openingMinor } }));
    }
    const { losses, lossesNextYear } = input.ruleset;
    const carried = years.filter((y) => y.leftMinor !== '0');
    if (carried.length > 0 && losses.capBp !== lossesNextYear.capBp) {
        out.push(citFinding('CIT_LOSSES_CHANGE_RULES', { subject: String(input.taxYear + 1), values: { capPercent: String(lossesNextYear.capBp / 100), termYears: String(lossesNextYear.termYears) } }));
    }
    return out;
}
