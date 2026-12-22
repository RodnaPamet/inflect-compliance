/**
 * VAT beside the ledger for a month (Inflect Business P18.2). A registered
 * month needs every document decided and a return a second person approved,
 * and the VAT accounts must still say what that return was reconciled with
 * (P17's bridge explains the return's own differences). A month outside
 * registration must hold nothing on the VAT accounts.
 */
import type { PrismaTx } from '@/lib/db-context';
import { closeFigure, closeReading } from '@/lib/erp/close/readings';
import type { CloseBlocker, CloseFigure, CloseSourceReading } from '@/lib/erp/close/contract';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { FROZEN_PACKAGE_STATUSES } from '../../tax-support';
import { periodCountsInTx } from '../../tax-sources';
import type { CloseScope } from '../scope';

/** Whether an approved policy registers the book for VAT on any day of the month. */
async function registeredInMonth(db: PrismaTx, scope: CloseScope): Promise<boolean> {
    const policies = await db.erpAccountingPolicy.findMany({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, status: 'APPROVED', effectiveFrom: { lte: scope.endsOn } },
        orderBy: { effectiveFrom: 'desc' }, take: 100, select: { effectiveFrom: true, vatStatus: true },
    });
    const atStart = policies.findIndex((p) => p.effectiveFrom <= scope.startsOn);
    return policies.slice(0, atStart === -1 ? policies.length : atStart + 1).some((p) => p.vatStatus === 'REGISTERED');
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
        orderBy: { revision: 'desc' }, select: { revision: true, packageStatus: true, bridgeJson: true, manifestHash: true },
    });
    const frozen = latest !== null && (FROZEN_PACKAGE_STATUSES as readonly string[]).includes(latest.packageStatus);
    const blockers: CloseBlocker[] = [];
    if (undecided > 0) blockers.push({ code: 'VAT_UNDECIDED', count: undecided });
    if (!latest) blockers.push({ code: 'VAT_RETURN_MISSING' });
    else if (latest.packageStatus === 'REJECTED') blockers.push({ code: 'VAT_RETURN_REJECTED', ref: String(latest.revision) });
    else if (!frozen) blockers.push({ code: 'VAT_RETURN_NOT_APPROVED', ref: String(latest.revision) });
    const figures: CloseFigure[] = [];
    if (latest && frozen) {
        // The bridge keeps credits less debits; a figure here is a debit positive.
        const reconciled = -BigInt((latest.bridgeJson as { ledgerMinor?: number } | null)?.ledgerMinor ?? 0);
        figures.push(closeFigure('VAT_MOVEMENT', currency, movement, reconciled));
    }
    return closeReading('VAT', true, figures, blockers, {
        // A return moving from approved to filed says nothing new about the month.
        registered, movement: movement.toString(), package: latest ? [latest.revision, frozen ? 'FROZEN' : latest.packageStatus, latest.manifestHash] : null,
        undecided: [counts.unresolved.map((u) => u.id), counts.held, counts.blocked.map((b) => b.id)],
    });
}
