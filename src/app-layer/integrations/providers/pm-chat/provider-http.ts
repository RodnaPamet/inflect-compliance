/**
 * The one way the PM module talks to Slack's Web API (Islestone module A38b;
 * Islestone's `providers/chat/provider-http.ts`, sub-phase 5.4a, same licensor;
 * its owner decision 698: no Slack SDK).
 *
 * Every request goes to one FIXED origin, `https://slack.com`, under
 * `/api/<method>`, the method from a closed list, checked before it is sent,
 * through Platform's `safeFetch` (private addresses refused, the DNS answer
 * pinned, no redirect), within ten seconds and a capped body. A refused
 * credential is `IntegrationAuthError` (terminal for the connection), a throttle
 * `IntegrationRateLimitedError`, anything unreadable `SlackUnavailableError`;
 * any other `ok: false` comes back as its code alone. Nothing of a body reaches
 * an error message or a log line. Server-only.
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { readCappedBody } from '@/lib/pm/intake/public/capped-body';

export const SLACK_ORIGIN = 'https://slack.com';
export const SLACK_TIMEOUT_MS = 10_000;
export const SLACK_JSON_MAX_BYTES = 1024 * 1024;

/** The Web API methods the module calls, and nothing else. */
export const SLACK_METHODS = [
    'oauth.v2.access',
    'openid.connect.token',
    'apps.uninstall',
    // Creating from a message and previews (A38c).
    'views.open',
    'users.info',
    'chat.getPermalink',
    'conversations.info',
    'chat.unfurl',
    'chat.postMessage',
] as const;
export type SlackMethod = (typeof SLACK_METHODS)[number];

/** Slack's codes that mean the credential is gone, not that the request was wrong. */
const CREDENTIAL_ERRORS: ReadonlySet<string> = new Set(['invalid_auth', 'token_revoked', 'account_inactive', 'not_authed', 'token_expired', 'invalid_client_id', 'bad_client_secret']);
const ERROR_CODE = /^[a-z_]{1,64}$/;

/** Slack answered with a server error, or with something that is not an answer: its status alone. */
export class SlackUnavailableError extends Error {
    constructor(readonly status: number) {
        super(`Slack answered HTTP ${status}.`);
        this.name = 'SlackUnavailableError';
    }
}

/** Whether `url` is a listed Web API method on Slack's origin (https, no credentials, port, query or hash). */
export function slackUrlAllowed(url: string): boolean {
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return false;
    }
    if (u.origin !== SLACK_ORIGIN || u.username || u.password || u.search || u.hash || !u.pathname.startsWith('/api/')) return false;
    return (SLACK_METHODS as readonly string[]).includes(u.pathname.slice('/api/'.length));
}

export type SlackAnswer = { ok: true; json: Record<string, unknown> } | { ok: false; error: string };

export interface SlackCall {
    /** A bot token, or the app's client pair (the token endpoints). */
    auth: { token: string } | { clientId: string; clientSecret: string };
    /** The arguments as a form, or as JSON where they nest (a view, a preview). */
    form?: Record<string, string>;
    json?: Record<string, unknown>;
}

export async function slackRequest(method: SlackMethod, call: SlackCall): Promise<SlackAnswer> {
    const url = `${SLACK_ORIGIN}/api/${method}`;
    if (!slackUrlAllowed(url)) throw new Error('A Slack request was refused: the method is not one the module calls.');
    const authorization =
        'token' in call.auth ? `Bearer ${call.auth.token}` : `Basic ${Buffer.from(`${encodeURIComponent(call.auth.clientId)}:${encodeURIComponent(call.auth.clientSecret)}`).toString('base64')}`;
    const res = await safeFetch(url, {
        method: 'POST',
        headers: { Accept: 'application/json', Authorization: authorization, 'Content-Type': call.json ? 'application/json; charset=utf-8' : 'application/x-www-form-urlencoded' },
        body: call.json ? JSON.stringify(call.json) : new URLSearchParams(call.form).toString(),
        signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
    return interpretSlackResponse(method, res);
}

/** Read Slack's answer once: a capped body, its JSON, and the classification every call shares. */
export async function interpretSlackResponse(method: SlackMethod, res: Response): Promise<SlackAnswer> {
    if (res.status === 429) {
        const after = Number(res.headers.get('retry-after'));
        throw new IntegrationRateLimitedError(method, Number.isFinite(after) && after > 0 ? after * 1000 : null, 429);
    }
    if (res.status === 401 || res.status === 403) throw new IntegrationAuthError(res.status, method);
    if (res.status >= 500) throw new SlackUnavailableError(res.status);
    let json: unknown;
    try {
        json = JSON.parse(await readCappedBody(res, SLACK_JSON_MAX_BYTES)) as unknown;
    } catch {
        throw new SlackUnavailableError(res.status);
    }
    if (!json || typeof json !== 'object') throw new SlackUnavailableError(res.status);
    const answer = json as Record<string, unknown>;
    if (answer.ok === true) return { ok: true, json: answer };
    const code = typeof answer.error === 'string' && ERROR_CODE.test(answer.error) ? answer.error : 'unrecognised';
    if (CREDENTIAL_ERRORS.has(code)) throw new IntegrationAuthError(401, method, code);
    if (code === 'ratelimited') throw new IntegrationRateLimitedError(method, null, 429);
    return { ok: false, error: code };
}
