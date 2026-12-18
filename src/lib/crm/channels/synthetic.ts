/**
 * The SYNTHETIC channel provider (Inflect Business P08.1): answers in process,
 * so CRM's mailbox and calendar work can be built and tested with no provider,
 * no network and no sub-processor. It grants what it is asked for and keeps
 * nothing of its own: the token it issues names the scopes it granted, so a
 * probe can say what a grant still allows.
 *
 * Fixtures choose its behaviour by the address's `+tag` (the part after `+`
 * in the local part):
 *   - `+refuse`      authorize answers REFUSED
 *   - `+unavailable` every call answers UNAVAILABLE
 *   - `+timeout`     every call answers TIMEOUT
 *   - `+revoked`     authorize grants, and a probe answers GRANT_REVOKED
 * Any other address is granted.
 *
 * A REPLY's recipient chooses how its send goes, by the recipient's `+tag`:
 *   - `+refuse`      the send answers REFUSED
 *   - `+unavailable` the send answers UNAVAILABLE
 *   - `+timeout`     the send answers TIMEOUT (it may have been sent)
 *   - `+bounce`      it is sent, and its delivery FAILED
 *   - `+deferred`    it is sent, and its delivery stays PENDING
 * Any other recipient is sent and DELIVERED. Sending needs a grant holding
 * `MAIL_SEND`, else REFUSED. The provider keeps nothing of a sent message:
 * its id carries what its delivery will be.
 *
 * Its MAILBOX (P08.2) is kept by CRM in its own table and passed in as a
 * `SyntheticMailbox`: a list of messages in the order the provider received
 * them (`seq`, 1, 2, 3…). A cursor names the last place read. Messages removed
 * from the front of the list (the provider keeping less) expire a cursor that
 * pointed before them, as a real provider's history does. Without a mailbox
 * it reads as empty.
 *
 * Its CALENDAR (P08.3) is kept the same way, as a `SyntheticCalendar`: a list
 * of event changes in the order the provider made them (`seq`), each an
 * event's whole state at a revision. A read from no cursor returns every
 * change still kept, so an event whose every change was removed from the
 * front of the list has gone from the calendar, as a real provider's full
 * read no longer lists a deleted event; a cursor that pointed before the
 * removed changes has expired. Reading needs a grant holding
 * `CALENDAR_FREEBUSY`. Without a calendar it reads as empty.
 */
import { randomBytes } from 'crypto';
import {
    CHANNEL_CALENDAR_PAGE_MAX,
    CHANNEL_DELIVERY_ASK_MAX,
    CHANNEL_MAIL_PAGE_MAX,
    CRM_CHANNEL_SCOPES,
    type ChannelAdapter,
    type ChannelCalendarEvent,
    type ChannelCalendarPage,
    type ChannelFailure,
    type ChannelMailDelivery,
    type ChannelMailMessage,
    type ChannelMailPage,
    type ChannelMailReply,
    type ChannelMailSent,
    type ChannelResult,
    type CrmChannelScope,
    type CrmMailDeliveryStateName,
} from './contract';

/** A message in the synthetic mailbox, at its place in the list. */
export interface SyntheticMailboxMessage extends Omit<ChannelMailMessage, 'body'> {
    seq: number;
    body: string | null;
}

/** Where the synthetic provider keeps a connection's messages (CRM's own table). */
export interface SyntheticMailbox {
    /**
     * Up to `take` messages after place `afterSeq`, in order, and the first
     * place still kept (null when the mailbox is empty).
     */
    read(afterSeq: number, take: number): Promise<{ messages: SyntheticMailboxMessage[]; firstSeq: number | null }>;
}

const MAIL_CURSOR = /^syn-mail\.(0|[1-9][0-9]{0,8})$/;

/** The place a synthetic cursor names, or null when it is not one. */
export function readSyntheticMailCursor(cursor: string): number | null {
    const m = MAIL_CURSOR.exec(cursor);
    return m ? Number(m[1]) : null;
}

export function syntheticMailCursor(seq: number): string {
    return `syn-mail.${seq}`;
}

/** A change in the synthetic calendar, at its place in the list. */
export interface SyntheticCalendarEvent extends ChannelCalendarEvent {
    seq: number;
}

/** Where the synthetic provider keeps a connection's calendar changes (CRM's own table). */
export interface SyntheticCalendar {
    /**
     * Up to `take` changes after place `afterSeq`, in order, and the first
     * place still kept (null when the calendar is empty).
     */
    read(afterSeq: number, take: number): Promise<{ events: SyntheticCalendarEvent[]; firstSeq: number | null }>;
}

const CALENDAR_CURSOR = /^syn-cal\.(0|[1-9][0-9]{0,8})$/;

/** The place a synthetic calendar cursor names, or null when it is not one. */
export function readSyntheticCalendarCursor(cursor: string): number | null {
    const m = CALENDAR_CURSOR.exec(cursor);
    return m ? Number(m[1]) : null;
}

export function syntheticCalendarCursor(seq: number): string {
    return `syn-cal.${seq}`;
}

const TOKEN_PREFIX = 'syn1.';
const SCOPE_SET = new Set<string>(CRM_CHANNEL_SCOPES);

/** The fixture behaviour an address asks for, if any. */
export function syntheticTag(address: string): string | null {
    const local = address.split('@')[0] ?? '';
    const plus = local.indexOf('+');
    return plus >= 0 ? local.slice(plus + 1).toLowerCase() : null;
}

function failureForTag(tag: string | null): ChannelFailure | null {
    if (tag === 'unavailable') return 'UNAVAILABLE';
    if (tag === 'timeout') return 'TIMEOUT';
    return null;
}

/** A token naming the scopes granted and the behaviour asked for, with a random part. */
function issueToken(scopes: readonly CrmChannelScope[], tag: string | null): string {
    const payload = Buffer.from(JSON.stringify({ s: scopes, t: tag }), 'utf8').toString('base64url');
    return `${TOKEN_PREFIX}${payload}.${randomBytes(18).toString('base64url')}`;
}

/** The scopes and tag a synthetic token carries, or null when it is not one. */
export function readSyntheticToken(token: string): { scopes: CrmChannelScope[]; tag: string | null } | null {
    if (!token.startsWith(TOKEN_PREFIX)) return null;
    const [payload] = token.slice(TOKEN_PREFIX.length).split('.');
    try {
        const parsed = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')) as unknown;
        if (typeof parsed !== 'object' || parsed === null) return null;
        const { s, t } = parsed as { s?: unknown; t?: unknown };
        if (!Array.isArray(s) || !s.every((x) => typeof x === 'string' && SCOPE_SET.has(x))) return null;
        if (t !== null && typeof t !== 'string') return null;
        return { scopes: s as CrmChannelScope[], tag: t };
    } catch {
        return null;
    }
}

/** Read the synthetic mailbox for a grant: metadata always, a body only with MAIL_CONTENT. */
export async function readSyntheticMail(
    token: string,
    request: { cursor: string | null; limit: number },
    mailbox: SyntheticMailbox | undefined,
): Promise<ChannelResult<ChannelMailPage>> {
    const read = readSyntheticToken(token);
    if (!read) return { ok: false, failure: 'UNEXPECTED_SHAPE' };
    const failure = failureForTag(read.tag);
    if (failure) return { ok: false, failure };
    if (read.tag === 'revoked') return { ok: false, failure: 'GRANT_REVOKED' };
    if (!read.scopes.includes('MAIL_METADATA')) return { ok: false, failure: 'REFUSED' };
    const after = request.cursor === null ? 0 : readSyntheticMailCursor(request.cursor);
    if (after === null) return { ok: false, failure: 'CURSOR_EXPIRED' };
    const limit = Math.max(1, Math.min(CHANNEL_MAIL_PAGE_MAX, Math.trunc(request.limit)));
    if (!mailbox) return { ok: true, value: { messages: [], nextCursor: syntheticMailCursor(after), more: false } };
    const { messages, firstSeq } = await mailbox.read(after, limit + 1);
    // The messages just after a held cursor are no longer kept: it has expired.
    // A read from the start begins at the first message still kept.
    if (request.cursor !== null && firstSeq !== null && firstSeq > after + 1) return { ok: false, failure: 'CURSOR_EXPIRED' };
    const page = messages.slice(0, limit);
    const content = read.scopes.includes('MAIL_CONTENT');
    return {
        ok: true,
        value: {
            messages: page.map(({ seq: _seq, body, ...m }) => ({ ...m, recipients: [...m.recipients], body: content ? body : null })),
            nextCursor: syntheticMailCursor(page.length > 0 ? page[page.length - 1].seq : after),
            more: messages.length > limit,
        },
    };
}

/** Read the synthetic calendar's changes for a grant holding CALENDAR_FREEBUSY. */
export async function readSyntheticCalendar(
    token: string,
    request: { cursor: string | null; limit: number },
    calendar: SyntheticCalendar | undefined,
): Promise<ChannelResult<ChannelCalendarPage>> {
    const read = readSyntheticToken(token);
    if (!read) return { ok: false, failure: 'UNEXPECTED_SHAPE' };
    const failure = failureForTag(read.tag);
    if (failure) return { ok: false, failure };
    if (read.tag === 'revoked') return { ok: false, failure: 'GRANT_REVOKED' };
    if (!read.scopes.includes('CALENDAR_FREEBUSY')) return { ok: false, failure: 'REFUSED' };
    const after = request.cursor === null ? 0 : readSyntheticCalendarCursor(request.cursor);
    if (after === null) return { ok: false, failure: 'CURSOR_EXPIRED' };
    const limit = Math.max(1, Math.min(CHANNEL_CALENDAR_PAGE_MAX, Math.trunc(request.limit)));
    if (!calendar) return { ok: true, value: { events: [], nextCursor: syntheticCalendarCursor(after), more: false } };
    const { events, firstSeq } = await calendar.read(after, limit + 1);
    // The changes just after a held cursor are no longer kept: it has expired.
    if (request.cursor !== null && firstSeq !== null && firstSeq > after + 1) return { ok: false, failure: 'CURSOR_EXPIRED' };
    const page = events.slice(0, limit);
    return {
        ok: true,
        value: {
            events: page.map(({ seq: _seq, recurrence, ...e }) => ({ ...e, recurrence: recurrence ? { ...recurrence } : null })),
            nextCursor: syntheticCalendarCursor(page.length > 0 ? page[page.length - 1].seq : after),
            more: events.length > limit,
        },
    };
}

const SENT_ID = /^syn-sent\.([dpf])\.[A-Za-z0-9_-]{8,64}$/;
const DELIVERY_OF: Readonly<Record<string, CrmMailDeliveryStateName>> = { d: 'DELIVERED', p: 'PENDING', f: 'FAILED' };

/** Send a reply for a grant: refused without MAIL_SEND; the recipient's tag chooses the rest. */
export async function sendSyntheticMail(token: string, reply: ChannelMailReply): Promise<ChannelResult<ChannelMailSent>> {
    const read = readSyntheticToken(token);
    if (!read) return { ok: false, failure: 'UNEXPECTED_SHAPE' };
    const failure = failureForTag(read.tag);
    if (failure) return { ok: false, failure };
    if (read.tag === 'revoked') return { ok: false, failure: 'GRANT_REVOKED' };
    if (!read.scopes.includes('MAIL_SEND')) return { ok: false, failure: 'REFUSED' };
    const tag = syntheticTag(reply.recipient);
    if (tag === 'refuse') return { ok: false, failure: 'REFUSED' };
    const recipientFailure = failureForTag(tag);
    if (recipientFailure) return { ok: false, failure: recipientFailure };
    const delivery = tag === 'bounce' ? 'f' : tag === 'deferred' ? 'p' : 'd';
    return { ok: true, value: { providerMessageId: `syn-sent.${delivery}.${randomBytes(12).toString('base64url')}`, sentAt: new Date() } };
}

/** The delivery of messages the synthetic provider sent; an id it did not issue is not reported. */
export async function syntheticMailDelivery(
    token: string,
    providerMessageIds: readonly string[],
): Promise<ChannelResult<ChannelMailDelivery[]>> {
    const read = readSyntheticToken(token);
    if (!read) return { ok: false, failure: 'UNEXPECTED_SHAPE' };
    const failure = failureForTag(read.tag);
    if (failure) return { ok: false, failure };
    if (read.tag === 'revoked') return { ok: false, failure: 'GRANT_REVOKED' };
    const out: ChannelMailDelivery[] = [];
    for (const id of providerMessageIds.slice(0, CHANNEL_DELIVERY_ASK_MAX)) {
        const m = SENT_ID.exec(id);
        if (m) out.push({ providerMessageId: id, state: DELIVERY_OF[m[1]] });
    }
    return { ok: true, value: out };
}

/** Where the synthetic provider keeps a connection's mail and calendar. */
export interface SyntheticSources {
    mailbox?: SyntheticMailbox;
    calendar?: SyntheticCalendar;
}

/**
 * The synthetic adapter reading `sources`. Each call goes through
 * `syntheticChannelAdapter`, so a test that replaces one of its operations
 * replaces it here too.
 */
export function syntheticChannelAdapterWith(sources: SyntheticSources): ChannelAdapter {
    return {
        authorize: (input) => syntheticChannelAdapter.authorize(input),
        revoke: (token) => syntheticChannelAdapter.revoke(token),
        probe: (token) => syntheticChannelAdapter.probe(token),
        listMail: (token, request) => syntheticChannelAdapter.listMail(token, request, sources.mailbox),
        sendMail: (token, reply) => syntheticChannelAdapter.sendMail(token, reply),
        mailDelivery: (token, ids) => syntheticChannelAdapter.mailDelivery(token, ids),
        listEvents: (token, request) => syntheticChannelAdapter.listEvents(token, request, sources.calendar),
    };
}

/** The synthetic adapter, whose mailbox and calendar reads take what they read. */
export interface SyntheticChannelAdapter extends ChannelAdapter {
    listMail(
        token: string,
        request: { cursor: string | null; limit: number },
        mailbox?: SyntheticMailbox,
    ): Promise<ChannelResult<ChannelMailPage>>;
    listEvents(
        token: string,
        request: { cursor: string | null; limit: number },
        calendar?: SyntheticCalendar,
    ): Promise<ChannelResult<ChannelCalendarPage>>;
}

export const syntheticChannelAdapter: SyntheticChannelAdapter = {
    async authorize({ address, scopes }): Promise<ChannelResult<{ token: string; scopes: CrmChannelScope[] }>> {
        const tag = syntheticTag(address);
        const failure = failureForTag(tag);
        if (failure) return { ok: false, failure };
        if (tag === 'refuse') return { ok: false, failure: 'REFUSED' };
        const granted = [...new Set(scopes)];
        return { ok: true, value: { token: issueToken(granted, tag), scopes: granted } };
    },
    async revoke(token): Promise<ChannelResult<null>> {
        const read = readSyntheticToken(token);
        if (!read) return { ok: false, failure: 'UNEXPECTED_SHAPE' };
        const failure = failureForTag(read.tag);
        if (failure) return { ok: false, failure };
        return { ok: true, value: null };
    },
    async probe(token): Promise<ChannelResult<{ scopes: CrmChannelScope[] }>> {
        const read = readSyntheticToken(token);
        if (!read) return { ok: false, failure: 'UNEXPECTED_SHAPE' };
        const failure = failureForTag(read.tag);
        if (failure) return { ok: false, failure };
        if (read.tag === 'revoked') return { ok: false, failure: 'GRANT_REVOKED' };
        return { ok: true, value: { scopes: read.scopes } };
    },
    async listMail(token, request, mailbox): Promise<ChannelResult<ChannelMailPage>> {
        return readSyntheticMail(token, request, mailbox);
    },
    async sendMail(token, reply): Promise<ChannelResult<ChannelMailSent>> {
        return sendSyntheticMail(token, reply);
    },
    async mailDelivery(token, ids): Promise<ChannelResult<ChannelMailDelivery[]>> {
        return syntheticMailDelivery(token, ids);
    },
    async listEvents(token, request, calendar): Promise<ChannelResult<ChannelCalendarPage>> {
        return readSyntheticCalendar(token, request, calendar);
    },
};
