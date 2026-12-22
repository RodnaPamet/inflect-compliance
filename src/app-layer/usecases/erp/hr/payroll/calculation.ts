/**
 * One pay run's calculation and its hashes (Inflect Business P23), the same
 * for preparing, approving and verifying: the approver's recalculation is the
 * preparer's, from what was frozen and nothing else.
 *
 * Every hash is keyed. A plain digest of a payslip could be searched for a
 * wage; this one says only whether the content is the same.
 */
import type { PrismaTx } from '@/lib/db-context';
import { canonicalJson } from '@/lib/canonical-json';
import { ConflictError } from '@/lib/errors/types';
import { payslipDelta, sumPayAmounts, amountsOfDelta, type PayAmounts } from '@/lib/erp/payroll/delta';
import { calculatePayslip } from '@/lib/erp/payroll/engine';
import { payrollRulesetHash } from '@/lib/erp/payroll/ruleset-hash';
import { employerProfileProblems, rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import type { PaySlipAmounts } from '@/lib/erp/payroll/reconcile';
import {
    PAYROLL_ENGINE_VERSION, type PayrollEmployerProfile, type PayrollInput, type PayrollIsolation, type PayrollRuleset,
    type PayslipDelta, type PayslipFigures,
} from '@/lib/erp/payroll/types';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { profileInForceInTx } from './profiles';
import { approvingReviewInTx } from './rule-reviews';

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

/** Calculate one frozen input. `approvedBefore` is null for a regular run, and what earlier runs approved for a correction. */
export function calculateSlip(
    input: PayrollInput, rules: Pick<RunRules, 'ruleset' | 'profile'>, approvedBefore: readonly PayAmounts[] | null,
): RunSlip {
    const outcome = calculatePayslip(input, rules.ruleset, rules.profile);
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
    readonly rulesetHash: string;
    readonly profile: PayrollEmployerProfile;
    readonly timeContentHash: string;
}

/** The source of a run: the same rules, profile, time and frozen inputs give the same hash, whoever prepares it. */
export function runInputsHash(source: RunSource, slips: ReadonlyArray<Pick<RunSlip, 'employmentId' | 'inputHash'>>): string {
    return digest('erp-payroll-run-inputs', {
        ...source, engine: PAYROLL_ENGINE_VERSION, slips: byEmployment(slips).map((s) => [s.employmentId, s.inputHash]),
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
