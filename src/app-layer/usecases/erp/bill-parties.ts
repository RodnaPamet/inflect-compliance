/**
 * What a supplier bill's reader needs beside the bill itself: who the
 * supplier is, the protocol under чл. 117 that covers the bill, and whether
 * one is still missing. Read only; the rules are the ones the protocol's own
 * writer asks (`self-charge-protocols.ts`).
 */
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { protocolGroundsFor } from '@/lib/erp/protocols';
import { liveProtocolsInTx } from './self-charge-protocols';

interface BillFacts {
    id: string;
    bookId: string;
    supplierId: string;
    status: string;
    documentDay: string | null;
    vatMinor: number | null;
}

/** Each bill with its supplier, its live protocol and whether it still needs one. */
export async function withBillPartiesInTx<T extends BillFacts>(db: PrismaTx, tenantId: string, bills: readonly T[]) {
    if (bills.length === 0) return [];
    const supplierIds = [...new Set(bills.map((b) => b.supplierId))];
    const suppliers = await db.erpSupplier.findMany({
        where: { tenantId, id: { in: supplierIds } }, take: supplierIds.length,
        select: { id: true, supplierNumber: true, legalName: true, countryCode: true, paymentTermsDays: true },
    });
    const bySupplier = new Map(suppliers.map((s) => [s.id, s]));
    // A home supplier charges its own VAT, and a bill with VAT on it leaves none to charge.
    const abroad = bills.filter((b) => b.status === 'APPROVED' && b.vatMinor === 0 && b.documentDay !== null
        && protocolGroundsFor(bySupplier.get(b.supplierId)?.countryCode ?? 'BG').length > 0);
    const protocols = await liveProtocolsInTx(db, tenantId, abroad.map((b) => b.id));
    const missing = abroad.filter((b) => !protocols.has(b.id));
    const registered = await registeredOnInTx(db, tenantId, missing);
    return bills.map((b) => {
        const p = protocols.get(b.id);
        return {
            ...b,
            supplier: bySupplier.get(b.supplierId) ?? null,
            protocol: p ? { id: p.id, documentNumber: p.documentNumber, protocolDay: p.protocolDay, taxPointDay: p.taxPointDay } : null,
            needsProtocol: registered.has(b.id),
        };
    });
}

/** The bills whose book was registered for VAT on the bill's day. */
async function registeredOnInTx(db: PrismaTx, tenantId: string, bills: readonly BillFacts[]): Promise<Set<string>> {
    const days = bills.map((b) => b.documentDay as string).sort();
    if (days.length === 0) return new Set();
    const policies = await db.erpAccountingPolicy.findMany({
        where: { tenantId, bookId: { in: [...new Set(bills.map((b) => b.bookId))] }, status: 'APPROVED', effectiveFrom: { lte: dayAsDate(days[days.length - 1]) } },
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }], take: 500, select: { bookId: true, effectiveFrom: true, vatStatus: true },
    });
    return new Set(bills
        .filter((b) => policies.find((p) => p.bookId === b.bookId && dateAsDay(p.effectiveFrom) <= (b.documentDay as string))?.vatStatus === 'REGISTERED')
        .map((b) => b.id));
}
