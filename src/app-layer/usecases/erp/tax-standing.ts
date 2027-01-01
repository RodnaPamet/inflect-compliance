/**
 * Whether what was prepared or filed for a month still says what the month
 * holds (docs/reasoning/ROADMAP.md, F4): a VAT return made from other documents
 * than the month's now, a VIES statement the month calls for and nobody
 * prepared, and one whose rows are no longer the month's.
 *
 * It says only that. Whether something filed has to be corrected, and how, is
 * a person's decision. A return names every document it was made from, so it
 * is compared by them. A statement is compared by its rows, not by the
 * documents they came from, so a change that leaves them as they were says
 * nothing. Reads only.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { CloseBlocker } from '@/lib/erp/close/contract';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { buildVies, type ViesFacts, type ViesStatement } from '@/lib/erp/vat/vies';

/** What the authority holds: a package it gave a number, whatever it answered but no. */
export const FILED_PACKAGE_STATUSES = ['RECEIVED', 'ACCEPTED'] as const;

interface Book {
    readonly tenantId: string;
    readonly bookId: string;
}

/** Which of these packages were not made from exactly the documents decided for their month now. */
export async function packagesOffTheirMonthInTx(db: PrismaTx, tenantId: string, packageIds: readonly string[]): Promise<Set<string>> {
    if (packageIds.length === 0) return new Set();
    const off = await db.$queryRaw<{ id: string }[]>`
        SELECT p."id" FROM "ErpTaxPackage" p
         WHERE p."tenantId" = ${tenantId} AND p."id" = ANY(${[...packageIds]})
           AND (cardinality(p."entryIds") <> (
                SELECT count(*) FROM "ErpTaxEntry" e
                 WHERE e."tenantId" = p."tenantId" AND e."bookId" = p."bookId" AND e."periodCode" = p."periodCode" AND e."entryStatus" = 'INCLUDED')
             OR cardinality(p."entryIds") <> (
                SELECT count(*) FROM unnest(p."entryIds") AS named("id")
                  JOIN "ErpTaxEntry" e ON e."id" = named."id" AND e."tenantId" = p."tenantId" AND e."bookId" = p."bookId"
                   AND e."periodCode" = p."periodCode" AND e."entryStatus" = 'INCLUDED'))`;
    return new Set(off.map((p) => p.id));
}

/** The months whose newest filed VAT return was made from other documents than the month's now. */
export async function changedReturnsInTx(db: PrismaTx, { tenantId, bookId }: Book, months: readonly string[]): Promise<Set<string>> {
    const filed = await db.erpTaxPackage.findMany({
        where: { tenantId, bookId, taxService: 'VAT_RETURN', periodCode: { in: [...months] }, packageStatus: { in: [...FILED_PACKAGE_STATUSES] } },
        orderBy: { revision: 'desc' }, distinct: ['periodCode'], take: months.length, select: { id: true, periodCode: true },
    });
    const off = await packagesOffTheirMonthInTx(db, tenantId, filed.map((p) => p.id));
    return new Set(filed.filter((p) => off.has(p.id)).map((p) => p.periodCode));
}

interface ViesSum {
    readonly month: string;
    readonly originPeriodCode: string;
    readonly vatNumber: string | null;
    readonly taxCode: string;
    readonly taxPointDay: string;
    readonly baseMinor: string;
}

const SUMS = Prisma.sql`e."originPeriodCode", e."counterpartyJson"->>'vatNumber' AS "vatNumber", l->>'taxCode' AS "taxCode",
    to_char(max(e."taxPointDay"), 'YYYY-MM-DD') AS "taxPointDay", sum((l->>'baseMinor')::numeric)::text AS "baseMinor"`;

/** Each month's statement, from sums per customer, own month and code. The rule of what a row is stays `buildVies`. */
function statements(sums: readonly ViesSum[]): Map<string, ViesStatement> {
    const facts = new Map<string, ViesFacts[]>();
    for (const s of sums) {
        const of = facts.get(s.month) ?? [];
        of.push({
            id: s.month, originPeriodCode: s.originPeriodCode, taxPointDay: s.taxPointDay, counterparty: { vatNumber: s.vatNumber },
            lines: [{ taxCode: s.taxCode, baseMinor: Number(s.baseMinor) }],
        });
        facts.set(s.month, of);
    }
    const out = new Map<string, ViesStatement>();
    for (const [month, of] of facts) {
        const ruleset = rulesetForPeriod(month);
        if (ruleset) out.set(month, buildVies(ruleset, month, of));
    }
    return out;
}

const rowsOf = (s: ViesStatement | undefined) =>
    JSON.stringify((s?.rows ?? []).map((r) => [r.vatNumber, r.originPeriodCode, r.goodsMinor, r.triangularMinor, r.servicesMinor]));

export interface ViesStanding {
    /** The month's supplies call for a statement. */
    readonly required: boolean;
    /** The newest filed statement holds other rows than the month does now. */
    readonly changedSinceFiled: boolean;
}

/** How each of these months stands with its VIES statement. A month with nothing to say is left out. */
export async function viesStandingsInTx(db: PrismaTx, { tenantId, bookId }: Book, months: readonly string[]): Promise<Map<string, ViesStanding>> {
    const codes = [...new Set(months.flatMap((m) => (rulesetForPeriod(m)?.codes ?? []).filter((c) => c.vies !== null).map((c) => c.code)))];
    if (codes.length === 0) return new Map();
    const now = statements(await db.$queryRaw<ViesSum[]>`
        SELECT e."periodCode" AS "month", ${SUMS}
          FROM "ErpTaxEntry" e CROSS JOIN LATERAL jsonb_array_elements(e."linesJson") l
         WHERE e."tenantId" = ${tenantId} AND e."bookId" = ${bookId} AND e."periodCode" = ANY(${[...months]}) AND e."entryStatus" = 'INCLUDED'
           AND l->>'taxCode' = ANY(${codes})
         GROUP BY 1, 2, 3, 4`);
    const filed = await db.erpTaxPackage.findMany({
        where: { tenantId, bookId, taxService: 'VIES_RETURN', periodCode: { in: [...months] }, packageStatus: { in: [...FILED_PACKAGE_STATUSES] } },
        orderBy: { revision: 'desc' }, distinct: ['periodCode'], take: months.length, select: { id: true, periodCode: true },
    });
    // An entry replaced since keeps its row, so the sums are the filed statement's own.
    const then = filed.length === 0 ? new Map<string, ViesStatement>() : statements(await db.$queryRaw<ViesSum[]>`
        SELECT p."periodCode" AS "month", ${SUMS}
          FROM "ErpTaxPackage" p CROSS JOIN LATERAL unnest(p."entryIds") AS named("id")
          JOIN "ErpTaxEntry" e ON e."id" = named."id" AND e."tenantId" = p."tenantId" AND e."bookId" = p."bookId"
          CROSS JOIN LATERAL jsonb_array_elements(e."linesJson") l
         WHERE p."tenantId" = ${tenantId} AND p."id" = ANY(${filed.map((p) => p.id)}) AND l->>'taxCode' = ANY(${codes})
         GROUP BY 1, 2, 3, 4`);
    const filedMonths = new Set(filed.map((p) => p.periodCode));
    return new Map([...new Set([...now.keys(), ...filedMonths])].map((month) => {
        const s = now.get(month);
        return [month, {
            required: s !== undefined && (s.rows.length > 0 || s.withoutNumber.length > 0),
            changedSinceFiled: filedMonths.has(month) && rowsOf(s) !== rowsOf(then.get(month)),
        }];
    }));
}

/** What a month's close says of its VIES statement. Neither holds the month: the statement may be filed after it is closed. */
export async function viesWarningsInTx(db: PrismaTx, book: Book, periodCode: string): Promise<CloseBlocker[]> {
    const standing = (await viesStandingsInTx(db, book, [periodCode])).get(periodCode);
    if (standing?.changedSinceFiled) return [{ code: 'VIES_CHANGED' }];
    if (!standing?.required) return [];
    const { tenantId, bookId } = book;
    const prepared = await db.erpTaxPackage.findFirst({
        where: { tenantId, bookId, periodCode, taxService: 'VIES_RETURN', packageStatus: { notIn: ['WITHDRAWN', 'INVALIDATED'] } }, select: { id: true },
    });
    // One filed without a package is known only by its record in the register.
    const filed = prepared ?? await db.erpFilingObligation.findFirst({ where: { tenantId, bookId, service: 'VIES_RETURN', periodLabel: periodCode, status: 'FILED' }, select: { id: true } });
    return filed ? [] : [{ code: 'VIES_NOT_PREPARED' }];
}
