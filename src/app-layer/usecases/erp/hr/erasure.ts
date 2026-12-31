/**
 * What an erasure does to ERP's employment records (Inflect Business P22; U21,
 * docs/data-retention.md). Payroll and employment records are kept fifty years
 * by law (Accountancy Act, art. 12), so Art. 17(3)(b) GDPR applies: they are
 * RESTRICTED, never erased. A restricted employment is read only by a person
 * holding `erp.payroll_view`, and the restriction is never lifted (trigger
 * `erp_employment_guard`).
 *
 * The one link from an employment to a Platform account is
 * `ErpEmployment.accountUserId`, a plain id with no foreign key. The erasure
 * clears it in the same write, so the kept record names the employee through
 * the HR directory and no longer points at the erased account.
 *
 * The employment's steps on the shared task engine follow it: they are read
 * only with the payroll key from the same write on.
 *
 * This runs on the erasure's own transaction, across every workspace, whether
 * or not the workspace still holds ERP: a person's right does not lapse with a
 * module. It is reached only from `src/app-layer/jobs/dsar-erasure.ts`, through
 * the seam `src/lib/modules/erp/erasure.ts`.
 */
import { restrictModuleTasksAsOwner, type OwnerTaskDb } from '../../task-module';

/** The part of a transaction client this step uses, so a fake can serve it. */
export interface EmploymentErasureDb extends OwnerTaskDb {
    erpEmployment: {
        findMany(args: {
            where: { accountUserId: string };
            select: { id: true; tenantId: true };
        }): Promise<Array<{ id: string; tenantId: string }>>;
        updateMany(args: {
            where: { accountUserId: string; restrictedAt?: null | { not: null } };
            data: Record<string, unknown>;
        }): Promise<{ count: number }>;
    };
}

/** Restrict every employment held for the subject's account; the count restricted now. */
export async function restrictEmploymentRecordsOf(db: EmploymentErasureDb, userId: string, now: Date): Promise<number> {
    const held = await db.erpEmployment.findMany({ where: { accountUserId: userId }, select: { id: true, tenantId: true } }); // guardrail-allow: unbounded — every employment held for the subject is restricted
    // The unrestricted ones first: the write that restricts also unlinks, so
    // the second statement finds only records restricted before this erasure.
    const restricted = await db.erpEmployment.updateMany({
        where: { accountUserId: userId, restrictedAt: null },
        data: {
            restrictedAt: now,
            restrictionBasis: 'DSAR_ERASURE',
            accountUserId: null,
            version: { increment: 1 },
        },
    });
    await db.erpEmployment.updateMany({
        where: { accountUserId: userId, restrictedAt: { not: null } },
        data: { accountUserId: null, version: { increment: 1 } },
    });
    for (const tenantId of new Set(held.map((e) => e.tenantId))) {
        const about = held.filter((e) => e.tenantId === tenantId).map((e) => ({ entityType: 'EMPLOYMENT' as const, entityId: e.id }));
        await restrictModuleTasksAsOwner(db, tenantId, 'ERP', about, 'ERP_HR_RESTRICTED');
    }
    return restricted.count;
}
