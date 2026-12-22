/**
 * Slack's client-safe shapes (Islestone module A38b; Islestone's
 * `src/lib/chat/types.ts`, sub-phase 5.4a, same licensor): what the settings
 * page and a member's "linked accounts" page read (A38d).
 */
import type { ChatConnectionState, ChatConnectionStopReason, ChatProvider } from '@prisma/client';

export interface ChatConnectionData {
    id: string;
    provider: ChatProvider;
    /** The Slack workspace's name. */
    name: string;
    state: ChatConnectionState;
    stopReason: ChatConnectionStopReason | null;
    connectedAt: string;
    lastReceivedAt: string | null;
    linkedAccounts: number;
    version: number;
}

export interface ChatSettingsView {
    /** Whether the caller connects, disconnects and removes links: the key and a signed-in person. */
    mayManage: boolean;
    connections: ChatConnectionData[];
    /** At most this many a workspace. */
    connectionLimit: number;
}

export interface ChatIdentityData {
    id: string;
    userId: string;
    /** The member's name here, never the provider's profile; null for a former member. */
    name: string | null;
    linkedAt: string;
    lastActedAt: string | null;
}

export interface ChatIdentityPage {
    identities: ChatIdentityData[];
    nextCursor: string | null;
}

/** One Slack workspace this workspace connected, and the caller's own link to it. */
export interface MyChatAccount {
    connectionId: string;
    provider: ChatProvider;
    name: string;
    state: ChatConnectionState;
    identity: { id: string; linkedAt: string; lastActedAt: string | null } | null;
}

export interface MyChatAccountsView {
    accounts: MyChatAccount[];
}

/** How a round trip to Slack ended: the closed list its callbacks answer as `?slack=`. */
export const CHAT_CALLBACK_OUTCOMES = ['connected', 'linked', 'declined', 'failed', 'refused', 'in_use', 'org_install', 'limit', 'disconnecting', 'wrong_app', 'already_linked', 'not_connected'] as const;
export type ChatCallbackOutcome = (typeof CHAT_CALLBACK_OUTCOMES)[number];
