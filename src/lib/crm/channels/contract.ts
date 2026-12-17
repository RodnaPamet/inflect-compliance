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
] as const;
export type ChannelFailure = (typeof CHANNEL_FAILURES)[number];

export type ChannelResult<T> = { ok: true; value: T } | { ok: false; failure: ChannelFailure };

export interface ChannelGrant {
    /** The provider's token, stored encrypted and never shown. */
    token: string;
    /** What the provider actually granted. */
    scopes: CrmChannelScope[];
}

export interface ChannelAdapter {
    /** Ask the provider for a grant on one address, naming every scope wanted. */
    authorize(input: { kind: CrmChannelKindName; address: string; scopes: readonly CrmChannelScope[] }): Promise<ChannelResult<ChannelGrant>>;
    /** Tell the provider a grant is no longer wanted. */
    revoke(token: string): Promise<ChannelResult<null>>;
    /** Ask the provider what a grant still allows. */
    probe(token: string): Promise<ChannelResult<{ scopes: CrmChannelScope[] }>>;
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
