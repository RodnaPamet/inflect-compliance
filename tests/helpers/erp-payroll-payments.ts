/**
 * A payroll shop that can pay what it owes (Inflect Business P24): ordinary
 * accounts for what payroll posts, a bank account with limits, and people
 * holding the three keys payments of payroll take. Declarations are written
 * step by step as their own guards allow. Synthetic throughout.
 */
import { createHash, randomUUID } from 'crypto';
import type { ErpPayrollLiability, PrismaClient } from '@prisma/client';
import { Role } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { createErpBankAccount } from '@/app-layer/usecases/erp/bank-accounts';
import { setErpPayrollPostingMap } from '@/app-layer/usecases/erp/hr/payroll/posting-maps';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { createErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { decideErpPaymentLimit, proposeErpPaymentLimit } from '@/app-layer/usecases/erp/payment-limits';
import { decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { PAYROLL_POSTING_ROLES, type PayrollPostingRole } from '@/lib/erp/payroll/posting';
import { cmd, grantRestricted, IBAN_MAIN } from './erp-bank-fixture';
import { asDate } from './erp-hr-fixtures';
import { PAY_BIC, payDay, payeeIban } from './erp-payment-fixture';
import { openPayrollShop, type PaidPerson, type PayrollShop } from './erp-payroll-fixtures';

const ALL_KEYS = ['erp.payroll_view', 'erp.medical_view', 'erp.bank_view', 'erp.treasury_view'];
export type Owed = Partial<Record<Exclude<ErpPayrollLiability, 'NET_PAY' | 'NET_DEDUCTIONS'>, number>>;
type Batch = Awaited<ReturnType<typeof createErpPaymentBatch>>['batch'];

export interface DeclarationInput {
    readonly kind?: 'CONTRIBUTIONS' | 'TAX';
    readonly period?: string;
    readonly owed: Owed;
    /** Whose records it files; none for a tax declaration. */
    readonly people?: readonly PaidPerson[];
    readonly peopleCount?: number;
    readonly runIds?: readonly string[];
    readonly dueOn?: string;
}

export interface PayoutShop {
    readonly shop: PayrollShop;
    readonly bookId: string;
    readonly tenantId: string;
    readonly bankAccountId: string;
    /** Prepares payroll and payments. */
    readonly clerk: RequestContext;
    /** Approves both. */
    readonly approver: RequestContext;
    /** Releases. */
    readonly releaser: RequestContext;
    /** Holds the bank and treasury keys, never payroll's. */
    readonly blind: RequestContext;
    payee(kind: 'EMPLOYEE' | 'TAX_AUTHORITY', iban?: string, verify?: boolean): Promise<string>;
    /** An approved declaration, with what its month owes. */
    declare(input: DeclarationInput): Promise<string>;
    /** What НАП answered about it. */
    settle(declarationId: string, outcome?: 'ACCEPTED' | 'REJECTED'): Promise<void>;
    approve(obligationId: string): Promise<void>;
    /** A batch of these amounts, each in full. */
    draft(kind: 'TAX' | 'PAYROLL', obligationIds: readonly string[]): Promise<Batch>;
    submit(batch: Batch): Promise<Batch>;
    sign(batch: Batch): Promise<Batch>;
    close(): Promise<void>;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export async function openPayoutShop(prisma: PrismaClient, label: string): Promise<PayoutShop> {
    const shop = await openPayrollShop(prisma, label);
    const { tenantId, bookId, ctxOf, addMember } = shop.ws;
    const releaserId = await addMember('releaser', Role.OWNER);
    const blindId = await addMember('blind', Role.OWNER);
    for (const id of [shop.preparer.userId as string, shop.approverId, releaserId]) await grantRestricted(prisma, tenantId, id, ALL_KEYS);
    await grantRestricted(prisma, tenantId, blindId, ['erp.bank_view', 'erp.treasury_view']);
    const [clerk, approver, releaser, blind] = [await ctxOf(shop.preparer.userId as string), await ctxOf(shop.approverId), await ctxOf(releaserId), await ctxOf(blindId)];

    const accounts = {} as Record<PayrollPostingRole, string>;
    for (const [i, role] of PAYROLL_POSTING_ROLES.entries()) {
        const debit = role.endsWith('EXPENSE');
        accounts[role] = (await prisma.erpAccount.create({
            data: { tenantId, bookId, code: `88${i}`, label: `Payable ${role}`, nature: debit ? 'DEBIT' : 'CREDIT', kind: 'POSTING', controlKind: 'NONE', effectiveFrom: asDate('2026-01-01') },
        })).id;
    }
    await setErpPayrollPostingMap(clerk, bookId, { expectedMapNumber: 1, accounts });
    await prisma.erpAccount.create({
        data: { tenantId, bookId, code: '5031', label: 'Paying bank', nature: 'DEBIT', kind: 'POSTING', controlKind: 'BANK', effectiveFrom: asDate('2026-01-01') },
    });
    const bank = await createErpBankAccount(clerk, bookId, { label: 'Paying account', identifierKind: 'IBAN', identifier: IBAN_MAIN, currency: 'EUR', ledgerAccountCode: '5031' });
    const { limit } = await proposeErpPaymentLimit(clerk, bookId, {
        bankAccountId: bank.id, debtorBic: PAY_BIC, instructionMax: '50000.00', batchMax: '100000.00', dayMax: '900000.00', approvalDays: 7, commandId: cmd(),
    });
    await decideErpPaymentLimit(approver, limit.id, { expectedVersion: limit.version, decision: 'IN_FORCE' });

    const submit = async (b: Batch) => (await submitErpPaymentBatch(clerk, b.id, { expectedVersion: b.version })).batch;
    return {
        shop, tenantId, bookId, bankAccountId: bank.id, clerk, approver, releaser, blind, submit,
        async payee(payeeKind, iban = payeeIban(), verify = true) {
            const { payee } = await createErpPayee(clerk, bookId, { payeeKind, legalName: `Synthetic ${payeeKind}`, iban, bic: PAY_BIC, commandId: cmd() });
            if (verify) await decideErpPayee(approver, payee.id, { expectedVersion: payee.version, decision: 'VERIFY', verifyMethod: 'CALL_BACK_KNOWN_NUMBER', verifyEvidenceRef: 'CALL-1' });
            return payee.id;
        },
        async declare({ kind = 'CONTRIBUTIONS', period = '2026-07', owed, people = [], peopleCount, runIds = [], dueOn = '2026-08-25' }) {
            const sequence = (await prisma.erpDeclaration.count({ where: { bookId, declarationKind: kind, periodLabel: period } })) + 1;
            const d = await prisma.erpDeclaration.create({
                data: {
                    tenantId, bookId, declarationKind: kind, periodLabel: period, sequence, declarationStatus: 'DRAFT', dueOn: asDate(dueOn), sourceHash: sha(randomUUID()), contentHash: sha(randomUUID()),
                    rulesCode: 'SYN', rulesHash: sha('syn'), sourceRunIds: [...runIds], peopleCount: peopleCount ?? people.length, recordCount: people.length, columnCount: 1,
                    findingsJson: [], blockerCount: 0, warningCodes: [], acceptedWarnings: [], preparedByUserId: clerk.userId as string, commandId: randomUUID(), commandHash: sha(randomUUID()),
                },
            });
            await prisma.erpDeclarationColumn.create({
                data: { tenantId, declarationId: d.id, columnPosition: 1, columnCode: 'REGULAR', paymentCode: kind === 'TAX' ? '8' : '5', columnMonth: period, columnDay: asDate(dueOn), columnPayload: '{}', columnHash: sha(randomUUID()) },
            });
            for (const [i, p] of people.entries()) {
                await prisma.erpDeclarationRecord.create({
                    data: { tenantId, declarationId: d.id, employmentId: p.id, recordPosition: i + 1, recordCode: 'INITIAL', recordPayload: '{}', recordHash: sha(randomUUID()), recordKeyHash: sha(randomUUID()) },
                });
            }
            await prisma.erpDeclaration.update({ where: { id: d.id }, data: { declarationStatus: 'PENDING_APPROVAL', submittedByUserId: clerk.userId as string, submittedAt: new Date(), version: 2 } });
            await prisma.erpDeclaration.update({ where: { id: d.id }, data: { declarationStatus: 'APPROVED', decidedByUserId: approver.userId as string, decidedAt: new Date(), version: 3 } });
            for (const [liability, amountMinor] of Object.entries(owed)) {
                await prisma.erpDeclarationLiability.create({ data: { tenantId, declarationId: d.id, liability: liability as ErpPayrollLiability, amountMinor, dueOn: asDate(dueOn) } });
            }
            return d.id;
        },
        async settle(declarationId, outcome = 'ACCEPTED') {
            const d = await prisma.erpDeclaration.findFirstOrThrow({ where: { id: declarationId } });
            const by = clerk.userId as string;
            for (const attemptService of [...(d.recordCount > 0 ? ['NAP_D1'] : []), 'NAP_D6']) {
                const a = await prisma.erpDeclarationAttempt.create({
                    data: {
                        tenantId, bookId, attemptService, declarationId, attemptNo: 1, attemptStatus: 'READY', contentHash: d.contentHash, adapterCode: 'SYN', attemptChannel: 'PORTAL_HANDOFF',
                        ownerUserId: by, authorityId: 'syn-authority', commandId: randomUUID(), commandHash: sha(randomUUID()), createdByUserId: by,
                    },
                });
                const incomingNumber = `SYN-${a.id.slice(-6)}`;
                const steps = [
                    { eventKind: 'HANDED_OFF', to: 'DISPATCHING', data: { dispatchedAt: new Date(), dispatchedByUserId: by } },
                    { eventKind: 'RECEIPT', to: 'RECEIVED', data: { receivedAt: new Date(), incomingNumber } },
                    { eventKind: outcome, to: outcome, data: { settledAt: new Date() } },
                ];
                let from = 'READY';
                for (const [i, s] of steps.entries()) {
                    await prisma.erpDeclarationAttemptEvent.create({
                        data: {
                            tenantId, attemptId: a.id, attemptVersion: i + 2, eventKind: s.eventKind, fromStatus: from, toStatus: s.to, occurredAt: new Date(), acquisition: 'PORTAL',
                            incomingNumber: s.to === 'RECEIVED' ? incomingNumber : null, noticeSha256: s.to === outcome ? sha('notice') : null, outcomeCodes: outcome === 'REJECTED' && s.to === outcome ? ['SYN'] : [],
                            ownerUserId: by, recordedByUserId: by, commandId: randomUUID(), commandHash: sha(randomUUID()),
                        },
                    });
                    await prisma.erpDeclarationAttempt.update({ where: { id: a.id }, data: { attemptStatus: s.to, version: i + 2, ...s.data } });
                    from = s.to;
                }
            }
            await prisma.erpDeclaration.update({ where: { id: declarationId }, data: { settledOutcome: outcome, settledAt: new Date(), version: d.version + 1 } });
        },
        async approve(obligationId) {
            await decideErpPaymentObligation(approver, obligationId, { expectedVersion: 1, decision: 'APPROVE' });
        },
        async draft(batchKind, obligationIds) {
            const rows = await prisma.erpPaymentObligation.findMany({ where: { id: { in: [...obligationIds] } } });
            return (await createErpPaymentBatch(clerk, bookId, {
                batchKind, bankAccountId: bank.id, executionDay: payDay(), commandId: cmd(),
                lines: rows.map((o) => ({ obligationId: o.id, payeeId: o.payeeId, amount: (o.amountMinor / 100).toFixed(2), remittance: 'Synthetic' })),
            })).batch;
        },
        async sign(b) {
            const s = await submit(b);
            return (await decideErpPaymentBatch(approver, s.id, { expectedVersion: s.version, decision: 'APPROVE', contentHash: s.contentHash as string })).batch;
        },
        async close() {
            const q = { where: { tenantId } };
            await prisma.taskLink.deleteMany(q);
            await prisma.task.deleteMany(q);
            await prisma.erpPaymentNotice.deleteMany(q);
            await prisma.erpPaymentApproval.deleteMany(q);
            await prisma.erpPaymentDispatch.deleteMany(q);
            await prisma.erpPaymentInstruction.deleteMany(q);
            await prisma.erpPaymentBatch.deleteMany(q);
            await prisma.erpPaymentLimit.deleteMany(q);
            await prisma.erpPaymentObligation.deleteMany(q);
            await prisma.erpPayee.deleteMany(q);
            await prisma.erpBankAccount.deleteMany(q);
            await prisma.erpDeclarationDispute.deleteMany(q);
            await prisma.erpDeclarationAttemptEvent.deleteMany(q);
            await prisma.erpDeclarationAttempt.deleteMany(q);
            await prisma.erpDeclarationLiability.deleteMany(q);
            await prisma.erpDeclarationColumn.deleteMany(q);
            await prisma.erpDeclarationRecord.deleteMany(q);
            await prisma.erpDeclaration.deleteMany(q);
            await shop.close();
        },
    };
}
