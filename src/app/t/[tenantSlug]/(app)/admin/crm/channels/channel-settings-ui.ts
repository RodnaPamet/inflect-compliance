/**
 * Pure helpers for CRM's mailbox and calendar connections page (Inflect
 * Business P08.1b): the wire shapes the connection routes answer, the order
 * access is listed in, each outcome's badge tone, and the bodies as the
 * routes take them. No React, so each is unit-tested alone.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type {
    CrmChannelConnectionDetail,
    CrmChannelConnectionRevocation,
    CrmChannelConnectionChange,
    CrmChannelConnectionView,
} from '@/app-layer/usecases/crm/channel-connections';
import type { Wire } from '@/lib/crm/accounting/screens';

export type ChannelWire = Wire<CrmChannelConnectionView>;
export type ChannelDetailWire = Wire<CrmChannelConnectionDetail>;
export type ChannelChangeWire = Wire<CrmChannelConnectionChange>;
export type ChannelRevocationWire = Wire<CrmChannelConnectionRevocation>;

/** The server's limits (`CRM_CHANNEL_LABEL_MAX`, `CRM_CHANNEL_ADDRESS_MAX`, `CRM_CHANNEL_ASSIGNEES_MAX`); a unit test holds them equal. */
export const CHANNEL_LABEL_MAX = 80;
export const CHANNEL_ADDRESS_MAX = 254;
export const CHANNEL_ASSIGNEES_MAX = 50;

/** The server's kinds and providers, spelled out; a unit test holds them to the request schema's. */
export const CHANNEL_KIND_VALUES = ['MAILBOX', 'CALENDAR'] as const;
export type ChannelKindValue = (typeof CHANNEL_KIND_VALUES)[number];
export const CHANNEL_PROVIDER_VALUES = ['SYNTHETIC'] as const;
export type ChannelProviderValue = (typeof CHANNEL_PROVIDER_VALUES)[number];

/** Every scope, in the order a connection's access is listed (the base scope first). */
export const CHANNEL_SCOPE_ORDER = ['MAIL_METADATA', 'MAIL_CONTENT', 'MAIL_SEND', 'CALENDAR_FREEBUSY', 'CALENDAR_EVENTS_WRITE'] as const;

/** The opt-ins, in the order the sheet offers them. */
export const CHANNEL_OPT_INS = ['content', 'reply', 'write'] as const;
export type ChannelOptIn = (typeof CHANNEL_OPT_INS)[number];

export const CHANNELS_PATH = '/admin/crm/channels';

/** The list the page reads: revoked connections too, so their history stays visible. */
export const CHANNELS_LIST_PATH = `${CHANNELS_PATH}?includeRevoked=true`;

/** The API path of one connection, or of its check or revocation. */
export function channelPath(connectionId: string, action?: 'check' | 'revoke'): string {
    return `${CHANNELS_PATH}/${encodeURIComponent(connectionId)}${action ? `/${action}` : ''}`;
}

export type ChannelState = 'LIVE' | 'PAUSED' | 'REVOKED';

/** Revoked outranks paused: a revoked connection reads nothing whatever its pause. */
export function channelState(connection: Pick<ChannelWire, 'revoked' | 'syncPaused'>): ChannelState {
    if (connection.revoked) return 'REVOKED';
    if (connection.syncPaused) return 'PAUSED';
    return 'LIVE';
}

export const CHANNEL_STATE_VARIANT: Record<ChannelState, StatusBadgeVariant> = {
    LIVE: 'success',
    PAUSED: 'warning',
    REVOKED: 'neutral',
};

export const CHANNEL_OUTCOME_VARIANT: Record<'OK' | 'FAILED' | 'REVOKED', StatusBadgeVariant> = {
    OK: 'success',
    FAILED: 'error',
    REVOKED: 'warning',
};

/** The scopes the connection uses now, in listing order; one the page does not know is left out, never invented. */
export function scopesInOrder(scopes: readonly string[]): (typeof CHANNEL_SCOPE_ORDER)[number][] {
    return CHANNEL_SCOPE_ORDER.filter((scope) => scopes.includes(scope));
}

/** Whether an opt-in is on now. */
export function optInOn(connection: Pick<ChannelWire, 'content' | 'reply' | 'write'>, optIn: ChannelOptIn): boolean {
    return connection[optIn] !== null;
}

/**
 * Whether the switch for an opt-in can be changed: the connection is not
 * revoked, the caller may edit, the kind offers it, and replying is turned
 * on only once bodies are (turning bodies off turns replies off on the
 * server, so replying can always be turned off).
 */
export function optInChangeable(
    connection: Pick<ChannelDetailWire, 'revoked' | 'can' | 'optIns' | 'content' | 'reply' | 'write'>,
    optIn: ChannelOptIn,
): boolean {
    if (connection.revoked || !connection.can.edit || !connection.optIns[optIn]) return false;
    if (optIn === 'reply' && !optInOn(connection, 'reply')) return optInOn(connection, 'content');
    return true;
}

/** The create body as the route takes it, or what is missing. */
export function createChannelBody(draft: {
    kind: ChannelKindValue | null;
    connectionLabel: string;
    channelAddress: string;
}):
    | { ok: true; body: { kind: ChannelKindValue; provider: ChannelProviderValue; connectionLabel: string; channelAddress: string } }
    | { ok: false; missing: 'kind' | 'label' | 'address' } {
    if (!draft.kind) return { ok: false, missing: 'kind' };
    const connectionLabel = draft.connectionLabel.trim();
    if (!connectionLabel) return { ok: false, missing: 'label' };
    const channelAddress = draft.channelAddress.trim();
    if (!channelAddress) return { ok: false, missing: 'address' };
    return {
        ok: true,
        body: {
            kind: draft.kind,
            provider: 'SYNTHETIC',
            connectionLabel: connectionLabel.slice(0, CHANNEL_LABEL_MAX),
            channelAddress: channelAddress.slice(0, CHANNEL_ADDRESS_MAX),
        },
    };
}

/** A change, naming the version on screen. */
export function channelChangeBody(
    connection: Pick<ChannelWire, 'version'>,
    change: {
        connectionLabel?: string;
        content?: boolean;
        reply?: boolean;
        write?: boolean;
        assigneeUserIds?: string[];
        syncPaused?: boolean;
    },
): { expectedVersion: number } & typeof change {
    return { expectedVersion: connection.version, ...change };
}

/** Whether the people picked differ from the people stored, order aside. */
export function assigneesChanged(stored: readonly string[], picked: readonly string[]): boolean {
    const a = new Set(stored);
    const b = new Set(picked);
    if (a.size !== b.size) return true;
    for (const id of a) if (!b.has(id)) return true;
    return false;
}
