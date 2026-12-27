/**
 * Balances and turnovers of the ledger, added up in the database (Inflect
 * Business P19): a company's whole history stands behind an opening balance,
 * and none of it needs to be read to know the sum. Restricted entries count
 * here too, because an account's balance includes them.
 */
import type { PrismaTx } from '@/lib/db-context';
import { Prisma } from '@prisma/client';
import type { SaftCompany } from '../company';

export interface LedgerSum {
    readonly accountId: string;
    /** Debit positive. */
    readonly openingMinor: bigint;
    readonly debitMinor: bigint;
    readonly creditMinor: bigint;
    readonly entries: number;
}
export const closingOf = (s: Pick<LedgerSum, 'openingMinor' | 'debitMinor' | 'creditMinor'>): bigint => s.openingMinor + s.debitMinor - s.creditMinor;

interface Row { accountId: string; partyId?: string; opening: string; debit: string; credit: string; entries: string }
const sumOf = (r: Row): LedgerSum => ({ accountId: r.accountId, openingMinor: BigInt(r.opening), debitMinor: BigInt(r.debit), creditMinor: BigInt(r.credit), entries: Number(r.entries) });

const SUMS = (startsOn: string) => Prisma.sql`
    COALESCE(SUM(l."debitMinor"::bigint - l."creditMinor") FILTER (WHERE j."entryDate" < ${startsOn}::date), 0)::text AS "opening",
    COALESCE(SUM(l."debitMinor"::bigint) FILTER (WHERE j."entryDate" >= ${startsOn}::date), 0)::text AS "debit",
    COALESCE(SUM(l."creditMinor"::bigint) FILTER (WHERE j."entryDate" >= ${startsOn}::date), 0)::text AS "credit",
    COUNT(*) FILTER (WHERE j."entryDate" >= ${startsOn}::date)::text AS "entries"`;

const POSTED = (c: SaftCompany) => Prisma.sql`
    FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" AND j."tenantId" = ${c.tenantId} AND j."bookId" = ${c.book.id} AND j."status" = 'POSTED'
   WHERE l."tenantId" = ${c.tenantId} AND l."bookId" = ${c.book.id} AND j."entryDate" <= ${c.endsOn}::date`;

export async function accountSumsInTx(db: PrismaTx, c: SaftCompany): Promise<Map<string, LedgerSum>> {
    const rows = await db.$queryRaw<Row[]>`SELECT l."accountId", ${SUMS(c.startsOn)} ${POSTED(c)} GROUP BY l."accountId"`;
    return new Map(rows.map((r) => [r.accountId, sumOf(r)]));
}

export type PartySide = 'CUSTOMER' | 'SUPPLIER';
const PARTY_COLUMN = { CUSTOMER: Prisma.sql`l."customerId"`, SUPPLIER: Prisma.sql`l."supplierId"` } as const;

/** The parties the ledger names up to the period's end, a page at a time by id. */
export async function ledgerPartyIdsInTx(db: PrismaTx, c: SaftCompany, side: PartySide, after: string, take: number): Promise<string[]> {
    const column = PARTY_COLUMN[side];
    const rows = await db.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT ${column} AS "id" ${POSTED(c)} AND ${column} IS NOT NULL AND ${column} > ${after} ORDER BY 1 LIMIT ${take}`;
    return rows.map((r) => r.id);
}

export async function partySumsInTx(db: PrismaTx, c: SaftCompany, side: PartySide, ids: readonly string[]): Promise<Map<string, LedgerSum[]>> {
    const found = new Map<string, LedgerSum[]>();
    if (ids.length === 0) return found;
    const column = PARTY_COLUMN[side];
    const rows = await db.$queryRaw<Row[]>`
        SELECT ${column} AS "partyId", l."accountId", ${SUMS(c.startsOn)} ${POSTED(c)} AND ${column} IN (${Prisma.join([...ids])}) GROUP BY 1, 2`;
    for (const r of rows) {
        const key = r.partyId as string;
        found.set(key, [...(found.get(key) ?? []), sumOf(r)]);
    }
    return found;
}
