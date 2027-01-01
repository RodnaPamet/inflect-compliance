/**
 * Who may be told what a restore lost, and what its checks found (Inflect
 * Business P27). A payment is the treasury's, a declaration or a register
 * record is payroll's, and the rest is for whoever reads the books. What a
 * person may not see is one count that names no kind.
 */
import type { RequestContext } from '@/app-layer/types';
import { lostEffectAccess, type UnsettledAccess } from '@/lib/erp/cutover/unsettled';
import { ERP_LOST_EFFECT_KINDS, type ErpLostEffectKind, type ErpRestoreCheck, type ErpRestoreCheckKind } from '@/lib/erp/restore-hold';
import { holdsMedicalView } from '../hr/policy';
import { mayReadPayrollPayments } from '../policy';

export type ErpEffectReader = Readonly<Record<Exclude<UnsettledAccess, 'BOOKS'>, boolean>>;

export function effectReaderOf(ctx: RequestContext): ErpEffectReader {
    const payroll = mayReadPayrollPayments(ctx);
    return { TREASURY: ctx.appPermissions?.erp?.treasury_view === true, PAYROLL: payroll, MEDICAL: payroll && holdsMedicalView(ctx) };
}

const admits = (reader: ErpEffectReader, access: UnsettledAccess): boolean => access === 'BOOKS' || reader[access];

export function mayReadLostEffect(ctx: RequestContext, effectKind: string): boolean {
    return admits(effectReaderOf(ctx), lostEffectAccess(effectKind));
}

/** The kinds of lost effect this person may read by name. */
export function readableLostKinds(ctx: RequestContext): ErpLostEffectKind[] {
    const reader = effectReaderOf(ctx);
    return ERP_LOST_EFFECT_KINDS.filter((kind) => admits(reader, lostEffectAccess(kind)));
}

const CHECK_ACCESS: Record<ErpRestoreCheckKind, UnsettledAccess> = {
    DOCUMENTS: 'BOOKS', PAYMENTS: 'TREASURY', FILINGS: 'BOOKS', PAYROLL: 'PAYROLL', STOCK: 'BOOKS', OBJECTS: 'BOOKS',
};

/** The checks this person may read, and how many of the others found something. */
export function readableChecks(ctx: RequestContext, checks: readonly ErpRestoreCheck[]): { checks: ErpRestoreCheck[]; withheldFailed: number } {
    const reader = effectReaderOf(ctx);
    const seen = checks.filter((c) => admits(reader, CHECK_ACCESS[c.kind]));
    return { checks: seen, withheldFailed: checks.filter((c) => !seen.includes(c) && !c.passed).length };
}
