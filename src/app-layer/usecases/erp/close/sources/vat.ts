/**
 * VAT beside the ledger for a month (Inflect Business P18.2). A registered
 * month needs every document decided and a return a second person approved,
 * and the VAT accounts must still say what that return was reconciled with
 * (P17's bridge explains the return's own differences). A return that leaves
 * out a document decided for the month since, or still holds one taken back,
 * is out of date even where the two sums agree. A document of this month that
 * came after the return and is reported in a later one is that month's: a
 * document a second person moved there, whole, or a bill claimed there with no
 * second person, as far as the claim and the books say the same. What it
 * posted here is explained, not a difference. A month outside registration
 * must hold nothing on the VAT accounts. What is wrong with the month's VIES
 * statement is said beside them and holds nothing.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { closeFigure, closeReading, withWarnings } from '@/lib/erp/close/readings';
import type { CloseBlocker, CloseFigure, CloseSourceReading } from '@/lib/erp/close/contract';
import { claimedLaterMinor, type LateBill } from '@/lib/erp/vat/claimed-later';
import { bridgeFact } from '@/lib/erp/vat/package';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { FROZEN_PACKAGE_STATUSES } from '../../tax-support';
import { ERP_BILLS_SOURCE_SYSTEM } from '../../document-posting';
import { ERP_SALES_SOURCE_SYSTEM } from '../../sales-documents';
import { TAX_ENTRY_SELECT, taxEntryFacts } from '../../tax-entries';
import { packagesOffTheirMonthInTx, viesWarningsInTx } from '../../tax-standing';
import { periodCountsInTx, TAX_SOURCES_MAX } from '../../tax-sources';
import type { CloseScope } from '../scope';

/** Whether an approved policy registers the book for VAT on any day of the month. */
export async function registeredInMonth(db: PrismaTx, scope: Pick<CloseScope, 'tenantId' | 'bookId' | 'startsOn' | 'endsOn'>): Promise<boolean> {
    const policies = await db.erpAccountingPolicy.findMany({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, status: 'APPROVED', effectiveFrom: { lte: scope.endsOn } },
        orderBy: { effectiveFrom: 'desc' }, take: 100, select: { effectiveFrom: true, vatStatus: true },
    });
    const atStart = policies.findIndex((p) => p.effectiveFrom <= scope.startsOn);
    return policies.slice(0, atStart === -1 ? policies.length : atStart + 1).some((p) => p.vatStatus === 'REGISTERED');
}

/**
 * What documents a second person moved to another month put on the VAT
 * accounts of this one after its return was prepared, a debit positive.
 *
 * A bill is taken whole even where not all its tax is claimed in the other
 * month. Nothing in ERP takes the rest off a VAT account once it is posted, so
 * holding the month for it would leave it open for good, and this move is the
 * only way out that changes no filed return
 * (docs/implementation-notes/2027-01-01-moved-bill-claimed-part.md).
 */
async function movedElsewhere(db: PrismaTx, scope: CloseScope, preparedAt: Date): Promise<bigint> {
    const { tenantId, bookId } = scope;
    const moved = await db.erpTaxEntry.findMany({
        where: { tenantId, bookId, entryStatus: 'INCLUDED', correctionBasis: 'DISCOVERY_PERIOD', periodCode: { not: scope.periodCode } },
        orderBy: { id: 'asc' }, take: TAX_SOURCES_MAX, select: { sourceId: true },
    });
    if (moved.length === 0) return BigInt(0);
    const posted = { sourceSystem: { in: [ERP_SALES_SOURCE_SYSTEM, ERP_BILLS_SOURCE_SYSTEM] }, sourceId: { in: moved.map((e) => e.sourceId) } };
    const sums = await db.erpJournalLine.aggregate({
        where: {
            tenantId, account: { controlKind: 'VAT' },
            journal: {
                bookId, periodId: scope.periodId, status: 'POSTED', currency: scope.currency, postedAt: { gt: preparedAt },
                // The posting, or its reversal.
                OR: [{ source: { is: posted } }, { reverses: { is: { source: { is: posted } } } }],
            },
        },
        _sum: { debitMinor: true, creditMinor: true },
    });
    return BigInt(sums._sum.debitMinor ?? 0) - BigInt(sums._sum.creditMinor ?? 0);
}

/**
 * What the month's own bills, claimed straight in a later month, put on its
 * VAT accounts after its return was prepared. `claimedLaterMinor` holds the
 * rule; here each bill meets what the later month claims of it.
 */
async function claimedLater(db: PrismaTx, scope: CloseScope, preparedAt: Date): Promise<bigint> {
    const { tenantId, bookId } = scope;
    const prepared = Prisma.sql`(${preparedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
    const bills = await db.$queryRaw<{ sourceId: string; before: string; after: string; accounts: number }[]>`
        WITH "onAccount" AS (
            SELECT s."sourceId", l."accountId",
                   COALESCE(sum(l."debitMinor" - l."creditMinor") FILTER (WHERE j."postedAt" <= ${prepared}), 0) AS "before",
                   COALESCE(sum(l."debitMinor" - l."creditMinor") FILTER (WHERE j."postedAt" > ${prepared}), 0) AS "after"
              FROM "ErpJournal" j
              JOIN "ErpSourceEvent" s ON s."journalId" = COALESCE(j."reversesJournalId", j."id") AND s."sourceSystem" = ${ERP_BILLS_SOURCE_SYSTEM}
              JOIN "ErpJournalLine" l ON l."journalId" = j."id"
              JOIN "ErpAccount" a ON a."id" = l."accountId" AND a."controlKind" = 'VAT'
             WHERE j."tenantId" = ${tenantId} AND j."bookId" = ${bookId} AND j."periodId" = ${scope.periodId} AND j."status" = 'POSTED' AND j."currency" = ${scope.currency}
             GROUP BY 1, 2)
        SELECT "sourceId", sum("before")::text AS "before", sum("after")::text AS "after", (count(*) FILTER (WHERE "before" + "after" <> 0))::int AS "accounts"
          FROM "onAccount" GROUP BY 1 HAVING bool_or("after" <> 0)`;
    if (bills.length === 0) return BigInt(0);
    const entries = await db.erpTaxEntry.findMany({
        where: { tenantId, bookId, sourceKind: 'SUPPLIER_BILL', entryStatus: 'INCLUDED', sourceId: { in: bills.map((b) => b.sourceId) } },
        orderBy: { id: 'asc' }, take: bills.length, select: TAX_ENTRY_SELECT,
    });
    const years = [...new Set(entries.map((e) => Number(e.periodCode.slice(0, 4))))];
    const coefficients = new Map((await db.erpTaxCoefficient.findMany({
        where: { tenantId, bookId, taxYear: { in: years } }, orderBy: { revision: 'desc' }, distinct: ['taxYear'], take: years.length + 1, select: { taxYear: true, coefficientBp: true },
    })).map((c) => [c.taxYear, c.coefficientBp]));
    const claims = new Map(entries.map((e): [string, LateBill['claim']] => {
        const ruleset = rulesetForPeriod(e.periodCode);
        const straight = e.originPeriodCode === scope.periodCode && e.periodCode > scope.periodCode && e.correctionBasis !== 'DISCOVERY_PERIOD';
        if (!straight || !ruleset) return [e.sourceId, 'OTHER'];
        const tax = bridgeFact(ruleset, taxEntryFacts(e), coefficients.get(Number(e.periodCode.slice(0, 4))) ?? 0);
        return [e.sourceId, {
            creditMinor: BigInt(tax.fullCreditMinor + tax.partialCreditMinor - tax.outputMinor),
            taxMinor: BigInt(tax.fullCreditMinor + tax.partialTaxMinor + tax.nonDeductibleMinor - tax.outputMinor),
        }];
    }));
    return claimedLaterMinor(bills.map((b) => ({ beforeMinor: BigInt(b.before), afterMinor: BigInt(b.after), accounts: b.accounts, claim: claims.get(b.sourceId) ?? 'NONE' })));
}

export async function readVatInTx(db: PrismaTx, scope: CloseScope): Promise<CloseSourceReading> {
    const { tenantId, bookId, periodCode, currency } = scope;
    const accounts = scope.ledger.filter((l) => l.controlKind === 'VAT' && l.currency === currency);
    const movement = accounts.reduce((sum, l) => sum + l.monthDebitMinor - l.monthCreditMinor, BigInt(0));
    const registered = await registeredInMonth(db, scope);
    if (!registered) {
        const blockers: CloseBlocker[] = movement === BigInt(0) ? [] : [{ code: 'VAT_NOT_REGISTERED' }];
        return closeReading('VAT', movement !== BigInt(0), [], blockers, { registered, movement: movement.toString() });
    }
    if (!rulesetForPeriod(periodCode)) {
        return closeReading('VAT', true, [], [{ code: 'VAT_RULES_MISSING' }], { registered, movement: movement.toString() });
    }
    const counts = await periodCountsInTx(db, tenantId, bookId, periodCode);
    const undecided = counts.unresolved.length + counts.held.length + counts.blocked.length;
    const latest = await db.erpTaxPackage.findFirst({
        where: { tenantId, bookId, periodCode, taxService: 'VAT_RETURN', packageStatus: { notIn: ['WITHDRAWN', 'INVALIDATED'] } },
        orderBy: { revision: 'desc' }, select: { id: true, revision: true, packageStatus: true, bridgeJson: true, manifestHash: true, sourceCutoffAt: true },
    });
    const frozen = latest !== null && (FROZEN_PACKAGE_STATUSES as readonly string[]).includes(latest.packageStatus);
    const blockers: CloseBlocker[] = [];
    if (undecided > 0) blockers.push({ code: 'VAT_UNDECIDED', count: undecided });
    if (!latest) blockers.push({ code: 'VAT_RETURN_MISSING' });
    else if (latest.packageStatus === 'REJECTED') blockers.push({ code: 'VAT_RETURN_REJECTED', ref: String(latest.revision) });
    else if (!frozen) blockers.push({ code: 'VAT_RETURN_NOT_APPROVED', ref: String(latest.revision) });
    // A document still to decide is named above; once it is, the return has to say it too.
    if (latest && frozen && undecided === 0 && (await packagesOffTheirMonthInTx(db, tenantId, [latest.id])).size > 0) blockers.push({ code: 'VAT_RETURN_OUTDATED', ref: String(latest.revision) });
    const figures: CloseFigure[] = [];
    if (latest && frozen) {
        // The bridge keeps credits less debits; a figure here is a debit positive.
        const reconciled = -BigInt((latest.bridgeJson as { ledgerMinor?: number } | null)?.ledgerMinor ?? 0);
        figures.push(closeFigure('VAT_MOVEMENT', currency, movement, reconciled + await movedElsewhere(db, scope, latest.sourceCutoffAt) + await claimedLater(db, scope, latest.sourceCutoffAt)));
    }
    const reading = closeReading('VAT', true, figures, blockers, {
        // A return moving from approved to filed says nothing new about the month.
        registered, movement: movement.toString(), package: latest ? [latest.revision, frozen ? 'FROZEN' : latest.packageStatus, latest.manifestHash] : null,
        outdated: blockers.some((b) => b.code === 'VAT_RETURN_OUTDATED'), undecided: [counts.unresolved.map((u) => u.id), counts.held, counts.blocked.map((b) => b.id)],
    });
    return withWarnings(reading, await viesWarningsInTx(db, scope, periodCode));
}
