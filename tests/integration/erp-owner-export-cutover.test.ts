/**
 * What a company brought to ERP from its former system, in the owner's export (#6956). The move
 * itself is one kind that asks for no key. A record of it that tells a wage, an account, a day of
 * leave or a payment is in the kind of that area, and no kind hands out what it may not.
 */
import type { PrismaClient } from '@prisma/client';

import { MIGRATION_KINDS } from '@/lib/erp/cutover/migration';
import { ERP_LOST_EFFECT_KINDS } from '@/lib/erp/restore-hold';
import { RESTRICTED_PERMISSION_KEYS } from '@/lib/permissions';

import { prismaTestClient } from '../helpers/db';
import { grantRestricted } from '../helpers/erp-bank-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { exportedTo, exportedWithoutKeys } from '../helpers/erp-owner-export';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpexpcut', { explicitT1: true });
const at = new Date('2026-02-01T00:00:00Z');
const hash = 'a'.repeat(64);
const said = (kind: string) => `said by ${kind}`;

beforeAll(async () => {
    await w.setUp();
    await grantRestricted(prisma, w.T1, w.user.owner, [...RESTRICTED_PERMISSION_KEYS]);
    await prisma.$transaction(async (tx) => {
        // The subject is which kind a stored record goes out with, not how one comes to be.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        const own = { tenantId: w.T1, bookId: 'book-1' };
        const by = w.user.owner;
        await tx.erpMigrationPack.create({ data: { ...own, id: 'pack', packNo: 1, contract: 'inflect-erp-migration/1', sourceLabel: 'Former', sourceExportedAt: at, cutoverDay: at, sourceCurrency: 'EUR', createKey: 'k', createFingerprint: 'f', createdByUserId: by } });
        for (const rowKind of MIGRATION_KINDS) {
            await tx.erpMigrationPart.create({ data: { ...own, id: `part-${rowKind}`, packId: 'pack', rowKind, rowCount: 1, controlJson: {} } });
            await tx.erpMigrationRow.create({ data: { ...own, id: `row-${rowKind}`, partId: `part-${rowKind}`, rowKind, lineNo: 1, sourceId: '1', migrationContent: JSON.stringify({ said: said(rowKind) }), rowHash: hash } });
        }
        await tx.erpPayrollHistoryMonth.create({ data: { ...own, packId: 'pack', rowId: 'row-PAYROLL_YTD', employmentId: 'e1', periodCode: '2026-01', historyFigures: JSON.stringify({ said: said('HISTORY') }), figuresHash: hash, createdByUserId: by } });
        for (const effectKind of ERP_LOST_EFFECT_KINDS) await tx.erpLostEffect.create({ data: { ...own, holdId: 'hold-1', effectKind, effectReference: said(effectKind), documentNumber: effectKind === 'SALES_DOCUMENT' ? 41 : null, happenedOn: at } });
        await tx.erpCutover.create({ data: { ...own, id: 'cutover', cutoverNo: 1, cutoverDay: at, createKey: 'k', createFingerprint: 'f', createdByUserId: by } });
        await tx.erpCutoverDomain.create({ data: { ...own, cutoverId: 'cutover', domain: 'SALES', nativeFrom: at } });
    });
});

afterAll(async () => {
    const q = { where: { tenantId: w.T1 } };
    await w.tearDown([
        () => prisma.erpCutoverDomain.deleteMany(q), () => prisma.erpCutover.deleteMany(q), () => prisma.erpLostEffect.deleteMany(q), () => prisma.erpPayrollHistoryMonth.deleteMany(q),
        () => prisma.erpMigrationRow.deleteMany(q), () => prisma.erpMigrationPart.deleteMany(q), () => prisma.erpMigrationPack.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

it('hands each record out once, in the kind that asks for the key its page asks for', async () => {
    const { rows, refused } = await exportedTo(await w.ctxOf(w.T1, 'owner'));
    expect(refused).toEqual([]);
    const kindOf = (record: string, column: string) => Object.fromEntries(rows.filter((r) => r.record === record).map((r) => [r[column], r.kind]));
    expect(rows.filter((r) => r.record === 'migration-row')).toHaveLength(MIGRATION_KINDS.length);
    expect(kindOf('migration-row', 'rowKind')).toEqual({
        ...Object.fromEntries(MIGRATION_KINDS.map((k) => [k, 'cutover'])), BANK_CUTOFFS: 'bank', LEAVE_BALANCES: 'employment', PAYROLL_YTD: 'payroll',
    });
    expect(rows.filter((r) => r.record === 'lost-effect')).toHaveLength(ERP_LOST_EFFECT_KINDS.length);
    expect(kindOf('lost-effect', 'effectKind')).toEqual({
        ...Object.fromEntries(ERP_LOST_EFFECT_KINDS.map((k) => [k, 'payroll'])), SALES_DOCUMENT: 'cutover', FILING: 'cutover', PAYMENT_BATCH: 'payments',
    });
    // Opened, and as the document it is.
    expect(rows.find((r) => r.record === 'payroll-history-month')).toMatchObject({ kind: 'payroll', historyFigures: { said: said('HISTORY') } });
    expect(rows.find((r) => r.record === 'migration-pack')!.parts).toHaveLength(MIGRATION_KINDS.length);
    expect(rows.find((r) => r.record === 'cutover')).toMatchObject({ cutoverDay: '2026-02-01', domains: [{ domain: 'SALES', nativeFrom: '2026-02-01' }] });
});

it('tells an Owner without the keys of no wage, account, leave or payment that was brought or lost', async () => {
    await grantRestricted(prisma, w.T1, w.user.owner, []);
    const open = await exportedWithoutKeys(await w.ctxOf(w.T1, 'owner'), 'migration-pack');
    const named = [...MIGRATION_KINDS, 'HISTORY', ...ERP_LOST_EFFECT_KINDS].filter((kind) => open.includes(said(kind)));
    expect(named).toEqual([...MIGRATION_KINDS.filter((k) => !['BANK_CUTOFFS', 'LEAVE_BALANCES', 'PAYROLL_YTD'].includes(k)), ...ERP_LOST_EFFECT_KINDS.filter((k) => ['SALES_DOCUMENT', 'FILING'].includes(k))]);
});
