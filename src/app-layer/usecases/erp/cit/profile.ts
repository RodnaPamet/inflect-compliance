/**
 * The company's own details for the yearly corporate tax return (Inflect
 * Business P35.2). Each save is a new revision, encrypted, and a packet keeps
 * the revision it was built from. The audit row names the record and the
 * revision only: a person's name or number is never in it, and a page is
 * shown a number by its last four digits.
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { checkCitProfile, maskedCitProfile, withStoredNumbers, type CitProfile } from '@/lib/erp/cit/profile';
import { cleaned, parsed, staleDetails, valueOf } from '../details-support';
import { assertErp, assertErpPerson, holdsErpKey, isErpPerson } from '../policy';
import { lockTaxBook, readTaxBook } from '../tax-support';

const profileSelect = { id: true, revision: true, citProfileJson: true, changedByUserId: true, createdAt: true } as const;

export interface StoredCitProfile {
    readonly revision: number;
    readonly changedByUserId: string;
    readonly createdAt: Date;
    /** Null when what is stored no longer reads under these rules. The revision still counts: the next save follows it. */
    readonly profile: CitProfile | null;
    readonly json: string;
}

export async function newestCitProfileInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<StoredCitProfile | null> {
    const row = await db.erpCitProfile.findFirst({ where: { tenantId, bookId }, orderBy: { revision: 'desc' }, select: profileSelect });
    if (!row) return null;
    const read = checkCitProfile(parsed(row.citProfileJson));
    return { revision: row.revision, changedByUserId: row.changedByUserId, createdAt: row.createdAt, profile: read.ok ? read.value : null, json: row.citProfileJson };
}

const view = (row: { readonly revision: number; readonly createdAt: Date; readonly profile: CitProfile | null }) =>
    ({ revision: row.revision, savedAt: row.createdAt.toISOString(), profile: row.profile && maskedCitProfile(row.profile) });

export async function getErpCitProfile(ctx: RequestContext, input: { readonly bookId: string }) {
    await assertErp(ctx, 'view', 'ErpCitProfile', input.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const row = await newestCitProfileInTx(db, ctx.tenantId, book.id);
        return {
            book: { id: book.id, taxpayerId: book.taxpayerId, entityLabel: book.entityLabel }, details: row && view(row),
            can: { edit: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}

export async function saveErpCitProfile(ctx: RequestContext, input: { readonly bookId: string; readonly expectedRevision: number; readonly profile: unknown }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCitProfile', input.bookId);
    const given = cleaned(input.profile);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const last = await newestCitProfileInTx(db, ctx.tenantId, book.id);
        const profile = valueOf(checkCitProfile(withStoredNumbers(given, last?.profile ?? null)));
        const citProfileJson = JSON.stringify(profile);
        if (last?.profile && last.json === citProfileJson) return { ...view(last), replayed: true };
        if ((last?.revision ?? 0) !== input.expectedRevision) throw staleDetails(last?.revision ?? 0);
        const row = await db.erpCitProfile.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, revision: input.expectedRevision + 1, citProfileJson, changedByUserId: ctx.userId as string }, select: profileSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CIT_PROFILE_SAVED', entityType: 'ErpCitProfile', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_cit_profile_saved', bookId: book.id, revision: row.revision },
        });
        return { ...view({ ...row, profile }), replayed: false };
    });
}
