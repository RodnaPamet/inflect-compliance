/**
 * Whether a pay run may be approved now, and what stops it (Inflect Business
 * P23). The approval and the screen that offers it ask the same functions, so
 * the reason a person reads is the reason they would be refused with.
 *
 * Everything the run froze is read again: the time, the contracts and what
 * earlier months carry, the agreed components, the rules and their review, the
 * employer's values, the accounts, and who is in the month. A change is named
 * by its kind and nothing else.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { planPayrollJournal, runLiabilities } from '@/lib/erp/payroll/posting';
import { declarationSource, reconcilePayRun, type PayrollCheck } from '@/lib/erp/payroll/reconcile';
import { inputPartsOf, rebuildRunInputsInTx, slipAmounts, type InputParts, type RebuiltPerson } from './calculation';
import { approvingReviewInTx } from './rule-reviews';
import { recalculateRunInTx, type PayRunRow, type RunContent, type StoredSlip } from './run-records';
import { mayApprovePayroll } from './setup';

/** Whether the month's time is still the approval the run was worked out from. */
export async function timeStillStandsInTx(db: PrismaTx, tenantId: string, run: PayRunRow): Promise<boolean> {
    const last = await db.erpTimeMonthApproval.findFirst({
        where: { tenantId, bookId: run.bookId, periodCode: run.periodCode }, orderBy: { revision: 'desc' },
        select: { revision: true, approvalStatus: true, contentHash: true },
    });
    return last?.approvalStatus === 'APPROVED' && last.revision === run.timeRevision && last.contentHash === run.timeContentHash;
}

export interface PayRunReconciliation {
    readonly ok: boolean;
    readonly checks: readonly PayrollCheck[];
}

/** Payslips, run, liabilities, journal and declarations, held against each other. */
export function reconcileStoredRun(run: PayRunRow, slips: readonly StoredSlip[], content: RunContent): PayRunReconciliation {
    const amounts = slipAmounts(slips);
    const { totals } = content;
    const dates = { periodCode: run.periodCode, withholdingOn: dateAsDay(run.withholdingOn) };
    return reconcilePayRun({
        slips: amounts, run: totals, liabilities: runLiabilities(totals), journal: planPayrollJournal(totals, run.periodCode),
        declarations: declarationSource(amounts, totals, dates), ...dates,
    });
}

// ─── The sources, read again ─────────────────────────────────────────

/** What changed since the run was prepared. PROFILE is the employer's setup: its approved values and its posting accounts. */
export const PAY_RUN_SOURCE_CHANGES = ['TIME', 'CONTRACT', 'COMPONENTS', 'RULES', 'PROFILE', 'PEOPLE'] as const;
export type PayRunSourceChange = (typeof PAY_RUN_SOURCE_CHANGES)[number];

const PART_CHANGE = { time: 'TIME', contract: 'CONTRACT', components: 'COMPONENTS' } as const satisfies Record<keyof InputParts, PayRunSourceChange>;

/** Which people and which parts of what was read of them are different now. */
export function changedPeople(
    slips: ReadonlyArray<Pick<StoredSlip, 'employmentId' | 'input' | 'inputHash'>>, now: ReadonlyMap<string, RebuiltPerson>,
): Set<PayRunSourceChange> {
    const out = new Set<PayRunSourceChange>();
    if (slips.length !== now.size || slips.some((s) => !now.has(s.employmentId))) out.add('PEOPLE');
    for (const s of slips) {
        const again = now.get(s.employmentId);
        if (!again || again.inputHash === s.inputHash) continue;
        const before = s.input === null ? null : inputPartsOf(s.input);
        const parts = (['time', 'contract', 'components'] as const).filter((p) => before === null || before[p] !== again.parts[p]);
        // An input that differs as a whole and in no part is still another input.
        for (const p of parts.length > 0 ? parts : (['contract'] as const)) out.add(PART_CHANGE[p]);
    }
    return out;
}

/** Every kind of change since the run was prepared, in one order. Empty when the run still says what its sources say. */
export async function changedSourcesInTx(
    db: PrismaTx, ctx: RequestContext, run: PayRunRow, slips: readonly StoredSlip[],
): Promise<PayRunSourceChange[]> {
    const { tenantId } = ctx;
    const found = new Set<PayRunSourceChange>();
    if (!(await approvingReviewInTx(db, tenantId, run.bookId, run.rulesetCode, run.rulesetHash))) found.add('RULES');
    const map = await db.erpPayrollPostingMap.findFirst({ where: { tenantId, bookId: run.bookId }, orderBy: { mapNumber: 'desc' }, select: { id: true } });
    if ((map?.id ?? null) !== run.postingMapId) found.add('PROFILE');
    if (!(await timeStillStandsInTx(db, tenantId, run))) {
        // Nobody can be worked out again until the month is approved again.
        found.add('TIME');
    } else {
        const now = await rebuildRunInputsInTx(db, ctx, run);
        if (now.rulesetHash !== run.rulesetHash) found.add('RULES');
        if (now.profileId !== run.profileId) found.add('PROFILE');
        for (const change of changedPeople(slips, now.people)) found.add(change);
    }
    return PAY_RUN_SOURCE_CHANGES.filter((c) => found.has(c));
}

// ─── What stops an approval ──────────────────────────────────────────

/** Why somebody reading a run cannot approve it, in the order the approval asks. */
export const PAY_RUN_APPROVE_BLOCKS = [
    'ALREADY_DECIDED', 'NO_APPROVE_KEY', 'PREPARED_BY_YOU', 'SUBMITTED_BY_YOU', 'NOT_SUBMITTED', 'BOOK_CLOSED', 'NOBODY_CALCULATED',
    'SOURCE_CHANGED', 'RESULTS_CHANGED', 'NOT_RECONCILED',
] as const;
export type PayRunApproveBlock = (typeof PAY_RUN_APPROVE_BLOCKS)[number];

export type ContentBlock =
    | { readonly code: 'BOOK_CLOSED' | 'NOBODY_CALCULATED' | 'RESULTS_CHANGED' }
    | { readonly code: 'SOURCE_CHANGED'; readonly changed: readonly PayRunSourceChange[] }
    | { readonly code: 'NOT_RECONCILED'; readonly checks: readonly string[] };

/** What stops anybody at all from approving a submitted run. */
export async function contentBlockInTx(
    db: PrismaTx, ctx: RequestContext, run: PayRunRow, bookOpen: boolean, slips: readonly StoredSlip[], content: RunContent,
): Promise<ContentBlock | null> {
    if (!bookOpen) return { code: 'BOOK_CLOSED' };
    if (run.peopleCount === run.isolatedCount) return { code: 'NOBODY_CALCULATED' };
    const changed = await changedSourcesInTx(db, ctx, run, slips);
    if (changed.length > 0) return { code: 'SOURCE_CHANGED', changed };
    if (!(await recalculateRunInTx(db, ctx.tenantId, run, slips, content)).same) return { code: 'RESULTS_CHANGED' };
    const reconciled = reconcileStoredRun(run, slips, content);
    return reconciled.ok ? null : { code: 'NOT_RECONCILED', checks: reconciled.checks.filter((c) => !c.ok).map((c) => c.code) };
}

/** What stops this caller, before anything in the run is looked at. */
export function callerBlock(ctx: RequestContext, run: Pick<PayRunRow, 'runStatus' | 'preparedByUserId' | 'submittedByUserId'>): PayRunApproveBlock | null {
    if (run.runStatus === 'APPROVED' || run.runStatus === 'DISCARDED') return 'ALREADY_DECIDED';
    if (!mayApprovePayroll(ctx)) return 'NO_APPROVE_KEY';
    if (run.preparedByUserId === ctx.userId) return 'PREPARED_BY_YOU';
    if (run.submittedByUserId === ctx.userId) return 'SUBMITTED_BY_YOU';
    return run.runStatus === 'SUBMITTED' ? null : 'NOT_SUBMITTED';
}

export const resultsChanged = () =>
    new ConflictError('The results of this pay run are not what was prepared.', { reason: 'ERP_PAYROLL_RESULTS_CHANGED' });

export function blockRefusal(block: ContentBlock): ConflictError {
    switch (block.code) {
        case 'BOOK_CLOSED':
            return new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        case 'NOBODY_CALCULATED':
            return new ConflictError('Everybody in this pay run needs a specialist, so there is nothing to approve.', { reason: 'ERP_PAYROLL_NOBODY_CALCULATED' });
        case 'SOURCE_CHANGED':
            return new ConflictError('Something this pay run was worked out from changed since it was prepared. Discard it and prepare it again.', {
                reason: 'ERP_PAYROLL_SOURCE_CHANGED', changed: block.changed,
            });
        case 'RESULTS_CHANGED':
            return resultsChanged();
        case 'NOT_RECONCILED':
            return new ConflictError('This pay run does not reconcile.', { reason: 'ERP_PAYROLL_NOT_RECONCILED', checks: block.checks });
    }
}
