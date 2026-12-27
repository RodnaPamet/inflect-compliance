/**
 * The year's corporate tax before the year is locked (Inflect Business P19):
 * December is frozen, the tax is worked out, and the entry it needs is named.
 * Nothing is booked here. A person proposes the entry through the close's own
 * adjustment and another approves it, as with every closing entry.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { assertErp } from '../policy';
import { readTaxBook } from '../tax-support';
import { requireCitYearSourceInTx } from './source';
import { cleanTaxYear, requireCitRules } from './support';

export async function estimateErpCorporateTax(ctx: RequestContext, input: { readonly bookId: string; readonly taxYear: number }) {
    await assertErp(ctx, 'view', 'ErpCitYear', input.bookId);
    const taxYear = cleanTaxYear(input.taxYear);
    const ruleset = requireCitRules(taxYear);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const source = await requireCitYearSourceInTx(db, ctx, book.id, taxYear, ruleset);
        if (source.basis === 'LOCKED') throw new ConflictError('This year is locked, so its tax is prepared for filing instead.', { reason: 'ERP_CIT_YEAR_LOCKED' });
        const december = source.closes[11];
        const proposed = await db.erpCloseAdjustment.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, closeRunId: december.runId ?? '', adjustmentKind: 'CORPORATE_TAX', adjustmentStatus: 'PROPOSED' },
            select: { id: true, version: true }, orderBy: { createdAt: 'desc' },
        });
        const due = BigInt(source.computation.taxDueMinor);
        const booked = BigInt(source.close.bookedTaxMinor);
        const difference = due - booked;
        return {
            bookId: book.id, taxYear, currency: ruleset.currency, ruleset: ruleset.version, close: source.close, computation: source.computation, findings: source.findings,
            closingEntry: {
                adjustmentKind: 'CORPORATE_TAX' as const, periodCode: december.periodCode, runId: december.runId, dueMinor: due.toString(), bookedMinor: booked.toString(),
                /** Above zero is booked as more tax; below zero takes back what was booked too high. */
                toBookMinor: difference.toString(), proposed,
            },
        };
    });
}
