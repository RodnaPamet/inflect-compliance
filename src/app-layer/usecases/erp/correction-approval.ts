/**
 * A second approver for ERP's own corrections (Inflect Business P16.H;
 * owner decisions, 2026-12-22): a workspace setting that starts off, and is
 * permanent once on.
 *
 * Off, a correction held for review is confirmed by one person other than
 * who bound it. On, ERP's own correction of something the external issuer
 * already issued takes two people besides who bound it: the first approval is
 * recorded, and somebody else confirms (`reviewErpRoutedSource`, a CHECK and
 * the guard trigger). Every other review is as before.
 *
 * Turning it on is an administrator's act in person: the route is in the
 * admin console and takes the approver's key. There is no way back: the row
 * is written once, and the database refuses changing or deleting it.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { permissionsForMembership } from '@/lib/permissions';
import { seatedOf } from '@/lib/server/module-seat-people';
import { assertErpPerson } from './policy';

/** A preparer who can also approve, and the two approvers beside them. */
export const ERP_CORRECTION_APPROVERS_WANTED = 3;

/** More members than one read counts; past it the count is a lower bound. */
const MEMBER_CAP = 2000;

/** Whether the workspace asks for a second approver. */
export async function correctionNeedsSecondApproverInTx(db: PrismaTx, tenantId: string): Promise<boolean> {
    return (await db.erpCorrectionApprovalRule.findUnique({ where: { tenantId }, select: { id: true } })) !== null;
}

async function settingInTx(db: PrismaTx, ctx: RequestContext) {
    const rule = await db.erpCorrectionApprovalRule.findUnique({ where: { tenantId: ctx.tenantId }, select: { turnedOnByUserId: true, turnedOnAt: true } });
    const members = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
        select: { userId: true, role: true, customRole: { select: { permissionsJson: true, baseRole: true } } },
        take: MEMBER_CAP,
    });
    const able = members.filter((m) => permissionsForMembership(m).erp_accounting.accounting_approve).map((m) => m.userId);
    const approvers = (await seatedOf(db, ctx.tenantId, 'ERP', able)).length;
    return {
        required: rule !== null,
        turnedOnByUserId: rule?.turnedOnByUserId ?? null,
        turnedOnAt: rule?.turnedOnAt ?? null,
        /** Active members with a seat whose role can approve, and how many the setting works well with. */
        approvers,
        approversWanted: ERP_CORRECTION_APPROVERS_WANTED,
    };
}

/** The setting, and how many people here could give the approvals. */
export async function getErpCorrectionApproval(ctx: RequestContext) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCorrectionApprovalRule');
    return runInTenantContext(ctx, (db) => settingInTx(db, ctx));
}

/** Turn the second approver on, for good. Turning it on again changes nothing. */
export async function turnOnErpCorrectionApproval(ctx: RequestContext) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCorrectionApprovalRule');
    return runInTenantContext(ctx, async (db) => {
        const { count } = await db.erpCorrectionApprovalRule.createMany({
            data: [{ tenantId: ctx.tenantId, turnedOnByUserId: ctx.userId as string }], skipDuplicates: true,
        });
        const setting = await settingInTx(db, ctx);
        if (count > 0) {
            await logEvent(db, ctx, {
                action: 'ERP_CORRECTION_APPROVAL_TURNED_ON', entityType: 'ErpCorrectionApprovalRule', entityId: ctx.tenantId,
                detailsJson: { category: 'custom', event: 'erp_correction_approval_turned_on', approvers: setting.approvers },
            });
        }
        return { ...setting, replayed: count === 0 };
    });
}
