/**
 * WHO APPROVES A PAYMENT BATCH, AND WHAT (Inflect Business P21.2), against the
 * real database with row-level security live.
 *
 * Whoever created, edited or submitted a batch never decides it, by the
 * usecase or by the table. An approval is about exact content: an edit, a
 * retired account, a tightened limit, an approver who lost the standing, a
 * past day, an expiry, a row changed in the database and a forged approval
 * each stop the batch before it leaves.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd } from '../helpers/erp-bank-fixture';
import { PAY_BIC, TREASURY_KEYS, payDay, paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import { withSeatsFor } from '../helpers/module-seats';
import { runInTenantContext } from '@/lib/db-context';
import { createErpPaymentBatch, editErpPaymentBatch, readErpPaymentBatch, readPaymentBatchInTx, cancelErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { assertReleasableInTx, decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { decideErpPaymentLimit, proposeErpPaymentLimit } from '@/app-layer/usecases/erp/payment-limits';
import { retireErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { raiseErpOpenItemDispute, resolveErpOpenItemDispute } from '@/app-layer/usecases/erp/open-items';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erppa');
let b: PaymentBook;
let n = 0;
let dayNo = 0;

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
});
afterAll(async () => {
    await w.tearDown(paymentTables(prisma));
    await prisma.$disconnect();
});

/** A day of its own, so one test's day limit is not another's. */
const aDay = () => new Date(new Date(`${payDay()}T00:00:00Z`).getTime() + ++dayNo * 86_400_000).toISOString().slice(0, 10);
const people = { clerk: () => w.ctxOf(w.T1, 'clerk'), owner: () => w.ctxOf(w.T1, 'owner'), controller: () => w.ctxOf(w.T1, 'controller') };
type Who = keyof typeof people;
const oneLine = async (amount = '100.00') => b.line(await b.payable(`APP-${++n}`, amount), await b.payee(`Payee ${n} EOOD`), amount);

async function prepared(opts: { by?: Who; amount?: string; day?: string; lines?: Awaited<ReturnType<typeof oneLine>>[] } = {}) {
    const lines = opts.lines ?? [await oneLine(opts.amount)];
    return (await createErpPaymentBatch(await people[opts.by ?? 'clerk'](), b.bookId, { batchKind: 'SUPPLIER', bankAccountId: b.bankAccountId, executionDay: opts.day ?? aDay(), lines, commandId: cmd() })).batch;
}
const submit = async (batch: { id: string; version: number }, by: Who = 'clerk', approverUserId?: string) =>
    (await submitErpPaymentBatch(await people[by](), batch.id, { expectedVersion: batch.version, approverUserId })).batch;
const decide = async (batch: { id: string; version: number; contentHash: string | null }, by: Who = 'owner', decision: 'APPROVE' | 'RETURN' = 'APPROVE') =>
    decideErpPaymentBatch(await people[by](), batch.id, { expectedVersion: batch.version, decision, contentHash: batch.contentHash as string, ...(decision === 'RETURN' ? { returnCode: 'WRONG_AMOUNT' } : {}) });
const approved = async (opts: Parameters<typeof prepared>[0] = {}) => (await decide(await submit(await prepared(opts)))).batch;
const releasable = async (batchId: string, now = new Date()) => {
    const ctx = await people.owner();
    return runInTenantContext(ctx, async (db) => assertReleasableInTx(db, ctx, await readPaymentBatchInTx(db, ctx, batchId), now));
};
/** A write past every trigger, as somebody with the database would make it. */
async function tamper(sql: string, ...values: unknown[]) {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        expect(await tx.$executeRawUnsafe(sql, ...values)).toBe(1);
    });
}
const inForce = async (limits: { instructionMax?: string; batchMax?: string; dayMax?: string; secondApproverFrom?: string | null; approvalDays?: number } = {}) => {
    const { limit } = await proposeErpPaymentLimit(await people.clerk(), b.bookId, {
        bankAccountId: b.bankAccountId, debtorBic: PAY_BIC, instructionMax: '5000.00', batchMax: '20000.00', dayMax: '100000.00', approvalDays: 7, ...limits, commandId: cmd(),
    });
    await decideErpPaymentLimit(await people.owner(), limit.id, { expectedVersion: limit.version, decision: 'IN_FORCE' });
};
const openTasks = (batchId: string) => prisma.task.findMany({ where: { tenantId: w.T1, links: { some: { entityType: 'PAYMENT_BATCH', entityId: batchId } } }, orderBy: { createdAt: 'asc' } });

describe('one approver', () => {
    test('a batch is submitted, approved by somebody else and may leave; asked again, each act answers what it already did', async () => {
        const made = await prepared();
        const sent = await submitErpPaymentBatch(await people.clerk(), made.id, { expectedVersion: made.version });
        expect(sent).toMatchObject({ replayed: false, batch: { status: 'SUBMITTED', requiredApprovals: 1, submittedByUserId: w.user.clerk } });
        expect(sent.batch.contentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(await submitErpPaymentBatch(await people.clerk(), made.id, { expectedVersion: made.version })).toMatchObject({ replayed: true, batch: { version: sent.batch.version } });

        const yes = await decide(sent.batch);
        expect(yes).toMatchObject({ replayed: false, batch: { status: 'APPROVED', approvals: [{ decision: 'APPROVE', approverUserId: w.user.owner, current: true }], can: { release: true, approve: false } } });
        const days = (new Date(yes.batch.approvalExpiresAt as Date).getTime() - new Date(yes.batch.approvedAt as Date).getTime()) / 86_400_000;
        expect(days).toBe(7);
        expect(await decide(sent.batch)).toMatchObject({ replayed: true, batch: { version: yes.batch.version } });
        expect(await prisma.erpPaymentApproval.count({ where: { batchId: made.id } })).toBe(1);

        expect(await releasable(made.id)).toMatchObject({ lines: [{ amountMinor: 10000 }], approvals: [{ approverUserId: w.user.owner }] });
        const trail = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: made.id, action: { startsWith: 'ERP_PAYMENT_BATCH_' } }, select: { action: true, detailsJson: true } });
        expect(trail.map((t) => t.action).sort()).toEqual(['ERP_PAYMENT_BATCH_APPROVED', 'ERP_PAYMENT_BATCH_PREPARED', 'ERP_PAYMENT_BATCH_SUBMITTED']);
        expect(JSON.stringify(trail)).not.toMatch(/EOOD|BNBG|Invoice/);
    });

    test('whoever prepared, edited or submitted a batch does not decide it, and the refusal is recorded', async () => {
        const created = await submit(await prepared({ by: 'owner' }), 'clerk');
        const edit = await prepared();
        const edited = await submit((await editErpPaymentBatch(await people.owner(), edit.id, { expectedVersion: edit.version, lines: [await oneLine('40.00')] })).batch, 'clerk');
        const submitted = await submit(await prepared(), 'owner');
        for (const batch of [created, edited, submitted]) {
            expect(await reasonOf(decide(batch, 'owner'))).toBe('ERP_PAYMENT_SELF_APPROVAL');
            expect(await reasonOf(decide(batch, 'owner', 'RETURN'))).toBe('ERP_PAYMENT_SELF_APPROVAL');
            expect((await readErpPaymentBatch(await people.owner(), batch.id)).can).toMatchObject({ approve: false, return: false });
            expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: batch.id } })).toBe(2);
            // Not beside the usecase either.
            await expect(prisma.erpPaymentApproval.create({
                data: { tenantId: w.T1, batchId: batch.id, revision: batch.revision, decision: 'APPROVE', contentHash: batch.contentHash as string, approvalSeal: 'x'.repeat(64), approverUserId: w.user.owner, decidedAt: new Date() },
            })).rejects.toThrow(/ERP_PAYMENT_SELF_APPROVAL/);
            expect((await decide(batch, 'controller')).batch.status).toBe('APPROVED');
        }
    });

    test('approving takes the approving key, a person and the batch of this workspace', async () => {
        const batch = await submit(await prepared());
        const other = await createErpPaymentBatch(await people.owner(), b.bookId, { batchKind: 'SUPPLIER', bankAccountId: b.bankAccountId, executionDay: aDay(), lines: [await oneLine()], commandId: cmd() });
        const byOwner = await submit(other.batch, 'owner');
        expect(await reasonOf(decide(byOwner, 'clerk'))).not.toBe('resolved');
        const key = { ...(await people.owner()), apiKeyId: 'key-1' };
        await expect(decideErpPaymentBatch(key, batch.id, { expectedVersion: batch.version, decision: 'APPROVE', contentHash: batch.contentHash as string })).rejects.toMatchObject({ status: 403 });
        const abroad = await w.ctxOf(w.T2, 'owner2');
        await expect(decideErpPaymentBatch(abroad, batch.id, { expectedVersion: batch.version, decision: 'APPROVE', contentHash: batch.contentHash as string })).rejects.toMatchObject({ status: 404 });
        await expect(submitErpPaymentBatch(abroad, batch.id, { expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
        expect(await prisma.erpPaymentApproval.count({ where: { batchId: batch.id } })).toBe(0);
    });

    test('sent back, it is a new revision; the old hash and version decide nothing', async () => {
        const first = await submit(await prepared());
        const back = await decide(first, 'owner', 'RETURN');
        expect(back.batch).toMatchObject({ status: 'PREPARED', revision: 2, contentHash: null, approvals: [{ decision: 'RETURN', returnCode: 'WRONG_AMOUNT', current: false }] });
        expect(await decide(first, 'owner', 'RETURN')).toMatchObject({ replayed: true });
        expect(await reasonOf(decide(first, 'controller'))).toBe('ERP_STALE_VERSION');
        const second = await submit(back.batch);
        expect(second.contentHash).not.toBe(first.contentHash);
        expect(await reasonOf(decide({ ...second, contentHash: first.contentHash }))).toBe('ERP_PAYMENT_CONTENT_CHANGED');
        // Whoever returned the last revision may approve this one.
        expect((await decide(second)).batch.status).toBe('APPROVED');
        expect(await reasonOf(decideErpPaymentBatch(await people.owner(), first.id, { expectedVersion: 1, decision: 'RETURN', contentHash: first.contentHash as string }))).toBe('ERP_FIELD_INVALID');
    });

    test('an edit after approval withdraws it, whoever gave it', async () => {
        const lines = [await oneLine('100.00'), await oneLine('50.00')];
        const yes = await approved({ lines });
        const edited = (await editErpPaymentBatch(await people.clerk(), yes.id, { expectedVersion: yes.version, lines: [lines[0]] })).batch;
        expect(edited).toMatchObject({ status: 'PREPARED', revision: 2, contentHash: null, approvedAt: null, approvalExpiresAt: null, total: '100.00', lineCount: 1 });
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_BATCH_STATE');
        const again = await submit(edited);
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_BATCH_STATE');
        // The approval of the first revision does not count towards the second.
        await expect(prisma.erpPaymentBatch.update({ where: { id: yes.id }, data: { batchStatus: 'APPROVED', approvedAt: new Date(), approvalExpiresAt: new Date(Date.now() + 1e8), version: again.version + 1 } })).rejects.toThrow(/ERP_PAYMENT_NOT_APPROVED/);
        expect((await decide(again)).batch.status).toBe('APPROVED');
    });
});

describe('what changed since', () => {
    test('a payee retired after approval stops the batch', async () => {
        const line = await oneLine();
        const yes = await approved({ lines: [line] });
        const payee = await prisma.erpPayee.findUniqueOrThrow({ where: { id: line.payeeId } });
        await retireErpPayee(await people.clerk(), payee.id, { expectedVersion: payee.version, retireCode: 'SUSPECTED_FRAUD' });
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYEE_NOT_VERIFIED');
    });

    test('a payee retired before the decision stops the approval, and the batch can still be sent back', async () => {
        const line = await oneLine();
        const batch = await submit(await prepared({ lines: [line] }));
        const payee = await prisma.erpPayee.findUniqueOrThrow({ where: { id: line.payeeId } });
        await retireErpPayee(await people.clerk(), payee.id, { expectedVersion: payee.version, retireCode: 'ACCOUNT_CHANGED' });
        expect(await reasonOf(decide(batch))).toBe('ERP_PAYEE_NOT_VERIFIED');
        const back = await decide(batch, 'owner', 'RETURN');
        expect(await reasonOf(submit(back.batch))).toBe('ERP_PAYEE_NOT_VERIFIED');
    });

    test('an approver who no longer may approve does not count, and does once it is given back', async () => {
        const batch = await submit(await prepared());
        await decide(batch, 'controller');
        const who = { tenantId_userId: { tenantId: w.T1, userId: w.user.controller } };
        const refused = async (data: Parameters<typeof prisma.tenantMembership.update>[0]['data']) => {
            await prisma.tenantMembership.update({ where: who, data });
            try {
                return await reasonOf(releasable(batch.id));
            } finally {
                await prisma.tenantMembership.update({ where: who, data: { role: 'OWNER', status: 'ACTIVE', restrictedAccess: TREASURY_KEYS } });
            }
        };
        expect(await refused({ role: 'EDITOR' })).toBe('ERP_PAYMENT_APPROVER_STANDING');
        expect(await refused({ restrictedAccess: ['erp.bank_view'] })).toBe('ERP_PAYMENT_APPROVER_STANDING');
        expect(await refused({ status: 'DEACTIVATED' })).toBe('ERP_PAYMENT_APPROVER_STANDING');
        // A seat taken back takes nothing from what was approved while they had one (#6939).
        expect(await withSeatsFor(prisma, w.T1, 'ERP', [w.user.owner], () => reasonOf(releasable(batch.id)))).toBe('resolved');
        expect(await reasonOf(releasable(batch.id))).toBe('resolved');
    });

    test('an approval lasts as long as the limit says and no batch leaves after its day', async () => {
        const day = aDay();
        const yes = await approved({ day });
        const expires = new Date(yes.approvalExpiresAt as Date).getTime();
        expect(await reasonOf(releasable(yes.id, new Date(expires)))).toBe('ERP_PAYMENT_APPROVAL_EXPIRED');
        const dayAfter = new Date(`${day}T12:00:00Z`).getTime() + 86_400_000;
        expect(dayAfter).toBeLessThan(expires + 30 * 86_400_000);
        await tamper('UPDATE "ErpPaymentBatch" SET "approvalExpiresAt" = $2 WHERE "id" = $1', yes.id, new Date(dayAfter + 86_400_000));
        expect(await reasonOf(releasable(yes.id, new Date(dayAfter)))).toBe('ERP_PAYMENT_DAY_PAST');
    });
});

describe('a disputed bill', () => {
    const dispute = async (itemId: string) => (await raiseErpOpenItemDispute(await people.clerk(), itemId, { disputeCode: 'QUANTITY', amount: '10.00', commandId: cmd() })).dispute;

    test('is not prepared, submitted, approved or released while the dispute is open', async () => {
        const [line, other] = [await oneLine(), await oneLine()];
        const itemId = line.openItemId as string;
        let open = await dispute(itemId);
        expect(await reasonOf(prepared({ lines: [other, line] }))).toBe('ERP_PAYMENT_ITEM_DISPUTED');
        const settle = async () => resolveErpOpenItemDispute(await people.clerk(), open.id, { expectedVersion: open.version, resolutionCode: 'UPHELD' });
        await settle();
        const batch = await prepared({ lines: [other, line] });

        open = await dispute(itemId);
        expect(await reasonOf(submit(batch))).toBe('ERP_PAYMENT_ITEM_DISPUTED');
        await settle();
        const sent = await submit(batch);
        open = await dispute(itemId);
        expect(await reasonOf(decide(sent))).toBe('ERP_PAYMENT_ITEM_DISPUTED');
        await settle();
        const yes = (await decide(sent)).batch;
        open = await dispute(itemId);
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_ITEM_DISPUTED');
        await settle();
        expect(await reasonOf(releasable(yes.id))).toBe('resolved');
    });
});

describe('content changed beside the product', () => {
    test('a payee given another payee\'s account in the database is paid by nothing, and the batch can still be sent back', async () => {
        const [line, thief] = [await oneLine(), await oneLine()];
        const swap = async () => {
            const [a, z] = await prisma.$queryRawUnsafe<{ id: string; stored: string }[]>(
                'SELECT "id", "payeeAccountNumber" AS "stored" FROM "ErpPayee" WHERE "id" = ANY($1::text[]) ORDER BY "id" = $2 DESC', [line.payeeId, thief.payeeId], line.payeeId);
            await tamper('UPDATE "ErpPayee" SET "payeeAccountNumber" = $2 WHERE "id" = $1', a.id, z.stored);
            await tamper('UPDATE "ErpPayee" SET "payeeAccountNumber" = $2 WHERE "id" = $1', z.id, a.stored);
        };
        const draft = await prepared({ lines: [line] });
        await swap();
        expect(await reasonOf(submit(draft))).toBe('ERP_PAYEE_ACCOUNT_ALTERED');
        await swap();
        const sent = await submit(draft);
        await swap();
        expect(await reasonOf(decide(sent))).toBe('ERP_PAYEE_ACCOUNT_ALTERED');
        await swap();
        const yes = (await decide(sent)).batch;
        expect(await reasonOf(releasable(yes.id))).toBe('resolved');
        await swap();
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYEE_ACCOUNT_ALTERED');

        const other = await submit(await prepared({ lines: [await oneLine()] }));
        const [{ payeeId }] = await prisma.erpPaymentInstruction.findMany({ where: { batchId: other.id }, select: { payeeId: true } });
        await tamper('UPDATE "ErpPayee" SET "payeeAccountNumber" = (SELECT "payeeAccountNumber" FROM "ErpPayee" WHERE "id" = $2) WHERE "id" = $1', payeeId, line.payeeId);
        expect((await decide(other, 'owner', 'RETURN')).batch.status).toBe('PREPARED');
    });

    test.each([
        ['an amount', async (id: string) => {
            await tamper('UPDATE "ErpPaymentInstruction" SET "amountMinor" = "amountMinor" - 1 WHERE "batchId" = $1', id);
            await tamper('UPDATE "ErpPaymentBatch" SET "totalMinor" = "totalMinor" - 1 WHERE "id" = $1', id);
        }],
        ['a payee name', async (id: string) => tamper('UPDATE "ErpPayee" SET "payeeLegalName" = \'Thief EOOD\' WHERE "id" = (SELECT "payeeId" FROM "ErpPaymentInstruction" WHERE "batchId" = $1)', id)],
        ['the day', async (id: string) => tamper('UPDATE "ErpPaymentBatch" SET "executionDay" = "executionDay" + 1 WHERE "id" = $1', id)],
        ['the payment reason', async (id: string) => tamper('UPDATE "ErpPaymentInstruction" SET "remittanceText" = \'Other\' WHERE "batchId" = $1', id)],
    ])('%s changed in the database stops an approval and a release', async (_what, change) => {
        const waiting = await submit(await prepared());
        await change(waiting.id);
        expect(await reasonOf(decide(waiting))).toBe('ERP_PAYMENT_CONTENT_CHANGED');
        expect((await decide(waiting, 'owner', 'RETURN')).batch.status).toBe('PREPARED');
        const yes = await approved();
        await change(yes.id);
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_CONTENT_CHANGED');
    });

    test('rewriting the stored hash too does not help: the approval was sealed over the old one', async () => {
        const [yes, other] = [await approved(), await submit(await prepared())];
        await tamper('UPDATE "ErpPaymentBatch" SET "contentHash" = $2 WHERE "id" = $1', yes.id, other.contentHash);
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_CONTENT_CHANGED');
        await tamper('UPDATE "ErpPaymentBatch" SET "contentHash" = $2 WHERE "id" = $1', yes.id, yes.contentHash);
        expect(await reasonOf(releasable(yes.id))).toBe('resolved');
        await tamper('UPDATE "ErpPaymentApproval" SET "contentHash" = $2 WHERE "batchId" = $1', yes.id, other.contentHash);
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_SEAL_INVALID');
    });

    test('an approval written by hand, moved to another person or re-dated releases nothing', async () => {
        const forged = await submit(await prepared());
        await tamper('INSERT INTO "ErpPaymentApproval" ("id", "tenantId", "batchId", "revision", "decision", "contentHash", "approvalSeal", "approverUserId", "decidedAt") VALUES ($1, $2, $3, 1, \'APPROVE\', $4, $5, $6, now())',
            `forged-${n}`, w.T1, forged.id, forged.contentHash, 'a'.repeat(64), w.user.owner);
        await tamper('UPDATE "ErpPaymentBatch" SET "batchStatus" = \'APPROVED\', "approvedAt" = now(), "approvalExpiresAt" = now() + interval \'5 days\' WHERE "id" = $1', forged.id);
        expect(await reasonOf(releasable(forged.id))).toBe('ERP_PAYMENT_SEAL_INVALID');
        const moved = await approved();
        await tamper('UPDATE "ErpPaymentApproval" SET "approverUserId" = $2 WHERE "batchId" = $1', moved.id, w.user.controller);
        expect(await reasonOf(releasable(moved.id))).toBe('ERP_PAYMENT_SEAL_INVALID');
        const redated = await approved();
        await tamper('UPDATE "ErpPaymentApproval" SET "decidedAt" = "decidedAt" + interval \'1 hour\' WHERE "batchId" = $1', redated.id);
        expect(await reasonOf(releasable(redated.id))).toBe('ERP_PAYMENT_SEAL_INVALID');
        const none = await approved();
        await tamper('DELETE FROM "ErpPaymentApproval" WHERE "batchId" = $1', none.id);
        expect(await reasonOf(releasable(none.id))).toBe('ERP_PAYMENT_NOT_APPROVED');
        const asPreparer = await approved();
        await tamper('UPDATE "ErpPaymentBatch" SET "preparedByUserIds" = array_append("preparedByUserIds", $2) WHERE "id" = $1', asPreparer.id, w.user.owner);
        expect(await reasonOf(releasable(asPreparer.id))).toBe('ERP_PAYMENT_NOT_APPROVED');
    });
});

describe('limits', () => {
    afterEach(async () => { await inForce(); });

    test('two approvers are two people, whatever the order or the timing', async () => {
        await inForce({ secondApproverFrom: '100.00' });
        const small = await submit(await prepared({ amount: '99.99' }));
        expect(small.requiredApprovals).toBe(1);
        const batch = await submit(await prepared({ amount: '100.00' }), 'clerk', w.user.owner);
        expect(batch.requiredApprovals).toBe(2);
        const one = await decide(batch, 'owner');
        expect(one.batch).toMatchObject({ status: 'SUBMITTED', approvedAt: null, can: { approve: false, return: false, release: false } });
        expect(await decide(batch, 'owner')).toMatchObject({ replayed: true });
        expect(await reasonOf(decide(one.batch, 'owner'))).toBe('ERP_PAYMENT_ALREADY_DECIDED');
        expect(await reasonOf(decide(one.batch, 'owner', 'RETURN'))).toBe('ERP_PAYMENT_ALREADY_DECIDED');
        expect(await reasonOf(releasable(batch.id))).toBe('ERP_PAYMENT_BATCH_STATE');
        const two = await decide(one.batch, 'controller');
        expect(two.batch).toMatchObject({ status: 'APPROVED' });
        expect((await releasable(batch.id)).approvals).toHaveLength(2);
        expect((await openTasks(batch.id)).map((t) => t.status)).toEqual(['CLOSED']);
    });

    test('two approvers at once: one decision each, one after the other', async () => {
        await inForce({ secondApproverFrom: '100.00' });
        const batch = await submit(await prepared({ amount: '100.00' }));
        const [x, y] = await Promise.all([reasonOf(decide(batch, 'owner')), reasonOf(decide(batch, 'controller'))]);
        expect([x, y].sort()).toEqual(['ERP_STALE_VERSION', 'resolved'].sort());
        const now = await readErpPaymentBatch(await people.owner(), batch.id);
        expect(now.status).toBe('SUBMITTED');
        expect((await decide(now, x === 'resolved' ? 'controller' : 'owner')).batch.status).toBe('APPROVED');
        const single = await submit(await prepared({ amount: '10.00' }));
        const twice = await Promise.all([reasonOf(decide(single, 'owner')), reasonOf(decide(single, 'owner')), reasonOf(decide(single, 'controller'))]);
        expect(twice.filter((r) => r === 'resolved').length).toBeGreaterThanOrEqual(1);
        expect(await prisma.erpPaymentApproval.count({ where: { batchId: single.id } })).toBe(1);
    });

    test('a batch over one payment, one batch or the day is not submitted, however the day is split', async () => {
        await inForce({ instructionMax: '100.00', batchMax: '150.00', dayMax: '200.00' });
        expect(await reasonOf(submit(await prepared({ amount: '100.01' })))).toBe('ERP_PAYMENT_LINE_LIMIT');
        const wide = [await oneLine('80.00'), await oneLine('80.00')];
        expect(await reasonOf(submit(await prepared({ lines: wide })))).toBe('ERP_PAYMENT_BATCH_LIMIT');
        const day = aDay();
        const [one, two, three] = [await prepared({ amount: '90.00', day }), await prepared({ amount: '90.00', day }), await prepared({ amount: '90.00', day })];
        // Prepared already, the three together are over the day: none goes first and leaves the rest to slip by.
        expect(await reasonOf(submit(one))).toBe('ERP_PAYMENT_DAY_LIMIT');
        await cancelErpPaymentBatch(await people.clerk(), three.id, { expectedVersion: three.version, cancelCode: 'NOT_NEEDED' });
        const yes = (await decide(await submit(one))).batch;
        const other = await submit(two);
        // A draft on the same day cannot be asked for, and holds up nothing already asked or approved.
        const late = await prepared({ amount: '50.00', day });
        expect(await reasonOf(submit(late))).toBe('ERP_PAYMENT_DAY_LIMIT');
        expect(await reasonOf(releasable(yes.id))).toBe('resolved');
        expect((await decide(other)).batch.status).toBe('APPROVED');
        // Another day does not count towards this one.
        expect((await submit(await prepared({ amount: '90.00' }))).status).toBe('SUBMITTED');
    });

    test('two batches asked for on one day are counted together when they are approved and when they leave', async () => {
        const day = aDay();
        const yes = await approved({ amount: '90.00', day });
        const waiting = await submit(await prepared({ amount: '90.00', day }));
        // Each alone is under the new limit; the two together are not.
        await inForce({ instructionMax: '100.00', batchMax: '150.00', dayMax: '150.00' });
        expect(await reasonOf(decide(waiting))).toBe('ERP_PAYMENT_DAY_LIMIT');
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_DAY_LIMIT');
        // Sent back, it is a draft again and is counted for nobody but itself.
        await decide(waiting, 'owner', 'RETURN');
        expect(await reasonOf(releasable(yes.id))).toBe('resolved');
    });

    test('a payment split over the day still meets the second approver', async () => {
        await inForce({ secondApproverFrom: '100.00' });
        const day = aDay();
        const first = await submit(await prepared({ amount: '60.00', day }));
        expect(first.requiredApprovals).toBe(1);
        const second = await submit(await prepared({ amount: '40.00', day }));
        expect(second.requiredApprovals).toBe(2);
        // The one that already had enough is not held up by the one that needs two.
        expect(await reasonOf(releasable((await decide(first)).batch.id))).toBe('resolved');
        expect((await submit(await prepared({ amount: '39.99', day }))).requiredApprovals).toBe(1);
    });

    test('two batches racing for the last of a day: the second is refused', async () => {
        await inForce({ instructionMax: '150.00', batchMax: '150.00', dayMax: '150.00' });
        const day = aDay();
        const lines = [await oneLine('100.00'), await oneLine('100.00')];
        const make = async (i: number) => submit(await prepared({ lines: [lines[i]], day }));
        const results = await Promise.all([reasonOf(make(0)), reasonOf(make(1))]);
        expect(results).toContain('ERP_PAYMENT_DAY_LIMIT');
    });

    test('a limit tightened after approval stops the batch; one that asks for more people asks for a new submission', async () => {
        const yes = await approved({ amount: '100.00' });
        const waiting = await submit(await prepared({ amount: '100.00' }));
        await inForce({ instructionMax: '99.00' });
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_LINE_LIMIT');
        expect(await reasonOf(decide(waiting))).toBe('ERP_PAYMENT_LINE_LIMIT');
        await inForce({ secondApproverFrom: '50.00' });
        expect(await reasonOf(releasable(yes.id))).toBe('ERP_PAYMENT_LIMIT_CHANGED');
        expect(await reasonOf(decide(waiting))).toBe('ERP_PAYMENT_LIMIT_CHANGED');
    });
});

describe('the approval task', () => {
    test('names the number only, goes to the approver named and closes when they decide', async () => {
        const batch = await submit(await prepared(), 'clerk', w.user.owner);
        const [task] = await openTasks(batch.id);
        expect(task).toMatchObject({ title: `Approve payment batch ${batch.batchNumber}`, description: null, assigneeUserId: w.user.owner, sourceModule: 'ERP', status: 'OPEN' });
        await decide(batch);
        expect(await openTasks(batch.id)).toMatchObject([{ id: task.id, status: 'CLOSED', completedAt: expect.any(Date) }]);
    });

    test('closes when the batch is sent back by somebody else, and is given up when it is edited or cancelled', async () => {
        const back = await submit(await prepared(), 'clerk', w.user.owner);
        const again = await submit((await decide(back, 'controller', 'RETURN')).batch, 'clerk', w.user.owner);
        expect((await openTasks(back.id)).map((t) => t.status)).toEqual(['CLOSED', 'OPEN']);
        const edited = (await editErpPaymentBatch(await people.clerk(), again.id, { expectedVersion: again.version, lines: [await oneLine()] })).batch;
        expect((await openTasks(back.id)).map((t) => t.status)).toEqual(['CLOSED', 'CANCELED']);
        const third = await submit(edited, 'clerk', w.user.owner);
        await cancelErpPaymentBatch(await people.clerk(), third.id, { expectedVersion: third.version, cancelCode: 'NOT_NEEDED' });
        expect((await openTasks(back.id)).map((t) => t.status)).toEqual(['CLOSED', 'CANCELED', 'CANCELED']);
    });

    test('nobody named is no task; a preparer, or somebody who may not approve, is not named', async () => {
        const batch = await prepared({ by: 'owner' });
        for (const who of [w.user.owner, w.user.clerk, w.user.reader, w.user.owner2]) {
            expect(await reasonOf(submit(batch, 'clerk', who))).toBe('ERP_PAYMENT_APPROVER_INVALID');
        }
        // Nor somebody without a seat, where ERP is bought by the seat (#6939).
        expect(await withSeatsFor(prisma, w.T1, 'ERP', [w.user.clerk], () => reasonOf(submit(batch, 'clerk', w.user.controller)))).toBe('ERP_PERSON_WITHOUT_SEAT');
        expect((await submit(batch, 'clerk')).status).toBe('SUBMITTED');
        expect(await openTasks(batch.id)).toEqual([]);
    });
});
