/**
 * P27.1 — LEAVE AND PAYROLL HISTORY BROUGHT INTO ERP (Inflect Business),
 * against the real database: a balance becomes an opening leave entry, a month
 * of pay an encrypted row, and what people were paid is found nowhere else.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { clearErpTables, loadKind, openMigrationBook, partOf, signPack, sourceRows, stagePack, type SourceBooks } from '../helpers/erp-migration-fixture';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { loadPayrollHistory } from '@/app-layer/usecases/erp/cutover/migration-kinds/people';
import { readPack, readParts, readStagedRows } from '@/app-layer/usecases/erp/cutover/migration-support';
import { acceptErpMigrationPack, readErpMigrationReading } from '@/app-layer/usecases/erp/cutover/migration-accept';
import { loadErpMigrationPart, setAsideErpMigrationRow } from '@/app-layer/usecases/erp/cutover/migration-load';
import { getErpMigrationPack, listErpMigrationRows, previewErpMigrationManifest, stageErpMigrationRows, withdrawErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-packs';

jest.setTimeout(300_000);

const prisma: PrismaClient = prismaTestClient();
let hr: HrWorkspace;
let preparer: RequestContext;
let approver: RequestContext;
/** Holds every ERP key of an owner but was not given the payroll one. */
let unpaid: RequestContext;
let numbers: string[];
let firstEmploymentId: string;
let packId: string;

/** Figures no other row of the workspace can hold by chance. */
const GROSS = ['7313.57', '6424.68'];
const month = (employmentNumber: string, periodCode: string, gross: string) => ({
    employmentNumber, periodCode, gross, insurableIncome: gross, employeeInsurance: '611.13', taxableIncome: '5511.17', incomeTax: '551.12', netPay: '4911.19', employerInsurance: '911.23',
});
const FIGURES = [...GROSS, '611.13', '5511.17', '551.12', '4911.19', '911.23'];
// Without the point only where a hash cannot hold it by chance.
const digits = [...FIGURES, ...GROSS.map((g) => g.replace('.', ''))];
const history = () => prisma.erpPayrollHistoryMonth.count({ where: { tenantId: hr.tenantId } });

beforeAll(async () => {
    hr = await openHrWorkspace(prisma, 'mig');
    preparer = await hr.ctxOf(await hr.addMember('prep', 'OWNER', ['erp.payroll_view']));
    approver = await hr.ctxOf(await hr.addMember('appr', 'OWNER', ['erp.payroll_view']));
    unpaid = await hr.ctxOf(await hr.addMember('none', 'OWNER'));
    const made = [];
    for (const name of ['Ана Примерна', 'Boris Example']) made.push(await hr.employ({ employeeId: await hr.addEmployee(name), startOn: '2025-02-03' }));
    numbers = made.map((m) => m.employmentNumber);
    firstEmploymentId = made[0].id;
    const books: SourceBooks = {
        LEAVE_BALANCES: sourceRows('V', { employmentNumber: numbers[0], openingDays: 7, asOf: '2026-01-01' }, { employmentNumber: numbers[1], openingDays: 0, asOf: '2026-01-01' }, { employmentNumber: 'E-9999', openingDays: 3, asOf: '2026-01-01' }),
        PAYROLL_YTD: sourceRows('H', month(numbers[0], '2025-12', GROSS[0]), month(numbers[1], '2025-12', GROSS[1]), month(numbers[0], '2026-02', GROSS[0])),
    };
    packId = await stagePack(preparer, hr.bookId, books, { sourceCurrency: 'BGN' });
});
afterAll(async () => {
    await clearErpTables(prisma, [hr.tenantId]);
    await hr.cleanup();
    await prisma.$disconnect();
});

it('is signed over a keyed hash, and shows a month of pay to nobody without the payroll key', async () => {
    expect(await reasonOf(stageErpMigrationRows(unpaid, packId, { rowKind: 'PAYROLL_YTD', fromLine: 4, rows: sourceRows('Z', month(numbers[1], '2025-11', GROSS[1])) }))).toMatch(/PAYROLL|FORBIDDEN|status-403/);
    const p = await previewErpMigrationManifest(preparer, packId, {});
    expect(p.findings).toEqual([]);
    for (const figure of digits) expect(JSON.stringify(p)).not.toContain(figure);
    await signPack(preparer, packId);
    const shown = await listErpMigrationRows(preparer, packId, { rowKind: 'PAYROLL_YTD' });
    expect(shown).toMatchObject({ contentShown: true });
    expect(shown.rows[0].content).toMatchObject({ gross: GROSS[0] });
    const withheld = await listErpMigrationRows(unpaid, packId, { rowKind: 'PAYROLL_YTD' });
    expect(withheld.contentShown).toBe(false);
    expect(withheld.rows.every((r) => r.content === null)).toBe(true);
    for (const figure of digits) expect(JSON.stringify([withheld, await getErpMigrationPack(unpaid, packId)])).not.toContain(figure);
});

it('makes each balance an opening leave entry, and holds the person ERP does not know', async () => {
    await loadKind(preparer, packId, 'LEAVE_BALANCES');
    const entries = await prisma.erpLeaveEntry.findMany({ where: { tenantId: hr.tenantId, entryKind: 'OPENING' }, select: { days: true } });
    expect(entries.map((e) => e.days).sort()).toEqual([0, 7]);
    const { rows } = await listErpMigrationRows(preparer, packId, { rowKind: 'LEAVE_BALANCES' });
    expect(rows.map((r) => r.outcomeCode ?? r.rowStatus)).toEqual(['LOADED', 'LOADED', 'ERP_MIGRATION_EMPLOYMENT_UNKNOWN']);
    await loadKind(preparer, packId, 'LEAVE_BALANCES', { retryHeld: true });
    expect(await prisma.erpLeaveEntry.count({ where: { tenantId: hr.tenantId } })).toBe(2);
    // A person who has left the company and its records.
    expect(await setAsideErpMigrationRow(preparer, packId, rows[2].id, { code: 'NOT_NEEDED' })).toMatchObject({ rowStatus: 'SET_ASIDE' });
});

/** The months written, and the worker gone before it marked their rows. */
const writeMonthsOnly = async (id: string) => loadPayrollHistory(preparer, await runInTenantContext(preparer, async (db) => {
    const part = (await readParts(db, preparer, id)).find((p) => p.rowKind === 'PAYROLL_YTD');
    if (!part) throw new Error('No payroll part');
    return { pack: await readPack(db, preparer, id), part, rows: await readStagedRows(db, preparer, 'PAYROLL_YTD', { partId: part.id }) };
}));

it('does not give a pack up while a month of pay stands without its row, or every month would come over twice', async () => {
    await writeMonthsOnly(packId);
    expect(await history()).toBe(2);
    const v = await getErpMigrationPack(preparer, packId);
    expect(await reasonOf(withdrawErpMigrationPack(preparer, packId, { expectedVersion: v.version, withdrawnCode: 'ROWS_WRONG' }))).toBe('ERP_MIGRATION_PART_LOADING');
    await prisma.$transaction(async (db) => {
        await db.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await db.$executeRaw`DELETE FROM "ErpPayrollHistoryMonth" WHERE "tenantId" = ${hr.tenantId}`;
    });

    const elsewhere = await stagePack(preparer, await openMigrationBook(preparer, 'PAY2'), { PAYROLL_YTD: sourceRows('H', month(numbers[0], '2025-12', GROSS[0])) });
    const signed = await signPack(preparer, elsewhere);
    await withdrawErpMigrationPack(preparer, elsewhere, { expectedVersion: signed.version, withdrawnCode: 'ROWS_WRONG' });
    expect(await reasonOf(writeMonthsOnly(elsewhere))).toBe('ERP_MIGRATION_NOT_SIGNED');
});

it('loads payroll only for somebody who may see it, and each month once', async () => {
    expect(await reasonOf(loadErpMigrationPart(unpaid, packId, { rowKind: 'PAYROLL_YTD' }))).toMatch(/PAYROLL|FORBIDDEN|status-403/);
    expect(await history()).toBe(0);
    await loadKind(preparer, packId, 'PAYROLL_YTD');
    await loadKind(preparer, packId, 'PAYROLL_YTD', { retryHeld: true });
    expect(await history()).toBe(2);
    const { rows } = await listErpMigrationRows(preparer, packId, { rowKind: 'PAYROLL_YTD' });
    expect(rows.map((r) => r.outcomeCode ?? r.rowStatus)).toEqual(['LOADED', 'LOADED', 'ERP_MIGRATION_PERIOD_AFTER_CUTOVER']);
    await setAsideErpMigrationRow(preparer, packId, rows[2].id, { code: 'SOURCE_ERROR' });
});

it('keeps pay in cipher, under a hash nobody can guess it from', async () => {
    const raw = await prisma.$queryRaw<Array<{ kept: string }>>`
        SELECT m::text AS kept FROM "ErpPayrollHistoryMonth" m WHERE m."tenantId" = ${hr.tenantId}
        UNION ALL SELECT r::text FROM "ErpMigrationRow" r WHERE r."tenantId" = ${hr.tenantId}
        UNION ALL SELECT p::text FROM "ErpMigrationPart" p WHERE p."tenantId" = ${hr.tenantId}
        UNION ALL SELECT k::text FROM "ErpMigrationPack" k WHERE k."tenantId" = ${hr.tenantId}`;
    expect(raw.length).toBeGreaterThan(8);
    for (const { kept } of raw) for (const figure of FIGURES) expect(kept).not.toContain(figure);
    const own = await runInTenantContext(preparer, (db) => db.erpPayrollHistoryMonth.findFirstOrThrow({ where: { tenantId: hr.tenantId, employmentId: firstEmploymentId } }));
    // Read back through the workspace's key: the lev that was signed, and the euro of each figure.
    expect(JSON.parse(own.historyFigures)).toMatchObject({ sourceCurrency: 'BGN', source: { gross: GROSS[0] }, euro: { gross: (Math.round((731_357 / 1.95583)) / 100).toFixed(2) } });
});

it('accepts on "matches", and names no figure when it does not', async () => {
    const before = await readErpMigrationReading(approver, packId);
    expect(before.parts.flatMap((p) => p.differences)).toEqual([]);
    expect(before.accepts).toBe(true);
    // Somebody without the payroll key reads that it matches, and nothing of what.
    const plain = JSON.stringify(await readErpMigrationReading(unpaid, packId));
    for (const figure of digits) expect(plain).not.toContain(figure);

    const kept = await prisma.erpPayrollHistoryMonth.findFirstOrThrow({ where: { tenantId: hr.tenantId }, select: { id: true, figuresHash: true } });
    const tamper = (hash: string) => prisma.$transaction(async (db) => {
        await db.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await db.$executeRaw`UPDATE "ErpPayrollHistoryMonth" SET "figuresHash" = ${hash} WHERE "id" = ${kept.id}`;
    });
    await tamper('0'.repeat(64));
    const said = await acceptErpMigrationPack(approver, packId, { expectedVersion: before.version })
        .then(() => 'accepted', (err: Error & { details?: unknown }) => JSON.stringify([err.message, err.details]));
    expect(said).toContain('ERP_MIGRATION_DIFFERS');
    expect(said).toContain('MONTHS_DIFFER');
    for (const figure of digits) expect(said).not.toContain(figure);
    await tamper(kept.figuresHash);
    expect(await acceptErpMigrationPack(approver, packId, { expectedVersion: (await getErpMigrationPack(approver, packId)).version })).toMatchObject({ packStatus: 'ACCEPTED' });
    expect((await partOf(approver, packId, 'PAYROLL_YTD')).partStatus).toBe('LOADED');
});

it('leaves no figure of anybody\'s pay in the audit trail', async () => {
    const trail = await prisma.$queryRaw<Array<{ kept: string }>>`SELECT a::text AS kept FROM "AuditLog" a WHERE a."tenantId" = ${hr.tenantId}`;
    expect(trail.some((t) => t.kept.includes('ERP_MIGRATION_ROWS_LOADED'))).toBe(true);
    for (const { kept } of trail) {
        for (const figure of FIGURES) expect(kept).not.toContain(figure);
        expect(kept).not.toContain('Примерна');
    }
});

it('says a leave balance the usecase refuses, by its own code', async () => {
    const other = await hr.employ({ employeeId: await hr.addEmployee('Late Starter'), startOn: todayPlus(-3) });
    const second = await stagePack(preparer, hr.bookId, { LEAVE_BALANCES: sourceRows('V', { employmentNumber: other.employmentNumber, openingDays: 5, asOf: '2026-01-01' }) }).catch((err: { details?: { reason?: string } }) => err.details?.reason);
    // This company's accepted pack brought its leave already, so another pack may not bring it again.
    expect(second).toBe('ERP_MIGRATION_KIND_TAKEN');
});
