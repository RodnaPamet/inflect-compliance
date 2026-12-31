/**
 * What a payroll preparer chooses from when a declaration is made ready to
 * file (Inflect Business P24): НАП's authorities in force for the social
 * insurance declarations, and who may answer for the filing. Accounting keeps
 * the authorities whole under its own key; payroll reads the names here.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantReadContext } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { napAuthorityState } from '@/lib/erp/nap-authority';
import { permissionsForMembership, type PermissionSet } from '@/lib/permissions';
import { seatedOf } from '@/lib/server/module-seat-people';
import { sofiaDay } from '../../tax-support';
import { assertPayrollPrepare } from '../payroll/gate';
import { readPayrollBookInTx } from '../payroll/setup';
import { memberNamesInTx } from '../records';

const AUTHORITIES_TAKE = 100;
const MEMBERS_TAKE = 2_000;

/** Who may answer for a filing. The write asks the same (`assertOwnerInTx`). */
export const mayOwnFiling = (keys: PermissionSet): boolean => keys.erp_hr.payroll_prepare && keys.erp.payroll_view;

export interface FilingChoices {
    readonly authorities: ReadonlyArray<{ readonly id: string; readonly representativeRef: string; readonly validTo: string }>;
    readonly owners: ReadonlyArray<{ readonly userId: string; readonly name: string | null }>;
}

export async function readFilingChoices(ctx: RequestContext, bookId: string, now = new Date()): Promise<FilingChoices> {
    await assertPayrollPrepare(ctx, 'ErpBook', bookId);
    return runInTenantReadContext(ctx, async (db) => {
        const { id } = await readPayrollBookInTx(db, ctx, bookId, false);
        const book = await db.erpBook.findFirstOrThrow({ where: { id, tenantId: ctx.tenantId }, select: { taxpayerId: true } });
        const authorities = await db.erpNapAuthority.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE', services: { has: 'SOCIAL_INSURANCE_DECLARATION' }, taxpayerId: book.taxpayerId },
            select: { id: true, representativeRef: true, status: true, validFrom: true, validTo: true }, orderBy: [{ validTo: 'desc' }, { id: 'asc' }], take: AUTHORITIES_TAKE,
        });
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
            select: { userId: true, role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } } }, orderBy: { id: 'asc' }, take: MEMBERS_TAKE,
        });
        const owners = await seatedOf(db, ctx.tenantId, 'ERP', members.filter((m) => mayOwnFiling(permissionsForMembership(m))).map((m) => m.userId));
        const names = await memberNamesInTx(db, ctx.tenantId, owners);
        const today = sofiaDay(now);
        return {
            authorities: authorities
                .map((a) => ({ ...a, validFrom: dateAsDay(a.validFrom), validTo: dateAsDay(a.validTo) }))
                .filter((a) => napAuthorityState(a, today) === 'ACTIVE')
                .map((a) => ({ id: a.id, representativeRef: a.representativeRef, validTo: a.validTo })),
            owners: owners.map((userId) => ({ userId, name: names.get(userId) ?? null })).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'bg')),
        };
    });
}
