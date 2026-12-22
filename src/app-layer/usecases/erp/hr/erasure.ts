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
 * This runs on the erasure's own transaction, across every workspace, whether
 * or not the workspace still holds ERP: a person's right does not lapse with a
 * module. It is reached only from `src/app-layer/jobs/dsar-erasure.ts`, through
 * the seam `src/lib/modules/erp/erasure.ts`.
 */

/** The part of a transaction client this step uses, so a fake can serve it. */
export interface EmploymentErasureDb {
    erpEmployment: {
        updateMany(args: {
            where: { accountUserId: string; restrictedAt?: null | { not: null } };
            data: Record<string, unknown>;
        }): Promise<{ count: number }>;
    };
}

/** Restrict every employment held for the subject's account; the count restricted now. */
export async function restrictEmploymentRecordsOf(db: EmploymentErasureDb, userId: string, now: Date): Promise<number> {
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
    return restricted.count;
}
