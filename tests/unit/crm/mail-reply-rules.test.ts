/**
 * CRM's reply outbox (Inflect Business P08.2), pure parts: how a provider's
 * answer settles a reply (only an answer saying it was not sent is a
 * failure; anything else that is not a well-formed acceptance is unknown and
 * never sent again), the subject a reply carries, how a reply left sending
 * by a stopped job reads, and how the synthetic provider sends and reports
 * delivery.
 */
import {
    CRM_MAIL_REPLY_SEND_GRACE_MS,
    CRM_MAIL_REPLY_SUBJECT_MAX,
    replySubjectFor,
    settlementOf,
    shownReplyState,
} from '@/app-layer/usecases/crm/mail-replies';
import { SEND_FAILURES_NOT_SENT, type ChannelFailure, type ChannelMailReply } from '@/lib/crm/channels/contract';
import { syntheticChannelAdapter } from '@/lib/crm/channels/synthetic';

describe('settlementOf', () => {
    it('settles a well-formed acceptance as sent', () => {
        const sentAt = new Date('2026-12-17T10:00:00Z');
        expect(settlementOf({ ok: true, value: { providerMessageId: 'syn-sent.d.abcdefgh', sentAt } })).toEqual({
            status: 'SENT',
            sent: { providerMessageId: 'syn-sent.d.abcdefgh', sentAt },
        });
    });

    it('reads an acceptance out of shape as unknown, never as sent or failed', () => {
        const odd: unknown[] = [
            null,
            {},
            { providerMessageId: '', sentAt: new Date() },
            { providerMessageId: 'x'.repeat(201), sentAt: new Date() },
            { providerMessageId: 'a\nb', sentAt: new Date() },
            { providerMessageId: 'ok', sentAt: 'today' },
            { providerMessageId: 'ok', sentAt: new Date('not a date') },
        ];
        for (const value of odd) {
            expect(settlementOf({ ok: true, value } as never)).toEqual({ status: 'UNKNOWN', outcomeCode: 'UNEXPECTED_ANSWER' });
        }
    });

    it('fails only on an answer saying the provider did not send it', () => {
        expect(settlementOf({ ok: false, failure: 'REFUSED' })).toEqual({ status: 'FAILED', outcomeCode: 'PROVIDER_REFUSED' });
        expect(settlementOf({ ok: false, failure: 'GRANT_REVOKED' })).toEqual({ status: 'FAILED', outcomeCode: 'GRANT_REVOKED' });
        expect(settlementOf({ ok: false, failure: 'UNAVAILABLE' })).toEqual({ status: 'FAILED', outcomeCode: 'PROVIDER_UNAVAILABLE' });
        expect(settlementOf({ ok: false, failure: 'TIMEOUT' })).toEqual({ status: 'UNKNOWN', outcomeCode: 'TIMEOUT' });
        expect(settlementOf({ ok: false, failure: 'UNEXPECTED_SHAPE' })).toEqual({ status: 'UNKNOWN', outcomeCode: 'UNEXPECTED_ANSWER' });
        const failures: ChannelFailure[] = ['REFUSED', 'GRANT_REVOKED', 'UNAVAILABLE', 'TIMEOUT', 'UNEXPECTED_SHAPE'];
        for (const failure of failures) {
            const settled = settlementOf({ ok: false, failure });
            expect({ failure, failed: settled.status === 'FAILED' }).toEqual({ failure, failed: SEND_FAILURES_NOT_SENT.includes(failure) });
        }
    });
});

describe('replySubjectFor', () => {
    it('puts Re: once before the conversation’s subject', () => {
        expect(replySubjectFor('Оферта за склад')).toBe('Re: Оферта за склад');
        expect(replySubjectFor('Re: RE: Fwd: Quote')).toBe('Re: Quote');
        expect(replySubjectFor('Отн: Оферта')).toBe('Re: Оферта');
        expect(replySubjectFor('AW: Angebot')).toBe('Re: Angebot');
        expect(replySubjectFor('Rental terms')).toBe('Re: Rental terms');
        expect(replySubjectFor(null)).toBe('Re:');
        expect(replySubjectFor('  ')).toBe('Re:');
        expect(replySubjectFor('x'.repeat(900)).length).toBe(CRM_MAIL_REPLY_SUBJECT_MAX);
    });
});

describe('shownReplyState', () => {
    const now = new Date('2026-12-17T12:00:00Z');
    it('reads a reply left sending past the grace as unknown, stalled', () => {
        const early = new Date(now.getTime() - CRM_MAIL_REPLY_SEND_GRACE_MS - 1);
        expect(shownReplyState({ status: 'SENDING', outcomeCode: null, sendingAt: early }, now)).toEqual({ status: 'UNKNOWN', outcomeCode: 'STALLED' });
    });
    it('leaves everything else as stored', () => {
        const recent = new Date(now.getTime() - 1000);
        expect(shownReplyState({ status: 'SENDING', outcomeCode: null, sendingAt: recent }, now)).toEqual({ status: 'SENDING', outcomeCode: null });
        expect(shownReplyState({ status: 'FAILED', outcomeCode: 'PROVIDER_REFUSED', sendingAt: new Date(0) }, now)).toEqual({
            status: 'FAILED',
            outcomeCode: 'PROVIDER_REFUSED',
        });
        expect(shownReplyState({ status: 'QUEUED', outcomeCode: null, sendingAt: null }, now)).toEqual({ status: 'QUEUED', outcomeCode: null });
    });
});

describe('the synthetic provider’s sending', () => {
    const reply = (recipient: string): ChannelMailReply => ({
        providerThreadId: 'thread-1',
        inReplyToProviderMessageId: 'msg-1',
        recipient,
        subject: 'Re: Quote',
        body: 'Thank you.',
    });
    async function grant(address: string, scopes: ('MAIL_METADATA' | 'MAIL_CONTENT' | 'MAIL_SEND')[]): Promise<string> {
        const g = await syntheticChannelAdapter.authorize({ kind: 'MAILBOX', address, scopes });
        if (!g.ok) throw new Error('no grant');
        return g.value.token;
    }

    it('sends only with MAIL_SEND, and the recipient’s tag chooses how', async () => {
        const sending = await grant('desk@example.test', ['MAIL_METADATA', 'MAIL_CONTENT', 'MAIL_SEND']);
        const reading = await grant('desk@example.test', ['MAIL_METADATA', 'MAIL_CONTENT']);
        expect(await syntheticChannelAdapter.sendMail(reading, reply('ana@client.example'))).toEqual({ ok: false, failure: 'REFUSED' });
        expect(await syntheticChannelAdapter.sendMail(sending, reply('ana+refuse@client.example'))).toEqual({ ok: false, failure: 'REFUSED' });
        expect(await syntheticChannelAdapter.sendMail(sending, reply('ana+unavailable@client.example'))).toEqual({ ok: false, failure: 'UNAVAILABLE' });
        expect(await syntheticChannelAdapter.sendMail(sending, reply('ana+timeout@client.example'))).toEqual({ ok: false, failure: 'TIMEOUT' });
        expect(await syntheticChannelAdapter.sendMail('not-a-token', reply('ana@client.example'))).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
        const revoked = await grant('desk+revoked@example.test', ['MAIL_METADATA', 'MAIL_CONTENT', 'MAIL_SEND']);
        expect(await syntheticChannelAdapter.sendMail(revoked, reply('ana@client.example'))).toEqual({ ok: false, failure: 'GRANT_REVOKED' });

        const ids: string[] = [];
        for (const r of ['ana@client.example', 'ana+bounce@client.example', 'ana+deferred@client.example']) {
            const sent = await syntheticChannelAdapter.sendMail(sending, reply(r));
            expect(sent.ok).toBe(true);
            if (!sent.ok) return;
            expect(settlementOf(sent).status).toBe('SENT');
            ids.push(sent.value.providerMessageId);
        }
        expect(new Set(ids).size).toBe(3);
        expect(await syntheticChannelAdapter.mailDelivery(sending, [...ids, 'someone-else'])).toEqual({
            ok: true,
            value: [
                { providerMessageId: ids[0], state: 'DELIVERED' },
                { providerMessageId: ids[1], state: 'FAILED' },
                { providerMessageId: ids[2], state: 'PENDING' },
            ],
        });
        expect(await syntheticChannelAdapter.mailDelivery(revoked, ids)).toEqual({ ok: false, failure: 'GRANT_REVOKED' });
    });
});
