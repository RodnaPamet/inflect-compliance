/**
 * One month kept in the former system and in ERP side by side, in a rehearsal
 * workspace (Inflect Business P27.2): opening it, reading how far it is, and
 * giving it up. The checks are in `parallel-checks.ts`, the sign-off and the
 * certificate in `parallel-certificate.ts`.
 *
 * What has to be compared is worked out from the book each time it is asked:
 * payroll once somebody is employed in the month, stock once the book has a
 * warehouse, VAT once the company has a number or its policy says registered. So a book that grows into an
 * area before the sign-off has to compare it too.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import {
    isPayrollCheck, PARALLEL_ABANDON_CODES, parallelGaps, parallelScope, type ParallelCheckKind, type ParallelLatestCheck, type ParallelRunStatus,
} from '@/lib/erp/cutover/parallel';
import { approvedAloneInTx } from '../close/approver';
import { readProvisionalCloseInTx } from '../close/snapshot';
import { assertVersion, commandReused } from '../close/support';
import { monthHasPayRunInTx } from '../close/sources/payroll';
import { registeredInMonth } from '../close/sources/vat';
import { employedInMonth } from '../hr/payroll/inputs';
import {
    assertErp, assertErpCommandId, assertErpPerson, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, mayReadPayrollPayments,
} from '../policy';
import { cleanPeriodCode, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { isErpRehearsalInTx } from './authority';

export const parallelRunSelect = {
    id: true, bookId: true, periodId: true, periodCode: true, runStatus: true, formerSystemLabel: true, openedByUserId: true, signedOffByUserId: true, signedOffAt: true,
    approvedAlone: true, certificateHash: true, abandonedAt: true, createKey: true, version: true, createdAt: true,
} satisfies Prisma.ErpParallelRunSelect;
export type ParallelRunRow = Prisma.ErpParallelRunGetPayload<{ select: typeof parallelRunSelect }>;

export function parallelRunView({ createKey: _key, ...run }: ParallelRunRow) {
    return { ...run, runStatus: run.runStatus as ParallelRunStatus };
}

/** The checks one run keeps, every revision of them. */
export const PARALLEL_CHECKS_MAX = 500;

export const parallelAudit = (event: string, run: Pick<ParallelRunRow, 'bookId' | 'periodCode'>, more: Record<string, unknown> = {}) =>
    ({ category: 'custom' as const, event, bookId: run.bookId, periodCode: run.periodCode, ...more });

/** A month is run side by side only where nothing can leave. */
export async function assertRehearsalInTx(db: PrismaTx, ctx: RequestContext): Promise<void> {
    if (!(await isErpRehearsalInTx(db, ctx.tenantId))) {
        throw new ConflictError('A month runs beside the former system only in a rehearsal workspace.', { reason: 'ERP_PARALLEL_NEEDS_REHEARSAL' });
    }
}

export async function readParallelRunInTx(db: PrismaTx, ctx: RequestContext, runId: string): Promise<ParallelRunRow> {
    const run = isErpRecordId(runId) ? await db.erpParallelRun.findFirst({ where: { id: runId, tenantId: ctx.tenantId }, select: parallelRunSelect }) : null;
    if (!run) throw notFound('Parallel month not found.');
    return run;
}

/** The run again under its book's lock. */
export async function lockParallelRunInTx(db: PrismaTx, ctx: RequestContext, runId: string): Promise<ParallelRunRow> {
    const { bookId } = await readParallelRunInTx(db, ctx, runId);
    await lockTaxBook(db, bookId);
    return readParallelRunInTx(db, ctx, runId);
}

export function assertParallelOpen(run: Pick<ParallelRunRow, 'runStatus'>): void {
    if (run.runStatus !== 'OPEN') throw new ConflictError('This parallel month is finished.', { reason: 'ERP_PARALLEL_RUN_FINISHED', runStatus: run.runStatus });
}

/** What the month has to compare, read from the book as it is now. */
export async function parallelScopeInTx(db: PrismaTx, tenantId: string, run: Pick<ParallelRunRow, 'bookId' | 'periodId' | 'periodCode'>): Promise<ParallelCheckKind[]> {
    const { bookId, periodCode } = run;
    const [period, book] = [
        await db.erpFiscalPeriod.findFirst({ where: { id: run.periodId, tenantId, bookId }, select: { startsOn: true, endsOn: true } }),
        await db.erpBook.findFirst({ where: { id: bookId, tenantId }, select: { vatNumber: true } }),
    ];
    if (!period || !book) throw notFound('Period not found.');
    const month = employedInMonth({ startsOn: dateAsDay(period.startsOn), endsOn: dateAsDay(period.endsOn) });
    const employs = (await db.erpEmployment.findFirst({ where: { tenantId, bookId, ...month }, select: { id: true } })) !== null
        || (await monthHasPayRunInTx(db, { tenantId, bookId, periodCode, ...period }));
    const warehouse = await db.erpWarehouseBook.findFirst({ where: { tenantId, bookId }, select: { id: true } });
    // The close asks for a return where the policy says registered, number or not, so either one puts VAT in the month.
    const vat = book.vatNumber !== null || (await registeredInMonth(db, { tenantId, bookId, ...period }));
    return parallelScope({ payroll: employs, stock: warehouse !== null, vat });
}

const checkSelect = {
    id: true, checkKind: true, revision: true, formerFiguresJson: true, erpFiguresJson: true, checkResult: true, contentHash: true, evidenceReference: true,
    recordedByUserId: true, createdAt: true,
} satisfies Prisma.ErpParallelCheckSelect;
export type ParallelCheckRow = Prisma.ErpParallelCheckGetPayload<{ select: typeof checkSelect }>;

const varianceSelect = {
    id: true, checkId: true, lineCode: true, formerAmount: true, erpAmount: true, differenceAmount: true, varianceStatus: true, causeCode: true,
    evidenceReference: true, explainedByUserId: true, explainedAt: true, version: true,
} satisfies Prisma.ErpParallelVarianceSelect;
export type ParallelVarianceRow = Prisma.ErpParallelVarianceGetPayload<{ select: typeof varianceSelect }>;
export { varianceSelect as parallelVarianceSelect };

/** More differences than every kind of check could have. */
const VARIANCES_MAX = 30_000;

/** The newest check of each kind with its differences. Earlier revisions stay and say nothing any more. */
export async function latestParallelChecksInTx(db: PrismaTx, tenantId: string, runId: string) {
    const rows = await db.erpParallelCheck.findMany({ where: { tenantId, runId }, orderBy: [{ checkKind: 'asc' }, { revision: 'desc' }], distinct: ['checkKind'], select: checkSelect, take: 20 });
    const variances = await db.erpParallelVariance.findMany({
        where: { tenantId, runId, checkId: { in: rows.map((r) => r.id) } }, orderBy: [{ checkId: 'asc' }, { lineCode: 'asc' }], select: varianceSelect, take: VARIANCES_MAX,
    });
    return rows.map((r) => ({ ...r, variances: variances.filter((v) => v.checkId === r.id) }));
}
export type LatestParallelCheck = Awaited<ReturnType<typeof latestParallelChecksInTx>>[number];

export function latestFactOf(c: LatestParallelCheck): ParallelLatestCheck {
    const erp = c.erpFiguresJson as { payRunId?: string };
    return {
        checkKind: c.checkKind as ParallelCheckKind, recordedByUserId: c.recordedByUserId, payRunId: erp.payRunId ?? null,
        openDifferences: c.variances.filter((v) => v.varianceStatus === 'OPEN').length,
    };
}

/** Everybody who opened the month, checked any revision of it or explained a difference. */
export async function parallelPreparersInTx(db: PrismaTx, run: Pick<ParallelRunRow, 'id' | 'openedByUserId'>, tenantId: string): Promise<string[]> {
    const checked = await db.erpParallelCheck.findMany({ where: { tenantId, runId: run.id }, distinct: ['recordedByUserId'], select: { recordedByUserId: true }, take: PARALLEL_CHECKS_MAX });
    const explained = await db.erpParallelVariance.findMany({
        where: { tenantId, runId: run.id, explainedByUserId: { not: null } }, distinct: ['explainedByUserId'], select: { explainedByUserId: true }, take: PARALLEL_CHECKS_MAX,
    });
    return [run.openedByUserId, ...checked.map((c) => c.recordedByUserId), ...explained.map((v) => v.explainedByUserId as string)];
}

// ─── Reading ──────────────────────────────────────────────────────────────

/**
 * What the reader may do with the month now, by the checks the commands make.
 * Whether ERP's records moved since a check is found only when it is signed.
 */
async function parallelStandingInTx(db: PrismaTx, ctx: RequestContext, run: ParallelRunRow, scope: readonly ParallelCheckKind[], ready: boolean) {
    const open = run.runStatus === 'OPEN';
    const manages = open && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
    const signs = open && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
    const seesPay = mayReadPayrollPayments(ctx);
    const explain = manages ? scope.filter((k) => !isPayrollCheck(k) || seesPay) : [];
    const alone = signs ? await approvedAloneInTx(db, ctx, run.bookId, ...(await parallelPreparersInTx(db, run, ctx.tenantId))) : false;
    const monthLocked = (await readProvisionalCloseInTx(db, ctx.tenantId, run.bookId, run.periodCode))?.closeStatus === 'LOCKED';
    return {
        monthLocked,
        /** The reader prepared a part of the month, so somebody else signs it. */
        needsAnother: alone === null,
        /** The reader would sign what they prepared, which the book allows. */
        signsAlone: alone === true,
        can: {
            record: explain.filter((k) => k !== 'BANK' || ctx.appPermissions?.erp?.bank_view === true), explain, abandon: manages,
            signOff: signs && alone !== null && ready && monthLocked,
        },
    };
}

/** A later month's pay runs are compared too, but not years of them. */
const PAY_RUNS_OFFERED = 24;

/** The approved regular pay runs a second payroll comparison can be about, the newest first. No figure of any. */
async function secondPayRunsInTx(db: PrismaTx, tenantId: string, bookId: string) {
    return db.erpPayRun.findMany({
        where: { tenantId, bookId, runKind: 'REGULAR', runStatus: 'APPROVED' }, orderBy: { runNumber: 'desc' }, select: { id: true, runNumber: true, periodCode: true }, take: PAY_RUNS_OFFERED,
    });
}

export async function getErpParallelRun(ctx: RequestContext, runId: string) {
    await assertErp(ctx, 'view', 'ErpParallelRun', runId);
    return runInTenantContext(ctx, async (db) => {
        const run = await readParallelRunInTx(db, ctx, runId);
        const scope = await parallelScopeInTx(db, ctx.tenantId, run);
        const checks = await latestParallelChecksInTx(db, ctx.tenantId, run.id);
        const gaps = parallelGaps(scope, checks.map(latestFactOf));
        const ready = gaps.missing.length === 0 && gaps.unexplained.length === 0 && !gaps.secondNotSeparate;
        const standing = await parallelStandingInTx(db, ctx, run, scope, ready);
        // Only for whoever may make that comparison, which takes the right to pay.
        const payRuns = standing.can.record.includes('PAYROLL_SECOND') ? await secondPayRunsInTx(db, ctx.tenantId, run.bookId) : [];
        return { run: parallelRunView(run), scope, checks, gaps, payRuns, ...standing };
    });
}
export type ErpParallelRunDetail = Awaited<ReturnType<typeof getErpParallelRun>>;

export async function listErpParallelRuns(ctx: RequestContext, query: { bookId: string; limit?: number }) {
    await assertErp(ctx, 'view', 'ErpParallelRun', query.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const rows = await db.erpParallelRun.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: [{ periodCode: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: erpPageSize(query.limit), select: parallelRunSelect,
        });
        const rehearsal = await isErpRehearsalInTx(db, ctx.tenantId);
        return { bookId: book.id, rehearsal, runs: rows.map(parallelRunView), can: { open: rehearsal && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') } };
    });
}

// ─── Opening and giving up ────────────────────────────────────────────────

export async function openErpParallelRun(ctx: RequestContext, input: { bookId: string; periodCode: string; formerSystemLabel: string; commandId: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpParallelRun', input.bookId);
    const createKey = assertErpCommandId(input.commandId);
    const periodCode = cleanPeriodCode(input.periodCode);
    const formerSystemLabel = cleanTaxRef(input.formerSystemLabel, 'formerSystemLabel');
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpParallelRun.findFirst({ where: { tenantId: ctx.tenantId, createKey }, select: parallelRunSelect });
        if (before) {
            const same = before.bookId === book.id && before.periodCode === periodCode && before.formerSystemLabel === formerSystemLabel && before.openedByUserId === ctx.userId;
            return same ? { ...parallelRunView(before), replayed: true } : commandReused();
        }
        await assertRehearsalInTx(db, ctx);
        const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, periodCode }, select: { id: true } });
        if (!period) throw notFound('Period not found.');
        const other = await db.erpParallelRun.findFirst({ where: { tenantId: ctx.tenantId, periodId: period.id, runStatus: { not: 'ABANDONED' } }, select: { id: true } });
        if (other) throw new ConflictError('This month already runs beside the former system.', { reason: 'ERP_PARALLEL_RUN_EXISTS', runId: other.id });
        const run = await db.erpParallelRun.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, periodId: period.id, periodCode, formerSystemLabel, openedByUserId: ctx.userId as string, createKey }, select: parallelRunSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_PARALLEL_RUN_OPENED', entityType: 'ErpParallelRun', entityId: run.id, detailsJson: parallelAudit('erp_parallel_run_opened', run) });
        return { ...parallelRunView(run), replayed: false };
    });
}

/** Give a month up. It keeps its checks, certifies nothing, and leaves room for another run of the month. */
export async function abandonErpParallelRun(ctx: RequestContext, runId: string, input: { expectedVersion: number; abandonCode: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpParallelRun', runId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const abandonCode = oneOf(input.abandonCode, PARALLEL_ABANDON_CODES, 'abandonCode');
    return runInTenantContext(ctx, async (db) => {
        const run = await lockParallelRunInTx(db, ctx, runId);
        if (run.runStatus === 'ABANDONED' && run.version === expectedVersion + 1) return { ...parallelRunView(run), replayed: true };
        assertParallelOpen(run);
        if (run.version !== expectedVersion) throw erpStaleVersion('parallel month', parallelRunView(run));
        const after = await db.erpParallelRun.update({
            where: { id: run.id }, data: { runStatus: 'ABANDONED', abandonedAt: new Date(), version: run.version + 1 }, select: parallelRunSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_PARALLEL_RUN_ABANDONED', entityType: 'ErpParallelRun', entityId: run.id, detailsJson: parallelAudit('erp_parallel_run_abandoned', run, { abandonCode }) });
        return { ...parallelRunView(after), replayed: false };
    });
}
