/**
 * The filing calendar of a book for one year (Inflect Business P19): what is
 * expected, when it is due, how it stands, who answers for it and the one
 * thing to do next.
 *
 * It reads and writes nothing. VAT returns and VIES statements are listed
 * from their own packages (P17), so one page shows every deadline, but each
 * stays with its own service.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, periodBounds } from '@/lib/erp/books';
import { owedDespiteRegister, type FilingNextStep } from '@/lib/erp/filing/attempt-rules';
import type { FilingDeadline } from '@/lib/erp/filing/calendar';
import { FILING_FIRST_YEAR, FILING_LAST_YEAR, type ErpDatasetKind, type ErpPacketService, type ErpScopeDecision } from '@/lib/erp/filing/contract';
import { expectedFilings, monthsOf } from '@/lib/erp/filing/register-rules';
import { taxDeadline } from '@/lib/erp/vat/deadline';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { assertErp, holdsErpKey, isErpPerson } from '../policy';
import { changedReturnsInTx, viesStandingsInTx } from '../tax-standing';
import { readTaxBook, sofiaDay } from '../tax-support';
import type { attemptView } from './attempt-support';
import { acceptedMonthlyFilesInTx, standingsInTx, type PacketStanding } from './standing';
import { escapeLike } from '@/lib/db/like-text';

export interface FilingCalendarRow {
    readonly service: ErpPacketService | 'VAT_RETURN' | 'VIES_RETURN';
    readonly datasetKind: ErpDatasetKind | null;
    readonly periodLabel: string;
    /** Whether it is owed, as people decided it. A VAT return follows the book's registration. */
    readonly position: ErpScopeDecision | 'UNDECIDED';
    readonly nominalDay: string | null;
    /** Null only while nobody has said by when НАП wants a file it asked for. */
    readonly dueDay: string | null;
    readonly moved: boolean;
    readonly filing: { readonly id: string; readonly status: string; readonly deadline: string; readonly filingReference: string | null; readonly version: number } | null;
    readonly packet: PacketStanding | null;
    readonly taxPackage: { readonly id: string; readonly revision: number; readonly packageStatus: string } | null;
    readonly attempt: ReturnType<typeof attemptView> | null;
    readonly ownerUserId: string | null;
    /** By when a refused filing is replaced. */
    readonly correctionDueDay: string | null;
    readonly settled: boolean;
    /** Filed, and the month holds something else since. Whether it is filed again is for a person to decide. */
    readonly changedSinceFiled: boolean;
    readonly overdue: boolean;
    readonly nextStep: FilingNextStep;
}

type FilingRef = NonNullable<FilingCalendarRow['filing']>;
const DONE = ['FILED', 'NOT_REQUIRED'];

function dates(deadline: FilingDeadline | null, filing: FilingRef | null) {
    return deadline ? { nominalDay: deadline.nominalDay, dueDay: deadline.dueDay, moved: deadline.moved } : { nominalDay: null, dueDay: filing?.deadline ?? null, moved: false };
}

export async function getErpFilingCalendar(ctx: RequestContext, query: { bookId: string; year: number }, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpFilingObligation', query.bookId);
    const { year } = query;
    if (!Number.isInteger(year) || year < FILING_FIRST_YEAR || year > FILING_LAST_YEAR) throw badRequest('Deadlines are known for the years 2000 to 2098.', { reason: 'ERP_FIELD_INVALID', field: 'year' });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const where = { tenantId: ctx.tenantId, bookId: book.id };
        const today = sofiaDay(now);
        const mayFile = isErpPerson(ctx) && holdsErpKey(ctx, 'filings_manage');
        const first = await db.erpFiscalPeriod.findFirst({ where, orderBy: { startsOn: 'asc' }, select: { startsOn: true } });
        const filings = await db.erpFilingObligation.findMany({
            where: { ...where, periodLabel: { startsWith: escapeLike(String(year)) } }, orderBy: [{ deadline: 'asc' }, { id: 'asc' }], take: 500,
            select: { id: true, service: true, periodLabel: true, deadline: true, status: true, filingReference: true, version: true },
        });
        const filingOf = new Map<string, FilingRef>(filings.map((f) => [
            `${f.service}|${f.periodLabel}`, { id: f.id, status: f.status, deadline: dateAsDay(f.deadline), filingReference: f.filingReference, version: f.version },
        ]));
        const asked = await db.erpFilingPacket.findMany({
            where: { ...where, filingService: 'SAF_T', datasetKind: 'ON_DEMAND', periodLabel: { startsWith: escapeLike(String(year)) } }, distinct: ['periodLabel'], orderBy: { periodLabel: 'asc' }, take: 200,
            select: { periodLabel: true },
        });
        const onDemand = [...asked.map((p) => p.periodLabel), ...filings.filter((f) => f.service === 'SAF_T' && f.periodLabel.includes('..')).map((f) => f.periodLabel)];
        const expected = expectedFilings(year, first ? dateAsDay(first.startsOn) : null, onDemand);
        const standing = await standingsInTx(db, ctx, book.id, [...new Set(expected.map((e) => e.periodLabel))], now);
        const filesChanged = new Set((await acceptedMonthlyFilesInTx(db, ctx.tenantId, book.id, monthsOf(year))).filter((f) => f.booksChanged).map((f) => f.periodLabel));
        const rows: FilingCalendarRow[] = expected.map((e) => {
            const { position, packet, attempt, correctionDueDay, nextStep } = standing(e.service, e.periodLabel);
            const filing = filingOf.get(`${e.service}|${e.periodLabel}`) ?? null;
            const due = dates(e.deadline, filing);
            const owedAgain = owedDespiteRegister(filing?.status, position);
            const settled = position === 'OUT_OF_SCOPE' || (!owedAgain && filing !== null && DONE.includes(filing.status) && correctionDueDay === null);
            const changedSinceFiled = e.service === 'SAF_T' && e.datasetKind === 'MONTHLY' && filesChanged.has(e.periodLabel);
            const by = correctionDueDay ?? due.dueDay;
            return {
                service: e.service, datasetKind: e.datasetKind, periodLabel: e.periodLabel, position, ...due, filing, packet, taxPackage: null, attempt, ownerUserId: attempt?.ownerUserId ?? null,
                correctionDueDay, settled, changedSinceFiled, overdue: position === 'IN_SCOPE' && !settled && by !== null && by < today,
                nextStep: owedAgain ? 'REOPEN_FILING' : filing?.status === 'NOT_REQUIRED' ? 'NONE' : settled && changedSinceFiled && nextStep === 'NONE' ? 'CHECK_CHANGED' : nextStep,
            };
        });

        const policies = await db.erpAccountingPolicy.findMany({
            where: { ...where, status: 'APPROVED', effectiveFrom: { lte: dayAsDate(`${year}-12-31`) } }, orderBy: { effectiveFrom: 'desc' }, take: 100, select: { effectiveFrom: true, vatStatus: true },
        });
        const packages = await db.erpTaxPackage.findMany({
            where: { ...where, periodCode: { startsWith: escapeLike(String(year)) }, packageStatus: { notIn: ['INVALIDATED', 'WITHDRAWN'] } }, orderBy: { revision: 'desc' },
            distinct: ['taxService', 'periodCode'], take: 100, select: { id: true, taxService: true, periodCode: true, revision: true, packageStatus: true },
        });
        const vies = await viesStandingsInTx(db, where, monthsOf(year));
        const returnsChanged = await changedReturnsInTx(db, where, monthsOf(year));
        for (const month of monthsOf(year)) {
            const bounds = periodBounds(month);
            if (first && dayAsDate(bounds.endsOn) < first.startsOn) continue;
            const registered = policies.find((p) => p.effectiveFrom <= dayAsDate(bounds.endsOn))?.vatStatus === 'REGISTERED';
            const ruleset = rulesetForPeriod(month);
            for (const service of ['VAT_RETURN', 'VIES_RETURN'] as const) {
                const filing = filingOf.get(`${service}|${month}`) ?? null;
                const pack = packages.find((p) => p.taxService === service && p.periodCode === month) ?? null;
                // A VIES statement is owed for the month's supplies, by a book that is registered: no other can prepare one.
                const expected = registered && (service === 'VAT_RETURN' || vies.get(month)?.required === true);
                if (!filing && !pack && !expected) continue;
                const due = dates(ruleset ? taxDeadline(ruleset, month) : null, filing);
                const settled = (filing !== null && DONE.includes(filing.status)) || pack?.packageStatus === 'ACCEPTED';
                const changedSinceFiled = service === 'VAT_RETURN' ? returnsChanged.has(month) : vies.get(month)?.changedSinceFiled === true;
                rows.push({
                    service, datasetKind: null, periodLabel: month, position: 'IN_SCOPE', ...due, filing, packet: null, attempt: null, ownerUserId: null, correctionDueDay: null, settled, changedSinceFiled,
                    taxPackage: pack ? { id: pack.id, revision: pack.revision, packageStatus: pack.packageStatus } : null, overdue: !settled && due.dueDay !== null && due.dueDay < today,
                    nextStep: settled ? (changedSinceFiled ? 'CHECK_CHANGED' : 'NONE') : bounds.endsOn < today ? 'USE_TAX_PACKAGES' : 'WAIT_FOR_PERIOD_END',
                });
            }
        }
        rows.sort((a, b) => (a.dueDay ?? '9999').localeCompare(b.dueDay ?? '9999') || a.service.localeCompare(b.service) || a.periodLabel.localeCompare(b.periodLabel));
        return { bookId: book.id, year, today, rows, can: { prepareAttempt: mayFile, reopenFiling: mayFile } };
    });
}
