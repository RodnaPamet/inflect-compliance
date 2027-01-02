/**
 * What the closed year has to agree with before its tax return is right
 * (Inflect Business P19): the frozen result, the tax booked at the close, the
 * asset register and the approved statements. Pure; each finding names a code,
 * an asset or an account and never a person.
 */
import type { FilingFinding } from '../filing/contract';
import { citFinding, type CitBasis, type CitLossUse } from './contract';
import type { CitRuleset } from './ruleset';

const ZERO = BigInt(0);
/** Assets named one by one; a count follows for the rest. */
const NAMED_MAX = 20;

export interface CitYearChecks {
    readonly basis: CitBasis;
    /** Income less expense as the year's own lines give it, and as December was frozen. */
    readonly resultMinor: bigint;
    readonly frozenResultMinor: bigint;
    readonly taxDueMinor: bigint;
    /** Current tax only: the deferred part of the same entries stands apart. */
    readonly bookedTaxMinor: bigint;
    readonly deferredTaxMinor: bigint;
    /** Taxes on the result that no close entry booked: left out of the result, and shown. */
    readonly otherTaxMinor: bigint;
    /** Income and expense entered as opening balances of the year. */
    readonly openedMinor: bigint;
    /** The depreciation and impairment line of the income statement, and the register's own charges for it. */
    readonly ledgerDepreciationMinor: bigint;
    readonly registerDepreciationMinor: bigint;
    /** Assets with tax depreciation of the year still to charge. */
    readonly taxDue: ReadonlyArray<{ readonly assetNumber: number; readonly amountMinor: bigint }>;
    /** Charges of a disposal's own month, which the return counts as tax value instead. */
    readonly chargedInDisposalMonth: ReadonlyArray<{ readonly assetNumber: number; readonly periodCode: string; readonly amountMinor: bigint }>;
    /** Disposed of when the books had written them off in full: what tax still has to write off. */
    readonly taxPlanGoesOn: ReadonlyArray<{ readonly assetNumber: number; readonly amountMinor: bigint }>;
    readonly categoryV: ReadonlyArray<{ readonly assetNumber: number; readonly annualRateBp: number; readonly inServiceOn: string; readonly electric: boolean }>;
    readonly statements: { readonly toCorrect: boolean } | null;
    /** The year's filed activity report; `NOT_OWED` for a company with no activity. */
    readonly activityReport: { readonly toCorrect: boolean; readonly incomingNumber: string } | 'NOT_OWED' | null;
    /** This year's losses as stated, and what last year's approved return left of each. */
    readonly losses: readonly CitLossUse[];
    readonly priorLosses: ReadonlyArray<{ readonly year: number; readonly leftMinor: bigint }> | null;
}

/** The most a car may be written off by in a year, by when it came into use and whether the register holds it as an electric one. */
export function carRateFinding(ruleset: CitRuleset, car: CitYearChecks['categoryV'][number]): FilingFinding | null {
    const { maxRateBp, electricMaxRateBp, electricFrom } = ruleset.cars;
    if (car.annualRateBp <= maxRateBp) return null;
    const electric = electricMaxRateBp !== null && electricFrom !== null && car.inServiceOn >= electricFrom;
    if (electric && car.electric && car.annualRateBp <= electricMaxRateBp) return null;
    return citFinding('CIT_CAR_RATE', {
        subject: String(car.assetNumber),
        values: { ratePercent: String(car.annualRateBp / 100), maxPercent: String(maxRateBp / 100), ...(electric ? { electricMaxPercent: String(electricMaxRateBp / 100) } : {}) },
    });
}

function named<T>(items: readonly T[], one: (item: T) => FilingFinding, rest: (more: number) => FilingFinding): FilingFinding[] {
    const shown = items.slice(0, NAMED_MAX).map(one);
    return items.length > NAMED_MAX ? [...shown, rest(items.length - NAMED_MAX)] : shown;
}

/** What last year's approved return left of a loss, against what is stated as open now. A cent may go in a currency change. */
function lossesAgainstPrior(checks: CitYearChecks): FilingFinding[] {
    if (checks.priorLosses === null) return [];
    const stated = new Map(checks.losses.filter((l) => l.state !== 'ARISING').map((l) => [l.year, BigInt(l.openingMinor)]));
    const prior = new Map(checks.priorLosses.map((l) => [l.year, l.leftMinor]));
    const years = [...new Set([...stated.keys(), ...prior.keys()])].sort((a, b) => a - b);
    return years.flatMap((year) => {
        const [now, was] = [stated.get(year) ?? ZERO, prior.get(year) ?? ZERO];
        const apart = now > was ? now - was : was - now;
        return apart > BigInt(1) ? [citFinding('CIT_LOSS_DIFFERS_FROM_PRIOR', { subject: String(year), values: { statedMinor: now.toString(), priorMinor: was.toString() } })] : [];
    });
}

export function citYearFindings(ruleset: CitRuleset, checks: CitYearChecks): FilingFinding[] {
    const out: FilingFinding[] = [];
    const add = (when: boolean, code: Parameters<typeof citFinding>[0], values?: Record<string, string>) => { if (when) out.push(citFinding(code, values ? { values } : {})); };
    add(checks.resultMinor !== checks.frozenResultMinor, 'CIT_RESULT_NOT_FROZEN', { resultMinor: checks.resultMinor.toString(), frozenMinor: checks.frozenResultMinor.toString() });
    // Before the lock the difference is what is still to be booked, which the estimate says itself.
    add(checks.basis === 'LOCKED' && checks.bookedTaxMinor !== checks.taxDueMinor, 'CIT_BOOKED_TAX_DIFFERS', { bookedMinor: checks.bookedTaxMinor.toString(), dueMinor: checks.taxDueMinor.toString() });
    add(checks.deferredTaxMinor !== ZERO, 'CIT_DEFERRED_TAX', { amountMinor: checks.deferredTaxMinor.toString() });
    add(checks.otherTaxMinor !== ZERO, 'CIT_TAX_LEFT_OUT', { amountMinor: checks.otherTaxMinor.toString() });
    add(checks.openedMinor !== ZERO, 'CIT_OPENING_RESULT', { amountMinor: checks.openedMinor.toString() });
    add(checks.ledgerDepreciationMinor !== checks.registerDepreciationMinor, 'CIT_DEPRECIATION_OUTSIDE_REGISTER', {
        ledgerMinor: checks.ledgerDepreciationMinor.toString(), registerMinor: checks.registerDepreciationMinor.toString(),
    });
    const more = (code: 'CIT_TAX_DEPRECIATION_DUE' | 'CIT_DISPOSAL_MONTH_CHARGED' | 'CIT_TAX_PLAN_GOES_ON' | 'CIT_CAR_RATE') => (n: number) => citFinding(code, { values: { more: String(n) } });
    out.push(...named(checks.taxDue, (a) => citFinding('CIT_TAX_DEPRECIATION_DUE', { subject: String(a.assetNumber), values: { amountMinor: a.amountMinor.toString() } }), more('CIT_TAX_DEPRECIATION_DUE')));
    out.push(...named(
        checks.chargedInDisposalMonth,
        (a) => citFinding('CIT_DISPOSAL_MONTH_CHARGED', { subject: String(a.assetNumber), values: { periodCode: a.periodCode, amountMinor: a.amountMinor.toString() } }),
        more('CIT_DISPOSAL_MONTH_CHARGED'),
    ));
    out.push(...named(
        checks.taxPlanGoesOn, (a) => citFinding('CIT_TAX_PLAN_GOES_ON', { subject: String(a.assetNumber), values: { amountMinor: a.amountMinor.toString() } }), more('CIT_TAX_PLAN_GOES_ON'),
    ));
    const cars = checks.categoryV.map((c) => carRateFinding(ruleset, c)).filter((f): f is FilingFinding => f !== null);
    out.push(...named(cars, (f) => f, more('CIT_CAR_RATE')));
    if (checks.basis === 'LOCKED') {
        add(checks.statements === null, 'CIT_STATEMENTS_NOT_APPROVED');
        add(checks.statements?.toCorrect === true, 'CIT_STATEMENTS_TO_CORRECT');
        // чл. 92, ал. 3: the return names the number of the activity report, so the report goes first.
        add(checks.activityReport === null, 'CIT_ACTIVITY_REPORT_NOT_FILED');
        if (checks.activityReport !== null && checks.activityReport !== 'NOT_OWED' && checks.activityReport.toCorrect) {
            out.push(citFinding('CIT_ACTIVITY_REPORT_TO_CORRECT', { subject: checks.activityReport.incomingNumber }));
        }
    }
    out.push(...lossesAgainstPrior(checks));
    return out;
}
