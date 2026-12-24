/**
 * P20 — ONE PERSON, OR TWO, FOR A BANK MATCH (Inflect Business; owner
 * decision, 2026-12-22), against the real database with row-level security
 * live.
 *
 * A workspace starts at two people. An administrator switches it, in person;
 * then one person may prepare and approve a match and undo it, the books
 * still balance, and both the match and the reversal's journal say one person
 * did. Switched back, two people again, and what was done alone still says so.
 * The database holds the same rule by itself, for every writer.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankBook, bankTables, cmd, importLines, postedInvoice, type BankBook } from '../helpers/erp-bank-fixture';
import { getErpBankMatch, proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { getErpBankApprovalSetting, setErpBankApprovalSetting } from '@/app-layer/usecases/erp/bank-approval-setting';
import { getErpSubledgerReconciliation, getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpb1p');
let b: BankBook;

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
});
afterAll(async () => {
    await w.tearDown(bankTables(prisma));
    await prisma.$disconnect();
});

const owner = () => w.ctxOf(w.T1, 'owner');

let bank = 100000;
const text = (minor: number) => (minor / 100).toFixed(2);
/** A €100 receipt against a €480 invoice, proposed by the owner. */
async function ownProposal() {
    const { item } = await postedInvoice(prisma, await w.ctxOf(w.T1, 'clerk'), b);
    const s = await importLines(await w.ctxOf(w.T1, 'clerk'), b, {
        from: '2026-02-10', to: '2026-02-10', opening: text(bank), closing: text(bank + 10000), lines: [{ day: '2026-02-10', amount: '100,00', id: cmd() }],
    });
    bank += 10000;
    const { movementId } = await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } });
    const { match } = await proposeErpBankMatch(await owner(), b.bookId, {
        commandId: cmd(), movements: [{ movementId: movementId as string }], targets: [{ kind: 'OPEN_ITEM', openItemId: item.id, amount: '100.00' }],
    });
    return match;
}
async function switchTo(onePersonMayDecide: boolean) {
    const now = await getErpBankApprovalSetting(await owner());
    return setErpBankApprovalSetting(await owner(), { onePersonMayDecide, expectedVersion: now.version });
}
async function assertBooksAgree() {
    expect((await getErpTrialBalance(await owner(), b.bookId)).currencies.every((c) => c.balanced)).toBe(true);
    expect((await getErpSubledgerReconciliation(await owner(), b.bookId)).agrees).toBe(true);
}

test('it starts at two people, and only an approver in person moves it', async () => {
    expect(await getErpBankApprovalSetting(await owner())).toEqual({ onePersonMayDecide: false, version: 0, changedByUserId: null, changedAt: null });
    const change = { onePersonMayDecide: true, expectedVersion: 0 };
    expect(await reasonOf(setErpBankApprovalSetting(await w.ctxOf(w.T1, 'clerk'), change))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
    expect(await reasonOf(setErpBankApprovalSetting({ ...(await owner()), apiKeyId: 'k' }, change))).toBe('ERP_PERSON_REQUIRED');
    expect(await reasonOf(getErpBankApprovalSetting({ ...(await owner()), agentId: 'a' }))).toBe('ERP_PERSON_REQUIRED');
    // Saying what already holds writes nothing; an old page is refused.
    expect(await setErpBankApprovalSetting(await owner(), { onePersonMayDecide: false, expectedVersion: 7 })).toMatchObject({ version: 0 });
    expect(await reasonOf(setErpBankApprovalSetting(await owner(), { onePersonMayDecide: true, expectedVersion: 1 }))).toBe('ERP_STALE_VERSION');
    expect(await prisma.erpBankApprovalSetting.count({ where: { tenantId: w.T1 } })).toBe(0);
});

test('two administrators at once: one change, and the other reads again', async () => {
    const [o, c] = [await owner(), await w.ctxOf(w.T1, 'controller')];
    const raced = await Promise.allSettled([o, c].map((ctx) => setErpBankApprovalSetting(ctx, { onePersonMayDecide: true, expectedVersion: 0 })));
    expect(raced.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    const row = await prisma.erpBankApprovalSetting.findUniqueOrThrow({ where: { tenantId: w.T1 } });
    expect(row).toMatchObject({ onePersonMayDecide: true, version: 1 });
    expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_BANK_APPROVAL_SETTING_CHANGED' } })).toBe(1);
    // It is this workspace's alone.
    expect(await getErpBankApprovalSetting(await w.ctxOf(w.T2, 'owner2'))).toMatchObject({ onePersonMayDecide: false, version: 0 });
    await switchTo(false);
});

test('one person prepares, approves and undoes a match, and every row says so', async () => {
    const match = await ownProposal();
    expect((await getErpBankMatch(await owner(), match.id)).can).toMatchObject({ decide: false, withdraw: true });
    expect(await reasonOf(approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 }))).toBe('ERP_BANK_SELF_APPROVAL');

    const setting = await switchTo(true);
    expect(setting).toMatchObject({ onePersonMayDecide: true, version: 3, changedByUserId: w.user.owner });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.T1, action: 'ERP_BANK_APPROVAL_SETTING_CHANGED' }, orderBy: { createdAt: 'desc' } });
    expect(log.userId).toBe(w.user.owner);
    expect(log.detailsJson).toMatchObject({ before: { onePersonMayDecide: false }, after: { onePersonMayDecide: true }, version: 3 });

    expect((await getErpBankMatch(await owner(), match.id)).can).toMatchObject({ decide: true, withdraw: true });
    const done = await approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 });
    expect(done).toMatchObject({ replayed: false, match: { status: 'APPROVED', proposedByUserId: w.user.owner, decidedByUserId: w.user.owner, decidedAlone: true } });
    const approved = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.T1, action: 'ERP_BANK_MATCH_APPROVED', entityId: match.id } });
    expect(approved.detailsJson).toMatchObject({ decidedAlone: true });
    await assertBooksAgree();

    await requestErpBankUnmatch(await owner(), match.id, { expectedVersion: 2, unmatchCode: 'WRONG_ITEM', unmatchDay: '2026-02-12' });
    expect((await getErpBankMatch(await owner(), match.id)).can.decideUnmatch).toBe(true);
    const undone = await decideErpBankUnmatch(await owner(), match.id, { expectedVersion: 3, decision: 'APPROVE' });
    expect(undone.match).toMatchObject({ status: 'UNMATCHED', decidedAlone: true, unmatch: { decidedAlone: true, decidedByUserId: w.user.owner } });
    const reversal = await prisma.erpJournal.findUniqueOrThrow({ where: { id: undone.match.reversalJournalId as string } });
    expect(reversal).toMatchObject({ status: 'POSTED', restricted: true, draftedByUserId: w.user.owner, approvedByUserId: w.user.owner, approvedAlone: true });
    await assertBooksAgree();

    // Off again: what was done alone still says so, and a replay still answers.
    await switchTo(false);
    expect(await getErpBankMatch(await owner(), match.id)).toMatchObject({ decidedAlone: true, unmatch: { decidedAlone: true } });
    expect(await approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 })).toMatchObject({ replayed: true });
});

test('two people while it is on are two people, and off again it takes two', async () => {
    await switchTo(true);
    const [shared, waiting] = [await ownProposal(), await ownProposal()];
    const two = await approveErpBankMatch(await w.ctxOf(w.T1, 'controller'), shared.id, { expectedVersion: 1 });
    expect(two.match).toMatchObject({ status: 'APPROVED', decidedAlone: false });
    await requestErpBankUnmatch(await owner(), shared.id, { expectedVersion: 2, unmatchCode: 'WRONG_ITEM', unmatchDay: '2026-02-12' });
    await switchTo(false);
    expect(await reasonOf(approveErpBankMatch(await owner(), waiting.id, { expectedVersion: 1 }))).toBe('ERP_BANK_SELF_APPROVAL');
    for (const decision of ['APPROVE', 'DECLINE'] as const) {
        expect(await reasonOf(decideErpBankUnmatch(await owner(), shared.id, { expectedVersion: 3, decision }))).toBe('ERP_BANK_SELF_APPROVAL');
    }
    const undone = await decideErpBankUnmatch(await w.ctxOf(w.T1, 'controller'), shared.id, { expectedVersion: 3, decision: 'APPROVE' });
    expect(undone.match.unmatch).toMatchObject({ decidedAlone: false });
    await assertBooksAgree();
});

test('the database holds the rule by itself', async () => {
    const match = await ownProposal();
    const decided = { matchStatus: 'APPROVED', journalId: 'j', decidedByUserId: w.user.owner, decidedAt: new Date(), version: 2 };
    const write = (data: Record<string, unknown>) => prisma.erpBankMatch.update({ where: { id: match.id }, data });
    // The triggers refuse first; without them the row's own CHECK still does.
    const withoutTriggers = (data: Record<string, unknown>) => prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('ALTER TABLE "ErpBankMatch" DISABLE TRIGGER USER');
        await tx.erpBankMatch.update({ where: { id: match.id }, data });
    });
    // Off: marked as one person's it is refused, and unmarked the ids give it away.
    await expect(write({ ...decided, decidedAlone: true })).rejects.toThrow(/ERP_BANK_SELF_APPROVAL/);
    await expect(withoutTriggers(decided)).rejects.toThrow(/ErpBankMatch_shape/);
    await expect(write({ decidedAlone: true })).rejects.toThrow(/ERP_BANK_MATCH_FIXED/);
    await switchTo(true);
    // On: still never called one person's when it was two.
    await expect(withoutTriggers({ ...decided, decidedByUserId: w.user.controller, decidedAlone: true })).rejects.toThrow(/ErpBankMatch_shape/);
    // Only the reversal of a bank match's journal may be one person's.
    const journal = await prisma.erpJournal.findFirstOrThrow({ where: { tenantId: w.T1, kind: 'SOURCE', source: { sourceSystem: { not: 'ERP_BANK' } } } });
    const alone = {
        tenantId: w.T1, bookId: journal.bookId, periodId: journal.periodId, entryDate: journal.entryDate, documentDate: journal.documentDate, currency: journal.currency,
        restricted: true, totalMinor: journal.totalMinor, lineCount: journal.lineCount, commandHash: journal.commandHash, draftedByUserId: w.user.owner, approvedAlone: true,
    };
    await expect(prisma.erpJournal.create({ data: { ...alone, kind: 'REVERSAL', reversesJournalId: journal.id, commandKey: cmd() } })).rejects.toThrow(/ERP_JOURNAL_SELF_APPROVAL/);
    await expect(prisma.erpJournal.create({ data: { ...alone, kind: 'MANUAL', commandKey: cmd() } })).rejects.toThrow(/ERP_JOURNAL_SELF_APPROVAL/);
    await switchTo(false);
    const row = await prisma.erpBankApprovalSetting.findUniqueOrThrow({ where: { tenantId: w.T1 } });
    await expect(prisma.erpBankApprovalSetting.update({ where: { id: row.id }, data: { onePersonMayDecide: true } })).rejects.toThrow(/ERP_BANK_APPROVAL_SETTING_FIXED/);
});
