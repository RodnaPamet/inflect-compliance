/**
 * Slack's libraries in the PM module (Islestone module A38b; Islestone's unit
 * tests of `src/lib/chat/`, sub-phase 5.4a, same licensor): one spelling of a
 * signature verifies, a sealed state is whole, young and of its flow, a nonce is
 * claimed once and an event remembered, an event is read by its shape alone, a
 * request goes to Slack's one origin and a listed method, and the production
 * check.
 */
const redis = { set: jest.fn(), exists: jest.fn() };
let connected = true;
jest.mock('@/lib/redis', () => ({ getRedis: () => (connected ? redis : null) }));

import { interpretSlackResponse, slackUrlAllowed, SlackUnavailableError } from '@/app-layer/integrations/providers/pm-chat/provider-http';
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { slackErrorCode } from '@/lib/pm/chat/http';
import { CHAT_STATE_MAX_AGE_MS, chatStateMatches, claimChatStateNonce, newChatNonces, sealChatState, unsealChatState } from '@/lib/pm/chat/oauth-state';
import { rememberSlackEvent, wasSlackEventSeen } from '@/lib/pm/chat/seen-events';
import { parseSlackEvent } from '@/lib/pm/chat/slack/events';
import { slackSignatureOf, verifySlackSignature } from '@/lib/pm/chat/slack/signature';
import { checkProductionPmSlack } from '@/lib/security/startup-pm-slack-check';

const NOW = 1_797_000_000;

beforeEach(() => {
    connected = true;
    redis.set.mockReset().mockResolvedValue('OK');
    redis.exists.mockReset().mockResolvedValue(0);
});

describe("Slack's signature", () => {
    const BODY = '{"type":"event_callback","text":"Здравей"}';
    const good = { secret: 'shh', timestamp: String(NOW), signature: slackSignatureOf('shh', NOW, BODY), rawBody: BODY, nowSeconds: NOW };
    const reason = (over: Partial<Parameters<typeof verifySlackSignature>[0]>) => {
        const r = verifySlackSignature({ ...good, ...over });
        return r.ok ? 'ok' : r.reason;
    };

    // The example of Slack's own documentation ("Verifying requests from Slack").
    it('is the one Slack documents', () => {
        const body = 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c';
        expect(slackSignatureOf('8f742231b10e8888abcd99yyyzzz85a5', 1531420618, body)).toBe('v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503'); // pragma: allowlist secret
    });

    it('verifies within five minutes either side, in one spelling', () => {
        expect([reason({}), reason({ nowSeconds: NOW + 300 }), reason({ nowSeconds: NOW - 300 })]).toEqual(['ok', 'ok', 'ok']);
        expect([reason({ nowSeconds: NOW + 301 }), reason({ nowSeconds: NOW - 301 })]).toEqual(['TIMESTAMP_STALE', 'TIMESTAMP_STALE']);
        expect(['', ` ${NOW}`, `+${NOW}`, `0${NOW}`, `${NOW}.0`, '1e9', 'now'].map((timestamp) => reason({ timestamp }))).toEqual(Array(7).fill('TIMESTAMP_MALFORMED'));
        const hex = good.signature.slice(3);
        expect([hex, `v1=${hex}`, `v0=${hex.toUpperCase()}`, `v0=${hex}0`, `v0=${hex} `, `v0=${hex},v0=${hex}`].map((signature) => reason({ signature }))).toEqual(Array(6).fill('SIGNATURE_MALFORMED'));
        expect([reason({ secret: undefined }), reason({ secret: '' }), reason({ timestamp: null }), reason({ signature: null })]).toEqual(['NO_SECRET', 'NO_SECRET', 'TIMESTAMP_MISSING', 'SIGNATURE_MISSING']);
        expect([reason({ rawBody: `${BODY} ` }), reason({ secret: 'other' }), reason({ timestamp: String(NOW - 1) })]).toEqual(Array(3).fill('SIGNATURE_MISMATCH'));
    });
});

describe('the sealed state', () => {
    const { nonce, oidcNonce } = newChatNonces();
    const connect = { purpose: 'connect', nonce, tenantSlug: 'acme', userId: 'u1' } as const;
    const link = { purpose: 'link', nonce, oidcNonce, tenantSlug: 'acme', userId: 'u1' } as const;

    it('opens whole, for its own flow, for ten minutes', () => {
        const sealed = sealChatState(connect, 1000);
        expect(unsealChatState(sealed, 'connect', 1000 + CHAT_STATE_MAX_AGE_MS)).toMatchObject(connect);
        expect(unsealChatState(sealed, 'connect', 1001 + CHAT_STATE_MAX_AGE_MS)).toBeNull();
        expect(unsealChatState(sealed, 'connect', 999)).toBeNull();
        expect(unsealChatState(sealed, 'link', 1000)).toBeNull();
        expect(unsealChatState(sealChatState(link, 1000), 'link', 1000)).toMatchObject(link);
        expect(unsealChatState(sealChatState({ ...link, oidcNonce: undefined }, 1000), 'link', 1000)).toBeNull();
        const [payload, mac] = sealed.split('.');
        const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), userId: 'u2' })).toString('base64url');
        expect([`${forged}.${mac}`, `${payload}.`, payload!, `${sealed}.x`, '', undefined, 'x'.repeat(3000)].map((c) => unsealChatState(c, 'connect', 1000))).toEqual(Array(7).fill(null));
        const state = unsealChatState(sealed, 'connect', 1000)!;
        expect([chatStateMatches(nonce, state), chatStateMatches(oidcNonce, state), chatStateMatches(null, state), chatStateMatches('', state)]).toEqual([true, false, false, false]);
    });

    it('is claimed once, and never when Redis cannot answer', async () => {
        expect(await claimChatStateNonce('n')).toBe(true);
        expect(redis.set).toHaveBeenCalledWith('pm-chat-oauth-state:n', '1', 'PX', CHAT_STATE_MAX_AGE_MS, 'NX');
        redis.set.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('down'));
        expect([await claimChatStateNonce('n'), await claimChatStateNonce('n')]).toEqual([false, false]);
        connected = false;
        expect(await claimChatStateNonce('n')).toBe(false);
    });
});

it('an event is remembered for two hours, and one that cannot be looked up is taken', async () => {
    await rememberSlackEvent('Ev1');
    expect(redis.set).toHaveBeenCalledWith('pm-chat-event:Ev1', '1', 'PX', 7_200_000);
    redis.exists.mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('down'));
    expect([await wasSlackEventSeen('Ev1'), await wasSlackEventSeen('Ev1')]).toEqual([true, false]);
    redis.set.mockRejectedValueOnce(new Error('down'));
    await expect(rememberSlackEvent('Ev1')).resolves.toBeUndefined();
    connected = false;
    expect(await wasSlackEventSeen('Ev1')).toBe(false);
});

it('an event is read by its shape alone', () => {
    const of = (over: object, event: object = { type: 'app_uninstalled' }) => parseSlackEvent({ type: 'event_callback', team_id: 'T0123', api_app_id: 'A1', event_id: 'Ev0123', event_time: NOW, event, ...over }, 'A1');
    const at = new Date(NOW * 1000 + 999);
    expect(of({})).toEqual({ kind: 'app_uninstalled', teamId: 'T0123', eventId: 'Ev0123', at });
    expect(of({}, { type: 'tokens_revoked', tokens: { bot: ['U1'] } })).toEqual({ kind: 'tokens_revoked', teamId: 'T0123', eventId: 'Ev0123', at });
    const ignored = [
        of({}, { type: 'tokens_revoked', tokens: { oauth: ['U1'] } }),
        of({}, { type: 'tokens_revoked' }),
        of({}, { type: 'message', text: 'x' }),
        of({ api_app_id: 'A2' }),
        of({ team_id: 't0123' }),
        of({ event_id: 'Ev 1' }),
        of({ event_time: '1' }),
        of({ type: 'other' }),
        parseSlackEvent(null, 'A1'),
        parseSlackEvent({ type: 'url_verification' }, 'A1'),
        parseSlackEvent({ type: 'url_verification', challenge: 'x'.repeat(257) }, 'A1'),
    ];
    expect(ignored).toEqual(ignored.map(() => ({ kind: 'ignored' })));
    expect(parseSlackEvent({ type: 'url_verification', challenge: 'c', token: 't' }, undefined)).toEqual({ kind: 'url_verification', challenge: 'c' });
});

describe('a request of Slack', () => {
    it('goes to its one origin and a listed method', () => {
        expect(['oauth.v2.access', 'openid.connect.token', 'apps.uninstall'].map((m) => slackUrlAllowed(`https://slack.com/api/${m}`))).toEqual([true, true, true]);
        const refused = ['http://slack.com/api/apps.uninstall', 'https://slack.com.evil.test/api/apps.uninstall', 'https://evil.test/api/apps.uninstall', 'https://u:p@slack.com/api/apps.uninstall', 'https://slack.com:8443/api/apps.uninstall', 'https://slack.com/api/chat.delete', 'https://slack.com/api/apps.uninstall/../chat.delete', 'https://slack.com/api/apps.uninstall?x=1', 'https://slack.com/api/apps.uninstall#x', 'https://slack.com/apps.uninstall', 'nonsense'];
        expect(refused.filter(slackUrlAllowed)).toEqual([]);
    });

    it('reads an answer once, and says no more of a failure than its code', async () => {
        const read = (body: unknown, init: ResponseInit = {}) => interpretSlackResponse('apps.uninstall', new Response(typeof body === 'string' ? body : JSON.stringify(body), init));
        expect(await read({ ok: true, x: 1 })).toEqual({ ok: true, json: { ok: true, x: 1 } });
        expect(await read({ ok: false, error: 'invalid_code' })).toEqual({ ok: false, error: 'invalid_code' });
        expect(await read({ ok: false, error: 'Bad token xoxb-1 for somebody' })).toEqual({ ok: false, error: 'unrecognised' });
        await expect(read({ ok: false, error: 'token_revoked' })).rejects.toBeInstanceOf(IntegrationAuthError);
        await expect(read('secret words', { status: 401 })).rejects.toBeInstanceOf(IntegrationAuthError);
        await expect(read({ ok: false, error: 'ratelimited' })).rejects.toBeInstanceOf(IntegrationRateLimitedError);
        await expect(read('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ retryAfterMs: 7000 });
        for (const bad of [read('secret words', { status: 503 }), read('secret words'), read('[1]'.slice(1)), read('null')]) {
            const err = await bad.catch((e: unknown) => e as Error);
            expect(err).toBeInstanceOf(SlackUnavailableError);
            expect((err as Error).message).not.toContain('secret words');
        }
        expect(['access_denied', 'x y', '<b>', '', null].map(slackErrorCode)).toEqual(['access_denied', 'unrecognised', 'unrecognised', null, null]);
    });
});

it('production refuses the switch without the four values, naming them and no value', () => {
    const all = { NODE_ENV: 'production', PM_SLACK: '1', PM_SLACK_APP_ID: 'A1', PM_SLACK_CLIENT_ID: '1.2', PM_SLACK_CLIENT_SECRET: 'cs-value', PM_SLACK_SIGNING_SECRET: 'ss-value' }; // pragma: allowlist secret
    expect(checkProductionPmSlack(all)).toEqual({ ok: true });
    expect([{ ...all, PM_SLACK: '0' }, { NODE_ENV: 'production' }, { NODE_ENV: 'development', PM_SLACK: '1' }].map((e) => checkProductionPmSlack(e).ok)).toEqual([true, true, true]);
    const refusal = checkProductionPmSlack({ ...all, PM_SLACK_SIGNING_SECRET: ' ', PM_SLACK_CLIENT_ID: undefined });
    expect(refusal).toEqual({ ok: false, reason: expect.stringMatching(/^PM_SLACK=1 but PM_SLACK_CLIENT_ID and PM_SLACK_SIGNING_SECRET are not set/) });
    expect(JSON.stringify(refusal)).not.toMatch(/cs-value|ss-value/);
});
