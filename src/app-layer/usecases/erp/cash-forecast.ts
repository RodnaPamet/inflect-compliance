/**
 * The dated cash forecast of an ERP book (Inflect Business P21). It reads and
 * writes nothing.
 *
 * Per bank account and cash box: what the posted journals hold, the newest
 * statement's closing balance beside a bank account's, and what is reserved
 * by live payments (for a box, by payments waiting for their decision). Per
 * currency, never converted: each day's reservations and what falls due.
 * An item in a live payment is reserved and leaves the expectation; a settled
 * one is in the books already.
 *
 * What a payment batch holds and what is disputed are read as they stand now,
 * whatever day the forecast begins on; a tax or a salary paid after that day is
 * still to pay on it. A list longer than a forecast reads is said, never
 * presented as the whole.
 *
 * Without `erp.payroll_view` approved salaries are one figure per currency,
 * placed on the earliest of their days (U20).
 *
 * @module usecases/erp/cash-forecast
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { dateAsDay, isCalendarDay } from '@/lib/erp/books';
import {
    dayAfter, dayInZone, ERP_FORECAST_DAYS_DEFAULT, ERP_FORECAST_DAYS_MAX, ERP_FORECAST_ITEMS_MAX, ERP_FORECAST_OBLIGATIONS_MAX,
    planCashForecast, salariesAsOne, type DatedAmount, type ErpForecastGap, type ForecastItem, type InOut,
} from '@/lib/erp/cash-forecast';
import { minorAsText } from '@/lib/erp/ledger';
import { openSignedMinor, owedMinor, type ErpCounterparty } from '@/lib/erp/open-items';
import { ERP_LINE_RESERVING } from '@/lib/erp/payments';
import { lockErpBook, readBankBook } from './bank-accounts';
import { cashInvalid, postedBalances } from './cash-boxes';
import { dueDaysOf } from './open-items';
import { assertErpTreasury, mayReadPayrollPayments } from './policy';

/** The most bank accounts, and the most cash boxes, a forecast reads. */
const HOLDINGS_MAX = 200;
const RESERVING = [...ERP_LINE_RESERVING];

type HoldingKind = 'BANK_ACCOUNT' | 'CASH_BOX';
interface Holding {
    kind: HoldingKind;
    id: string;
    label: string;
    currency: string;
    ledgerAccountId: string;
    open: boolean;
}

async function readHoldings(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<{ holdings: Holding[]; truncated: boolean }> {
    const banks = await db.erpBankAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId }, select: { id: true, accountLabel: true, currency: true, ledgerAccountId: true, accountStatus: true },
        orderBy: [{ accountStatus: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], take: HOLDINGS_MAX + 1,
    });
    const boxes = await db.erpCashBox.findMany({
        where: { tenantId: ctx.tenantId, bookId }, select: { id: true, boxLabel: true, currency: true, ledgerAccountId: true, boxStatus: true },
        orderBy: [{ boxStatus: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], take: HOLDINGS_MAX + 1,
    });
    // One ledger account is one sum of money: a closed record of an account
    // that another now stands for is not a second holding.
    const seen = new Set<string>();
    const holdings: Holding[] = [
        ...banks.slice(0, HOLDINGS_MAX).map((b) => ({ kind: 'BANK_ACCOUNT' as const, id: b.id, label: b.accountLabel, currency: b.currency, ledgerAccountId: b.ledgerAccountId, open: b.accountStatus === 'ACTIVE' })),
        ...boxes.slice(0, HOLDINGS_MAX).map((b) => ({ kind: 'CASH_BOX' as const, id: b.id, label: b.boxLabel, currency: b.currency, ledgerAccountId: b.ledgerAccountId, open: b.boxStatus === 'ACTIVE' })),
    ].sort((a, b) => Number(b.open) - Number(a.open)).filter((h) => {
        const key = `${h.ledgerAccountId}:${h.currency}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    return { holdings, truncated: banks.length > HOLDINGS_MAX || boxes.length > HOLDINGS_MAX };
}

async function readReservations(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<Array<DatedAmount & { holdingId: string }>> {
    const rows = await db.$queryRawUnsafe<Array<{ holdingId: string; day: Date; currency: string; amount: bigint }>>(
        `SELECT b."bankAccountId" AS "holdingId", b."executionDay" AS "day", i."currency", sum(i."amountMinor")::bigint AS "amount"
           FROM "ErpPaymentInstruction" i JOIN "ErpPaymentBatch" b ON b."id" = i."batchId" AND b."tenantId" = $1
          WHERE i."tenantId" = $1 AND i."bookId" = $2 AND i."lineState" = ANY($3::text[])
          GROUP BY 1, 2, 3
         UNION ALL
         SELECT v."cashBoxId", v."voucherDay", v."currency", sum(v."amountMinor")::bigint
           FROM "ErpCashVoucher" v
          WHERE v."tenantId" = $1 AND v."bookId" = $2 AND v."voucherStatus" = 'PROPOSED' AND v."voucherKind" = 'PAYMENT'
          GROUP BY 1, 2, 3`,
        ctx.tenantId, bookId, RESERVING,
    );
    return rows.map((r) => ({ holdingId: r.holdingId, day: dateAsDay(r.day), currency: r.currency, amountMinor: Number(r.amount) }));
}

async function readItems(db: PrismaTx, ctx: RequestContext, bookId: string, side: ErpCounterparty, asOfDay: string): Promise<{ items: ForecastItem[]; truncated: boolean }> {
    const rows = await db.$queryRawUnsafe<Array<{
        id: string; journalId: string; partyId: string; signedMinor: number; currency: string; entryDate: Date; used: bigint; disputed: bigint; inPayments: bigint;
    }>>(
        `SELECT i."id", i."journalId", coalesce(i."customerId", i."supplierId", '') AS "partyId", i."signedMinor", i."currency", i."entryDate",
                u."used", d."disputed", p."inPayments"
           FROM "ErpOpenItem" i
           CROSS JOIN LATERAL (
                SELECT coalesce(sum(a."amountMinor"), 0)::bigint AS "used" FROM "ErpAllocation" a
                 WHERE a."tenantId" = $1 AND a."reversedAt" IS NULL AND a."allocationDay" <= $4::date AND (a."debitItemId" = i."id" OR a."creditItemId" = i."id")) u
           CROSS JOIN LATERAL (
                SELECT coalesce(sum(x."amountMinor"), 0)::bigint AS "disputed" FROM "ErpOpenItemDispute" x
                 WHERE x."tenantId" = $1 AND x."openItemId" = i."id" AND x."disputeStatus" = 'OPEN') d
           CROSS JOIN LATERAL (
                SELECT coalesce(sum(n."amountMinor"), 0)::bigint AS "inPayments" FROM "ErpPaymentInstruction" n
                 WHERE n."tenantId" = $1 AND n."openItemId" = i."id" AND n."lineState" = ANY($5::text[])) p
          WHERE i."tenantId" = $1 AND i."bookId" = $2 AND i."counterpartyKind"::text = $3 AND i."entryDate" <= $4::date AND abs(i."signedMinor") > u."used"
          ORDER BY i."entryDate", i."id" LIMIT ${ERP_FORECAST_ITEMS_MAX + 1}`,
        ctx.tenantId, bookId, side, asOfDay, RESERVING,
    );
    const kept = rows.slice(0, ERP_FORECAST_ITEMS_MAX);
    const due = await dueDaysOf(db, ctx, [...new Set(kept.map((r) => r.journalId))]);
    return {
        items: kept.map((r) => ({
            id: r.id, counterpartyId: r.partyId, currency: r.currency, day: due.get(r.journalId) ?? dateAsDay(r.entryDate),
            owedMinor: owedMinor(side, openSignedMinor(r.signedMinor, Number(r.used))), disputedMinor: Number(r.disputed), inPaymentsMinor: Number(r.inPayments),
        })),
        truncated: rows.length > ERP_FORECAST_ITEMS_MAX,
    };
}

/**
 * What is left to pay of each approved amount on the day: less what payments
 * hold, and less what a bank match had booked as paid by then. One withdrawn
 * since is still owed for what was paid of it after the day.
 */
async function readObligations(db: PrismaTx, ctx: RequestContext, bookId: string, asOfDay: string) {
    const rows = await db.$queryRawUnsafe<Array<{ id: string; kind: string; currency: string; dueDay: Date; left: bigint }>>(
        `SELECT o."id", o."obligationKind" AS "kind", o."currency", o."dueDay", l."left"
           FROM "ErpPaymentObligation" o
           CROSS JOIN LATERAL (
                SELECT coalesce(sum(n."amountMinor"), 0)::bigint AS "taken", coalesce(sum(n."amountMinor") FILTER (WHERE m."entryDay" > $4::date), 0)::bigint AS "since"
                  FROM "ErpPaymentInstruction" n LEFT JOIN "ErpBankMatch" m ON n."lineState" = 'SETTLED' AND m."id" = n."settledMatchId" AND m."tenantId" = $1
                 WHERE n."tenantId" = $1 AND n."obligationId" = o."id" AND (n."lineState" = ANY($3::text[]) OR n."lineState" = 'SETTLED')) t
           CROSS JOIN LATERAL (
                SELECT (CASE WHEN o."obligationStatus" = 'APPROVED' THEN o."amountMinor" - t."taken" + t."since" ELSE t."since" END)::bigint AS "left") l
          WHERE o."tenantId" = $1 AND o."bookId" = $2 AND o."obligationStatus" IN ('APPROVED', 'WITHDRAWN') AND l."left" > 0
          ORDER BY o."dueDay", o."id" LIMIT ${ERP_FORECAST_OBLIGATIONS_MAX + 1}`,
        ctx.tenantId, bookId, RESERVING, asOfDay,
    );
    return {
        obligations: rows.slice(0, ERP_FORECAST_OBLIGATIONS_MAX).map((r) => ({ id: r.id, kind: r.kind, currency: r.currency, day: dateAsDay(r.dueDay), amountMinor: Number(r.left) })),
        truncated: rows.length > ERP_FORECAST_OBLIGATIONS_MAX,
    };
}

/** The closing balance of each account's newest statement that ends on or before the day. */
async function readClosings(db: PrismaTx, ctx: RequestContext, bankAccountIds: readonly string[], asOfDay: string) {
    if (bankAccountIds.length === 0) return new Map<string, { closing: string; day: string }>();
    const rows = await db.$queryRawUnsafe<Array<{ bankAccountId: string; closingMinor: number; periodTo: Date }>>(
        `SELECT DISTINCT ON (s."bankAccountId") s."bankAccountId", s."closingMinor", s."periodTo" FROM "ErpBankStatement" s
          WHERE s."tenantId" = $1 AND s."bankAccountId" = ANY($2::text[]) AND s."periodTo" <= $3::date
          ORDER BY s."bankAccountId", s."periodTo" DESC, s."createdAt" DESC, s."id" DESC`,
        ctx.tenantId, [...bankAccountIds], asOfDay,
    );
    return new Map(rows.map((r) => [r.bankAccountId, { closing: minorAsText(r.closingMinor), day: dateAsDay(r.periodTo) }]));
}

export interface ErpCashForecastQuery {
    /** The first day; today in the book's time zone when absent. */
    asOf?: string;
    /** How many days, the first included. */
    days?: number;
}

export async function readErpCashForecast(ctx: RequestContext, bookId: string, query: ErpCashForecastQuery = {}) {
    await assertErpTreasury(ctx, 'view', 'ErpBook', bookId);
    const days = query.days ?? ERP_FORECAST_DAYS_DEFAULT;
    if (!Number.isInteger(days) || days < 1 || days > ERP_FORECAST_DAYS_MAX) cashInvalid('days', 'A forecast covers 1 to 120 days.');
    if (query.asOf !== undefined && !isCalendarDay(query.asOf)) cashInvalid('asOf', 'A day is YYYY-MM-DD.');
    const seesSalaries = mayReadPayrollPayments(ctx);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        // The parts are read one after another: a payment settled between two of
        // them would be counted twice or not at all, so nothing posts meanwhile.
        await lockErpBook(db, bookId);
        const { timeZone } = await db.erpBook.findFirstOrThrow({ where: { id: bookId, tenantId: ctx.tenantId }, select: { timeZone: true } });
        const today = dayInZone(new Date(), timeZone);
        const asOfDay = query.asOf ?? today;
        if (asOfDay > today) cashInvalid('asOf', 'A forecast begins today or earlier.', 'ERP_FORECAST_DAY_FUTURE');

        const { holdings, truncated } = await readHoldings(db, ctx, bookId);
        const actual = await postedBalances(db, ctx, bookId, holdings, asOfDay);
        const reservations = await readReservations(db, ctx, bookId);
        const closings = await readClosings(db, ctx, holdings.filter((h) => h.kind === 'BANK_ACCOUNT').map((h) => h.id), asOfDay);
        const receivables = await readItems(db, ctx, bookId, 'CUSTOMER', asOfDay);
        const payables = await readItems(db, ctx, bookId, 'SUPPLIER', asOfDay);
        const owing = await readObligations(db, ctx, bookId, asOfDay);
        const salaries = owing.obligations.filter((o) => o.kind === 'PAYROLL');
        const listed = seesSalaries ? owing.obligations : owing.obligations.filter((o) => o.kind !== 'PAYROLL');
        const oneSalaries = salariesAsOne(salaries);
        const labels = new Map(listed.length === 0 ? [] : (await db.erpPaymentObligation.findMany({
            where: { tenantId: ctx.tenantId, id: { in: listed.map((o) => o.id) } }, select: { id: true, obligationLabel: true }, take: listed.length,
        })).map((o) => [o.id, o.obligationLabel]));

        const reservedOf = new Map<string, number>();
        for (const r of reservations) reservedOf.set(r.holdingId, (reservedOf.get(r.holdingId) ?? 0) + r.amountMinor);
        const held = holdings.map((h) => ({ ...h, actualMinor: actual.get(h.ledgerAccountId) ?? 0, reservedMinor: reservedOf.get(h.id) ?? 0 }))
            .filter((h) => h.open || h.actualMinor !== 0 || h.reservedMinor !== 0);
        const plan = planCashForecast({
            asOfDay, days, holdings: held, reservations, receivables: receivables.items, payables: payables.items,
            obligations: seesSalaries ? owing.obligations : [...listed, ...oneSalaries],
        });
        const gaps: ErpForecastGap[] = [
            ...(receivables.truncated ? ['RECEIVABLES_TRUNCATED' as const] : []), ...(payables.truncated ? ['PAYABLES_TRUNCATED' as const] : []),
            ...(owing.truncated ? ['OBLIGATIONS_TRUNCATED' as const] : []), ...(truncated ? ['HOLDINGS_TRUNCATED' as const] : []),
        ];
        return {
            bookId, asOf: asOfDay, days, throughDay: dayAfter(asOfDay, days - 1), timeZone,
            /** False when a list was longer than a forecast reads: the figures leave the rest out. */
            complete: gaps.length === 0, gaps,
            holdings: held.map((h) => ({
                kind: h.kind, id: h.id, label: h.label, currency: h.currency, open: h.open,
                actual: minorAsText(h.actualMinor), reserved: minorAsText(h.reservedMinor), available: minorAsText(h.actualMinor - h.reservedMinor),
                statement: closings.get(h.id) ?? null,
            })),
            currencies: plan.map((c) => ({
                currency: c.currency, actual: minorAsText(c.actualMinor), reserved: minorAsText(c.reservedMinor), available: minorAsText(c.availableMinor),
                days: c.days.map((d) => ({
                    day: d.day, reservedOut: minorAsText(d.reservedOutMinor), forecastIn: minorAsText(d.forecastInMinor), forecastOut: minorAsText(d.forecastOutMinor), running: minorAsText(d.runningMinor),
                })),
                overdue: inOut(c.overdue), disputed: inOut(c.disputed), unusedCredit: inOut(c.unusedCredit),
                beyond: { ...inOut(c.beyond), reservedOut: minorAsText(c.beyond.reservedOutMinor) },
                lowest: { day: c.lowest.day, running: minorAsText(c.lowest.runningMinor) },
            })),
            /** Approved taxes, and salaries for a reader who may see them apart, less what payments already carry. */
            obligations: listed.map((o) => ({ id: o.id, kind: o.kind, label: labels.get(o.id) ?? '', currency: o.currency, day: o.day, amount: minorAsText(o.amountMinor) })),
            salaries: {
                withheld: !seesSalaries && salaries.length > 0,
                totals: oneSalaries.map((s) => ({ currency: s.currency, amount: minorAsText(s.amountMinor), ...(seesSalaries ? {} : { placedOn: s.day }) })),
            },
        };
    });
}
export type ErpCashForecastView = Awaited<ReturnType<typeof readErpCashForecast>>;

function inOut(v: InOut) {
    return { in: minorAsText(v.inMinor), out: minorAsText(v.outMinor) };
}
