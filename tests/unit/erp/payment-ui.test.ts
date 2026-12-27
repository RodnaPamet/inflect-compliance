/**
 * What the ERP payment batch screens share (Inflect Business P21): the paths,
 * what a payment and a batch wait for, what may be recorded about a payment,
 * and how the batch form becomes the body the route takes. The value lists
 * the server owns are held equal to its source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { SETTLEMENT_MISFITS } from '@/app/t/[tenantSlug]/(app)/erp/payments/[batchId]/SettlementModal';
import { ERP_LINE_STATES } from '@/lib/erp/payments';
import {
    batchNextStep,
    fileClosed,
    formLineOfSeed,
    knownStateCode,
    lineNextStep,
    mayLinkSettlement,
    mayPayAgain,
    mayRecordNotice,
    payableItemsPath,
    paymentBatchesPath,
    paymentChoices,
    paymentCommandFor,
    paymentFormBody,
    seedOfFailedLine,
    seedsOfBatch,
    startingPaymentLine,
    stateCodeWords,
    whyNotPayable,
    type PayableItemWire,
    type PaymentBatchLineWire,
    type PaymentBatchWire,
    type PaymentForm,
} from '@/lib/erp/payment-ui';

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../../src/app-layer/usecases/erp', file), 'utf8');

const PAYEE = { id: 'p1', name: 'Doma AD', accountTail: '4321' };
function item(over: Partial<PayableItemWire> = {}): PayableItemWire {
    return { itemId: 'oi1', supplierId: 's1', label: 'INV-9', dueDay: '2026-12-20', disputed: false, remaining: '100.00', payees: [PAYEE], failed: [], ...over } as unknown as PayableItemWire;
}
function line(over: Partial<PaymentBatchLineWire> = {}): PaymentBatchLineWire {
    return {
        id: 'l1', openItemId: 'oi1', obligationId: null, itemLabel: 'INV-9', itemDisputed: false, payee: { ...PAYEE, kind: 'SUPPLIER', status: 'VERIFIED' }, amount: '60.00', remittance: 'INV-9',
        state: 'PREPARED', stateCode: null, retryOfInstructionId: null, retriedByInstructionId: null, version: 1, ...over,
    } as unknown as PaymentBatchLineWire;
}
const NOTHING = { edit: false, submit: false, cancel: false, approve: false, return: false, release: false, export: false, recordNotice: false, channels: [], settle: false, refresh: false };
function batch(over: Partial<PaymentBatchWire> = {}): PaymentBatchWire {
    return { status: 'PREPARED', revision: 1, preparedByUserIds: ['u-ana'], approvals: [], approvalExpired: false, dispatch: null, can: NOTHING, ...over } as unknown as PaymentBatchWire;
}
const form = (over: Partial<PaymentForm> = {}): PaymentForm => ({ kind: 'SUPPLIER', bankAccountId: 'ba1', executionDay: '2026-12-22', lines: [], ...over });

describe('the paths', () => {
    it('carry only filters the API knows', () => {
        expect(paymentBatchesPath('b1', { status: 'SUBMITTED', kind: 'TAX' })).toBe('/erp/books/b1/payment-batches?status=SUBMITTED&kind=TAX&limit=100');
        expect(paymentBatchesPath('b1', { status: 'PAID', kind: undefined }, 'c2')).toBe('/erp/books/b1/payment-batches?limit=100&cursor=c2');
        expect(payableItemsPath('b1', 'EUR', 'SUPPLIER')).toBe('/erp/books/b1/payable-items?currency=EUR&kind=SUPPLIER&limit=100');
    });
});

describe('the lists the server owns', () => {
    it('name every reason a bank match did not pay something', () => {
        const thrown = [...source('payment-settlement.ts').matchAll(/doesNot\('([A-Z_]+)'\)/g)].map((m) => m[1]);
        expect(thrown.length).toBeGreaterThan(0);
        expect([...new Set(thrown)].sort()).toEqual([...SETTLEMENT_MISFITS].sort());
    });

    it('have words for every code the server writes beside a payment', () => {
        const written = [
            ...source('payment-batches.ts').matchAll(/const (?:EDITED_OUT|BATCH_CANCELLED) = '([A-Z_]+)'/g),
            ...source('payment-dispatch.ts').matchAll(/ERP_PROVIDER_REFUSED = '([A-Z_]+)'/g),
        ].map((m) => m[1]);
        expect(written).toHaveLength(3);
        for (const code of [...written, 'NO_ANSWER', 'CONFLICTING_NOTICES', 'PROVIDER_SETTLED', 'NO_FUNDS']) expect(knownStateCode(code)).toBe(code);
        expect(knownStateCode('AC04')).toBeNull();
        expect(knownStateCode(null)).toBeNull();
    });

    it("say what a bank's own refusal code means and keep the code, or show it as it came", () => {
        const words = (known: string) => `[${known}]`;
        expect(stateCodeWords('ACCOUNT_CLOSED', words)).toBe('[ACCOUNT_CLOSED]');
        expect(stateCodeWords('AC04', words)).toBe('[ACCOUNT_CLOSED] (AC04)');
        expect(stateCodeWords('AM04', words)).toBe('[NO_FUNDS] (AM04)');
        expect(stateCodeWords('ZZ99', words)).toBe('ZZ99');
        expect(stateCodeWords('constructor', words)).toBe('constructor');
        expect(stateCodeWords(null, words)).toBeNull();
    });
});

describe('what a payment waits for', () => {
    it.each([
        ['DISPATCHED', null, true, 'uploadFile'],
        ['DISPATCHED', null, false, 'waitProvider'],
        ['UNKNOWN', 'NO_ANSWER', false, 'held'],
        ['UNKNOWN', 'CONFLICTING_NOTICES', true, 'conflict'],
        ['ACCEPTED', null, true, 'waitStatement'],
        ['ACCEPTED', 'PROVIDER_SETTLED', false, 'providerSettled'],
        ['REJECTED', 'NO_FUNDS', true, 'payAgain'],
        ['RETURNED', null, true, 'payAgain'],
        ['SETTLED', null, true, null],
        ['PREPARED', null, true, null],
    ] as const)('%s with %s (by file: %s) is %s', (state, stateCode, byFile, next) => {
        expect(lineNextStep(line({ state, stateCode }), byFile)).toBe(next);
    });

    it('says a failed payment was already made again', () => {
        expect(lineNextStep(line({ state: 'REJECTED', retriedByInstructionId: 'l9' }), true)).toBe('madeAgain');
        expect(mayPayAgain(line({ state: 'REJECTED', retriedByInstructionId: 'l9' }), true)).toBe(false);
        expect(mayPayAgain(line({ state: 'REJECTED' }), true)).toBe(true);
        expect(mayPayAgain(line({ state: 'REJECTED' }), false)).toBe(false);
    });

    it('never offers to pay a held payment again', () => {
        for (const state of ERP_LINE_STATES) expect(mayPayAgain(line({ state }), true)).toBe(state === 'REJECTED' || state === 'RETURNED');
    });

    it('lets a person speak for a provider only once the payment is held', () => {
        const sent = (channel: string) => batch({ status: 'RELEASED', dispatch: { channel } as never, can: { ...NOTHING, recordNotice: true } });
        expect(mayRecordNotice(sent('PROVIDER'), line({ state: 'DISPATCHED' }))).toBe(false);
        expect(mayRecordNotice(sent('PROVIDER'), line({ state: 'UNKNOWN' }))).toBe(true);
        expect(mayRecordNotice(sent('BANK_FILE'), line({ state: 'DISPATCHED' }))).toBe(true);
        expect(mayRecordNotice(sent('BANK_FILE'), line({ state: 'SETTLED' }))).toBe(false);
        expect(mayRecordNotice(batch({ status: 'RELEASED', dispatch: { channel: 'BANK_FILE' } as never }), line({ state: 'DISPATCHED' }))).toBe(false);
        const settles = batch({ status: 'RELEASED', can: { ...NOTHING, settle: true } });
        expect(mayLinkSettlement(settles, line({ state: 'ACCEPTED' }))).toBe(true);
        expect(mayLinkSettlement(settles, line({ state: 'SETTLED' }))).toBe(false);
        expect(mayLinkSettlement(sent('BANK_FILE'), line({ state: 'ACCEPTED' }))).toBe(false);
    });

    it('never says to upload a file that is closed', () => {
        const file = (lines: PaymentBatchLineWire[], channel = 'BANK_FILE') => fileClosed(batch({ status: 'RELEASED', dispatch: { channel } as never, lines }));
        const out = line({ state: 'DISPATCHED' });
        expect(file([out, line({ state: 'ACCEPTED' })])).toBe(false);
        expect(file([out, line({ state: 'REJECTED' })])).toBe(true);
        expect(file([out, line({ state: 'ACCEPTED', retriedByInstructionId: 'l9' })])).toBe(true);
        expect(file([out, line({ state: 'REJECTED' })], 'PROVIDER')).toBe(false);
        expect(lineNextStep(out, true, true)).toBe('waitBank');
        expect(lineNextStep(out, false, true)).toBe('waitProvider');
    });
});

describe('what a batch waits for', () => {
    const approval = (over: object) => ({ id: 'a1', revision: 1, current: true, decision: 'APPROVE', returnCode: null, approverUserId: 'u-ivo', decidedAt: '', ...over }) as never;
    it.each([
        ['nobody submitted it', batch({ can: { ...NOTHING, submit: true } }), 'submit'],
        ['it was sent back', batch({ revision: 2, approvals: [approval({ decision: 'RETURN', current: false })], can: { ...NOTHING, submit: true } }), 'returned'],
        ['it was changed after it was sent back', batch({ revision: 3, approvals: [approval({ decision: 'RETURN', current: false })], can: { ...NOTHING, submit: true } }), 'submit'],
        ['this person prepared it', batch({ status: 'SUBMITTED', preparedByUserIds: ['u-ivo'] }), 'ownPrepared'],
        ['this person may approve it', batch({ status: 'SUBMITTED', can: { ...NOTHING, approve: true } }), 'approve'],
        ['this person approved it already', batch({ status: 'SUBMITTED', approvals: [approval({})] }), 'secondApproval'],
        ['somebody else approves', batch({ status: 'SUBMITTED' }), 'otherApproves'],
        ['its approval ran out', batch({ status: 'APPROVED', approvalExpired: true }), 'expired'],
        ['this person may send it', batch({ status: 'APPROVED', can: { ...NOTHING, release: true } }), 'release'],
        ['this person prepared it and may not send it', batch({ status: 'APPROVED', preparedByUserIds: ['u-ivo'] }), 'ownPreparedRelease'],
        ['it was sent', batch({ status: 'RELEASED' }), null],
    ])('when %s', (_when, b, next) => {
        expect(batchNextStep(b, 'u-ivo')).toBe(next);
    });
});

describe('the batch form', () => {
    it('says why an item cannot be chosen', () => {
        expect(whyNotPayable(item())).toBeNull();
        expect(whyNotPayable(item({ payees: [] }))).toBe('NO_PAYEE');
        expect(whyNotPayable(item({ disputed: true }))).toBe('DISPUTED');
        expect(whyNotPayable(item({ remaining: '0.00' }))).toBe('IN_PAYMENTS');
    });

    it('starts with what remains and the only verified account, and asks when there are two', () => {
        const [one] = paymentChoices([], [item()]);
        expect(startingPaymentLine(one)).toEqual({ key: 'oi1', payeeId: 'p1', amount: '100.00', remittance: 'INV-9', retryOfInstructionId: '' });
        const [two] = paymentChoices([], [item({ payees: [PAYEE, { ...PAYEE, id: 'p2' }] as never })]);
        expect(startingPaymentLine(two).payeeId).toBe('');
        expect(paymentFormBody(form({ lines: [startingPaymentLine(two)] }), [two])).toEqual({ ok: false, missing: 'payee', key: 'oi1' });
    });

    it('builds the body the route takes, an obligation for taxes and salaries', () => {
        const choices = paymentChoices([], [item()]);
        const lines = [{ ...startingPaymentLine(choices[0]), amount: ' 25.5 ' }];
        expect(paymentFormBody(form({ lines }), choices)).toEqual({ ok: true, body: { executionDay: '2026-12-22', lines: [{ openItemId: 'oi1', payeeId: 'p1', amount: '25.50', remittance: 'INV-9' }] } });
        const tax = paymentFormBody(form({ kind: 'TAX', lines }), choices);
        expect(tax.ok && tax.body.lines[0]).toEqual({ obligationId: 'oi1', payeeId: 'p1', amount: '25.50', remittance: 'INV-9' });
    });

    it.each([
        ['bankAccount', form({ bankAccountId: '' })],
        ['executionDay', form({ executionDay: '' })],
        ['lines', form()],
        ['tooMuch', form({ lines: [{ key: 'oi1', payeeId: 'p1', amount: '100.01', remittance: 'x', retryOfInstructionId: '' }] })],
        ['amount', form({ lines: [{ key: 'oi1', payeeId: 'p1', amount: '0', remittance: 'x', retryOfInstructionId: '' }] })],
        ['remittance', form({ lines: [{ key: 'oi1', payeeId: 'p1', amount: '1', remittance: ' ', retryOfInstructionId: '' }] })],
        ['blocked', form({ lines: [{ key: 'gone', payeeId: 'p1', amount: '1', remittance: 'x', retryOfInstructionId: '' }] })],
    ])('says it still needs %s', (missing, f) => {
        const built = paymentFormBody(f, paymentChoices([], [item()]));
        expect(built.ok ? null : built.missing).toBe(missing);
    });

    it('opens an edit with what the batch holds, whatever else the item has left', () => {
        const seeds = seedsOfBatch([line(), line({ id: 'l2', state: 'WITHDRAWN' })]);
        expect(seeds).toHaveLength(1);
        // The rest of the item is in payments, this one included, so nothing is left beside it.
        const choices = paymentChoices(seeds, [item({ remaining: '0.00' }), item({ itemId: 'oi2', label: 'INV-10' })]);
        expect(choices.map((c) => [c.key, c.blocked])).toEqual([['held:l1', null], ['oi2', null]]);
        const built = paymentFormBody(form({ lines: seeds.map(formLineOfSeed) }), choices);
        expect(built.ok && built.body.lines).toEqual([{ openItemId: 'oi1', payeeId: 'p1', amount: '60.00', remittance: 'INV-9' }]);
    });

    it('makes a failed payment again as a new one that names it', () => {
        const seed = seedOfFailedLine(line({ state: 'REJECTED' }));
        const built = paymentFormBody(form({ lines: [formLineOfSeed(seed)] }), paymentChoices([seed], [item()]));
        expect(built.ok && built.body.lines[0]).toMatchObject({ openItemId: 'oi1', amount: '60.00', retryOfInstructionId: 'l1' });
    });

    it('keeps the command id while the same thing is sent again', () => {
        const first = paymentCommandFor(null, 'erp-payment-batch', { a: 1 });
        expect(paymentCommandFor(first, 'erp-payment-batch', { a: 1 }).id).toBe(first.id);
        expect(paymentCommandFor(first, 'erp-payment-batch', { a: 2 }).id).not.toBe(first.id);
    });
});
