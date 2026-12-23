/**
 * The PM module's Slack adapter (Islestone module A38b; Islestone's
 * `providers/chat/slack.ts`, sub-phase 5.4a, same licensor; its owner decisions
 * 698, 700, 701 and 704): the install, the uninstall and Sign in with Slack,
 * each a small typed function over `slackRequest`, and the two authorize URLs a
 * browser is sent to. Slack's words (team, bot) stay in this module and the
 * receiver's parser. Nothing of an answer is returned but what the caller uses.
 * Creating from a message and previews are A38c's; posts add their method with
 * theirs (A38e). Server-only.
 */
import { env } from '@/env';
import { IntegrationAuthError } from '@/app-layer/integrations/http-resilience';
import { verifiedIdTokenPayload } from '@/lib/security/oidc-client';

import { SLACK_ORIGIN, slackRequest, type SlackAnswer } from './provider-http';

/**
 * The bot scopes the install asks for, Islestone's seven, and no user scope:
 * the slash command and the message menu, posting, reading and previewing links
 * to work items, people's display names in a copied message, and whether a
 * channel is shared outside. All are asked at once, so a workspace connected
 * now need not install the app again for A38c and A38e.
 */
export const SLACK_BOT_SCOPES = ['commands', 'chat:write', 'links:read', 'links:write', 'users:read', 'channels:read', 'groups:read'] as const;
/** Sign in with Slack's scopes: nothing of the profile is kept. */
export const SLACK_OPENID_SCOPES = ['openid', 'profile'] as const;
/** Sign in with Slack's issuer and key set: fixed, not discovered. */
export const SLACK_OPENID_ISSUER = 'https://slack.com';
export const SLACK_OPENID_KEYS = 'https://slack.com/openid/connect/keys';

export const SLACK_TEAM_ID = /^T[A-Z0-9]{2,30}$/;
const USER_ID = /^[UW][A-Z0-9]{2,30}$/;
const SCOPE = /^[a-z:._-]{1,64}$/;

/** A Slack answer that is not `ok`, with its code only. */
export class SlackRefusedError extends Error {
    constructor(
        readonly method: string,
        readonly code: string,
    ) {
        super(`Slack refused ${method} (${code}).`);
        this.name = 'SlackRefusedError';
    }
}

function okOrThrow(method: string, answer: SlackAnswer): Record<string, unknown> {
    if (!answer.ok) throw new SlackRefusedError(method, answer.error);
    return answer.json;
}

function clientPair(): { clientId: string; clientSecret: string } {
    if (!env.PM_SLACK_CLIENT_ID || !env.PM_SLACK_CLIENT_SECRET) throw new Error('The deployment has no Slack app configured.');
    return { clientId: env.PM_SLACK_CLIENT_ID, clientSecret: env.PM_SLACK_CLIENT_SECRET };
}

const str = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null);

// ─── The install ─────────────────────────────────────────────────────

export function slackInstallUrl(input: { state: string; redirectUri: string }): string {
    const url = new URL('/oauth/v2/authorize', SLACK_ORIGIN);
    url.search = new URLSearchParams({ client_id: clientPair().clientId, scope: SLACK_BOT_SCOPES.join(','), redirect_uri: input.redirectUri, state: input.state }).toString();
    return url.toString();
}

export interface SlackInstall {
    teamId: string;
    teamName: string;
    botToken: string;
    scopes: string[];
    appId: string | null;
    /** An Enterprise Grid org-wide install, which the module refuses. */
    organisationWide: boolean;
}

/** `oauth.v2.access`: the install's code for the workspace's bot token. */
export async function exchangeSlackInstallCode(input: { code: string; redirectUri: string }): Promise<SlackInstall> {
    const json = okOrThrow('oauth.v2.access', await slackRequest('oauth.v2.access', { auth: clientPair(), form: { code: input.code, redirect_uri: input.redirectUri } }));
    const team = json.team as { id?: unknown; name?: unknown } | null | undefined;
    const botToken = str(json.access_token, 512);
    const teamId = str(team?.id, 40);
    const organisationWide = json.is_enterprise_install === true;
    // An org-wide install names no team; it is answered so that the caller can take it back.
    if (json.token_type !== 'bot' || !botToken?.startsWith('xoxb-') || (!organisationWide && !SLACK_TEAM_ID.test(teamId ?? ''))) throw new SlackRefusedError('oauth.v2.access', 'unexpected_install');
    const scopes = (typeof json.scope === 'string' ? json.scope.split(',') : []).map((s) => s.trim()).filter((s) => SCOPE.test(s)).slice(0, 50);
    return { teamId: teamId ?? '', teamName: str(team?.name, 200) ?? teamId ?? '', botToken, scopes, appId: str(json.app_id, 40), organisationWide };
}

/** Slack's codes for a token whose app is no longer in the workspace. */
const GONE: ReadonlySet<string> = new Set(['invalid_auth', 'token_revoked', 'account_inactive', 'token_expired']);

/** Whether a call failed because Slack no longer honours the bot token. The deployment's own pair refused, or a bare 401, is not that. */
export const slackTokenGone = (err: unknown): boolean => err instanceof IntegrationAuthError && GONE.has(err.reason ?? '');

/** `apps.uninstall`: the app out of the Slack workspace, its tokens revoked. */
export async function uninstallSlackApp(token: string): Promise<'uninstalled' | 'already_gone'> {
    const { clientId, clientSecret } = clientPair();
    try {
        okOrThrow('apps.uninstall', await slackRequest('apps.uninstall', { auth: { token }, form: { client_id: clientId, client_secret: clientSecret } }));
        return 'uninstalled';
    } catch (err) {
        if (slackTokenGone(err)) return 'already_gone';
        throw err;
    }
}

// ─── Sign in with Slack ──────────────────────────────────────────────

export function slackOpenIdUrl(input: { state: string; nonce: string; redirectUri: string; teamId: string }): string {
    const url = new URL('/openid/connect/authorize', SLACK_ORIGIN);
    url.search = new URLSearchParams({
        response_type: 'code',
        scope: SLACK_OPENID_SCOPES.join(' '),
        client_id: clientPair().clientId,
        state: input.state,
        nonce: input.nonce,
        redirect_uri: input.redirectUri,
        team: input.teamId,
    }).toString();
    return url.toString();
}

/**
 * `openid.connect.token`, then the ID token verified (Platform's check: the
 * signature by Slack's key set, `iss` exactly Slack's, `aud` the app, the
 * nonce). Only the Slack user's and team's ids are read.
 */
export async function signInWithSlack(input: { code: string; redirectUri: string; nonce: string }): Promise<{ userId: string; teamId: string }> {
    const pair = clientPair();
    const json = okOrThrow('openid.connect.token', await slackRequest('openid.connect.token', { auth: pair, form: { code: input.code, redirect_uri: input.redirectUri, grant_type: 'authorization_code' } }));
    const idToken = str(json.id_token, 8192);
    if (!idToken) throw new SlackRefusedError('openid.connect.token', 'no_id_token');
    const payload = await verifiedIdTokenPayload(idToken, { issuer: SLACK_OPENID_ISSUER, jwksUri: SLACK_OPENID_KEYS, clientId: pair.clientId, nonce: input.nonce });
    const userId = str(payload['https://slack.com/user_id'], 40) ?? str(payload.sub, 40);
    const teamId = str(payload['https://slack.com/team_id'], 40);
    if (!userId || !USER_ID.test(userId) || !teamId || !SLACK_TEAM_ID.test(teamId)) throw new SlackRefusedError('openid.connect.token', 'claims');
    return { userId, teamId };
}

// ─── Creating from a message, and previews (A38c) ────────────────────

/** `views.open`: a form on a `trigger_id`, which Slack honours once, for three seconds. */
export async function openSlackView(token: string, triggerId: string, view: Record<string, unknown>): Promise<void> {
    okOrThrow('views.open', await slackRequest('views.open', { auth: { token }, json: { trigger_id: triggerId, view } }));
}

/** `chat.getPermalink`: a message's own address, only on Slack's hosts over https; null without one. */
export async function slackPermalink(token: string, channel: string, messageTs: string): Promise<string | null> {
    const answer = await slackRequest('chat.getPermalink', { auth: { token }, form: { channel, message_ts: messageTs } });
    const link = answer.ok ? str(answer.json.permalink, 1024) : null;
    if (!link) return null;
    try {
        const url = new URL(link);
        return url.protocol === 'https:' && url.hostname.endsWith('.slack.com') && !url.port && !url.username && !url.password ? url.toString() : null;
    } catch {
        return null;
    }
}

/**
 * What `conversations.info` says of a channel (A38e). `own`: this organisation's
 * alone. `shared`: with another organisation, or about to be, or Slack does not
 * say that it is not. `gone`: Slack does not find it, or it is a direct message.
 * `refused`: another of Slack's codes, which says nothing about the channel.
 */
export interface SlackChannelInfo {
    state: 'own' | 'shared' | 'archived' | 'gone' | 'refused';
    /** Whether the app is in the channel, so a post reaches it. */
    isMember: boolean;
    /** The channel's name as Slack has it. */
    name: string | null;
    /** Slack's code when `refused`. */
    code?: string;
}

export async function slackChannelInfo(token: string, channel: string): Promise<SlackChannelInfo> {
    const answer = await slackRequest('conversations.info', { auth: { token }, form: { channel } });
    if (!answer.ok) return { state: answer.error === 'channel_not_found' ? 'gone' : 'refused', isMember: false, name: null, code: answer.error };
    const c = answer.json.channel as Record<string, unknown> | null | undefined;
    if (!c || c.is_im === true || c.is_mpim === true) return { state: 'gone', isMember: false, name: null };
    const found = { isMember: c.is_member === true, name: str(c.name, 200) };
    if (c.is_archived === true) return { state: 'archived', ...found };
    return { state: c.is_ext_shared === false && c.is_pending_ext_shared !== true && c.is_org_shared !== true ? 'own' : 'shared', ...found };
}

/** Whether a channel is this organisation's own, where a preview may be shown. */
export const isOwnSlackChannel = async (token: string, channel: string): Promise<boolean> => (await slackChannelInfo(token, channel)).state === 'own';

/** `chat.postMessage` (A38e): one post to a channel the app is in, its links not unfurled. Null once it is there, else Slack's code; a throttle, an outage and a refused token throw. */
export async function postToSlackChannel(token: string, channel: string, post: { text: string; blocks: unknown[] }): Promise<string | null> {
    const answer = await slackRequest('chat.postMessage', { auth: { token }, json: { channel, ...post, unfurl_links: false, unfurl_media: false } });
    return answer.ok ? null : answer.error;
}

/** `users.info` of at most ten people, all within `deadlineMs`: their display names. Somebody not read in time is left out. */
export async function slackDisplayNames(token: string, userIds: readonly string[], deadlineMs: number): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const reads = userIds.slice(0, 10).map(async (user) => {
        const answer = await slackRequest('users.info', { auth: { token }, form: { user } });
        const person = answer.ok ? (answer.json.user as { name?: unknown; real_name?: unknown; profile?: { display_name?: unknown; real_name?: unknown } } | null | undefined) : null;
        const name = str(person?.profile?.display_name, 80) ?? str(person?.profile?.real_name, 80) ?? str(person?.real_name, 80) ?? str(person?.name, 80);
        if (name) names.set(user, name);
    });
    if (reads.length > 0) await Promise.race([Promise.allSettled(reads), new Promise<void>((resolve) => setTimeout(resolve, deadlineMs).unref())]);
    return new Map(names);
}

/** Where a preview goes: the unfurl Slack named, or the message. */
export type SlackUnfurlTarget = { unfurlId: string } | { channel: string; shareTs: string };

/** `chat.unfurl`: one message's previews by their link, or Slack's prompt, to the person who posted it alone, to link their account. */
export async function sendSlackUnfurl(token: string, target: SlackUnfurlTarget, body: { unfurls: Record<string, Record<string, unknown>> } | { linkAt: string; words: string }): Promise<void> {
    const where = 'unfurlId' in target ? { unfurl_id: target.unfurlId, source: 'conversations_history' } : { channel: target.channel, ts: target.shareTs };
    const what = 'unfurls' in body ? { unfurls: body.unfurls } : { unfurls: {}, user_auth_required: true, user_auth_url: body.linkAt, user_auth_message: body.words };
    okOrThrow('chat.unfurl', await slackRequest('chat.unfurl', { auth: { token }, json: { ...where, ...what } }));
}
