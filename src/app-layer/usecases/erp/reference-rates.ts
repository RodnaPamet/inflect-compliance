/**
 * The European Central Bank's rates in ERP (Inflect Business P30.2): read the
 * published file, and propose the rate a document's VAT base is converted at.
 *
 * The file is the same for everybody and its rates belong to no workspace, so
 * one reading serves all. Nothing about who asked, which currency or which
 * document leaves. A proposal is never written on a document by itself: the
 * bill's approver takes it or types another, and the bill keeps which it was.
 *
 * @module usecases/erp/reference-rates
 */
import { createHash } from 'node:crypto';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { addDays } from '@/lib/erp/sales';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { proposeRate, RATE_MAX_AGE_DAYS, type RateProposal } from '@/lib/erp/checks/ecb-rates';
import { readEcbRates } from '@/lib/erp/checks/ecb-client';
import { ERP_ECB_RATES_ACTIVE } from '@/lib/erp/checks/lookup-brake';
import { assertErp, assertErpPerson, holdsErpKey, isErpPerson } from './policy';

const PUBLISHER = 'ECB';
/** The bank is asked again no sooner than this after a reading that failed or is still out. */
const READ_AGAIN_AFTER_MS = 2 * 60_000;

const cleanCurrency = (value: unknown): string => {
    if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) throw badRequest('A currency is three capital letters.', { reason: 'ERP_FIELD_INVALID', field: 'currency' });
    return value;
};

async function lastReading(db: PrismaTx) {
    return db.erpReferenceRateRead.findFirst({ where: { publisher: PUBLISHER, outcome: 'READ' }, orderBy: { requestedAt: 'desc' }, select: { requestedAt: true, latestDay: true } });
}

/** The rate proposed for a day, with the day it was published. Null when none is held near enough. */
export async function getErpRateProposal(ctx: RequestContext, query: { currency: string; day: string }, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpReferenceRate');
    const currency = cleanCurrency(query.currency);
    if (!isCalendarDay(query.day)) throw badRequest('A day is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'day' });
    return runInTenantContext(ctx, async (db) => {
        const reading = await lastReading(db);
        const rates = await db.erpReferenceRate.findMany({
            where: { publisher: PUBLISHER, currency, rateDay: { lte: dayAsDate(query.day), gte: dayAsDate(addDays(query.day, -RATE_MAX_AGE_DAYS)) } },
            orderBy: { rateDay: 'desc' }, take: 1, select: { rateDay: true, unitsPerEuro: true },
        });
        const proposal: RateProposal | null = proposeRate(
            rates.map((r) => ({ currency, day: dateAsDay(r.rateDay), unitsPerEuro: r.unitsPerEuro })), currency, query.day, reading?.requestedAt ?? null, now,
        );
        return { proposal, readAt: reading?.requestedAt ?? null, can: { read: ERP_ECB_RATES_ACTIVE && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') } };
    });
}

/** Whether a rate is one the bank published on that day, as Inflect holds it. */
export async function isPublishedRateInTx(db: PrismaTx, currency: string, rateDay: string, unitsPerEuro: string): Promise<boolean> {
    return (await db.erpReferenceRate.count({ where: { publisher: PUBLISHER, currency, rateDay: dayAsDate(rateDay), unitsPerEuro } })) > 0;
}

/** Read the bank's file now. The first reading of a day's rate stands; a later file that says otherwise is counted, not taken. */
export async function readErpReferenceRates(ctx: RequestContext, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpReferenceRate');
    if (!ERP_ECB_RATES_ACTIVE) throw new ConflictError('Reading the European Central Bank\'s rates is switched off. Type the rate and its day.', { reason: 'ERP_ECB_RATES_OFF' });
    const readId = await runInTenantContext(ctx, async (db) => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('erp-reference-rates'))`;
        const last = await db.erpReferenceRateRead.findFirst({ where: { publisher: PUBLISHER }, orderBy: { requestedAt: 'desc' }, select: { requestedAt: true, outcome: true } });
        if (last && now.getTime() - last.requestedAt.getTime() < READ_AGAIN_AFTER_MS) {
            throw new ConflictError('The rates were asked for a moment ago. Wait two minutes.', { reason: 'ERP_ECB_RATES_JUST_READ', outcome: last.outcome });
        }
        return (await db.erpReferenceRateRead.create({ data: { publisher: PUBLISHER, requestedAt: now }, select: { id: true } })).id;
    });

    // Outside every transaction: the bank may take its time.
    const answer = await readEcbRates();
    return runInTenantContext(ctx, async (db) => {
        if (!answer.ok) {
            await db.erpReferenceRateRead.update({ where: { id: readId }, data: { settledAt: new Date(), outcome: 'FAILED', failureCode: answer.code } });
            return { outcome: 'FAILED' as const, failureCode: answer.code, latestDay: null, changed: 0 };
        }
        const days = answer.rates.map((r) => r.day).sort();
        const [earliestDay, latestDay] = [days[0], days[days.length - 1]];
        const held = new Map((await db.erpReferenceRate.findMany({
            where: { publisher: PUBLISHER, rateDay: { gte: dayAsDate(earliestDay), lte: dayAsDate(latestDay) } }, take: 20_000, select: { currency: true, rateDay: true, unitsPerEuro: true },
        })).map((r) => [`${dateAsDay(r.rateDay)}|${r.currency}`, r.unitsPerEuro]));
        const fresh = answer.rates.filter((r) => !held.has(`${r.day}|${r.currency}`));
        if (fresh.length > 0) {
            await db.erpReferenceRate.createMany({ data: fresh.map((r) => ({ publisher: PUBLISHER, currency: r.currency, rateDay: dayAsDate(r.day), unitsPerEuro: r.unitsPerEuro, readId })), skipDuplicates: true });
        }
        await db.erpReferenceRateRead.update({
            where: { id: readId },
            data: {
                settledAt: new Date(), outcome: 'READ', earliestDay: dayAsDate(earliestDay), latestDay: dayAsDate(latestDay), rateCount: answer.rates.length,
                contentHash: createHash('sha256').update(answer.text, 'utf8').digest('hex'),
            },
        });
        const changed = answer.rates.filter((r) => (held.get(`${r.day}|${r.currency}`) ?? r.unitsPerEuro) !== r.unitsPerEuro).length;
        return { outcome: 'READ' as const, failureCode: null, latestDay, changed };
    });
}
