/**
 * One pay run's calculation and its hashes (Inflect Business P23), the same
 * for preparing, approving and verifying: the approver's recalculation is the
 * preparer's, from what was frozen and nothing else.
 *
 * Every hash is keyed. A plain digest of a payslip could be searched for a
 * wage; this one says only whether the content is the same.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { canonicalJson } from '@/lib/canonical-json';
import { ConflictError } from '@/lib/errors/types';
import { amountsOfDelta, isZeroDelta, payslipDelta, sumPayAmounts, type PayAmounts } from '@/lib/erp/payroll/delta';
import { calculatePayslip, hasNoEmployment, zeroPayslip } from '@/lib/erp/payroll/engine';
import { payrollRulesetHash } from '@/lib/erp/payroll/ruleset-hash';
import { employerProfileProblems, rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import type { PaySlipAmounts } from '@/lib/erp/payroll/reconcile';
import {
    type PayrollEmployerProfile, type PayrollEngine, type PayrollInput, type PayrollIsolation, type PayrollRuleset,
    type PayrollOutcome, type PayslipDelta, type PayslipFigures,
} from '@/lib/erp/payroll/types';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { approvedMonthInTx, freezePayrollInputsInTx, payMonth } from './inputs';
import { profileInForceInTx } from './profiles';
import { approvingReviewInTx } from './rule-reviews';
// The two files need each other at call time only.
import { approvedAmountsInTx, readRunContentInTx, type PayRunRow } from './run-records';

const digest = (domain: string, content: unknown) => keyedChangeDigest(`${domain}/1`, canonicalJson(content));

export interface RunRules {
    readonly ruleset: PayrollRuleset;
    readonly rulesetHash: string;
    readonly ruleReviewId: string;
    readonly profileId: string;
    readonly profile: PayrollEmployerProfile;
}

/** The rules of a SERVICE month, as a specialist reviewed them, and the employer's approved values. */
export async function runRulesInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<RunRules> {
    const ruleset = rulesetForPeriod(periodCode);
    if (!ruleset) throw new ConflictError('There are no payroll rules for that month.', { reason: 'ERP_PAYROLL_NO_RULES' });
    const rulesetHash = payrollRulesetHash(ruleset);
    const review = await approvingReviewInTx(db, tenantId, bookId, ruleset.code, rulesetHash);
    if (!review) {
        throw new ConflictError('A specialist has not approved the payroll rules of this month.', { reason: 'ERP_PAYROLL_RULES_NOT_REVIEWED' });
    }
    const inForce = await profileInForceInTx(db, tenantId, bookId, periodCode);
    if (!inForce) {
        throw new ConflictError('The employer has no approved payroll profile for this month.', { reason: 'ERP_PAYROLL_PROFILE_NOT_APPROVED' });
    }
    const problems = employerProfileProblems(inForce.profile, ruleset);
    if (problems.length > 0) {
        throw new ConflictError("The employer's payroll profile does not meet the rules of this month.", { reason: 'ERP_PAYROLL_PROFILE_INVALID', problems });
    }
    return { ruleset, rulesetHash, ruleReviewId: review.id, profileId: inForce.id, profile: inForce.profile };
}

/** One person in a run, worked out or left to a specialist. */
export interface RunSlip {
    readonly employmentId: string;
    readonly input: PayrollInput;
    readonly inputHash: string;
    readonly figures: PayslipFigures | null;
    readonly isolation: PayrollIsolation | null;
    /** A correction's change against everything approved for the month before it. */
    readonly delta: PayslipDelta | null;
    readonly figuresHash: string | null;
}

export const inputHashOf = (input: PayrollInput) => digest('erp-payroll-input', input);
export const figuresHashOf = (figures: PayslipFigures, delta: PayslipDelta | null) => digest('erp-payroll-figures', { figures, delta });

/**
 * Calculate one frozen input. `approvedBefore` is null for a regular run, and
 * what earlier runs approved for a correction. Somebody a correction already
 * finds paid is restated to whatever the month gives now: to nothing when they
 * have no employment in it, and below zero when they turn out to owe.
 */
export function calculateSlip(
    input: PayrollInput, rules: Pick<RunRules, 'ruleset' | 'profile'>, approvedBefore: readonly PayAmounts[] | null,
): RunSlip {
    const paidBefore = approvedBefore !== null && approvedBefore.length > 0;
    const outcome: PayrollOutcome = paidBefore && hasNoEmployment(input)
        ? { kind: 'CALCULATED', figures: zeroPayslip(input, rules.ruleset) }
        : calculatePayslip(input, rules.ruleset, rules.profile, { netMayBeNegative: paidBefore });
    const base = { employmentId: input.employmentId, input, inputHash: inputHashOf(input) };
    if (outcome.kind === 'ISOLATED') return { ...base, figures: null, isolation: outcome.isolation, delta: null, figuresHash: null };
    const { figures } = outcome;
    const delta = approvedBefore === null ? null : payslipDelta(figures, approvedBefore);
    return { ...base, figures, isolation: null, delta, figuresHash: figuresHashOf(figures, delta) };
}

/** What each calculated person adds to the run: the whole payslip, or a correction's difference. */
export function slipAmounts(slips: ReadonlyArray<Pick<RunSlip, 'employmentId' | 'figures' | 'delta'>>): PaySlipAmounts[] {
    return slips.flatMap((s) => {
        if (s.figures === null) return [];
        const { totals, funds } = s.delta === null ? s.figures : amountsOfDelta(s.delta);
        return [{ employmentId: s.employmentId, totals, funds }];
    });
}

const byEmployment = <T extends { readonly employmentId: string }>(slips: readonly T[]) =>
    [...slips].sort((a, b) => (a.employmentId < b.employmentId ? -1 : 1));

export interface RunSource {
    readonly bookId: string;
    readonly periodCode: string;
    /** The calculation the month's rules name. */
    readonly engine: PayrollEngine;
    readonly rulesetHash: string;
    readonly profile: PayrollEmployerProfile;
    readonly timeContentHash: string;
}

/** The source of a run: the same rules, profile, time and frozen inputs give the same hash, whoever prepares it. */
export function runInputsHash(source: RunSource, slips: ReadonlyArray<Pick<RunSlip, 'employmentId' | 'inputHash'>>): string {
    return digest('erp-payroll-run-inputs', {
        ...source, slips: byEmployment(slips).map((s) => [s.employmentId, s.inputHash]),
    });
}

/** What an approver approves. Naming it says the figures on the screen are the figures approved. */
export function runResultsHash(
    inputsHash: string, slips: ReadonlyArray<Pick<RunSlip, 'employmentId' | 'figuresHash' | 'isolation'>>, totals: PayAmounts,
): string {
    return digest('erp-payroll-run-results', {
        inputsHash, totals, slips: byEmployment(slips).map((s) => [s.employmentId, s.figuresHash, s.isolation]),
    });
}

export const runTotals = (slips: readonly RunSlip[]): PayAmounts => {
    const { totals, funds } = sumPayAmounts(slipAmounts(slips));
    return { totals, funds };
};

// ─── A correction's people ───────────────────────────────────────────

export interface CorrectionSlips<S> {
    /** Whose pay changes. */
    readonly changed: readonly S[];
    /** Paid before and not workable now: left to a specialist, and said so. */
    readonly needsSpecialist: readonly S[];
}

/** Whom a correction holds, out of the whole month worked out again. */
export function correctionSlips<S extends Pick<RunSlip, 'employmentId' | 'isolation' | 'delta'>>(
    restated: readonly S[], approved: ReadonlyMap<string, readonly PayAmounts[]>,
): CorrectionSlips<S> {
    return {
        changed: restated.filter((s) => s.delta !== null && !isZeroDelta(s.delta)),
        needsSpecialist: restated.filter((s) => s.isolation !== null && approved.has(s.employmentId)),
    };
}

// ─── The source of a run as it is now ────────────────────────────────

/** Keyed hashes of the parts of one frozen input, so a difference can be named by its kind. */
export interface InputParts {
    /** The approved time and the sickness in it. */
    readonly time: string;
    /** The insurance terms, the contract and its schedule, leave, and what earlier months carry. */
    readonly contract: string;
    /** Additions, deductions, and the reliefs somebody stated. */
    readonly components: string;
}

export function inputPartsOf(input: PayrollInput): InputParts {
    const { time, sickness, components, reliefs, ...contract } = input;
    return {
        time: digest('erp-payroll-input-time', { time, sickness }),
        contract: digest('erp-payroll-input-contract', contract),
        components: digest('erp-payroll-input-components', reliefs === undefined ? components : { components, reliefs }),
    };
}

export interface RebuiltPerson {
    readonly inputHash: string | null;
    readonly isolationCode: PayrollIsolation | null;
    readonly parts: InputParts;
}

export interface RebuiltRunInputs {
    /** Whom preparing the run now would hold, by employment. */
    readonly people: Map<string, RebuiltPerson>;
    /** Of the rules in force for the month now; null when the month has none. */
    readonly rulesetHash: string | null;
    /** The approved profile in force now; null when there is none. */
    readonly profileId: string | null;
}

/**
 * What preparing a run now would freeze. The caller holds the book's locks.
 * People are chosen and worked out with the run's OWN rules and profile, so a
 * changed rule or profile shows as that and never as changed people. Refuses
 * a month whose time is not approved, as preparing does.
 */
export async function rebuildRunInputsInTx(
    db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, run: Pick<PayRunRow, 'id' | 'bookId' | 'periodCode' | 'runKind' | 'sequence'>,
): Promise<RebuiltRunInputs> {
    const { tenantId } = ctx;
    const { bookId, periodCode } = run;
    const { rules } = await readRunContentInTx(db, tenantId, run.id);
    const time = await approvedMonthInTx(db, tenantId, bookId, periodCode);
    const approved = run.runKind === 'DELTA' ? await approvedAmountsInTx(db, tenantId, bookId, periodCode, run.sequence) : null;
    const inputs = await freezePayrollInputsInTx(db, tenantId, {
        bookId, month: payMonth(periodCode), ruleset: rules.ruleset, time, also: approved === null ? [] : [...approved.keys()],
    });
    const worked = inputs.map((i) => calculateSlip(i, rules, approved === null ? null : (approved.get(i.employmentId) ?? [])));
    const kept = approved === null ? { changed: worked, needsSpecialist: [] } : correctionSlips(worked, approved);
    const ruleset = rulesetForPeriod(periodCode);
    return {
        people: new Map([...kept.changed, ...kept.needsSpecialist].map((s) => [
            s.employmentId, { inputHash: s.inputHash, isolationCode: s.isolation, parts: inputPartsOf(s.input) },
        ])),
        rulesetHash: ruleset === null ? null : payrollRulesetHash(ruleset),
        profileId: (await profileInForceInTx(db, tenantId, bookId, periodCode))?.id ?? null,
    };
}
