/**
 * Leave balances and the year's payroll so far (Inflect Business P27.1).
 *
 * Payroll history is one encrypted row per employment and month, read under
 * `erp.payroll_view`. Its figures go into no plain column, refusal or audit
 * row, and its hash is keyed, because pay is few enough digits to guess.
 */
import type { RequestContext } from '@/app-layer/types';
import { canonicalJson } from '@/lib/canonical-json';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { dateAsDay, periodOfDay } from '@/lib/erp/books';
import { PAYROLL_FIGURES, sourceMinor, type PayrollContent } from '@/lib/erp/cutover/migration';
import { minorAsText } from '@/lib/erp/ledger';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { recordOpeningLeave } from '../../hr/leave';
import { assertPayrollView, openEmploymentWhere } from '../../hr/policy';
import { lockTaxBook } from '../../tax-support';
import { assertPackSignedInTx, heldFor, loadedAs, refusalCode, toEuroFrom, type KindLoader, type RowOutcome, type StagedRow } from '../migration-support';

/** The employments of this book the numbers name, as far as this person may see them. */
async function employmentsOf(db: PrismaTx, ctx: RequestContext, bookId: string, numbers: readonly string[]) {
    const rows = await db.erpEmployment.findMany({
        where: { tenantId: ctx.tenantId, bookId, employmentNumber: { in: [...new Set(numbers)] }, ...openEmploymentWhere(ctx) },
        select: { id: true, employmentNumber: true }, take: 5_000,
    });
    return new Map(rows.map((e) => [e.employmentNumber, e.id]));
}

export const loadLeave: KindLoader<'LEAVE_BALANCES'> = async (ctx, chunk) => {
    const found = await runInTenantContext(ctx, (db) => employmentsOf(db, ctx, chunk.pack.bookId, chunk.rows.map((r) => r.content.employmentNumber)));
    const out: RowOutcome[] = [];
    const done: Array<{ row: StagedRow<'LEAVE_BALANCES'>; employmentId: string }> = [];
    const seen = new Set<string>();
    for (const row of chunk.rows) {
        const employmentId = found.get(row.content.employmentNumber);
        if (!employmentId) { out.push(heldFor(row, 'ERP_MIGRATION_EMPLOYMENT_UNKNOWN')); continue; }
        if (seen.has(employmentId)) { out.push(heldFor(row, 'ERP_MIGRATION_RECORD_SHARED')); continue; }
        seen.add(employmentId);
        // Each balance is its own command, and saying the same balance again changes nothing.
        try {
            await recordOpeningLeave(ctx, employmentId, { openingDays: row.content.openingDays, asOf: row.content.asOf });
            done.push({ row, employmentId });
        } catch (err) { out.push(heldFor(row, refusalCode(err))); }
    }
    const entries = await runInTenantContext(ctx, (db) => db.erpLeaveEntry.findMany({
        where: { tenantId: ctx.tenantId, entryKind: 'OPENING', employmentId: { in: done.map((d) => d.employmentId) } }, select: { id: true, employmentId: true }, take: 1_000,
    }));
    const entryOf = new Map(entries.map((e) => [e.employmentId, e.id]));
    const taken = await runInTenantContext(ctx, (db) => db.erpMigrationRow.findMany({
        where: { tenantId: ctx.tenantId, partId: chunk.part.id, targetId: { in: entries.map((e) => e.id) } }, select: { targetId: true }, take: 1_000,
    }));
    const shared = new Set(taken.map((t) => t.targetId));
    return [...out, ...done.map(({ row, employmentId }) => {
        const entryId = entryOf.get(employmentId);
        return entryId && !shared.has(entryId) ? loadedAs(row, 'ErpLeaveEntry', entryId) : heldFor(row, 'ERP_MIGRATION_RECORD_SHARED');
    })];
};

/** One month as it is kept: what the former system said, and the same in euro, figure by figure. */
export function payrollHistoryOf(sourceCurrency: string, content: PayrollContent): { sourceCurrency: string; source: Record<string, string>; euro: Record<string, string> } {
    const toEuro = toEuroFrom(sourceCurrency);
    return {
        sourceCurrency, source: Object.fromEntries(PAYROLL_FIGURES.map((f) => [f, content[f]])),
        euro: Object.fromEntries(PAYROLL_FIGURES.map((f) => [f, minorAsText(toEuro(sourceMinor(content[f]) ?? BigInt(0)))])),
    };
}

export const payrollHistoryHash = (month: { employmentId: string; periodCode: string; historyFigures: string }): string =>
    keyedChangeDigest('erp-payroll-history/1', canonicalJson([month.employmentId, month.periodCode, month.historyFigures]));

export const loadPayrollHistory: KindLoader<'PAYROLL_YTD'> = async (ctx, chunk) => {
    await assertPayrollView(ctx, 'ErpMigrationPack', chunk.pack.id);
    const { pack } = chunk;
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, pack.bookId);
        await assertPackSignedInTx(db, ctx, pack.id);
        const found = await employmentsOf(db, ctx, pack.bookId, chunk.rows.map((r) => r.content.employmentNumber));
        const until = periodOfDay(dateAsDay(pack.cutoverDay));
        const held: RowOutcome[] = [];
        const months = chunk.rows.flatMap((row) => {
            const employmentId = found.get(row.content.employmentNumber);
            const code = !employmentId ? 'ERP_MIGRATION_EMPLOYMENT_UNKNOWN' : row.content.periodCode > until ? 'ERP_MIGRATION_PERIOD_AFTER_CUTOVER' : null;
            if (code !== null || !employmentId) { held.push(heldFor(row, code ?? 'ERP_MIGRATION_EMPLOYMENT_UNKNOWN')); return []; }
            const historyFigures = canonicalJson(payrollHistoryOf(pack.sourceCurrency, row.content));
            const month = { employmentId, periodCode: row.content.periodCode, historyFigures };
            return [{ tenantId: ctx.tenantId, bookId: pack.bookId, packId: pack.id, rowId: row.id, ...month, figuresHash: payrollHistoryHash(month), createdByUserId: ctx.userId as string }];
        });
        // A row brought before a crash is there already, and it is written once.
        if (months.length > 0) await db.erpPayrollHistoryMonth.createMany({ data: months, skipDuplicates: true });
        const kept = await db.erpPayrollHistoryMonth.findMany({ where: { tenantId: ctx.tenantId, rowId: { in: months.map((m) => m.rowId) } }, select: { id: true, rowId: true }, take: 1_000 });
        const byRow = new Map(kept.map((k) => [k.rowId, k.id]));
        const wanted = new Set(months.map((m) => m.rowId));
        return [...held, ...chunk.rows.filter((r) => wanted.has(r.id)).map((r) => {
            const id = byRow.get(r.id);
            return id ? loadedAs(r, 'ErpPayrollHistoryMonth', id) : heldFor(r, 'ERP_MIGRATION_RECORD_SHARED');
        })];
    });
};
