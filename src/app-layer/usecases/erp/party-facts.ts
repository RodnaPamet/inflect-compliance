/**
 * What the lists of customers and suppliers say about each row beside its
 * own fields, for one set of books: the VAT and company number in force, and
 * whether an address is on record there. An invoice to a buyer without an
 * address is refused, so the list says it before the invoice does.
 *
 * Read only, and asked for one page of a list at a time.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';
import { newestSaftPartiesInTx } from './saft/profile';
import { readTaxBook } from './tax-support';

export interface ErpPartyFacts {
    /** With its country's prefix, as a document prints it. */
    readonly vatNumber: string | null;
    readonly companyNumber: string | null;
    readonly hasAddress: boolean;
}

/** Each row with its `facts` in the book named. Without a book the rows are as they were. */
export async function withPartyFactsInTx<T extends { readonly id: string; readonly countryCode: string }>(
    db: PrismaTx, ctx: RequestContext, kind: 'CUSTOMER' | 'SUPPLIER', bookId: string | undefined, rows: readonly T[],
): Promise<Array<T & { facts?: ErpPartyFacts }>> {
    if (bookId === undefined) return [...rows];
    const book = await readTaxBook(db, ctx, bookId);
    if (rows.length === 0) return [];
    const party = kind === 'CUSTOMER' ? 'customerId' : 'supplierId';
    const ids = rows.map((r) => r.id);
    const [addresses, registrations] = [
        await newestSaftPartiesInTx(db, ctx.tenantId, book.id, kind, rows),
        await db.erpTaxRegistration.findMany({
            where: { tenantId: ctx.tenantId, [party]: { in: ids }, validTo: null },
            distinct: [party, 'registrationKind'],
            orderBy: [{ validFrom: 'desc' }, { id: 'asc' }],
            select: { customerId: true, supplierId: true, registrationKind: true, countryCode: true, registrationNumber: true },
            take: ids.length * 2,
        }),
    ];
    const numbers = new Map(registrations.map((r) => [`${r[party]}:${r.registrationKind}`, r]));
    return rows.map((row) => {
        const vat = numbers.get(`${row.id}:VAT`);
        return {
            ...row,
            facts: {
                vatNumber: vat ? `${vatPrefixOfCountry(vat.countryCode)}${vat.registrationNumber}` : null,
                companyNumber: numbers.get(`${row.id}:COMPANY`)?.registrationNumber ?? null,
                hasAddress: Boolean(addresses.get(row.id)?.details),
            },
        };
    });
}
