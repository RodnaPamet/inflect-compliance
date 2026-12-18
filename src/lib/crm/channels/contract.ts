/**
 * CRM's channel adapter contract (Inflect Business P08.1): what CRM asks the
 * provider behind a team mailbox or calendar connection, and what it is told.
 * Pure types and constants, no I/O.
 *
 * Every answer is a RESULT, never a throw: `ok` with a value, or a closed
 * failure code. A failure is never read as "nothing there".
 *
 * Access is granted in SCOPES, and a connection asks for the least its kind
 * has: a mailbox's message metadata, a calendar's free and busy times. Message
 * content, sending replies and writing calendar events are each a further
 * opt-in, granted again by the provider when a manager turns it on.
 */

export const CRM_CHANNEL_KINDS = ['MAILBOX', 'CALENDAR'] as const;
export type CrmChannelKindName = (typeof CRM_CHANNEL_KINDS)[number];

export const CRM_CHANNEL_PROVIDERS = ['SYNTHETIC'] as const;
export type CrmChannelProviderName = (typeof CRM_CHANNEL_PROVIDERS)[number];

export const CRM_CHANNEL_SCOPES = [
    'MAIL_METADATA',
    'MAIL_CONTENT',
    'MAIL_SEND',
    'CALENDAR_FREEBUSY',
    'CALENDAR_EVENTS_WRITE',
] as const;
export type CrmChannelScope = (typeof CRM_CHANNEL_SCOPES)[number];

/** The least access each kind has, always granted. */
export const BASE_SCOPE: Readonly<Record<CrmChannelKindName, CrmChannelScope>> = {
    MAILBOX: 'MAIL_METADATA',
    CALENDAR: 'CALENDAR_FREEBUSY',
};

/** The opt-ins each kind may add. */
export const OPT_IN_SCOPES: Readonly<Record<CrmChannelKindName, readonly CrmChannelScope[]>> = {
    MAILBOX: ['MAIL_CONTENT', 'MAIL_SEND'],
    CALENDAR: ['CALENDAR_EVENTS_WRITE'],
};

/** Why an operation has no value. Closed: a new code is a decision. */
export const CHANNEL_FAILURES = [
    /** The provider would not grant the access asked for. */
    'REFUSED',
    /** The grant is no longer valid at the provider (revoked or expired there). */
    'GRANT_REVOKED',
    /** The provider answered that it could not serve the request now. */
    'UNAVAILABLE',
    /** No answer in time. */
    'TIMEOUT',
    /** An answer CRM could not read in the documented shape. */
    'UNEXPECTED_SHAPE',
    /**
     * The provider can no longer resume from the cursor CRM held (it kept
     * fewer changes than CRM missed): CRM reads the mailbox or calendar again
     * from the start, which writes nothing twice.
     */
    'CURSOR_EXPIRED',
] as const;
export type ChannelFailure = (typeof CHANNEL_FAILURES)[number];

export type ChannelResult<T> = { ok: true; value: T } | { ok: false; failure: ChannelFailure };

export interface ChannelGrant {
    /** The provider's token, stored encrypted and never shown. */
    token: string;
    /** What the provider actually granted. */
    scopes: CrmChannelScope[];
}

export const CRM_MAIL_DIRECTIONS = ['INBOUND', 'OUTBOUND'] as const;
export type CrmMailDirectionName = (typeof CRM_MAIL_DIRECTIONS)[number];

/**
 * One message as a mailbox provider reports it (P08.2). The sender, the
 * recipients and the subject are metadata; the body comes only with a grant
 * holding `MAIL_CONTENT`, and is null otherwise.
 */
export interface ChannelMailMessage {
    providerMessageId: string;
    providerThreadId: string;
    direction: CrmMailDirectionName;
    sender: string;
    recipients: string[];
    subject: string | null;
    body: string | null;
    sentAt: Date;
}

/** One page of a mailbox read from a cursor (null: from the start). */
export interface ChannelMailPage {
    messages: ChannelMailMessage[];
    /** Where the next read resumes. */
    nextCursor: string;
    /** Whether more messages wait after this page. */
    more: boolean;
}

/** The most messages one page may ask for. */
export const CHANNEL_MAIL_PAGE_MAX = 200;

/**
 * A reply to send from a mailbox (P08.2): one recipient, the conversation it
 * belongs to and the message it answers, by the provider's ids.
 */
export interface ChannelMailReply {
    providerThreadId: string;
    inReplyToProviderMessageId: string;
    recipient: string;
    subject: string;
    body: string;
}

/** What the provider says it did with a reply it accepted. */
export interface ChannelMailSent {
    providerMessageId: string;
    sentAt: Date;
}

export const CRM_MAIL_DELIVERY_STATES = ['PENDING', 'DELIVERED', 'FAILED'] as const;
export type CrmMailDeliveryStateName = (typeof CRM_MAIL_DELIVERY_STATES)[number];

/** A sent message's delivery as the provider reports it. */
export interface ChannelMailDelivery {
    providerMessageId: string;
    state: CrmMailDeliveryStateName;
}

/** The most sent messages one delivery question may name. */
export const CHANNEL_DELIVERY_ASK_MAX = 100;

/**
 * Which failures of a send say the provider did NOT send it. Any other
 * failure (no answer in time, an answer out of shape, a throw) leaves the
 * outcome unknown: it may have been sent, and is never sent again on a guess.
 */
export const SEND_FAILURES_NOT_SENT: readonly ChannelFailure[] = ['REFUSED', 'GRANT_REVOKED', 'UNAVAILABLE'];

/**
 * One calendar event as a free and busy reader sees it (P08.3): its times,
 * whether it takes them, and how it repeats. A provider never gives such a
 * reader a title, a description or the people, and CRM keeps none.
 */
export interface ChannelCalendarEvent {
    providerEventId: string;
    /** The provider's revision of the event: a higher one replaces a lower, never the reverse. */
    providerVersion: number;
    /** BUSY takes its time; FREE is shown as available; CANCELLED no longer happens. */
    status: 'BUSY' | 'FREE' | 'CANCELLED';
    startsAt: Date;
    endsAt: Date;
    /** For the first event of a series: how it repeats, and the IANA zone it repeats in. */
    recurrence: { frequency: 'DAILY' | 'WEEKLY'; interval: number; count: number | null; until: Date | null } | null;
    timeZone: string | null;
    /** For one occurrence of a series changed on its own: the series and the start it replaces. */
    seriesEventId: string | null;
    originalStartsAt: Date | null;
}

/** One page of a calendar's changes read from a cursor (null: everything, from the start). */
export interface ChannelCalendarPage {
    events: ChannelCalendarEvent[];
    /** Where the next read resumes. */
    nextCursor: string;
    /** Whether more changes wait after this page. */
    more: boolean;
}

/** The most events one page may ask for. */
export const CHANNEL_CALENDAR_PAGE_MAX = 200;

export interface ChannelAdapter {
    /** Ask the provider for a grant on one address, naming every scope wanted. */
    authorize(input: { kind: CrmChannelKindName; address: string; scopes: readonly CrmChannelScope[] }): Promise<ChannelResult<ChannelGrant>>;
    /** Tell the provider a grant is no longer wanted. */
    revoke(token: string): Promise<ChannelResult<null>>;
    /** Ask the provider what a grant still allows. */
    probe(token: string): Promise<ChannelResult<{ scopes: CrmChannelScope[] }>>;
    /**
     * Read a mailbox's messages after `cursor`, oldest first, at most `limit`
     * (P08.2). A message may come again (a provider redelivering); CRM keeps
     * it once.
     */
    listMail(token: string, request: { cursor: string | null; limit: number }): Promise<ChannelResult<ChannelMailPage>>;
    /**
     * Send one reply from the mailbox (P08.2); needs `MAIL_SEND`. A failure
     * in `SEND_FAILURES_NOT_SENT` means it was not sent; any other answer but
     * `ok` leaves the outcome unknown.
     */
    sendMail(token: string, reply: ChannelMailReply): Promise<ChannelResult<ChannelMailSent>>;
    /**
     * How far the messages it sent have got, by the provider's ids (at most
     * `CHANNEL_DELIVERY_ASK_MAX`). A message it does not report is still pending.
     */
    mailDelivery(token: string, providerMessageIds: readonly string[]): Promise<ChannelResult<ChannelMailDelivery[]>>;
    /**
     * Read a calendar's changed events after `cursor`, oldest change first, at
     * most `limit` (P08.3); needs `CALENDAR_FREEBUSY`. A read from no cursor
     * returns every event the calendar holds. An event may come again, at the
     * same revision or a later one; CRM keeps its latest.
     */
    listEvents(token: string, request: { cursor: string | null; limit: number }): Promise<ChannelResult<ChannelCalendarPage>>;
}

/** The scopes a connection holds, from its opt-ins. */
export function scopesFor(
    kind: CrmChannelKindName,
    optIns: { content: boolean; reply: boolean; write: boolean },
): CrmChannelScope[] {
    if (kind === 'MAILBOX') {
        const scopes: CrmChannelScope[] = ['MAIL_METADATA'];
        if (optIns.content) scopes.push('MAIL_CONTENT');
        if (optIns.content && optIns.reply) scopes.push('MAIL_SEND');
        return scopes;
    }
    return optIns.write ? ['CALENDAR_FREEBUSY', 'CALENDAR_EVENTS_WRITE'] : ['CALENDAR_FREEBUSY'];
}

/** Whether `granted` holds every scope in `wanted`. */
export function holdsScopes(granted: readonly CrmChannelScope[], wanted: readonly CrmChannelScope[]): boolean {
    return wanted.every((s) => granted.includes(s));
}
