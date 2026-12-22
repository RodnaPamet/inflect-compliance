/**
 * The PM module's Slack adapter (Islestone module A38b; Islestone's
 * `providers/chat/slack.ts`, sub-phase 5.4a, same licensor; its owner decisions
 * 698, 700, 701 and 704): the install, the uninstall and Sign in with Slack,
 * each a small typed function over `slackRequest`, and the two authorize URLs a
 * browser is sent to. Slack's words (team, bot) stay in this module and the
 * receiver's parser. Nothing of an answer is returned but what the caller uses.
 * Creating from a message, previews and posts add their methods with their
 * parts (A38c, A38e). Server-only.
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

/** `apps.uninstall`: the app out of the Slack workspace, its tokens revoked. */
export async function uninstallSlackApp(token: string): Promise<'uninstalled' | 'already_gone'> {
    const { clientId, clientSecret } = clientPair();
    try {
        okOrThrow('apps.uninstall', await slackRequest('apps.uninstall', { auth: { token }, form: { client_id: clientId, client_secret: clientSecret } }));
        return 'uninstalled';
    } catch (err) {
        // A token Slack no longer honours: the app is gone from there. The deployment's own pair refused, or a bare 401, is not that.
        if (err instanceof IntegrationAuthError && GONE.has(err.reason ?? '')) return 'already_gone';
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
