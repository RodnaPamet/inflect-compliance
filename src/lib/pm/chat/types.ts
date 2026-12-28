/**
 * Slack's client-safe shapes (Islestone module A38b; Islestone's
 * `src/lib/chat/types.ts`, sub-phase 5.4a, same licensor): what the settings
 * page and a member's "linked accounts" page read (A38d).
 */
import type { ChatChannelRemovalReason, ChatChannelStatus, ChatConnectionState, ChatConnectionStopReason, ChatProvider } from '@prisma/client';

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

/** A Slack channel automation rules may post to (A38e), as the settings and the rule builder read it. */
export interface ChatChannelData {
    id: string;
    connectionId: string;
    /** The channel's name as Slack gave it when it was added. */
    name: string;
    status: ChatChannelStatus;
    removalReason: ChatChannelRemovalReason | null;
    /** Slack said it is shared with another organisation: nothing is posted until it is added again. */
    sharedOutside: boolean;
    /** Whether a rule's post reaches it now. */
    postable: boolean;
    /** Null for a former member. */
    addedBy: string | null;
    addedAt: string;
    /** The live rules that post to it: how many, how many of them the workspace's own, and the projects of the others that the reader sees. */
    rules: { count: number; ofWorkspace: number; projects: string[] };
}

export interface ChatChannelsView {
    channels: ChatChannelData[];
    /** Whether the caller removes one: the key and a signed-in person. */
    mayManage: boolean;
}

/** How a round trip to Slack ended: the closed list its callbacks answer as `?slack=`. */
export const CHAT_CALLBACK_OUTCOMES = ['connected', 'linked', 'declined', 'failed', 'refused', 'in_use', 'org_install', 'limit', 'disconnecting', 'wrong_app', 'already_linked', 'not_connected', 'read_only'] as const;
export type ChatCallbackOutcome = (typeof CHAT_CALLBACK_OUTCOMES)[number];
