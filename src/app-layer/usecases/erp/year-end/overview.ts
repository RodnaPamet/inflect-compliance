/**
 * One year's end as a screen reads it (Inflect Business P35): the count, the
 * activity report, the tax return, the annual statements and the owner's
 * decision, in the order the law asks for them, with what each waits for.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { publicationFactsOf } from '@/lib/erp/statements/publication';
import { statedNoActivity } from '@/lib/erp/stored-json';
import { isErpRehearsalInTx } from '../cutover/authority';
import { assertErp } from '../policy';
import { cleanFiscalYear } from '../statements/source';
import { readTaxBook } from '../tax-support';
import { readActivityYearInTx } from './activity-reports';
import { readInventoryYearInTx } from './inventories';
import { readOwnerDecisionYearInTx } from './owner-decisions';

/** The newest return of the year: where it stands and whether it was settled. */
async function returnInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number) {
    const packet = await db.erpFilingPacket.findFirst({
        where: { tenantId: ctx.tenantId, bookId, filingService: 'CIT_ANNUAL_RETURN', periodLabel: String(fiscalYear) },
        orderBy: { revision: 'desc' }, select: { id: true, revision: true, packetStatus: true, settledOutcome: true },
    });
    return packet;
}

async function statementsInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number) {
    const own = { tenantId: ctx.tenantId, bookId, fiscalYear };
    const select = { id: true, revision: true, setStatus: true, statementBasis: true, correctionRequiredAt: true } as const;
    const set = await db.erpStatementSet.findFirst({ where: { ...own, statementBasis: 'FINAL', setStatus: { in: ['APPROVED', 'PENDING_APPROVAL', 'DRAFT'] } }, orderBy: { revision: 'desc' }, select });
    const made = await db.erpPublicationPackage.findFirst({ where: { ...own, packageStatus: { not: 'WITHDRAWN' } }, orderBy: { packageNo: 'desc' }, select: { id: true, packageStatus: true, externalReference: true } });
    return { set: set && { ...set, toCorrect: set.correctionRequiredAt !== null }, published: made, facts: publicationFactsOf(fiscalYear) };
}

export async function getErpYearEnd(ctx: RequestContext, bookId: string, year: number) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const fiscalYear = cleanFiscalYear(year);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        const cit = await db.erpCitYear.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, taxYear: fiscalYear }, select: { citFactsJson: true } });
        return {
            bookId: book.id, fiscalYear, rehearsal: await isErpRehearsalInTx(db, ctx.tenantId),
            /** Stated to have had no activity: neither a report nor statements are owed, and a declaration says so. */
            noActivity: statedNoActivity(cit?.citFactsJson),
            inventory: await readInventoryYearInTx(db, ctx, book.id, fiscalYear),
            activityReport: await readActivityYearInTx(db, ctx, book.id, fiscalYear),
            taxReturn: await returnInTx(db, ctx, book.id, fiscalYear),
            statements: await statementsInTx(db, ctx, book.id, fiscalYear),
            ownerDecision: await readOwnerDecisionYearInTx(db, ctx, book.id, fiscalYear),
        };
    });
}
