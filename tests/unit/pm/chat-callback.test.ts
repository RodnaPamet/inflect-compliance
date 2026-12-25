/**
 * What both of Slack's callbacks do before their own work: nothing is completed
 * unless the sealed state is this purpose's, its nonce is the returned `state`
 * and was never used, and its person is the session's. Every answer is a
 * redirect with an outcome of the closed list and the state cookie cleared.
 */
import { NextRequest } from 'next/server';

import type { RequestContext } from '@/app-layer/types';

const mockClaim = jest.fn<Promise<'OK' | null>, unknown[]>();
jest.mock('@/lib/redis', () => ({ getRedis: () => ({ set: (...args: unknown[]) => mockClaim(...args) }) }));

/** The workspace's gate: the session's person, or the refusal it throws. */
const mockGate = jest.fn<RequestContext, [string, string]>();
jest.mock('@/lib/security/permission-middleware', () => ({
    requirePermission:
        (key: string, handler: (req: unknown, args: unknown, ctx: unknown) => unknown) =>
        async (req: unknown, args: { params: Promise<{ tenantSlug: string }> }) =>
            handler(req, args, mockGate(key, (await args.params).tenantSlug)),
}));

import { forbidden, notFound, unauthorized } from '@/lib/errors/types';
import { answerSlackCallback, type SlackCallback } from '@/lib/pm/chat/callback';
import { CHAT_CONNECT_STATE_COOKIE, newChatNonces, sealChatState } from '@/lib/pm/chat/oauth-state';

import { makeRequestContext } from '../../helpers/make-context';

const { nonce } = newChatNonces();
const STATE = { purpose: 'connect' as const, nonce, tenantSlug: 'acme', userId: 'user-ann' };
const complete = jest.fn<ReturnType<SlackCallback['complete']>, Parameters<SlackCallback['complete']>>();

beforeEach(() => {
    mockClaim.mockReset().mockResolvedValue('OK');
    mockGate.mockReset().mockImplementation(() => makeRequestContext('ADMIN', { userId: STATE.userId }));
    complete.mockReset().mockResolvedValue('connected');
});

/** Slack's return: the query it adds and the browser's state cookie. */
async function returns(query: Record<string, string>, cookie: string | null = sealChatState(STATE)) {
    const url = new URL('https://pm.example/api/pm-chat/slack/callback');
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const headers: Record<string, string> = cookie === null ? {} : { cookie: `${CHAT_CONNECT_STATE_COOKIE}=${cookie}` };
    const res = await answerSlackCallback(new NextRequest(url, { headers }), {
        purpose: 'connect',
        cookieName: CHAT_CONNECT_STATE_COOKIE,
        permission: 'pm_integrations.manage',
        page: (slug) => `/t/${slug}/pm/settings`,
        complete,
    });
    const to = new URL(res.headers.get('location')!);
    expect(res.headers.get('set-cookie')).toContain(`${CHAT_CONNECT_STATE_COOKIE}=;`);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    return `${to.pathname}${to.search}`;
}

const HOME = '/t/acme/pm/settings';

it("completes with the code and the sealed state, in the state's workspace, and says how it ended", async () => {
    expect(await returns({ state: nonce, code: 'c1' })).toBe(`${HOME}?slack=connected`);
    expect(mockGate).toHaveBeenCalledWith('pm_integrations.manage', 'acme');
    expect(complete).toHaveBeenCalledTimes(1);
    const [ctx, , code, sealed] = complete.mock.calls[0]!;
    expect([ctx.userId, code, sealed.nonce]).toEqual([STATE.userId, 'c1', nonce]);

    complete.mockResolvedValue('in_use');
    expect(await returns({ state: nonce, code: 'c1' })).toBe(`${HOME}?slack=in_use`);
});

describe('completes nothing', () => {
    afterEach(() => expect(complete).not.toHaveBeenCalled());

    it.each([
        ['no state cookie', null],
        ['a cookie this product did not seal', 'x.y'],
        ["a link's cookie", sealChatState({ ...STATE, purpose: 'link', oidcNonce: newChatNonces().oidcNonce })],
        ['a cookie sealed too long ago', sealChatState(STATE, Date.now() - 11 * 60_000)],
    ])('with %s, and goes to no workspace', async (_what, cookie) => {
        expect(await returns({ state: nonce, code: 'c1' }, cookie)).toBe('/tenants?slack=failed');
        expect(mockGate).not.toHaveBeenCalled();
    });

    it.each([['another state', { state: newChatNonces().nonce, code: 'c1' }], ['no state', { code: 'c1' }]])("returned with %s, and asks the workspace's gate nothing", async (_what, query) => {
        expect(await returns(query as Record<string, string>)).toBe(`${HOME}?slack=failed`);
        expect(mockGate).not.toHaveBeenCalled();
    });

    it('for another person than the one who set out, and spends no state', async () => {
        mockGate.mockImplementation(() => makeRequestContext('ADMIN', { userId: 'user-bob' }));
        expect(await returns({ state: nonce, code: 'c1' })).toBe(`${HOME}?slack=failed`);
        expect(mockClaim).not.toHaveBeenCalled();
    });

    it('for a state used before, or one that cannot be proved unused', async () => {
        mockClaim.mockResolvedValue(null);
        expect(await returns({ state: nonce, code: 'c1' })).toBe(`${HOME}?slack=failed`);
        mockClaim.mockRejectedValue(new Error('redis is away'));
        expect(await returns({ state: nonce, code: 'c1' })).toBe(`${HOME}?slack=failed`);
    });

    it('when the person declined at Slack, even beside a code', async () => {
        expect(await returns({ state: nonce, error: 'access_denied', code: 'c1' })).toBe(`${HOME}?slack=declined`);
    });

    it('without a code, or with one longer than a code is', async () => {
        expect(await returns({ state: nonce })).toBe(`${HOME}?slack=failed`);
        expect(await returns({ state: nonce, code: 'c'.repeat(1025) })).toBe(`${HOME}?slack=failed`);
    });

    it.each([['no session', unauthorized()], ['no permission', forbidden()], ['no such workspace', notFound()]])("when the workspace's gate refuses: %s", async (_what, refusal) => {
        mockGate.mockImplementation(() => {
            throw refusal;
        });
        expect(await returns({ state: nonce, code: 'c1' })).toBe('/tenants?slack=failed');
    });

    it('when the gate itself fails, which is an error and no answer', async () => {
        mockGate.mockImplementation(() => {
            throw new Error('database is away');
        });
        await expect(returns({ state: nonce, code: 'c1' })).rejects.toThrow('database is away');
    });
});

it.each([['an error', new Error('slack is away')], ['anything else', 'slack is away']])('answers failed when completing throws %s', async (_what, thrown) => {
    complete.mockRejectedValue(thrown);
    expect(await returns({ state: nonce, code: 'c1' })).toBe(`${HOME}?slack=failed`);
});
