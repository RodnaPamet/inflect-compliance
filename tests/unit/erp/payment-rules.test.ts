/** The payment rules, the bank file and the provider contract (P21), pure. */
import {
    ERP_HOLD_CONFLICT, ERP_BATCH_KINDS, ERP_LINE_STATES, ERP_PROVIDER_SETTLED, approvedContentOf, auditMoney, bankFileStands, effectiveDispatchState, endToEndRefOf, limitDecision, noticeDecision,
    releaseChannelsOf,
    type ApprovedContent, type ErpLineState, type LineStanding, type NoticeFacts,
} from '@/lib/erp/payments';
import { checkedBic, checkedIban, paymentFile, testDebtorIban, toBankText, type PaymentFileInput } from '@/lib/erp/payment-file';
import { PAYMENT_ADAPTER_METHODS, readProviderAnswer, type PaymentRequest } from '@/lib/erp/payment-provider/contract';
import { paymentProviderFor } from '@/lib/erp/payment-provider/resolve';
import { ERP_LIVE_PAYMENTS_ACTIVE } from '@/lib/erp/payment-brake';

const T0 = new Date('2026-12-01T10:00:00Z');
const T1 = new Date('2026-12-01T11:00:00Z');
const line = (state: ErpLineState, more: Partial<LineStanding> = {}): LineStanding => ({ state, stateCode: null, lastNoticeAt: null, ...more });
const said = (state: NoticeFacts['state'], more: Partial<NoticeFacts> = {}): NoticeFacts => ({ state, code: state === 'REJECTED' ? 'AC04' : null, at: T1, byPerson: false, ...more });

describe('what a bank says about one payment', () => {
    it('accepts and rejects a payment that left', () => {
        expect(noticeDecision(line('DISPATCHED'), said('ACCEPTED'))).toEqual({ outcome: 'APPLIED', state: 'ACCEPTED', stateCode: null });
        expect(noticeDecision(line('DISPATCHED'), said('REJECTED'))).toEqual({ outcome: 'APPLIED', state: 'REJECTED', stateCode: 'AC04' });
        expect(noticeDecision(line('ACCEPTED'), said('REJECTED'))).toEqual({ outcome: 'APPLIED', state: 'REJECTED', stateCode: 'AC04' });
    });
    it('never settles on a provider\'s word', () => {
        expect(noticeDecision(line('DISPATCHED'), said('SETTLED'))).toEqual({ outcome: 'APPLIED', state: 'ACCEPTED', stateCode: ERP_PROVIDER_SETTLED });
        for (const state of ['DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'REJECTED'] as const) {
            expect(noticeDecision(line(state), said('SETTLED')).state).not.toBe('SETTLED');
        }
    });
    it('changes nothing for a repeat or an older word', () => {
        expect(noticeDecision(line('ACCEPTED'), said('ACCEPTED')).outcome).toBe('NO_CHANGE');
        expect(noticeDecision(line('REJECTED', { stateCode: 'AC04' }), said('REJECTED')).outcome).toBe('NO_CHANGE');
        expect(noticeDecision(line('ACCEPTED', { lastNoticeAt: T1 }), said('REJECTED', { at: T0 }))).toEqual({ outcome: 'STALE', state: 'ACCEPTED', stateCode: null });
    });
    it('takes an older word from a person only about a payment nobody is sure of', () => {
        const older = (state: NoticeFacts['state']) => said(state, { at: T0, byPerson: true });
        // Newer word wins, whoever says the older one: an accepted payment is not freed to be paid again.
        expect(noticeDecision(line('ACCEPTED', { lastNoticeAt: T1 }), older('REJECTED'))).toEqual({ outcome: 'STALE', state: 'ACCEPTED', stateCode: null });
        expect(noticeDecision(line('REJECTED', { stateCode: 'AC04', lastNoticeAt: T1 }), older('ACCEPTED'))).toEqual({ outcome: 'STALE', state: 'REJECTED', stateCode: 'AC04' });
        expect(noticeDecision(line('DISPATCHED', { lastNoticeAt: T1 }), older('REJECTED')).outcome).toBe('STALE');
        const unsure = line('UNKNOWN', { stateCode: ERP_HOLD_CONFLICT, lastNoticeAt: T1 });
        expect(noticeDecision(unsure, older('REJECTED'))).toEqual({ outcome: 'APPLIED', state: 'REJECTED', stateCode: 'AC04' });
        expect(noticeDecision(unsure, older('ACCEPTED'))).toEqual({ outcome: 'APPLIED', state: 'ACCEPTED', stateCode: null });
        // A provider is late there too, and a person's word that is not late counts everywhere.
        expect(noticeDecision(line('UNKNOWN', { stateCode: 'NO_ANSWER', lastNoticeAt: T1 }), said('REJECTED', { at: T0 })).outcome).toBe('STALE');
        expect(noticeDecision(line('ACCEPTED', { lastNoticeAt: T0 }), said('REJECTED', { byPerson: true })).state).toBe('REJECTED');
    });
    it('holds a payment said to be both rejected and accepted until a person decides', () => {
        const held = noticeDecision(line('REJECTED', { stateCode: 'AC04' }), said('ACCEPTED'));
        expect(held).toEqual({ outcome: 'CONFLICT', state: 'UNKNOWN', stateCode: ERP_HOLD_CONFLICT });
        const standing = line('UNKNOWN', { stateCode: held.stateCode, lastNoticeAt: T1 });
        expect(noticeDecision(standing, said('ACCEPTED')).state).toBe('UNKNOWN');
        expect(noticeDecision(standing, said('REJECTED', { byPerson: true })).state).toBe('REJECTED');
    });
    it('holds an acceptance the bank gave before somebody said it never received the payment', () => {
        const never = { state: 'REJECTED' as const, stateCode: 'NEVER_RECEIVED', lastNoticeAt: T1 };
        expect(noticeDecision(never, { state: 'ACCEPTED', code: null, at: T0, byPerson: false })).toMatchObject({ outcome: 'CONFLICT', state: 'UNKNOWN' });
        expect(noticeDecision({ ...never, stateCode: 'OTHER' }, { state: 'ACCEPTED', code: null, at: T0, byPerson: false })).toMatchObject({ outcome: 'STALE', state: 'REJECTED' });
    });
    it('leaves cash and an unsent payment alone', () => {
        expect(noticeDecision(line('SETTLED'), said('REJECTED'))).toEqual({ outcome: 'CONFLICT', state: 'SETTLED', stateCode: null });
        expect(noticeDecision(line('PREPARED'), said('ACCEPTED')).state).toBe('PREPARED');
        expect(noticeDecision(line('WITHDRAWN'), said('ACCEPTED')).state).toBe('WITHDRAWN');
    });
});

describe('limits and content', () => {
    const limit = { instructionMaxMinor: 1000, batchMaxMinor: 1500, dayMaxMinor: 2000, secondApproverFromMinor: 1200 };
    it('names the limit broken, and how many approve', () => {
        expect(limitDecision(limit, [1001], 0)).toEqual({ ok: false, reason: 'ERP_PAYMENT_LINE_LIMIT' });
        expect(limitDecision(limit, [1000, 501], 0)).toEqual({ ok: false, reason: 'ERP_PAYMENT_BATCH_LIMIT' });
        expect(limitDecision(limit, [1000], 1001)).toEqual({ ok: false, reason: 'ERP_PAYMENT_DAY_LIMIT' });
        expect(limitDecision(limit, [1000, 199], 0)).toEqual({ ok: true, requiredApprovals: 1 });
        expect(limitDecision(limit, [1000, 200], 0)).toEqual({ ok: true, requiredApprovals: 2 });
        // Split over the day, it is still the same money on one approver's word.
        expect(limitDecision(limit, [600], 599, 599)).toEqual({ ok: true, requiredApprovals: 1 });
        expect(limitDecision(limit, [600], 600, 600)).toEqual({ ok: true, requiredApprovals: 2 });
    });
    it('signs every recipient, account, amount, the currency and the day', () => {
        const base: ApprovedContent = {
            batchId: 'b', revision: 1, kind: 'SUPPLIER', bankAccountId: 'a', currency: 'EUR', executionDay: '2026-12-10',
            lines: [1, 2].map((position) => ({ position, itemKind: 'OPEN_ITEM' as const, itemId: `i${position}`, payeeId: 'p', payeeName: 'N', payeeAccount: 'BG1', payeeBic: 'B', amountMinor: 5, endToEndRef: 'R', remittance: 'x' })),
        };
        const text = (c: ApprovedContent) => JSON.stringify(approvedContentOf(c));
        expect(text({ ...base, lines: [...base.lines].reverse() })).toBe(text(base));
        const first = base.lines[0];
        for (const changed of [
            { ...base, revision: 2 }, { ...base, currency: 'USD' }, { ...base, executionDay: '2026-12-11' }, { ...base, bankAccountId: 'z' },
            { ...base, lines: [{ ...first, payeeAccount: 'BG2' }, base.lines[1]] }, { ...base, lines: [{ ...first, amountMinor: 6 }, base.lines[1]] },
            { ...base, lines: [{ ...first, payeeName: 'M' }, base.lines[1]] }, { ...base, lines: [first] },
        ]) expect(text(changed)).not.toBe(text(base));
    });
    it('reads a dispatch whose process died as unknown', () => {
        expect(effectiveDispatchState('SENDING', T0, new Date(T0.getTime() + 60_000))).toBe('SENDING');
        expect(effectiveDispatchState('SENDING', T0, T1)).toBe('UNKNOWN');
        expect(effectiveDispatchState('REFUSED', T0, T1)).toBe('REFUSED');
    });
    it('makes references a bank takes', () => {
        expect(endToEndRefOf(12, 3, 'ab12-cd34-ef56')).toMatch(/^[A-Z0-9-]{8,35}$/);
    });
});

describe('what may still be done with a batch that left', () => {
    it('keeps a bank file only while every payment in it is on its way and made nowhere else', () => {
        const on = { state: 'DISPATCHED' as const, retried: false };
        expect(bankFileStands([on, { state: 'ACCEPTED', retried: false }])).toBe(true);
        expect(bankFileStands([])).toBe(false);
        for (const state of ERP_LINE_STATES) expect([state, bankFileStands([on, { state, retried: false }])]).toEqual([state, state === 'DISPATCHED' || state === 'ACCEPTED']);
        expect(bankFileStands([on, { state: 'ACCEPTED', retried: true }])).toBe(false);
    });
    it('lets taxes leave through a provider only', () => {
        expect(ERP_BATCH_KINDS.map((k) => [k, releaseChannelsOf(k)])).toEqual([['SUPPLIER', ['BANK_FILE', 'PROVIDER']], ['TAX', ['PROVIDER']], ['PAYROLL', ['BANK_FILE', 'PROVIDER']]]);
    });
    it('writes no sum of pay in an audit row', () => {
        expect(auditMoney('PAYROLL', { amount: '1.00' })).toEqual({});
        expect(auditMoney('SUPPLIER', { amount: '1.00' })).toEqual({ amount: '1.00' });
    });
});

describe('the bank file', () => {
    const input: PaymentFileInput = {
        messageRef: 'B1-R1', releasedAt: T0, executionDay: '2026-12-10', currency: 'EUR', debtorName: 'Our company', debtorIban: 'BG80BNBG96611020345678', debtorBic: 'BNBGBGSD', live: false,
        lines: [
            { endToEndRef: 'P1-1-ABCDEFGH', amountMinor: 12345, payeeName: 'Доставчик & Ко', payeeAccount: 'BG80BNBG96611020345678', payeeBic: 'BNBGBGSD', remittance: 'Фактура № 10' },
            { endToEndRef: 'P1-2-ABCDEFGH', amountMinor: 5, payeeName: 'Second', payeeAccount: 'BG80BNBG96611020345678', payeeBic: 'BNBGBGSD', remittance: 'Invoice 11' },
        ],
    };
    it('is the same bytes for the same batch, and adds up', () => {
        const a = paymentFile(input);
        expect(a).toEqual(paymentFile(input));
        if (!a.ok) throw new Error(a.problem);
        expect(a.body.split('<CtrlSum>123.50</CtrlSum>')).toHaveLength(3);
        expect(a.body.split('<NbOfTxs>2</NbOfTxs>')).toHaveLength(3);
        expect(a.body).toContain('<Nm>Dostavchik Ko</Nm>');
        expect(a.body).toContain('<Ustrd>Faktura No 10</Ustrd>');
        // Each payment is its own debit on the statement, so each can be matched.
        expect(a.body).toMatch(/<PmtMtd>TRF<\/PmtMtd>\s*<BtchBookg>false<\/BtchBookg>\s*<NbOfTxs>/);
    });
    it('names no real paying account while live payments are off', () => {
        expect(ERP_LIVE_PAYMENTS_ACTIVE).toBe(false);
        const a = paymentFile({ ...input, debtorIban: 'BG18RZBB91550123456789' });
        if (!a.ok) throw new Error(a.problem);
        expect(a.body).not.toContain('BG18RZBB91550123456789');
        expect(a.body).toContain(`<DbtrAcct><Id><IBAN>${testDebtorIban()}</IBAN></Id></DbtrAcct>`);
        expect(a.body).toContain('TEST FILE NOT FOR PAYMENT');
        expect(a.name).toBe('TEST-B1-R1.xml');
        expect(checkedIban(testDebtorIban())).toBe(testDebtorIban());
    });
    it('names the line it cannot say', () => {
        const bad = (more: Partial<PaymentFileInput['lines'][number]>) => paymentFile({ ...input, lines: [input.lines[0], { ...input.lines[1], ...more }] });
        expect(bad({ payeeAccount: 'BG81BNBG96611020345678' })).toEqual({ ok: false, problem: 'PAYEE', line: 2 });
        expect(bad({ payeeBic: 'BNBG' })).toEqual({ ok: false, problem: 'PAYEE', line: 2 });
        expect(bad({ amountMinor: 0 })).toEqual({ ok: false, problem: 'AMOUNT', line: 2 });
        expect(bad({ remittance: '***' })).toEqual({ ok: false, problem: 'REFERENCE', line: 2 });
        expect(paymentFile({ ...input, currency: 'USD' })).toEqual({ ok: false, problem: 'CURRENCY', line: null });
        expect(paymentFile({ ...input, lines: [] })).toEqual({ ok: false, problem: 'NO_LINES', line: null });
    });
    it('reads names, accounts and codes strictly', () => {
        expect(toBankText('Щъркел „Юг“ ООД', 70)).toBe('Shtarkel Yug OOD');
        expect(checkedIban('bg80 bnbg 9661 1020 3456 78')).toBe('BG80BNBG96611020345678');
        expect(checkedIban('DE89370400440532013000')).toBe('DE89370400440532013000');
        expect(checkedIban('DE88370400440532013000')).toBeNull();
        expect(checkedBic('bnbgbgsd')).toBe('BNBGBGSD');
        expect(checkedBic('BNBGBGSDX')).toBeNull();
    });
});

describe('the payment provider', () => {
    const request = (...names: string[]): PaymentRequest => ({
        idempotencyKey: 'k1', environment: 'TEST', executionDay: '2026-12-10', currency: 'EUR',
        lines: names.map((payeeName, i) => ({ endToEndRef: `P1-${i + 1}-ABCDEFGH`, amountMinor: 5, payeeName, payeeAccount: 'x', payeeBic: 'x', remittance: 'x' })),
    });
    const adapter = paymentProviderFor('SYNTHETIC');
    it('can submit once and be asked, and nothing else', () => {
        expect(Object.keys(adapter).sort()).toEqual([...PAYMENT_ADAPTER_METHODS].sort());
    });
    it('answers each line, and leaves a silent one out until asked', async () => {
        const r = await adapter.submit(request('Good', 'SYN REJECT one', 'SYN SILENT one'));
        const first = r.ok ? readProviderAnswer(r.value) : null;
        expect(first?.notices.map((n) => [n.endToEndRef, n.state, n.code])).toEqual([['P1-1-ABCDEFGH', 'ACCEPTED', null], ['P1-2-ABCDEFGH', 'REJECTED', 'AC04']]);
        const later = await adapter.statusOf(request('Good', 'SYN REJECT one', 'SYN SILENT one'));
        expect(later.ok ? readProviderAnswer(later.value)?.notices.map((n) => n.state) : null).toEqual(['ACCEPTED', 'REJECTED', 'ACCEPTED']);
    });
    it('refuses, or loses its answer', async () => {
        expect(await adapter.submit(request('SYN REFUSE'))).toEqual({ ok: false, failure: 'REFUSED', code: 'BATCH_REFUSED' });
        expect(await adapter.submit(request('SYN TIMEOUT'))).toEqual({ ok: false, failure: 'TIMEOUT' });
    });
    it.each<[string, unknown]>([
        ['text', 'ok'], ['no lines', { batchRef: 'x' }], ['an unknown state', { batchRef: 'x', lines: [{ noticeId: 'n', endToEndRef: 'r', state: 'DONE', at: T0.toISOString() }] }],
        ['a rejection without a code', { batchRef: 'x', lines: [{ noticeId: 'n', endToEndRef: 'r', state: 'REJECTED', at: T0.toISOString() }] }],
        ['no time', { batchRef: 'x', lines: [{ noticeId: 'n', endToEndRef: 'r', state: 'ACCEPTED' }] }],
    ])('settles nothing on %s', (_name, raw) => { expect(readProviderAnswer(raw)).toBeNull(); });
});
