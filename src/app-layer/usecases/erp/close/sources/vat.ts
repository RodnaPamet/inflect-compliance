/**
 * VAT beside the ledger for a month (Inflect Business P18.2). A registered
 * month needs every document decided and a return a second person approved,
 * and the VAT accounts must still say what that return was reconciled with
 * (P17's bridge explains the return's own differences). A return that leaves
 * out a document decided for the month since, or still holds one taken back,
 * is out of date even where the two sums agree. A document found after the
 * return was filed and reported in a later month is that month's: what it
 * posted here is explained, not a difference. A month outside registration
 * must hold nothing on the VAT accounts.
 */
import type { PrismaTx } from '@/lib/db-context';
import { closeFigure, closeReading } from '@/lib/erp/close/readings';
import type { CloseBlocker, CloseFigure, CloseSourceReading } from '@/lib/erp/close/contract';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { FROZEN_PACKAGE_STATUSES } from '../../tax-support';
import { ERP_BILLS_SOURCE_SYSTEM } from '../../document-posting';
import { ERP_SALES_SOURCE_SYSTEM } from '../../sales-documents';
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

/** Whether the return was prepared from exactly the documents decided for the month now. */
async function returnIsCurrent(db: PrismaTx, scope: CloseScope, entryIds: readonly string[]): Promise<boolean> {
    const where = { tenantId: scope.tenantId, bookId: scope.bookId, periodCode: scope.periodCode, entryStatus: 'INCLUDED' };
    const [included, kept] = [await db.erpTaxEntry.count({ where }), await db.erpTaxEntry.count({ where: { ...where, id: { in: [...entryIds] } } })];
    return included === entryIds.length && kept === entryIds.length;
}

/**
 * What documents reported in a later month put on the VAT accounts of this
 * one after its return was prepared, a debit positive.
 */
async function reportedLater(db: PrismaTx, scope: CloseScope, preparedAt: Date): Promise<bigint> {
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
        orderBy: { revision: 'desc' }, select: { revision: true, packageStatus: true, bridgeJson: true, manifestHash: true, entryIds: true, sourceCutoffAt: true },
    });
    const frozen = latest !== null && (FROZEN_PACKAGE_STATUSES as readonly string[]).includes(latest.packageStatus);
    const blockers: CloseBlocker[] = [];
    if (undecided > 0) blockers.push({ code: 'VAT_UNDECIDED', count: undecided });
    if (!latest) blockers.push({ code: 'VAT_RETURN_MISSING' });
    else if (latest.packageStatus === 'REJECTED') blockers.push({ code: 'VAT_RETURN_REJECTED', ref: String(latest.revision) });
    else if (!frozen) blockers.push({ code: 'VAT_RETURN_NOT_APPROVED', ref: String(latest.revision) });
    // A document still to decide is named above; once it is, the return has to say it too.
    if (latest && frozen && undecided === 0 && !(await returnIsCurrent(db, scope, latest.entryIds))) blockers.push({ code: 'VAT_RETURN_OUTDATED', ref: String(latest.revision) });
    const figures: CloseFigure[] = [];
    if (latest && frozen) {
        // The bridge keeps credits less debits; a figure here is a debit positive.
        const reconciled = -BigInt((latest.bridgeJson as { ledgerMinor?: number } | null)?.ledgerMinor ?? 0);
        figures.push(closeFigure('VAT_MOVEMENT', currency, movement, reconciled + await reportedLater(db, scope, latest.sourceCutoffAt)));
    }
    return closeReading('VAT', true, figures, blockers, {
        // A return moving from approved to filed says nothing new about the month.
        registered, movement: movement.toString(), package: latest ? [latest.revision, frozen ? 'FROZEN' : latest.packageStatus, latest.manifestHash] : null,
        outdated: blockers.some((b) => b.code === 'VAT_RETURN_OUTDATED'), undecided: [counts.unresolved.map((u) => u.id), counts.held, counts.blocked.map((b) => b.id)],
    });
}
