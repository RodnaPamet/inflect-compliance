/**
 * One step of a filing, and what turns payroll into amounts to pay
 * (Inflect Business P24): the rules each write asks before it writes.
 * Synthetic data; the database half is in the erp-declaration integration suites.
 */
import { makeRequestContext } from '../../../helpers/make-context';
import {
    assertOwnerInTx, assertStep, attemptCommand, attemptReplayedInTx, attemptView, authorityOf, cleanMoment, isOpen, type AttemptRow,
} from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import { asDeclarationRefusal, cleanSha256, declarationDigest } from '@/app-layer/usecases/erp/hr/declarations/guards';
import { contentHashOf, declarationSourceInTx, filedBeforeInTx } from '@/app-layer/usecases/erp/hr/declarations/sources';
import { assertSameCommand, mayRegisterPayments, rowCommandId, typedAmountsInTx } from '@/app-layer/usecases/erp/hr/payment-registration';
import type { PayRunRow } from '@/app-layer/usecases/erp/hr/payroll/run-records';
import { accountChangesInTx, standingInstructionsInTx } from '@/app-layer/usecases/erp/hr/payroll/standing-instructions';
import { askedUnderKeysInTx, assertSourcesPayableInTx, doubtedAmountsInTx } from '@/app-layer/usecases/erp/payment-sources';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ZERO_D6 } from '@/lib/erp/declarations/contract';
import { ConflictError } from '@/lib/errors/types';

const ctx = makeRequestContext('ADMIN');
const NOW = new Date('2026-11-10T09:00:00.000Z');
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const fakeDb = (delegates: Record<string, unknown>) => delegates as unknown as PrismaTx;
const rows = (...found: unknown[]) => jest.fn().mockResolvedValue(found);
const reason = (r: string) => ({ status: 409, details: { reason: r } });

const attempt = (over: Partial<AttemptRow> = {}): AttemptRow => ({
    id: 'a', bookId: 'book', attemptService: 'NAP_D1', declarationId: 'd', certificateId: null, attemptNo: 1, attemptStatus: 'READY', contentHash: 'h', adapterCode: 'x', attemptChannel: 'PORTAL',
    ownerUserId: 'owner', authorityId: 'auth', dispatchedAt: null, dispatchedByUserId: null, incomingNumber: null, receivedAt: null, settledAt: null, refileDueDay: null, replacesAttemptId: null,
    version: 1, createdByUserId: 'owner', createdAt: day('2026-11-05'), protocols: [], ...over,
});

describe('an attempt as a screen reads it', () => {
    it('reads as unknown once a day has passed since the handoff with no word', () => {
        const at = (dispatchedAt: string) => attemptView(attempt({ attemptStatus: 'DISPATCHING', dispatchedAt: new Date(dispatchedAt) }), NOW);
        expect(at('2026-11-09T10:00:00.000Z')).toMatchObject({ status: 'DISPATCHING', nextStep: 'RECORD_RECEIPT' });
        expect(at('2026-11-09T08:00:00.000Z')).toMatchObject({ status: 'UNKNOWN', nextStep: 'FIND_OUT', waitingSince: '2026-11-09T08:00:00.000Z' });
    });

    it('is open until it is answered or known not to have been sent', () => {
        expect(['READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED'].map(isOpen)).toEqual([true, true, true, true]);
        expect(['ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'NOT_SENT'].map(isOpen)).toEqual([false, false, false, false]);
    });

    it('answers to the authority its service belongs to', () => {
        expect(['NAP_D1', 'NAP_D6', 'NOI_ANNEX_9', 'NOI_ANNEX_10'].map(authorityOf)).toEqual(['NAP', 'NAP', 'NOI', 'NOI']);
    });
});

describe('a step', () => {
    const thrown = (act: () => unknown): unknown => {
        try {
            act();
        } catch (err) {
            return err;
        }
        return null;
    };

    it('is taken only from where it leads on', () => {
        expect(thrown(() => assertStep(attempt(), 'HANDED_OFF'))).toBeNull();
        expect(thrown(() => assertStep(attempt(), 'ACCEPTED'))).toMatchObject(reason('ERP_DECLARATION_ATTEMPT_STATE'));
        expect(thrown(() => assertStep(attempt({ attemptStatus: 'UNKNOWN' }), 'HANDED_OFF'))).toMatchObject(reason('ERP_DECLARATION_ATTEMPT_STATE'));
    });

    it('happened after the step before it and not in the future, five minutes of clock apart', () => {
        const before = new Date('2026-11-10T08:00:00.000Z');
        expect(cleanMoment('2026-11-10T09:04:00.000Z', before, NOW, 'at').toISOString()).toBe('2026-11-10T09:04:00.000Z');
        for (const value of ['2026-11-10T09:06:00.000Z', '2026-11-10T07:54:00.000Z']) {
            expect(thrown(() => cleanMoment(value, before, NOW, 'at'))).toMatchObject(reason('ERP_DECLARATION_EVENT_TIME'));
        }
        expect(thrown(() => cleanMoment('yesterday', null, NOW, 'at'))).toMatchObject({ status: 400 });
    });

    it('replays under its own command, and refuses the command for anything else', async () => {
        const c = attemptCommand(ctx, 'command-0001', { step: 'RECEIPT', n: 1 });
        const found = (attemptId: string, commandHash: string) => fakeDb({ erpDeclarationAttemptEvent: { findFirst: async () => ({ attemptId, commandHash }) } });
        await expect(attemptReplayedInTx(fakeDb({ erpDeclarationAttemptEvent: { findFirst: async () => null } }), ctx, 'a', c)).resolves.toBe(false);
        await expect(attemptReplayedInTx(found('a', c.commandHash), ctx, 'a', c)).resolves.toBe(true);
        await expect(attemptReplayedInTx(found('b', c.commandHash), ctx, 'a', c)).rejects.toMatchObject(reason('ERP_COMMAND_REUSED'));
        const byAnother = attemptCommand({ ...ctx, userId: 'user-2' }, 'command-0001', { step: 'RECEIPT', n: 1 });
        await expect(attemptReplayedInTx(found('a', c.commandHash), ctx, 'a', byAnother)).rejects.toMatchObject(reason('ERP_COMMAND_REUSED'));
    });

    it('is answered for by an active member who prepares payroll and sees it', async () => {
        const member = (found: unknown) => fakeDb({ tenantMembership: { findFirst: async () => found }, tenant: { findUnique: async () => ({ organizationId: null }) } });
        await expect(assertOwnerInTx(member({ role: 'ADMIN', restrictedAccess: ['erp.payroll_view'], customRole: null }), ctx, 'owner', 'chosen')).resolves.toBeUndefined();
        for (const found of [null, { role: 'ADMIN', restrictedAccess: [], customRole: null }, { role: 'READER', restrictedAccess: ['erp.payroll_view'], customRole: null }]) {
            await expect(assertOwnerInTx(member(found), ctx, 'owner', 'chosen')).rejects.toMatchObject(reason('ERP_DECLARATION_OWNER_NOT_ELIGIBLE'));
        }
    });
});

describe('the guards', () => {
    it('name a database refusal, pass a named one on and leave the rest alone', async () => {
        const failing = (err: Error) => asDeclarationRefusal(() => Promise.reject(err));
        await expect(failing(new Error('ERP_DECLARATION_WRITTEN_ONCE: kept'))).rejects.toMatchObject(reason('ERP_DECLARATION_WRITTEN_ONCE'));
        await expect(failing(new ConflictError('stale', { reason: 'OWN' }))).rejects.toMatchObject(reason('OWN'));
        await expect(failing(new Error('connection lost'))).rejects.toThrow('connection lost');
    });

    it('take a hash of 64 hexadecimal characters, or none', () => {
        expect([cleanSha256(null, 'f'), cleanSha256('', 'f'), cleanSha256('a'.repeat(64), 'f')]).toEqual([null, null, 'a'.repeat(64)]);
        expect(() => cleanSha256('A'.repeat(64), 'f')).toThrow('64 hexadecimal');
    });

    it('digest one value differently for each use', () => {
        expect(new Set((['record', 'record-key', 'column', 'content', 'source', 'detail'] as const).map((d) => declarationDigest(d, { a: 1 }))).size).toBe(6);
    });
});

describe('what a month was made from', () => {
    const month = { bookId: 'book', kind: 'CONTRIBUTIONS', periodLabel: '2026-10' } as const;

    it('counts as accepted only what the authority accepted', async () => {
        const findMany = rows({
            id: 'd', sequence: 1,
            records: ['ACCEPTED', 'PENDING'].map((recordResult) => ({ employmentId: recordResult, recordCode: 'NEW', recordPayload: '{}', recordResult, acceptedReference: null })),
            columns: [{ columnCode: 'NEW', paymentCode: '1', columnMonth: '2026-10', columnDay: day('2026-10-30'), columnPayload: '{}', columnResult: 'REJECTED', acceptedReference: null }],
        });
        const [filed] = await filedBeforeInTx(fakeDb({ erpDeclaration: { findMany } }), 't', month, 2);
        expect(filed.records.map((r) => r.accepted)).toEqual([true, false]);
        expect(filed.columns).toMatchObject([{ accepted: false, columnDay: '2026-10-30' }]);
        expect(findMany.mock.calls[0][0].where).toMatchObject({ declarationStatus: 'APPROVED', sequence: { lt: 2 } });
    });

    it('is nothing while no pay run is approved', async () => {
        const db = fakeDb({ erpPayRun: { findMany: rows({ id: 'r', runKind: 'REGULAR', runStatus: 'DRAFT', accrualOn: day('2026-10-30'), resultsHash: 'h' }) } });
        await expect(declarationSourceInTx(db, 't', month, { increaseBasis: null, permitted: false }, '2026-11-05')).resolves.toBeNull();
    });

    it('is named by a hash that moves with every amount and with the month', () => {
        const composed = { records: [], columns: [], findings: [], owed: ZERO_D6, payBy: '2026-11-25', dueOn: '2026-11-25' };
        const hash = contentHashOf(month, composed);
        expect(contentHashOf(month, { ...composed, findings: [] })).toBe(hash);
        expect(contentHashOf(month, { ...composed, owed: { ...ZERO_D6, incomeTaxMinor: 1 } })).not.toBe(hash);
        expect(contentHashOf({ ...month, periodLabel: '2026-09' }, composed)).not.toBe(hash);
    });
});

describe('making payroll into amounts to pay', () => {
    it('gives each amount of one command an id of its own, the same on a replay', () => {
        const id = rowCommandId('command-0001', 'k1');
        expect([rowCommandId('command-0001', 'k1') === id, rowCommandId('command-0001', 'k2') === id, rowCommandId('command-0002', 'k1') === id]).toEqual([true, false, false]);
        expect(() => assertSameCommand({ commandHash: 'x' }, 'x')).not.toThrow();
        expect(() => assertSameCommand({ commandHash: 'x' }, 'y')).toThrow('another amount to pay');
    });

    it('is offered only to a person who also reads bank records', () => {
        const withBank = (bank_view: boolean): RequestContext => ({ ...ctx, appPermissions: { ...ctx.appPermissions, erp: { ...ctx.appPermissions.erp, bank_view } } });
        expect([mayRegisterPayments(withBank(true)), mayRegisterPayments(withBank(false)), mayRegisterPayments({ ...withBank(true), apiKeyId: 'k' })]).toEqual([true, false, false]);
    });

    it('compares with live typed amounts, and never with a part of them', async () => {
        const q = { bookId: 'book', obligationKinds: ['SALARY'], payeeIds: ['p', 'p'], amountsMinor: [100], from: day('2026-11-01'), to: day('2026-11-30') };
        const typed = { id: 'o', payeeId: 'p', amountMinor: 100, dueDay: day('2026-11-10') };
        const findMany = rows(typed);
        await expect(typedAmountsInTx(fakeDb({ erpPaymentObligation: { findMany } }), ctx, q)).resolves.toEqual([typed]);
        expect(findMany.mock.calls[0][0].where).toMatchObject({ payeeId: { in: ['p'] }, obligationStatus: { in: ['PROPOSED', 'APPROVED'] } });
        const many = fakeDb({ erpPaymentObligation: { findMany: rows(...Array.from({ length: 1001 }, () => typed)) } });
        await expect(typedAmountsInTx(many, ctx, q)).rejects.toMatchObject(reason('ERP_PAYMENT_OBLIGATION_DUPLICATES_UNREAD'));
        await expect(typedAmountsInTx(fakeDb({}), ctx, { ...q, payeeIds: [] })).resolves.toEqual([]);
    });
});

describe('the salary instructions of a run', () => {
    const decidedAt = new Date('2026-11-01T10:00:00.000Z');
    const run = { id: 'run', decidedAt } as PayRunRow;
    const written = (id: string, over: Record<string, unknown> = {}) => ({
        id, version: 1, employmentId: 'emp', instructionKey: id, instructionStatus: 'PREPARED', instructionAmount: '100.00', instructionIban: 'BG-OLD', instructionPayee: 'Synthetic Person',
        payOn: day('2026-11-05'), withdrawalCode: null, withdrawnAt: null, createdAt: decidedAt, ...over,
    });
    const later = new Date('2026-11-03T10:00:00.000Z');
    const db = (recordedAt: Date) => fakeDb({
        erpSalaryInstruction: { findMany: rows(written('first', { instructionStatus: 'WITHDRAWN' }), written('second', { instructionIban: 'BG-NEW', createdAt: later })) },
        erpEmployment: { findMany: rows({ id: 'emp', employeeId: 'person' }) }, erpEmployeeStatutoryRecord: { findMany: rows({ employeeId: 'person', updatedAt: recordedAt }) },
    });

    it('stand without what was taken back, and say which the approval did not ask for', async () => {
        const { standing } = await standingInstructionsInTx(db(later), 't', run);
        expect(standing).toMatchObject([{ id: 'second', payOn: '2026-11-05', accountChangedSinceApproval: true }]);
        const approved = await standingInstructionsInTx(fakeDb({ erpSalaryInstruction: { findMany: rows(written('first')) } }), 't', run);
        expect(approved.standing).toMatchObject([{ id: 'first', accountChangedSinceApproval: false }]);
        await expect(accountChangesInTx(fakeDb({}), 't', approved.standing, approved.written)).resolves.toEqual(new Map());
    });

    it('date a changed account from when it was recorded, never later than the instruction', async () => {
        const changedAt = async (recordedAt: Date) => {
            const { written: all, standing } = await standingInstructionsInTx(db(recordedAt), 't', run);
            return (await accountChangesInTx(db(recordedAt), 't', standing, all)).get('second');
        };
        const recorded = new Date('2026-11-02T10:00:00.000Z');
        await expect(changedAt(recorded)).resolves.toEqual(recorded);
        await expect(changedAt(NOW)).resolves.toEqual(later);
    });
});

describe('an amount to pay, asked again before it is paid', () => {
    const declared = { id: 'o1', bookId: 'book', obligationSource: 'PAYROLL_DECLARATION', sourceKey: 'decl:CONTRIBUTIONS:2026-10:STATE_INSURANCE', amountMinor: 100, payeeId: 'p' };
    const typed = { ...declared, id: 'o2', obligationSource: 'MANUAL' };
    const disputes = (...open: unknown[]) => ({ erpDeclarationDispute: { findMany: rows(...open) } });
    const october = { declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-10' };

    it('is in doubt with the filing it came from, and only then', async () => {
        await expect(doubtedAmountsInTx(fakeDb(disputes(october)), ctx, [declared, typed])).resolves.toEqual(new Set(['o1']));
        await expect(doubtedAmountsInTx(fakeDb(disputes({ ...october, declarationKind: 'TAX' })), ctx, [declared])).resolves.toEqual(new Set());
        await expect(doubtedAmountsInTx(fakeDb({}), ctx, [typed])).resolves.toEqual(new Set());
    });

    it('stops the batch that pays it, naming its line', async () => {
        const db = (...open: unknown[]) => fakeDb({ erpPaymentObligation: { findMany: rows(declared) }, ...disputes(...open) });
        const lines = [{ position: 1, obligationId: null, payeeId: 'q' }, { position: 2, obligationId: 'o1', payeeId: 'p' }];
        await expect(assertSourcesPayableInTx(db(october), ctx, 'book', lines)).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_DECLARATION_DISPUTED', itemId: 'o1', position: 2 } });
        await expect(assertSourcesPayableInTx(db(), ctx, 'book', lines)).resolves.toBeUndefined();
        await expect(assertSourcesPayableInTx(fakeDb({}), ctx, 'book', lines.slice(0, 1))).resolves.toBeUndefined();
    });

    it('asks nothing when no key is named', async () => {
        await expect(askedUnderKeysInTx(fakeDb({}), ctx, { bookId: 'book', source: 'SALARY_INSTRUCTION', keys: [] })).resolves.toEqual([]);
    });
});
