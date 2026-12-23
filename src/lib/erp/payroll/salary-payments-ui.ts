/**
 * What the salary payments panel shares (Inflect Business P24.2): paths, how
 * each payment stands, and what is sent when they are registered. Pure.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { SalaryPaymentExclusion, SalaryPaymentRow, SalaryPaymentView } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';

export const salaryPaymentsPath = (runId: string): string => `/erp/hr/payroll/runs/${encodeURIComponent(runId)}/payments`;

/** Why a salary is not registered. The server holds the same list. */
export const SALARY_EXCLUSIONS = [
    'NOT_FOUND', 'WITHDRAWN', 'WITHDRAW_FIRST', 'NOT_PAYABLE', 'ACCOUNT_NOT_PAYABLE', 'PAYEE_MISSING', 'PAYEE_NOT_VERIFIED', 'PAYEE_NOT_REVERIFIED', 'POSSIBLE_DUPLICATE',
] as const satisfies readonly SalaryPaymentExclusion[];

/** What the viewer lacks, in the order it is asked for. Null when nothing is. */
export interface SalaryPaymentsViewer {
    readonly bank: boolean;
    readonly treasury: boolean;
    readonly records: boolean;
}
export type MissingAccess = 'PAYMENTS' | 'BANK' | 'RECORDS';
export function missingAccess(viewer: SalaryPaymentsViewer): MissingAccess | null {
    if (!viewer.treasury) return 'PAYMENTS';
    if (!viewer.bank) return 'BANK';
    return viewer.records ? null : 'RECORDS';
}

/** How a salary stands, in one word. An amount asked for reads by its own status. */
export type SalaryPaymentStanding = 'READY' | 'EXCLUDED' | 'PROPOSED' | 'APPROVED' | 'IN_PAYMENTS' | 'PAID';
export function standingOf(item: Pick<SalaryPaymentView, 'state' | 'obligation'>): SalaryPaymentStanding {
    if (item.state !== 'ASKED') return item.state;
    const o = item.obligation;
    if (!o) return 'PROPOSED';
    if (o.paid === o.amount) return 'PAID';
    if (o.inPayments !== '0.00') return 'IN_PAYMENTS';
    return o.status === 'APPROVED' ? 'APPROVED' : 'PROPOSED';
}
export const STANDING_VARIANT: Readonly<Record<SalaryPaymentStanding, StatusBadgeVariant>> = {
    READY: 'info', EXCLUDED: 'warning', PROPOSED: 'neutral', APPROVED: 'info', IN_PAYMENTS: 'info', PAID: 'success',
};

/** Where a reason is put right, when it is a page of payments. */
export function fixPathOf(item: Pick<SalaryPaymentView, 'code' | 'obligation'>, bookId: string): string | null {
    const book = encodeURIComponent(bookId);
    if (item.code === 'PAYEE_MISSING' || item.code === 'PAYEE_NOT_VERIFIED' || item.code === 'PAYEE_NOT_REVERIFIED') return `/erp/payments/payees?book=${book}`;
    if (item.code === 'POSSIBLE_DUPLICATE') return `/erp/payments/amounts?book=${book}&kind=PAYROLL`;
    return null;
}
export const amountPath = (bookId: string, obligationId: string): string => `/erp/payments/amounts?book=${encodeURIComponent(bookId)}&amount=${encodeURIComponent(obligationId)}`;

/** What a person chose to register: the ready ones they left ticked, and the possible duplicates they confirmed. */
export function registrationOf(items: readonly SalaryPaymentView[], chosen: ReadonlySet<string>) {
    const picked = items.filter((i) => chosen.has(i.instructionKey) && (i.state === 'READY' || i.code === 'POSSIBLE_DUPLICATE'));
    const acknowledgedDuplicates = [...new Set(picked.flatMap((i) => i.duplicates))].sort();
    return { instructionKeys: picked.map((i) => i.instructionKey).sort(), ...(acknowledgedDuplicates.length > 0 ? { acknowledgedDuplicates } : {}) };
}

/** What a registration came to, counted by outcome, with the ones it left out. */
export function registrationResult(rows: readonly SalaryPaymentRow[]) {
    return {
        created: rows.filter((r) => r.outcome === 'CREATED').length,
        existing: rows.filter((r) => r.outcome === 'EXISTING').length,
        excluded: rows.filter((r) => r.outcome === 'EXCLUDED').length,
    };
}
