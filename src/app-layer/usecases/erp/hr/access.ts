/**
 * What the person reading may do with employment records (Inflect Business
 * P22), as the usecases themselves decide it. A page offers an act only where
 * this, or the record's own `can`, says so.
 */
import type { RequestContext } from '@/app-layer/types';
import { ERP_EMPLOYMENT_HANDOFF_ACTIVE, ERP_TIME_APPROVAL_ACTIVE } from '@/lib/erp/hr/brakes';
import type { HrAccess } from '@/lib/erp/hr/wire';
import { erpGate, isErpPerson } from '../policy';
import { holdsBankView, holdsHrKey, holdsMedicalView, holdsPayrollView } from './policy';

export async function readHrAccess(ctx: RequestContext): Promise<HrAccess> {
    await erpGate(ctx);
    const person = isErpPerson(ctx);
    return {
        view: person && holdsHrKey(ctx, 'view'),
        manage: person && holdsHrKey(ctx, 'manage'),
        approve: person && holdsHrKey(ctx, 'approve'),
        team: person && holdsHrKey(ctx, 'team_view'),
        payroll: holdsPayrollView(ctx),
        bank: holdsBankView(ctx),
        medical: holdsMedicalView(ctx),
        handoffOpen: ERP_EMPLOYMENT_HANDOFF_ACTIVE,
        timeApprovalOpen: ERP_TIME_APPROVAL_ACTIVE,
    };
}
