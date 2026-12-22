/**
 * Who may do what with ERP's employment records (Inflect Business P22).
 *
 * Every usecase asks `assertErpHr` first: the workspace holds ERP now (404
 * otherwise), the caller is a person signed in, and they hold one key of the
 * `erp_hr` domain. No API key reaches these records: the domain is in no
 * scope, and a `*` key is refused as not a person.
 *
 * The keys:
 * - `view` reads employments, contracts without pay, events and attendance;
 * - `manage` keeps them;
 * - `approve` approves a prepared record, a shift, leave and the month, never
 *   one's own;
 * - `team_view` is the line manager's and the employee's own: the absence
 *   dates of the people who report to them now, and their own requests;
 * - `payroll_prepare` and `payroll_approve` calculate a month's payroll and
 *   decide one somebody else prepared (P23). Every payroll act asks for
 *   `erp.payroll_view` besides.
 *
 * Three restricted keys sit beside them, which no role carries (U20):
 * `erp.payroll_view` (salary, identifier, prepared record, and anything
 * RESTRICTED), `erp.bank_view` (the account) and `erp.medical_view` (why
 * somebody is ill). A refusal about WHO acts writes `AUTHZ_DENIED`.
 */
import type { RequestContext } from '@/app-layer/types';
import { forbidden } from '@/lib/errors/types';
import { erpGate, isErpPerson, recordErpDenial } from '../policy';

export type ErpHrKey = 'view' | 'manage' | 'approve' | 'team_view' | 'payroll_prepare' | 'payroll_approve';

/** Whether the context holds `erp_hr.<key>`. */
export function holdsHrKey(ctx: RequestContext, key: ErpHrKey): boolean {
    return ctx.appPermissions?.erp_hr?.[key] === true;
}

/** Salary, the personal identifier, prepared records and restricted employments. */
export function holdsPayrollView(ctx: RequestContext): boolean {
    return isErpPerson(ctx) && ctx.appPermissions?.erp?.payroll_view === true;
}

/** The account wages are paid to. */
export function holdsBankView(ctx: RequestContext): boolean {
    return isErpPerson(ctx) && ctx.appPermissions?.erp?.bank_view === true;
}

/** That an absence is sickness, its certificate and any medical note. */
export function holdsMedicalView(ctx: RequestContext): boolean {
    return isErpPerson(ctx) && ctx.appPermissions?.erp?.medical_view === true;
}

/** Refuse with an `AUTHZ_DENIED` row naming the record by id only. */
export async function refuseHr(ctx: RequestContext, entity: string, entityId: string, reason: string): Promise<never> {
    await recordErpDenial(ctx, entity, entityId, reason);
    throw forbidden('You do not have permission to do this with employment records.', { reason });
}

/** The workspace holds ERP, and a person holding `erp_hr.<key>` is asking. */
export async function assertErpHr(ctx: RequestContext, key: ErpHrKey, entity = 'ErpEmployment', entityId = '-'): Promise<void> {
    await erpGate(ctx);
    if (!holdsHrKey(ctx, key)) await refuseHr(ctx, entity, entityId, `ERP_HR_${key.toUpperCase()}_REQUIRED`);
    if (!isErpPerson(ctx)) await refuseHr(ctx, entity, entityId, 'ERP_PERSON_REQUIRED');
}

/** Ask for the payroll key as well, after `assertErpHr`. */
export async function assertPayrollView(ctx: RequestContext, entity = 'ErpEmployment', entityId = '-'): Promise<void> {
    if (!holdsPayrollView(ctx)) await refuseHr(ctx, entity, entityId, 'ERP_PAYROLL_VIEW_REQUIRED');
}

/** Ask for the medical key as well, after `assertErpHr`. */
export async function assertMedicalView(ctx: RequestContext, entity = 'ErpAbsence', entityId = '-'): Promise<void> {
    if (!holdsMedicalView(ctx)) await refuseHr(ctx, entity, entityId, 'ERP_MEDICAL_VIEW_REQUIRED');
}

/** The where every read of employments carries: a restricted one is payroll's alone. */
export function openEmploymentWhere(ctx: RequestContext): { restrictedAt?: null } {
    return holdsPayrollView(ctx) ? {} : { restrictedAt: null };
}
