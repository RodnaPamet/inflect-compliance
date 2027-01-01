/**
 * Who a task about the books is given to when nobody in the request can say
 * (Inflect Business P27): a member who may approve in accounting.
 */
import type { PrismaTx } from '@/lib/db-context';
import { permissionsForMembership } from '@/lib/permissions';
import type { UnsettledAccess } from '@/lib/erp/cutover/unsettled';
import { seatedOf } from '@/lib/server/module-seat-people';

const MEMBERS_MAX = 500;

export interface ErpController {
    readonly userId: string;
    readonly approves: boolean;
    /** The effects this person may be told of. */
    readonly may: Readonly<Record<UnsettledAccess, boolean>>;
}

/** Everybody who reads the books and can open ERP, whoever joined first in front. */
export async function readErpControllersInTx(db: PrismaTx, tenantId: string): Promise<ErpController[]> {
    const rows = await db.tenantMembership.findMany({
        where: { tenantId, status: 'ACTIVE' },
        select: { userId: true, role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MEMBERS_MAX,
    });
    const seated = new Set(await seatedOf(db, tenantId, 'ERP', rows.map((m) => m.userId)));
    return rows.flatMap((m) => {
        const keys = permissionsForMembership(m);
        if (!keys.erp_accounting.view || !seated.has(m.userId)) return [];
        const payroll = keys.erp.payroll_view;
        return [{
            userId: m.userId, approves: keys.erp_accounting.accounting_approve,
            may: { BOOKS: true, TREASURY: keys.erp.treasury_view, PAYROLL: payroll, MEDICAL: payroll && keys.erp.medical_view },
        }];
    });
}

/** The person who sent it, else the first who approves and may see it, else the first who approves. */
export function controllerFor(people: readonly ErpController[], access: UnsettledAccess = 'BOOKS', ownerUserId: string | null = null): string | null {
    const able = people.filter((p) => p.may[access]);
    return (able.find((p) => p.userId === ownerUserId) ?? able.find((p) => p.approves) ?? people.find((p) => p.approves))?.userId ?? null;
}

/** Who else is told once the day has passed: nobody when the first task is already with an approver who did not send it. */
export function overdueControllerFor(people: readonly ErpController[], access: UnsettledAccess, ownerUserId: string | null, toldUserId: string | null): string | null {
    if (toldUserId !== ownerUserId && people.some((p) => p.userId === toldUserId && p.approves)) return null;
    return controllerFor(people.filter((p) => p.approves && p.userId !== ownerUserId && p.userId !== toldUserId), access);
}
