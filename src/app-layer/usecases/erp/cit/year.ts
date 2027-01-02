/**
 * A tax year as a screen reads it (Inflect Business P19): what was stated,
 * and the computation wherever the books are closed far enough for one. A
 * year that cannot be computed yet says why instead of refusing, because its
 * facts and entries can be stated before its months are closed.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { citRulesetFor, type CitRuleset } from '@/lib/erp/cit/ruleset';
import { assertErp, holdsErpKey, isErpPerson } from '../policy';
import { readTaxBook } from '../tax-support';
import { citEntryView } from './entries';
import { maskedCitProfile } from '@/lib/erp/cit/profile';
import { citFactsViewInTx } from './facts';
import { newestCitProfileInTx } from './profile';
import { CIT_ENTRIES_MAX, citEntrySelect, readCitStandingInTx, readCitYearSourceInTx } from './source';
import { cleanTaxYear } from './support';

export async function getErpCitYear(ctx: RequestContext, input: { readonly bookId: string; readonly taxYear: number }) {
    await assertErp(ctx, 'view', 'ErpCitYear', input.bookId);
    const taxYear = cleanTaxYear(input.taxYear);
    const ruleset = citRulesetFor(taxYear);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const rows = await db.erpCitEntry.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, taxYear }, orderBy: [{ entryStatus: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
            take: CIT_ENTRIES_MAX * 2 + 1, select: citEntrySelect,
        });
        const details = await newestCitProfileInTx(db, ctx.tenantId, book.id);
        return {
            bookId: book.id, taxYear,
            /** The company's details for НАП's file; every personal number by its last four digits. */
            profile: { revision: details?.revision ?? 0, savedAt: details?.createdAt ?? null, value: details?.profile ? maskedCitProfile(details.profile) : null, taxpayerId: book.taxpayerId, entityLabel: book.entityLabel },
            /** Whether the reader may state facts and amounts here and prepare the year, as the server decides it. */
            can: { manage: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
            facts: await citFactsViewInTx(db, ctx.tenantId, book.id, taxYear),
            entries: rows.slice(0, CIT_ENTRIES_MAX * 2).map(citEntryView), moreRemovedEntries: rows.length > CIT_ENTRIES_MAX * 2,
            rules: ruleset && { version: ruleset.version, status: ruleset.status, basis: ruleset.basis, currency: ruleset.currency, form: ruleset.form },
            reading: await readingInTx(db, ctx, book.id, taxYear, ruleset),
        };
    });
}

async function readingInTx(db: PrismaTx, ctx: RequestContext, bookId: string, taxYear: number, ruleset: CitRuleset | null) {
    if (!ruleset) return { basis: null, unavailable: 'ERP_FILING_NO_RULES' as const, months: [] };
    const standing = await readCitStandingInTx(db, ctx.tenantId, bookId, taxYear);
    const { basis, months } = standing;
    if (!basis) return { basis, unavailable: 'ERP_CIT_MONTHS_NOT_CLOSED' as const, months };
    const { close, computation, findings } = await readCitYearSourceInTx(db, ctx, bookId, taxYear, ruleset, { ...standing, basis });
    return { basis, unavailable: null, months, close, computation, findings };
}
