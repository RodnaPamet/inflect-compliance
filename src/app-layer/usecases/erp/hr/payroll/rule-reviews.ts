/**
 * The national payroll rules and who reviewed them (Inflect Business P23),
 * and beside them the rules for a due day that is a day off (P29). A review of
 * the latter is kept as evidence; no run waits for it.
 *
 * The rules ship with the product. No run uses them until somebody who may
 * approve payroll records a review of their exact content, by its hash, and
 * says where the evidence is kept. A review is written once and the latest one
 * decides, so a later rejection stops new runs. Shipping a rule set is not a
 * review of it.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { payrollRulesetHash, taxDayRulesHash } from '@/lib/erp/payroll/ruleset-hash';
import { PAYROLL_RULESETS, rulesetByCode } from '@/lib/erp/payroll/rulesets';
import type { PayrollRuleset } from '@/lib/erp/payroll/types';
import { TAX_DAY_RULES } from '@/lib/erp/tax-days';
import { actorId, memberNamesInTx } from '../records';
import { asPayrollRefusal, assertPayrollApprove, assertPayrollRead, lockPayrollInTx } from './gate';
import { mayApprovePayroll, readPayrollBookInTx, requireOneOf, requireReference } from './setup';

const VERDICTS = ['APPROVED', 'REJECTED'] as const;
export type RuleVerdict = (typeof VERDICTS)[number];

const reviewSelect = {
    id: true, rulesetCode: true, rulesetHash: true, verdict: true, evidenceReference: true, reviewedByUserId: true, reviewedAt: true,
} as const;
/** The database's run guard reads the latest review in this order too. */
const LATEST_REVIEW = [{ reviewedAt: 'desc' }, { id: 'desc' }] as const;

export interface RuleReviewView {
    readonly id: string;
    readonly verdict: RuleVerdict;
    readonly evidenceReference: string;
    readonly reviewedByName: string | null;
    readonly reviewedAt: string;
}

export interface PayrollRulesetView {
    /** Every figure and the source it comes from. */
    readonly rules: PayrollRuleset;
    readonly rulesetHash: string;
    /** The latest review of exactly this content; null when nobody reviewed it. */
    readonly latestReview: RuleReviewView | null;
    readonly approved: boolean;
}

export interface TaxDayRulesView {
    readonly rules: typeof TAX_DAY_RULES;
    readonly rulesetHash: string;
    readonly latestReview: RuleReviewView | null;
    readonly approved: boolean;
}

export interface PayrollRulesetsView {
    readonly bookId: string;
    readonly rulesets: PayrollRulesetView[];
    readonly taxDays: TaxDayRulesView;
    readonly can: { readonly review: boolean };
}

/** The shipped rules and what this employer's reviewers said about each. */
export async function listErpPayrollRulesets(ctx: RequestContext, bookId: string): Promise<PayrollRulesetsView> {
    await assertPayrollRead(ctx, 'ErpPayrollRuleReview');
    return runInTenantReadContext(ctx, (db) => rulesetsInTx(db, ctx, bookId));
}

async function rulesetsInTx(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<PayrollRulesetsView> {
    const book = await readPayrollBookInTx(db, ctx, bookId, false);
    const shipped = PAYROLL_RULESETS.map((rules) => ({ rules, rulesetHash: payrollRulesetHash(rules) }));
    const taxDays = { rules: TAX_DAY_RULES, rulesetHash: taxDayRulesHash() };
    const hashes = [...shipped.map((s) => s.rulesetHash), taxDays.rulesetHash];
    const latest = await db.erpPayrollRuleReview.findMany({
        where: { tenantId: ctx.tenantId, bookId, rulesetHash: { in: hashes } },
        distinct: ['rulesetHash'],
        orderBy: [...LATEST_REVIEW],
        select: reviewSelect,
        take: hashes.length,
    });
    const names = await memberNamesInTx(db, ctx.tenantId, latest.map((r) => r.reviewedByUserId));
    const reviewOf = (code: string, rulesetHash: string): Pick<PayrollRulesetView, 'latestReview' | 'approved'> => {
        const r = latest.find((x) => x.rulesetHash === rulesetHash && x.rulesetCode === code);
        return {
            latestReview: r
                ? {
                    id: r.id, verdict: r.verdict, evidenceReference: r.evidenceReference,
                    reviewedByName: names.get(r.reviewedByUserId) ?? null, reviewedAt: r.reviewedAt.toISOString(),
                }
                : null,
            approved: r?.verdict === 'APPROVED',
        };
    };
    return {
        bookId,
        rulesets: shipped.map((s) => ({ ...s, ...reviewOf(s.rules.code, s.rulesetHash) })),
        taxDays: { ...taxDays, ...reviewOf(taxDays.rules.code, taxDays.rulesetHash) },
        can: { review: book.open && mayApprovePayroll(ctx) },
    };
}

export interface RuleReviewInput {
    readonly rulesetCode: string;
    /** The content the person read. */
    readonly rulesetHash: string;
    readonly verdict: RuleVerdict;
    /** Where the reviewer's own evidence is kept. */
    readonly evidenceReference: string;
}

/** Record a review of the exact rules on screen. Saying the same again changes nothing. */
export async function reviewErpPayrollRuleset(
    ctx: RequestContext, bookId: string, input: RuleReviewInput,
): Promise<PayrollRulesetsView & { replayed: boolean }> {
    await assertPayrollApprove(ctx, 'ErpPayrollRuleReview');
    const verdict = requireOneOf(input.verdict, VERDICTS, 'verdict');
    const evidenceReference = requireReference(input.evidenceReference, 'evidenceReference');
    const ruleset = input.rulesetCode === TAX_DAY_RULES.code ? TAX_DAY_RULES : rulesetByCode(input.rulesetCode);
    if (!ruleset) throw notFound('Payroll rules not found.', { reason: 'ERP_PAYROLL_RULES_UNKNOWN' });
    const rulesetHash = ruleset === TAX_DAY_RULES ? taxDayRulesHash() : payrollRulesetHash(ruleset as PayrollRuleset);
    if (input.rulesetHash !== rulesetHash) {
        throw new ConflictError('These rules changed since they were read. Read them again before you review them.', {
            reason: 'ERP_PAYROLL_RULES_CHANGED', rulesetCode: ruleset.code, rulesetHash,
        });
    }
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await readPayrollBookInTx(db, ctx, bookId, true);
            await lockPayrollInTx(db, ctx.tenantId, bookId);
            const former = await db.erpPayrollRuleReview.findFirst({
                where: { tenantId: ctx.tenantId, bookId, rulesetHash }, orderBy: [...LATEST_REVIEW], select: reviewSelect,
            });
            const replayed = former?.verdict === verdict && former.evidenceReference === evidenceReference && former.reviewedByUserId === ctx.userId;
            if (!replayed) {
                const made = await db.erpPayrollRuleReview.create({
                    data: {
                        tenantId: ctx.tenantId, bookId, rulesetCode: ruleset.code, rulesetHash, verdict, evidenceReference,
                        reviewedByUserId: actorId(ctx),
                        // Stamped under the lock, and after the review it follows: the latest one decides.
                        reviewedAt: new Date(Math.max(Date.now(), (former?.reviewedAt.getTime() ?? 0) + 1)),
                    },
                    select: { id: true },
                });
                await logEvent(db, ctx, {
                    action: 'ERP_PAYROLL_RULES_REVIEWED', entityType: 'ErpPayrollRuleReview', entityId: made.id,
                    detailsJson: { category: 'custom', event: 'erp_payroll_rules_reviewed', bookId, rulesetCode: ruleset.code, rulesetHash, verdict },
                });
            }
            return { ...(await rulesetsInTx(db, ctx, bookId)), replayed };
        }),
    );
}

export interface ApprovingReview {
    readonly id: string;
    readonly rulesetCode: string;
    readonly rulesetHash: string;
    readonly reviewedByUserId: string;
    readonly reviewedAt: Date;
}

/** The review a run may name: the latest verdict on exactly these rules, when it approves them. */
export async function approvingReviewInTx(
    db: PrismaTx, tenantId: string, bookId: string, rulesetCode: string, rulesetHash: string,
): Promise<ApprovingReview | null> {
    const latest = await db.erpPayrollRuleReview.findFirst({
        where: { tenantId, bookId, rulesetHash }, orderBy: [...LATEST_REVIEW], select: reviewSelect,
    });
    if (latest?.verdict !== 'APPROVED' || latest.rulesetCode !== rulesetCode) return null;
    return { id: latest.id, rulesetCode, rulesetHash, reviewedByUserId: latest.reviewedByUserId, reviewedAt: latest.reviewedAt };
}
