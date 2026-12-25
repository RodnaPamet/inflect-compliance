/**
 * What an HR person chooses from: the employer's books and the НАП
 * authorities a register record may be handed over under (Inflect Business
 * P22). Accounting keeps both and reads them whole under its own key; HR reads
 * the names here, so keeping employments needs no accounting key.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantReadContext } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import type { HrEmployerChoices } from '@/lib/erp/hr/wire';
import { napAuthorityState } from '@/lib/erp/nap-authority';
import { assertErpHr } from './policy';

const CHOICES_TAKE = 100;

/** Books by code, and the authorities in force today that cover the employment register. */
export async function readHrEmployers(ctx: RequestContext, now: Date = new Date()): Promise<HrEmployerChoices> {
    await assertErpHr(ctx, 'manage', 'ErpBook');
    // The day the hand-off itself reads an authority on (`assertNapAuthorityLiveInTx`).
    const today = now.toISOString().slice(0, 10);
    return runInTenantReadContext(ctx, async (db) => {
        const books = await db.erpBook.findMany({
            where: { tenantId: ctx.tenantId },
            select: { id: true, code: true, entityLabel: true, taxpayerId: true },
            orderBy: [{ code: 'asc' }, { id: 'asc' }],
            take: CHOICES_TAKE,
        });
        const authorities = await db.erpNapAuthority.findMany({
            where: {
                tenantId: ctx.tenantId, status: 'ACTIVE', services: { has: 'EMPLOYMENT_REGISTER' },
                taxpayerId: { in: books.map((b) => b.taxpayerId) },
            },
            select: { id: true, representativeRef: true, status: true, validFrom: true, validTo: true },
            orderBy: [{ validTo: 'desc' }, { id: 'asc' }],
            take: CHOICES_TAKE,
        });
        return {
            books: books.map(({ id, code, entityLabel }) => ({ id, code, entityLabel })),
            authorities: authorities
                .map((a) => ({ id: a.id, representativeRef: a.representativeRef, status: a.status, validFrom: dateAsDay(a.validFrom), validTo: dateAsDay(a.validTo) }))
                .filter((a) => napAuthorityState(a, today) === 'ACTIVE')
                .map(({ id, representativeRef, validTo }) => ({ id, representativeRef, validTo })),
        };
    });
}
