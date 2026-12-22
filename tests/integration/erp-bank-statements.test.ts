/**
 * P20.1a — BANK ACCOUNTS AND STATEMENT IMPORT (Inflect Business), against the
 * real database with row-level security live.
 *
 * What the part carries: a statement is recorded whole or not at all, and
 * only when it adds up; the same file again answers with the statement it
 * made, also when two people import it at once; an overlapping statement
 * keeps its own lines while the transactions behind them stay one each; two
 * real receipts of one amount both survive; a look-alike waits for a person,
 * who decides once; the account number is stored encrypted and shown by its
 * last four characters; without the restricted bank key nobody reads any of
 * it, an OWNER included; another workspace and one without ERP reach nothing;
 * the database refuses what the usecases refuse.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankBook, bankFile, bankTables, cmd, grantRestricted, IBAN_BUYER, IBAN_MAIN, importLines, MAPPING, type BankBook } from '../helpers/erp-bank-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import {
    createErpBankAccount, createErpBankProfile, listErpBankAccounts, listErpBankProfiles, updateErpBankAccount, updateErpBankProfile,
} from '@/app-layer/usecases/erp/bank-accounts';
import {
    decideErpBankLine, getErpBankStatement, importErpBankStatement, listErpBankReviewLines, listErpBankStatements, previewErpBankStatement,
} from '@/app-layer/usecases/erp/bank-statements';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpbs');
let b: BankBook;

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w);
});
afterAll(async () => {
    await w.tearDown(bankTables(prisma));
    await prisma.$disconnect();
});

const JAN = {
    from: '2026-01-01', to: '2026-01-31', opening: '1000.00', closing: '1297.50',
    lines: [
        { day: '2026-01-10', amount: '300,00', id: 'J-1', reference: 'INV-1', payer: 'Buyer OOD', account: IBAN_BUYER },
        { day: '2026-01-10', amount: '-2,50', id: 'J-2', details: 'Fee' },
    ],
};
const movements = () => prisma.erpBankMovement.count({ where: { bankAccountId: b.bankAccountId } });

test('a statement that adds up is recorded once, whatever is pressed', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const commandId = cmd();
    const first = await importLines(clerk, b, { ...JAN, commandId });
    expect(first).toMatchObject({ replayed: false, counts: { new: 2, same: 0, review: 0 }, statement: { opening: '1000.00', closing: '1297.50', credits: '300.00', debits: '2.50', lineCount: 2 } });
    expect(await importLines(clerk, b, { ...JAN, commandId })).toMatchObject({ replayed: true, statement: { id: first.statement.id } });
    const again = await Promise.all([1, 2, 3].map(() => importLines(clerk, b, JAN)));
    expect(again.map((x) => [x.replayed, x.statement.id])).toEqual([1, 2, 3].map(() => [true, first.statement.id]));
    expect(await reasonOf(importLines(clerk, b, { ...JAN, commandId, closing: '1300.00' }))).toBe('ERP_BANK_STATEMENT_UNBALANCED');
    expect(await reasonOf(importLines(clerk, b, { ...JAN, commandId, to: '2026-01-30' }))).toBe('ERP_BANK_STATEMENT_KEY_REUSED');
    expect(await movements()).toBe(2);

    const read = await getErpBankStatement(clerk, first.statement.id);
    expect(read.lines).toMatchObject([
        { lineNo: 1, amount: '300.00', externalId: 'J-1', reference: 'INV-1', payer: 'Buyer OOD', payerAccountTail: IBAN_BUYER.slice(-4), state: 'NEW' },
        { lineNo: 2, amount: '-2.50', narrative: 'Fee' },
    ]);
    // At rest the texts and both account numbers are ciphertext.
    const [raw] = await prisma.$queryRawUnsafe<Array<Record<string, string>>>(
        'SELECT l."payerText", l."payerIdentifier", l."originalLineText", a."bankIdentifier" FROM "ErpBankStatementLine" l JOIN "ErpBankAccount" a ON a."id" = l."bankAccountId" WHERE l."statementId" = $1 AND l."lineNo" = 1', first.statement.id);
    expect(Object.values(raw).filter((v) => !/^v[12]:/.test(v))).toEqual([]);
    const auditRows = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entity: { startsWith: 'ErpBank' } }, select: { detailsJson: true, details: true } });
    expect(auditRows.length).toBeGreaterThan(0);
    const text = JSON.stringify(auditRows);
    expect([IBAN_MAIN, IBAN_BUYER, 'Buyer OOD'].filter((secret) => text.includes(secret))).toEqual([]);
});

test('a statement that does not add up, or cannot be read, keeps nothing', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const before = [await prisma.erpBankStatement.count({ where: { tenantId: w.T1 } }), await movements()];
    const off = importLines(clerk, b, { from: '2026-02-01', to: '2026-02-28', opening: '1297.50', closing: '1300.00', lines: [{ day: '2026-02-03', amount: '10,00' }] });
    await expect(off).rejects.toMatchObject({ details: { reason: 'ERP_BANK_STATEMENT_UNBALANCED', expectedClosing: '1307.50', difference: '-7.50' } });
    const bad = (lines: Parameters<typeof importLines>[2]['lines'], over = {}) =>
        reasonOf(importLines(clerk, b, { from: '2026-02-01', to: '2026-02-28', opening: '0.00', closing: '2.00', lines, ...over }));
    expect(await bad([{ day: '2026-03-01', amount: '2,00' }])).toBe('ERP_BANK_LINE_OUTSIDE');
    expect(await bad([{ day: '2026-02-01', amount: '1,00', id: 'X' }, { day: '2026-02-02', amount: '1,00', id: 'X' }])).toBe('ERP_BANK_ID_REPEATED');
    expect(await bad([{ day: '2026-02-01', amount: '2.00' }])).toBe('ERP_BANK_FILE_LINE_INVALID');
    expect(await bad([{ day: '2026-02-01', amount: '2,00' }], { opening: '0.001' })).toBe('ERP_AMOUNT_PRECISION');
    expect(await bad([{ day: '2026-02-01', amount: '2,00' }], { to: '2026-01-01' })).toBe('ERP_FIELD_INVALID');
    expect([await prisma.erpBankStatement.count({ where: { tenantId: w.T1 } }), await movements()]).toEqual(before);
});

test('an overlapping statement keeps its lines; each real transaction is held once', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const held = await movements();
    const feb = await importLines(clerk, b, {
        from: '2026-02-01', to: '2026-02-10', opening: '1297.50', closing: '1897.50',
        // Two receipts of one day and amount, told apart by their references.
        lines: [{ day: '2026-02-05', amount: '300,00', reference: 'INV-2' }, { day: '2026-02-05', amount: '300,00', reference: 'INV-3' }],
    });
    expect(feb.counts).toEqual({ new: 2, same: 0, review: 0 });
    const preview = { commandId: cmd(), profileId: b.profileId, periodFrom: '2026-02-05', periodTo: '2026-02-12', opening: '1297.50', closing: '1997.50', bytes: bankFile([
        { day: '2026-02-05', amount: '300,00', reference: 'INV-2' }, { day: '2026-02-05', amount: '300,00', reference: 'INV-3' }, { day: '2026-02-12', amount: '100,00', reference: 'INV-4' },
    ]) };
    expect(await previewErpBankStatement(clerk, b.bankAccountId, preview)).toMatchObject({ counts: { new: 1, same: 0, review: 2 }, lineCount: 3 });
    expect(await movements()).toBe(held + 2);
    const overlap = await importErpBankStatement(clerk, b.bankAccountId, preview);
    expect(overlap.counts).toEqual({ new: 1, same: 0, review: 2 });
    expect(await movements()).toBe(held + 3);

    const review = await listErpBankReviewLines(clerk, b.bankAccountId);
    expect(review.items.map((i) => [i.reference, i.candidates.map((m) => m.reference)])).toEqual([['INV-2', ['INV-2']], ['INV-3', ['INV-3']]]);
    const [one, two] = review.items;
    expect(await decideErpBankLine(clerk, one.id, { decision: 'SAME' })).toMatchObject({ replayed: false, line: { decision: 'SAME', movementId: one.candidateMovementId } });
    expect(await decideErpBankLine(clerk, one.id, { decision: 'SAME' })).toMatchObject({ replayed: true });
    expect(await reasonOf(decideErpBankLine(clerk, one.id, { decision: 'DISTINCT' }))).toBe('ERP_BANK_LINE_DECIDED');
    // The other line of this statement cannot be the same transaction.
    expect(await reasonOf(decideErpBankLine(clerk, two.id, { decision: 'SAME', movementId: one.candidateMovementId as string }))).toBe('ERP_BANK_LINE_TWICE_IN_STATEMENT');
    const other = await prisma.erpBankMovement.findFirstOrThrow({ where: { bankAccountId: b.bankAccountId, signedMinor: 10000 } });
    expect(await reasonOf(decideErpBankLine(clerk, two.id, { decision: 'SAME', movementId: other.id }))).toBe('ERP_BANK_LINE_NOT_THE_SAME');
    await decideErpBankLine(clerk, two.id, { decision: 'SAME' });
    expect(await movements()).toBe(held + 3);
    expect((await listErpBankReviewLines(clerk, b.bankAccountId)).items).toEqual([]);
    expect(await reasonOf(decideErpBankLine(clerk, (await getErpBankStatement(clerk, feb.statement.id)).lines[0].id, { decision: 'SAME' }))).toBe('ERP_BANK_LINE_NOT_IN_REVIEW');
});

test('a second genuine receipt kept as distinct becomes a transaction of its own, once', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const held = await movements();
    await importLines(clerk, b, { from: '2026-02-13', to: '2026-02-13', opening: '1997.50', closing: '2047.50', lines: [{ day: '2026-02-13', amount: '50,00' }] });
    await importLines(clerk, b, { from: '2026-02-13', to: '2026-02-14', opening: '2047.50', closing: '2097.50', lines: [{ day: '2026-02-13', amount: '50,00' }] });
    const [line] = (await listErpBankReviewLines(clerk, b.bankAccountId)).items;
    expect(line.reviewCode).toBe('POSSIBLE_DUPLICATE');
    const both = await Promise.allSettled([1, 2].map(() => decideErpBankLine(clerk, line.id, { decision: 'DISTINCT' })));
    expect(both.map((r) => r.status === 'fulfilled' && r.value.replayed).sort()).toEqual([false, true]);
    expect(await movements()).toBe(held + 2);
});

test('statements list newest first and name the gap between balances that do not follow', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    await importLines(clerk, b, { from: '2026-03-01', to: '2026-03-31', opening: '2100.00', closing: '2100.00', lines: [] });
    const page = await listErpBankStatements(clerk, b.bankAccountId, { limit: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({ periodTo: '2026-03-31', lineCount: 0 });
    expect(page.gaps).toMatchObject([{ fromDay: '2026-02-14', toDay: '2026-03-01', difference: '2.50' }]);
    const next = await listErpBankStatements(clerk, b.bankAccountId, { limit: 2, cursor: page.nextCursor as string });
    expect(next.items.map((s) => s.id)).not.toContain(page.items[0].id);
});

test('bank accounts: one ledger account each, a checked IBAN, closed and opened again', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const base = { label: 'Another', identifierKind: 'LOCAL' as const, identifier: '12345678', currency: 'EUR', ledgerAccountCode: '505' };
    const make = (over: Partial<Omit<typeof base, 'identifierKind'>> & { identifierKind?: 'IBAN' | 'LOCAL' }) => createErpBankAccount(clerk, b.bookId, { ...base, ...over });
    expect(await reasonOf(make({}))).toBe('ERP_ACCOUNT_UNKNOWN');
    expect(await reasonOf(make({ ledgerAccountCode: '703' }))).toBe('ERP_BANK_LEDGER_ACCOUNT');
    expect(await reasonOf(make({ ledgerAccountCode: '504' }))).toBe('ERP_BANK_LEDGER_ACCOUNT');
    expect(await reasonOf(make({ ledgerAccountCode: '503' }))).toBe('ERP_BANK_ACCOUNT_EXISTS');
    expect(await reasonOf(make({ identifierKind: 'IBAN', identifier: IBAN_MAIN.replace(/\d$/, '0').replace('BG', 'DE') }))).toBe('ERP_BANK_IDENTIFIER_INVALID');
    await createErpAccount(clerk, b.bookId, { code: '505', label: 'Second bank', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01', controlKind: 'BANK' });
    // The same IBAN and currency is connected once.
    expect(await reasonOf(make({ identifierKind: 'IBAN', identifier: IBAN_MAIN.toLowerCase().replace(/(.{4})/g, '$1 ') }))).toBe('ERP_BANK_ACCOUNT_EXISTS');
    const acc = await make({});
    expect(acc).toMatchObject({ identifierTail: '5678', ledgerAccountCode: '505', status: 'ACTIVE' });
    expect(JSON.stringify(await listErpBankAccounts(clerk, b.bookId)).includes(IBAN_MAIN)).toBe(false);
    expect(await reasonOf(updateErpBankAccount(clerk, acc.id, { expectedVersion: 9, label: 'X' }))).toBe('ERP_STALE_VERSION');
    expect(await updateErpBankAccount(clerk, acc.id, { expectedVersion: 1, label: 'Savings' })).toMatchObject({ label: 'Savings', version: 2 });
    expect(await updateErpBankAccount(clerk, acc.id, { expectedVersion: 2, close: true })).toMatchObject({ status: 'CLOSED' });
    expect(await reasonOf(importErpBankStatement(clerk, acc.id, { commandId: cmd(), profileId: b.profileId, periodFrom: '2026-01-01', periodTo: '2026-01-31', opening: '0', closing: '0', bytes: bankFile([]) }))).toBe('ERP_BANK_ACCOUNT_CLOSED');
    expect((await listErpBankAccounts(clerk, b.bookId)).items.map((i) => i.id)).not.toContain(acc.id);
    expect((await listErpBankAccounts(clerk, b.bookId, { includeClosed: true })).items.map((i) => i.id)).toContain(acc.id);
});

test('mapping profiles are checked, changed by version and archived', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    expect(await reasonOf(createErpBankProfile(clerk, b.bookId, { label: 'synthetic BANK', mapping: MAPPING }))).toBe('ERP_BANK_PROFILE_EXISTS');
    expect(await reasonOf(createErpBankProfile(clerk, b.bookId, { label: 'Broken', mapping: { ...MAPPING, columns: {} } }))).toBe('ERP_BANK_MAPPING_INVALID');
    const p = await createErpBankProfile(clerk, b.bookId, { label: 'Other bank', mapping: MAPPING });
    const changed = await updateErpBankProfile(clerk, p.id, { expectedVersion: 1, mapping: { ...MAPPING, headerLine: 2 } });
    expect(changed).toMatchObject({ version: 2, mapping: { headerLine: 2 } });
    expect(changed.mappingHash).not.toBe(p.mappingHash);
    expect(await reasonOf(updateErpBankProfile(clerk, p.id, { expectedVersion: 1, label: 'Late' }))).toBe('ERP_STALE_VERSION');
    await updateErpBankProfile(clerk, p.id, { expectedVersion: 2, archive: true });
    expect((await listErpBankProfiles(clerk, b.bookId)).items.map((x) => x.label)).toEqual(['Synthetic bank']);
    expect(await reasonOf(importLines(clerk, { ...b, profileId: p.id }, JAN))).toBe('ERP_BANK_PROFILE_ARCHIVED');
});

test('the bank is behind its own key: no role, key or other workspace reaches it', async () => {
    const reads = (ctx: Parameters<typeof listErpBankAccounts>[0]) => Promise.all([
        reasonOf(listErpBankAccounts(ctx, b.bookId)), reasonOf(listErpBankProfiles(ctx, b.bookId)),
        reasonOf(listErpBankStatements(ctx, b.bankAccountId)), reasonOf(listErpBankReviewLines(ctx, b.bankAccountId)), reasonOf(importLines(ctx, b, JAN)),
    ]);
    expect((await reads(await w.ctxOf(w.T1, 'reader'))).slice(0, 4)).toEqual(Array(4).fill('ERP_BANK_VIEW_REQUIRED'));
    // An auditor reads the books; the bank stays behind its own key.
    expect(await reads(await w.ctxOf(w.T1, 'auditor'))).toEqual([...Array(4).fill('ERP_BANK_VIEW_REQUIRED'), 'ERP_ACCOUNTING_MANAGE_REQUIRED']);
    // An OWNER without the grant is refused too, and each refusal is recorded.
    await grantRestricted(prisma, w.T1, w.user.controller, []);
    expect(await reads(await w.ctxOf(w.T1, 'controller'))).toEqual(Array(5).fill('ERP_BANK_VIEW_REQUIRED'));
    await grantRestricted(prisma, w.T1, w.user.controller, ['erp.bank_view']);
    expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', userId: w.user.controller } })).toBe(5);
    // The key alone reads; importing also takes the accountant's.
    await grantRestricted(prisma, w.T1, w.user.reader, ['erp.bank_view']);
    const reader = await w.ctxOf(w.T1, 'reader');
    expect((await listErpBankAccounts(reader, b.bookId)).items.length).toBeGreaterThan(0);
    expect(await reasonOf(importLines(reader, b, JAN))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    await grantRestricted(prisma, w.T1, w.user.reader, []);
    const clerk = await w.ctxOf(w.T1, 'clerk');
    expect(await reasonOf(importLines({ ...clerk, apiKeyId: 'k' }, b, JAN))).toBe('ERP_PERSON_REQUIRED');
    expect(await reads(await w.ctxOf(w.T2, 'owner2'))).toEqual(Array(5).fill('status-404'));
    expect(await reads(await w.ctxOf(w.T3, 'owner3'))).toEqual(Array(5).fill('MODULE_NOT_GRANTED'));
});

test('the database refuses what the usecases never ask', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const s = await prisma.erpBankStatement.findFirstOrThrow({ where: { tenantId: w.T1, lineCount: 2 } });
    const line = await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.id, lineState: 'NEW' } });
    await expect(prisma.erpBankStatement.update({ where: { id: s.id }, data: { closingMinor: 1 } })).rejects.toThrow(/ERP_BANK_STATEMENT_FIXED/);
    await expect(prisma.erpBankStatementLine.update({ where: { id: line.id }, data: { signedMinor: 1 } })).rejects.toThrow(/ERP_BANK_LINE_FIXED/);
    await expect(prisma.erpBankMovement.update({ where: { id: line.movementId as string }, data: { signedMinor: 1 } })).rejects.toThrow(/ERP_BANK_MOVEMENT_FIXED/);
    await expect(prisma.erpBankAccount.update({ where: { id: b.bankAccountId }, data: { currency: 'USD', version: 2 } })).rejects.toThrow(/ERP_BANK_ACCOUNT_FIXED/);
    const { id: _id, ...rest } = s;
    // A header whose lines are not there fails at commit; one that does not add up at once.
    await expect(prisma.erpBankStatement.create({ data: { ...rest, statementKey: cmd(), contentHash: 'a'.repeat(64) } })).rejects.toThrow(/ERP_BANK_STATEMENT_UNBALANCED/);
    await expect(prisma.erpBankStatement.create({ data: { ...rest, statementKey: cmd(), contentHash: 'b'.repeat(64), closingMinor: 5 } })).rejects.toThrow(/ErpBankStatement_shape/);
    for (const table of ['ErpBankAccount', 'ErpBankStatement', 'ErpBankStatementLine', 'ErpBankMovement', 'ErpBankStatementProfile']) {
        await expect(runInTenantContext(clerk, (db) => db.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, w.T1))).rejects.toThrow(/permission denied/);
        const seen = await runInTenantContext(await w.ctxOf(w.T2, 'owner2'), (db) => db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM "${table}" WHERE "tenantId" = $1`, w.T1));
        expect(seen).toEqual([]);
        // A context without ERP sees none of the workspace's own rows.
        const off = await runInTenantContext({ ...clerk, heldModules: [] }, (db) => db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM "${table}"`));
        expect(off).toEqual([]);
    }
    // A key-rotation sweep may re-wrap the account number, and only that.
    const [acc] = await prisma.$queryRawUnsafe<Array<{ bankIdentifier: string }>>('SELECT "bankIdentifier" FROM "ErpBankAccount" WHERE "id" = $1', b.bankAccountId);
    const rewrapped = `v2:${acc.bankIdentifier.slice(3)}x`;
    await prisma.$executeRawUnsafe('UPDATE "ErpBankAccount" SET "bankIdentifier" = $1 WHERE "id" = $2', rewrapped, b.bankAccountId);
    await prisma.$executeRawUnsafe('UPDATE "ErpBankAccount" SET "bankIdentifier" = $1 WHERE "id" = $2', acc.bankIdentifier.replace(/^v1:/, 'v2:'), b.bankAccountId);
});
