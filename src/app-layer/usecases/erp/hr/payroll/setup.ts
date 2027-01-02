/**
 * What the payroll set-up usecases share (Inflect Business P23): the book, the
 * month and the source a person names, and whether one employment may be
 * changed by whoever is asking.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isServiceMonth } from '@/lib/erp/payroll/deadlines';
import { isErpRecordId } from '../../policy';
import { readEmploymentInTx, type EmploymentRecord } from '../employment-views';
import { ownEmployeeIdsInTx } from '../own';
import { holdsHrKey, holdsPayrollView } from '../policy';

export const invalidField = (field: string) => ({ reason: 'ERP_FIELD_INVALID', field });

/** Prepares payroll: what `assertPayrollPrepare` decides, asked for a `can` block. */
export const mayPreparePayroll = (ctx: RequestContext): boolean => holdsHrKey(ctx, 'payroll_prepare') && holdsPayrollView(ctx);
/** Decides payroll: what `assertPayrollApprove` decides. */
export const mayApprovePayroll = (ctx: RequestContext): boolean => holdsHrKey(ctx, 'payroll_approve') && holdsPayrollView(ctx);

export interface PayrollBook {
    readonly id: string;
    readonly code: string;
    /** The employer's name, as its book shows it. */
    readonly name: string;
}

/** The employer's book. A write needs it open. */
export async function readPayrollBookInTx(db: PrismaTx, ctx: RequestContext, bookId: string, write: boolean): Promise<PayrollBook & { readonly open: boolean }> {
    const book = isErpRecordId(bookId)
        ? await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true, status: true, code: true, entityLabel: true } })
        : null;
    if (!book) throw notFound('Book not found.', { reason: 'ERP_HR_NOT_FOUND' });
    if (write && book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    return { id: book.id, code: book.code, name: book.entityLabel, open: book.status === 'OPEN' };
}

export function requireMonth(value: unknown, field: string): string {
    if (!isServiceMonth(value)) throw badRequest('A month is written YYYY-MM.', invalidField(field));
    return value;
}

/** Where the evidence is kept: a document, a ruling, a letter. Never blank. */
export function requireReference(value: string, field: string): string {
    const text = sanitizePlainText(value).trim();
    if (text.length < 3 || text.length > 500) throw badRequest('Say where the evidence is kept, in 3 to 500 characters.', invalidField(field));
    return text;
}

export function requireOneOf<T extends string | number>(value: string | number | null, allowed: readonly T[], field: string): T {
    const found = allowed.find((a) => a === value);
    if (found === undefined) throw badRequest('Choose one of the offered values.', invalidField(field));
    return found;
}

/** An employment whose payroll details may still change. One that ended still may: its last months are corrected. */
export async function readPayableEmploymentInTx(db: PrismaTx, ctx: RequestContext, employmentId: string): Promise<EmploymentRecord> {
    const e = await readEmploymentInTx(db, ctx, employmentId);
    if (e.status === 'CANCELLED') throw new ConflictError('This employment is finished.', { reason: 'ERP_HR_EMPLOYMENT_FINISHED' });
    return e;
}

/** Whether the caller may change this employment's payroll details, exactly as the writes decide it. */
export async function mayChangePayInTx(db: PrismaTx, ctx: RequestContext, e: EmploymentRecord): Promise<boolean> {
    return mayPreparePayroll(ctx) && e.status !== 'CANCELLED' && !(await ownEmployeeIdsInTx(db, ctx)).has(e.employeeId);
}
