/**
 * CRM's inbox synchronisation rules (Inflect Business P08.2a), pure parts:
 * where a conversation's messages send it, and how the synthetic mailbox
 * pages, expires a cursor and withholds bodies without the content scope.
 */
import { routeMailThread } from '@/app-layer/usecases/crm/mail-sync';
import {
    readSyntheticMail,
    readSyntheticMailCursor,
    syntheticChannelAdapter,
    syntheticMailCursor,
    type SyntheticMailbox,
    type SyntheticMailboxMessage,
} from '@/lib/crm/channels/synthetic';
import type { CrmChannelScope } from '@/lib/crm/channels/contract';

type Person = { id: string; visibility: 'TEAM' | 'PRIVATE'; accounts: { id: string; visibility: 'TEAM' | 'PRIVATE' }[] };

const team = (id: string, ...accounts: string[]): Person => ({
    id,
    visibility: 'TEAM',
    accounts: accounts.map((a) => ({ id: a, visibility: 'TEAM' as const })),
});

describe('routeMailThread', () => {
    it('shares a conversation with one known person and links their one team account', () => {
        const people = new Map([['ana@client.example', [team('p1', 'a1')]]]);
        expect(routeMailThread([['ana@client.example']], people)).toEqual({ visibility: 'SHARED', personId: 'p1', accountId: 'a1' });
    });

    it('links the person but no account when they have several', () => {
        const people = new Map([['ana@client.example', [team('p1', 'a1', 'a2')]]]);
        expect(routeMailThread([['ana@client.example']], people)).toEqual({ visibility: 'SHARED', personId: 'p1', accountId: null });
    });

    it('shares an unknown sender unlinked', () => {
        expect(routeMailThread([['new@prospect.example']], new Map())).toEqual({ visibility: 'SHARED', personId: null, accountId: null });
    });

    it('links nobody when two known people are on the conversation', () => {
        const people = new Map([
            ['ana@client.example', [team('p1', 'a1')]],
            ['ivo@client.example', [team('p2', 'a1')]],
        ]);
        expect(routeMailThread([['ana@client.example'], ['ivo@client.example']], people)).toEqual({
            visibility: 'SHARED',
            personId: null,
            accountId: null,
        });
    });

    it('sends an address two people share to private review', () => {
        const people = new Map([['shared@client.example', [team('p1'), team('p2')]]]);
        expect(routeMailThread([['shared@client.example']], people)).toEqual({ visibility: 'PRIVATE', privateReason: 'AMBIGUOUS_SENDER' });
    });

    it('sends a message with too many addresses to read to private review', () => {
        expect(routeMailThread([null], new Map())).toEqual({ visibility: 'PRIVATE', privateReason: 'AMBIGUOUS_SENDER' });
        // Even when another message of the conversation is plain.
        const people = new Map([['ana@client.example', [team('p1', 'a1')]]]);
        expect(routeMailThread([['ana@client.example'], null], people)).toEqual({
            visibility: 'PRIVATE',
            privateReason: 'AMBIGUOUS_SENDER',
        });
    });

    it('keeps a private person, or a person of a private account, private', () => {
        const privatePerson = new Map([['ana@client.example', [{ ...team('p1', 'a1'), visibility: 'PRIVATE' as const }]]]);
        expect(routeMailThread([['ana@client.example']], privatePerson)).toEqual({ visibility: 'PRIVATE', privateReason: 'PRIVATE_RECORD' });
        const privateAccount = new Map([
            ['ana@client.example', [{ id: 'p1', visibility: 'TEAM' as const, accounts: [{ id: 'a9', visibility: 'PRIVATE' as const }] }]],
        ]);
        expect(routeMailThread([['ana@client.example']], privateAccount)).toEqual({ visibility: 'PRIVATE', privateReason: 'PRIVATE_RECORD' });
    });
});

function mailbox(messages: SyntheticMailboxMessage[]): SyntheticMailbox {
    return {
        async read(afterSeq, take) {
            const sorted = [...messages].sort((a, b) => a.seq - b.seq);
            return { messages: sorted.filter((m) => m.seq > afterSeq).slice(0, take), firstSeq: sorted[0]?.seq ?? null };
        },
    };
}

function message(seq: number): SyntheticMailboxMessage {
    return {
        seq,
        providerMessageId: `m-${seq}`,
        providerThreadId: 't-1',
        direction: 'INBOUND',
        sender: 'ana@client.example',
        recipients: ['sales@team.example'],
        subject: `Message ${seq}`,
        body: `Body ${seq}`,
        sentAt: new Date(Date.UTC(2026, 11, 1, 9, seq)),
    };
}

async function tokenFor(scopes: CrmChannelScope[], address = 'sales@team.example'): Promise<string> {
    const grant = await syntheticChannelAdapter.authorize({ kind: 'MAILBOX', address, scopes });
    if (!grant.ok) throw new Error(grant.failure);
    return grant.value.token;
}

describe('the synthetic mailbox', () => {
    it('names its place in a cursor of its own and reads no other', () => {
        expect(readSyntheticMailCursor(syntheticMailCursor(42))).toBe(42);
        expect(readSyntheticMailCursor('syn-mail.007')).toBeNull();
        expect(readSyntheticMailCursor('other.1')).toBeNull();
    });

    it('pages in order and says whether more waits', async () => {
        const token = await tokenFor(['MAIL_METADATA', 'MAIL_CONTENT']);
        const box = mailbox([1, 2, 3].map(message));
        const first = await readSyntheticMail(token, { cursor: null, limit: 2 }, box);
        expect(first.ok && first.value.messages.map((m) => m.providerMessageId)).toEqual(['m-1', 'm-2']);
        expect(first.ok && first.value.more).toBe(true);
        const second = await readSyntheticMail(token, { cursor: first.ok ? first.value.nextCursor : null, limit: 2 }, box);
        expect(second.ok && second.value.messages.map((m) => m.providerMessageId)).toEqual(['m-3']);
        expect(second.ok && second.value.more).toBe(false);
        expect(second.ok && second.value.nextCursor).toBe(syntheticMailCursor(3));
    });

    it('gives no body without the content scope', async () => {
        const token = await tokenFor(['MAIL_METADATA']);
        const page = await readSyntheticMail(token, { cursor: null, limit: 10 }, mailbox([message(1)]));
        expect(page.ok && page.value.messages[0].body).toBeNull();
        expect(page.ok && page.value.messages[0].subject).toBe('Message 1');
    });

    it('expires a held cursor whose next messages are gone, and reads from the start at the first one kept', async () => {
        const token = await tokenFor(['MAIL_METADATA']);
        const box = mailbox([5, 6].map(message));
        expect(await readSyntheticMail(token, { cursor: syntheticMailCursor(2), limit: 10 }, box)).toEqual({
            ok: false,
            failure: 'CURSOR_EXPIRED',
        });
        const fresh = await readSyntheticMail(token, { cursor: null, limit: 10 }, box);
        expect(fresh.ok && fresh.value.messages.map((m) => m.providerMessageId)).toEqual(['m-5', 'm-6']);
        // A cursor right before the first message kept is still good.
        const held = await readSyntheticMail(token, { cursor: syntheticMailCursor(4), limit: 10 }, box);
        expect(held.ok && held.value.messages).toHaveLength(2);
    });

    it('refuses a cursor it did not issue, and a grant without the metadata scope', async () => {
        const token = await tokenFor(['MAIL_METADATA']);
        expect(await readSyntheticMail(token, { cursor: 'nonsense', limit: 10 }, mailbox([]))).toEqual({ ok: false, failure: 'CURSOR_EXPIRED' });
        const calendar = await tokenFor(['CALENDAR_FREEBUSY']);
        expect(await readSyntheticMail(calendar, { cursor: null, limit: 10 }, mailbox([]))).toEqual({ ok: false, failure: 'REFUSED' });
    });

    it('answers a revoked or failing grant with its failure, never a throw', async () => {
        expect(await readSyntheticMail(await tokenFor(['MAIL_METADATA'], 'sales+revoked@team.example'), { cursor: null, limit: 1 }, mailbox([]))).toEqual({
            ok: false,
            failure: 'GRANT_REVOKED',
        });
        expect(await readSyntheticMail('not-a-token', { cursor: null, limit: 1 }, mailbox([]))).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
    });
});
