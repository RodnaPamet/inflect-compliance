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
import { previewableItemLink, previewLinksOf } from '@/lib/pm/chat/item-links';
import { createForm, createdView, privateAnswer, privateAnswerWithLink } from '@/lib/pm/chat/slack/blocks';
import { parseSlackEvent } from '@/lib/pm/chat/slack/events';
import { parseOptionsLoad, parseSlackInteraction, parseSlashCommand, slashIntent } from '@/lib/pm/chat/slack/interactions';
import { isTrustedSlackResponseUrl } from '@/lib/pm/chat/slack/response-url';
import { firstLineOf, mentionedSlackUserIds, slackTextToPlain } from '@/lib/pm/chat/slack/text';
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

// ─── Creating from a message, and previews (A38c) ────────────────────────

describe("a message's text", () => {
    const names = new Map([['U0IVO', 'Ivo P.']]);
    const plain = (text: string) => slackTextToPlain(text, names, 'somebody');

    it('keeps the words and the links, people by name, and unescapes last', () => {
        expect(['<@U0IVO>', '<@U0NEW>', '<@U0NEW|nia>', '<#C1|general>', '<#C1>', '<!here>', '<!subteam^S1|@ops>', '<!date^1^{date}|today>'].map(plain)).toEqual(['@Ivo P.', '@somebody', '@nia', '#general', '#C1', '@here', '@ops', 'today']);
        expect(['<https://x.example/a|the page>', '<https://x.example/a>', '<https://x.example/a|https://x.example/a>', '<mailto:a@x.example|a@x.example>'].map(plain)).toEqual(['the page (https://x.example/a)', 'https://x.example/a', 'https://x.example/a', 'a@x.example']);
        // What was typed as text stays text: the escape comes off after the markup.
        expect(plain('&lt;@U0IVO&gt; &amp;lt; 5 < 6')).toBe('<@U0IVO> &lt; 5 < 6');
    });

    it('names at most ten people once each, and its first line is the title', () => {
        expect(mentionedSlackUserIds(`<@U0IVO> <@U0IVO|ivo> <@evil> <#C1> ${Array.from({ length: 12 }, (_, i) => `<@U0P${i}>`).join('')}`)).toHaveLength(10);
        expect([firstLineOf('\n  \n Fix it \nnow', 200), firstLineOf('абвг', 2), firstLineOf('', 5)]).toEqual(['Fix it', 'аб', '']);
        const started = Date.now();
        plain('<'.repeat(200_000));
        expect(Date.now() - started).toBeLessThan(1000);
    });
});

describe('the links previewed', () => {
    const at = (path: string) => `https://app.example.com${path}`;

    it("are a work item's own page on the deployment's origin, in the workspace", () => {
        expect(previewableItemLink(at('/t/acme/pm/work-items/isl-12?tab=x#c'), 'https://app.example.com/')).toEqual({ tenantSlug: 'acme', key: 'ISL-12' });
        const others = [at('/t/acme/work-items/ISL-12'), at('/t/acme/pm/work-items/ISL-12/edit'), at('/t/acme/pm/work-items'), 'http://app.example.com/t/acme/pm/work-items/ISL-12', 'https://app.example.com:8443/t/acme/pm/work-items/ISL-12', 'https://a:b@app.example.com/t/acme/pm/work-items/ISL-12', 'https://app.example.com.evil.example/t/acme/pm/work-items/ISL-12', 'no url'];
        expect(others.filter((url) => previewableItemLink(url, 'https://app.example.com') !== null)).toEqual([]);
        expect(previewableItemLink(at('/t/acme/pm/work-items/ISL-12'), null)).toBeNull();
        const many = Array.from({ length: 9 }, (_, i) => at(`/t/acme/pm/work-items/ISL-${i + 1}`));
        expect(previewLinksOf([at('/t/other/pm/work-items/ISL-1'), many[0]!, ...many], 'acme', 'https://app.example.com')).toEqual(many.slice(0, 5));
    });
});

describe('what a person does in Slack', () => {
    const by = { team: { id: 'T0ACME' }, user: { id: 'U0MIA' } };
    const form = (payload: object) => ({ payload: JSON.stringify(payload) });
    const shortcut = { type: 'message_action', callback_id: 'create_work_item', trigger_id: 't', ...by, channel: { id: 'C0GEN' }, message: { ts: '1700000000.000100', text: 'x', blocks: [] } };

    it('is read by its shape alone', () => {
        expect(parseSlackInteraction(form(shortcut)).kind).toBe('message_shortcut');
        expect(parseSlackInteraction(form({ type: 'view_submission', ...by, view: { callback_id: 'x', state: { values: { a: { b: { type: 'x', value: null } } } } } })).kind).toBe('view_submission');
        const ignored = [form({ ...shortcut, message: { ts: 'now' } }), form({ ...shortcut, team: null }), form({ type: 'block_actions', ...by }), { payload: '{' }, {}, null].map((f) => parseSlackInteraction(f).kind);
        expect(ignored).toEqual(Array(6).fill('ignored'));
        expect([parseOptionsLoad(form({ type: 'block_suggestion', ...by, action_id: 'project', value: '' }))?.value, parseOptionsLoad(form(shortcut))]).toEqual(['', null]);
        expect([parseSlashCommand({ team_id: 'T0ACME', user_id: 'U0MIA', trigger_id: 't' })?.text, parseSlashCommand({ team_id: 'x', user_id: 'U0MIA', trigger_id: 't' })]).toEqual(['', null]);
    });

    it('a command is new with its title, link, or help', () => {
        expect(['new', ' NEW  a  b ', 'link', 'link me', 'Channel  add', 'channel remove', 'channel', 'channel add #x', ''].map(slashIntent)).toEqual([{ word: 'new', title: '' }, { word: 'new', title: 'a  b' }, { word: 'link' }, { word: 'help' }, { word: 'channelAdd' }, { word: 'channelRemove' }, { word: 'help' }, { word: 'help' }, { word: 'help' }]);
    });

    it('is answered at Slack\'s own address alone', () => {
        const good = ['https://hooks.slack.com/actions/T1/2/abc', 'https://hooks.slack.com/commands/T1/2/a-b_c'];
        const bad = ['http://hooks.slack.com/actions/T1', 'https://hooks.slack.com:8443/actions/T1', 'https://hooks.slack.com.evil.example/actions/T1', 'https://u@hooks.slack.com/actions/T1', 'https://hooks.slack.com/services/T1/B1/x', 'https://hooks.slack.com/actions/T1?x=1', `https://hooks.slack.com/actions/${'a'.repeat(600)}`, '', undefined, 5];
        expect([good.filter((u) => !isTrustedSlackResponseUrl(u)), bad.filter((u) => isTrustedSlackResponseUrl(u))]).toEqual([[], []]);
    });
});

describe('what is drawn in Slack', () => {
    const t = (key: string, values: Record<string, string | number> = {}) => [key, ...Object.values(values)].join(' ');
    const choices = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, label: `P${i} <b>` }));
    const input = { projects: choices(2), types: choices(1), title: 'a'.repeat(300), description: '\u0000<!channel>', linksBack: true, metadata: '{}' };
    const element = (view: { blocks: unknown[] }, i: number) => (view.blocks[i] as { element: Record<string, unknown> }).element;

    it('holds a value literally and within Slack\'s limits', () => {
        const view = createForm(t, input);
        expect([element(view, 2).initial_value, element(view, 3).initial_value]).toEqual(['a'.repeat(200), '<!channel>']);
        expect((element(view, 0).options as unknown[])[0]).toEqual({ text: { type: 'plain_text', text: 'P0 <b>', emoji: false }, value: 'p0' });
        expect([element(createForm(t, { ...input, projects: choices(1) }), 0).initial_option, element(createForm(t, { ...input, projects: choices(101) }), 0).type]).toEqual([expect.objectContaining({ value: 'p0' }), 'external_select']);
        expect(JSON.stringify([view, createdView(t, { key: 'ISL-1', title: '<!here>', url: 'https://x.example/' })])).not.toContain('mrkdwn');
    });

    it('escapes the few answers that are not plain, and links the product alone', () => {
        expect(privateAnswer('a <!here> & b')).toEqual({ response_type: 'ephemeral', text: 'a &lt;!here&gt; &amp; b' });
        expect(privateAnswerWithLink('Go', 'https://x.example/t/a', 'a|b>').text).toBe('Go <https://x.example/t/a|a¦b&gt;>');
        expect(privateAnswerWithLink('Go', '/t/a', 'there').text).toBe('Go there');
    });
});

describe('a posted link', () => {
    const delivery = (event: object) => ({ type: 'event_callback', team_id: 'T0ACME', event_id: 'Ev0ABC', event_time: 1_700_000_000, event: { type: 'link_shared', channel: 'C0GEN', user: 'U0MIA', message_ts: '1.2', unfurl_id: 'x', source: 'conversations_history', links: [{ domain: 'a', url: 'https://a/' }], ...event } });

    it('is taken once posted, by the unfurl Slack names or else by its message', () => {
        const target = (event: object) => {
            const parsed = parseSlackEvent(delivery(event), undefined);
            return parsed.kind === 'link_shared' ? parsed.shared.target : parsed.kind;
        };
        expect([target({}), target({ unfurl_id: undefined }), target({ source: undefined }), target({ source: 'composer' }), target({ unfurl_id: undefined, message_ts: undefined }), target({ user: 'x' })]).toEqual([{ unfurlId: 'x' }, { channel: 'C0GEN', shareTs: '1.2' }, { channel: 'C0GEN', shareTs: '1.2' }, 'ignored', 'ignored', 'ignored']);
    });
});
