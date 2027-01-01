/**
 * The rates late interest between businesses is worked out at (Inflect
 * Business P31): the half-years Inflect carries, and the later ones a person
 * of the workspace read on the European Central Bank's page and recorded.
 *
 * A half-year Inflect carries is never recorded again, so one table decides
 * it. A recorded rate is never changed: a correction is a new revision, and
 * the newest revision is the one used. Nothing is fetched, and a half-year
 * without a rate stays without a figure everywhere (`lib/erp/late-interest.ts`).
 *
 * @module usecases/erp/late-interest-rates
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import {
    halfYearOf, hundredthsText, LATE_INTEREST_FIRST_DAY, LATE_INTEREST_POINTS, LATE_INTEREST_RATES, rateHundredths, type LateInterestRate,
} from '@/lib/erp/late-interest';
import { assertErp, assertErpPerson, holdsErpKey, isErpPerson } from './policy';
import { sofiaDay } from './tax-support';

/** The most recorded revisions one reading takes: two half-years a year, and their corrections. */
const RATE_ROWS_MAX = 500;
const SOURCE_MAX = 300;

function invalid(field: string, message: string): never {
    throw badRequest(message, { reason: 'ERP_FIELD_INVALID', field });
}

/** A page of the European Central Bank, and nothing else. */
function cleanSource(value: unknown): string {
    const text = typeof value === 'string' ? value.trim() : '';
    let url: URL | null = null;
    try {
        url = new URL(text);
    } catch {
        url = null;
    }
    const bank = url !== null && url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === ''
        && (url.hostname === 'ecb.europa.eu' || url.hostname.endsWith('.ecb.europa.eu'));
    if (!bank || text.length > SOURCE_MAX) invalid('source', 'The source is the address of a page of the European Central Bank (www.ecb.europa.eu), starting with https.');
    return text;
}

export interface KnownLateInterestRate extends LateInterestRate {
    /** Null for a rate Inflect carries. */
    revision: number | null;
    recordedByUserId: string | null;
}

/** Every half-year with a rate, newest first. A recorded half-year shows its newest revision. */
export async function lateInterestRatesInTx(db: PrismaTx, ctx: RequestContext): Promise<KnownLateInterestRate[]> {
    const rows = await db.erpLateInterestRate.findMany({
        where: { tenantId: ctx.tenantId }, orderBy: [{ fromDay: 'desc' }, { revision: 'desc' }], take: RATE_ROWS_MAX,
        select: { fromDay: true, revision: true, mainRate: true, rateSource: true, recordedByUserId: true, createdAt: true },
    });
    const known = new Map<string, KnownLateInterestRate>(LATE_INTEREST_RATES.map((r) => [r.fromDay, { ...r, revision: null, recordedByUserId: null }]));
    for (const r of rows) {
        const fromDay = dateAsDay(r.fromDay);
        if (known.has(fromDay)) continue;
        known.set(fromDay, {
            fromDay, mainRate: r.mainRate, source: r.rateSource, readOn: sofiaDay(r.createdAt), revision: r.revision, recordedByUserId: r.recordedByUserId,
        });
    }
    return [...known.values()].sort((a, b) => (a.fromDay < b.fromDay ? 1 : -1));
}

/** The rates a workspace's late interest is worked out at. */
export async function listErpLateInterestRates(ctx: RequestContext) {
    await assertErp(ctx, 'view', 'ErpLateInterestRate');
    return runInTenantContext(ctx, async (db) => ({
        points: LATE_INTEREST_POINTS,
        rates: await lateInterestRatesInTx(db, ctx),
        can: { record: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
    }));
}

/**
 * Record the rate of a half-year Inflect does not carry, as a person read it
 * on the bank's page. The same rate and page again change nothing; another
 * rate for the same half-year is the next revision.
 */
export async function recordErpLateInterestRate(ctx: RequestContext, input: { fromDay: string; mainRate: string; source: string }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpLateInterestRate');
    const fromDay = input.fromDay;
    if (!isCalendarDay(fromDay) || halfYearOf(fromDay) !== fromDay) invalid('fromDay', 'A half-year starts on 1 January or 1 July.');
    if (fromDay < LATE_INTEREST_FIRST_DAY) invalid('fromDay', 'Late interest is worked out from 2026 on.');
    if (fromDay > sofiaDay(now)) invalid('fromDay', 'The rate of a half-year is known only once the half-year has begun.');
    const hundredths = rateHundredths(input.mainRate);
    if (hundredths === null) invalid('mainRate', 'A rate is percent with at most two decimals, such as 2.15.');
    const source = cleanSource(input.source);
    if (LATE_INTEREST_RATES.some((r) => r.fromDay === fromDay)) {
        throw new ConflictError('Inflect already has the rate of this half-year.', { reason: 'ERP_LATE_RATE_KNOWN', fromDay });
    }
    const mainRate = hundredthsText(hundredths);
    return runInTenantContext(ctx, async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-late-interest-rate:${ctx.tenantId}:${fromDay}`);
        const last = await db.erpLateInterestRate.findFirst({
            where: { tenantId: ctx.tenantId, fromDay: dayAsDate(fromDay) }, orderBy: { revision: 'desc' }, select: { id: true, revision: true, mainRate: true, rateSource: true },
        });
        if (last && last.mainRate === mainRate && last.rateSource === source) {
            return { id: last.id, fromDay, mainRate, source, revision: last.revision, unchanged: true };
        }
        const revision = (last?.revision ?? 0) + 1;
        const row = await db.erpLateInterestRate.create({
            data: { tenantId: ctx.tenantId, fromDay: dayAsDate(fromDay), revision, mainRate, rateSource: source, recordedByUserId: ctx.userId },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_LATE_INTEREST_RATE_RECORDED', entityType: 'ErpLateInterestRate', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_late_interest_rate_recorded', fromDay, mainRate, revision },
        });
        return { id: row.id, fromDay, mainRate, source, revision, unchanged: false };
    });
}
