/**
 * One adapter per НАП service, none of which can send anything (Inflect
 * Business P19, U17), and what is believed after a channel was asked.
 */
import { adapterMatches, FILING_ADAPTERS, filingAdapterFor, type FilingAdapter } from '@/lib/erp/filing/adapters';
import { ERP_PACKET_SERVICES } from '@/lib/erp/filing/contract';
import { adapterOfAttempt, answerAdapterOf, askTransport, channelOf, transportOfAttempt } from '@/app-layer/usecases/erp/filing/adapters';
import { approvedTransportFor, type FilingTransport } from '@/app-layer/usecases/erp/filing/transport';

const reasonOf = (run: () => unknown) => { try { run(); return null; } catch (e) { return (e as { details?: { reason?: string } }).details?.reason; } };

describe('the adapters', () => {
    it('give each service its own code, and no other service any', () => {
        expect(ERP_PACKET_SERVICES.map((s) => filingAdapterFor(s).adapterCode)).toEqual(['NAP_CIT_PORTAL/1', 'NAP_SAFT_PORTAL/1']);
        for (const other of ['VAT_RETURN', 'VIES_RETURN', 'SOCIAL_INSURANCE_DECLARATION', 'ANNUAL_STATEMENTS']) expect(filingAdapterFor(other as string)).toBeNull();
        for (const a of Object.values(FILING_ADAPTERS)) expect(a.channel).toBe('PORTAL_HANDOFF');
    });

    it('never speak for each other, by type and at run time', () => {
        // @ts-expect-error a SAF-T adapter is not a corporate tax one
        const wrong: FilingAdapter<'CIT_ANNUAL_RETURN'> = FILING_ADAPTERS.SAF_T;
        expect(adapterMatches(wrong, { filingService: 'CIT_ANNUAL_RETURN', adapterCode: 'NAP_SAFT_PORTAL/1' })).toBe(false);
        expect(reasonOf(() => adapterOfAttempt({ filingService: 'CIT_ANNUAL_RETURN', adapterCode: 'NAP_SAFT_PORTAL/1' }))).toBe('ERP_FILING_ADAPTER_MISMATCH');
        expect(reasonOf(() => adapterOfAttempt({ filingService: 'VAT_RETURN', adapterCode: 'NAP_SAFT_PORTAL/1' }))).toBe('ERP_FILING_ADAPTER_MISMATCH');
        expect(adapterOfAttempt({ filingService: 'SAF_T', adapterCode: 'NAP_SAFT_PORTAL/1' }).service).toBe('SAF_T');
    });

    it('read the answer to an attempt whatever version it left with, and never another service\'s', () => {
        expect(reasonOf(() => adapterOfAttempt({ filingService: 'SAF_T', adapterCode: 'NAP_SAFT_PORTAL/0' }))).toBe('ERP_FILING_ADAPTER_MISMATCH');
        expect(answerAdapterOf({ filingService: 'SAF_T' })).toBe(FILING_ADAPTERS.SAF_T);
        expect(() => answerAdapterOf({ filingService: 'VAT_RETURN' })).toThrow();
    });

    it('have no direct channel for any service', () => {
        for (const s of ERP_PACKET_SERVICES) {
            expect(approvedTransportFor(s)).toBeNull();
            expect(channelOf(s)).toBe('PORTAL_HANDOFF');
            expect(transportOfAttempt({ filingService: s, attemptChannel: 'PORTAL_HANDOFF' })).toBeNull();
            expect(reasonOf(() => transportOfAttempt({ filingService: s, attemptChannel: 'APPROVED_API' }))).toBe('ERP_FILING_CHANNEL_NOT_VERIFIED');
        }
    });
});

describe('asking a channel', () => {
    const filing = { service: 'SAF_T' as const, attemptId: 'a', adapterCode: 'NAP_SAFT_PORTAL/1', packetId: 'p', packetHash: 'h', periodLabel: '2026-01' };
    const channel = (send: () => Promise<unknown>) => ({ service: 'SAF_T', send }) as unknown as FilingTransport;
    it.each([
        ['nothing left', async () => ({ sent: false }), { kind: 'NOT_SENT' }],
        ['a number', async () => ({ sent: true, incomingNumber: '1600' }), { kind: 'UNCERTAIN', code: 'ANSWERED_UNCONFIRMED' }],
        ['a yes with no number', async () => ({ sent: true }), { kind: 'UNCERTAIN', code: 'UNREADABLE_ANSWER' }],
        ['a page of text', async () => 'OK', { kind: 'UNCERTAIN', code: 'UNREADABLE_ANSWER' }],
        ['nothing at all', async () => undefined, { kind: 'UNCERTAIN', code: 'UNREADABLE_ANSWER' }],
        ['a broken connection', async () => { throw new Error('socket hang up'); }, { kind: 'UNCERTAIN', code: 'NO_ANSWER' }],
        ['silence', () => new Promise(() => undefined), { kind: 'UNCERTAIN', code: 'NO_ANSWER' }],
    ])('%s', async (_what, send, expected) => {
        const spy = jest.fn(send);
        expect(await askTransport(channel(spy), filing, 20)).toEqual(expected);
        expect(spy).toHaveBeenCalledTimes(1);
    });
});
