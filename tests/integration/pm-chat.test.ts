/**
 * Slack in the PM module, on the server (Islestone module A38b; Islestone's
 * `tests/integration/chat-connection.test.ts`, `chat-identity.test.ts` and
 * `chat-isolation.test.ts`, sub-phase 5.4a, same licensor; its owner decisions
 * 698 to 709 and 785), against a real database as `app_user`. Slack is a fake at
 * `safeFetch`; its ID tokens are signed here and its key set served by the fake.
 *
 *   - closed on the deployment, every route is a 404 and Slack is not called;
 *   - connecting through the routes: seven bot scopes and no user scope, a sealed
 *     single-use state bound to the person, the token encrypted; refused for a
 *     Slack team another workspace holds (whose app stays), an org-wide install,
 *     a sixth, another app, a member who may not and an API key;
 *   - linking: a verified ID token of a connected Slack team; one member a Slack
 *     user, one link a member; ended by the member, by whoever manages
 *     integrations, and by a sign-out of everything, but by no other;
 *   - the receiver: nothing without Slack's signature, one job an event; what
 *     Slack stopped loses its token and rings once, unless connected again since;
 *   - the disconnect: Slack first, then the token, the links and the row;
 *   - two workspaces, and the migration.
 *
 * The claims of a state and of an event live in Redis: here they are sets in
 * memory, and both files are unit tested.
 */
import { randomUUID } from 'node:crypto';

import type { PrismaClient, Role } from '@prisma/client';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { NextRequest } from 'next/server';

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const enqueueMock = jest.fn(async (..._a: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...a: unknown[]) => enqueueMock(...a) }));
const safeFetchMock = jest.fn<Promise<Response>, [string | URL, RequestInit?]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string | URL, init?: RequestInit) => safeFetchMock(url, init),
}));
const mockClaimed = new Set<string>();
jest.mock('@/lib/pm/chat/oauth-state', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/pm/chat/oauth-state'),
    claimChatStateNonce: async (nonce: string) => !mockClaimed.has(nonce) && Boolean(mockClaimed.add(nonce)),
}));
const mockSeen = new Set<string>();
jest.mock('@/lib/pm/chat/seen-events', () => ({
    wasSlackEventSeen: async (id: string) => mockSeen.has(id),
    rememberSlackEvent: async (id: string) => void mockSeen.add(id),
}));

import type { RequestContext } from '@/app-layer/types';
import { completeSlackConnect, disconnectChatConnection, getChatSettings, runChatTeardown, startSlackConnect } from '@/app-layer/usecases/pm/chat-connection';
import { processSlackEvent } from '@/app-layer/usecases/pm/chat-events';
import { endChatLinks, startSlackLink } from '@/app-layer/usecases/pm/chat-identity';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { revokeAllTenantSessions, revokeOtherSessions, revokeUserSessions } from '@/app-layer/usecases/session-security';
import { GET as installCallback } from '@/app/api/pm-chat/slack/callback/route';
import { POST as eventsRoute } from '@/app/api/pm-chat/slack/events/route';
import { GET as identityCallback } from '@/app/api/pm-chat/slack/identity-callback/route';
import { DELETE as unlinkRoute } from '@/app/api/t/[tenantSlug]/pm/chat/accounts/[identityId]/route';
import { POST as linkRoute } from '@/app/api/t/[tenantSlug]/pm/chat/accounts/link/route';
import { GET as accountsRoute } from '@/app/api/t/[tenantSlug]/pm/chat/accounts/route';
import { GET as connectionAccountsRoute } from '@/app/api/t/[tenantSlug]/pm/chat/connections/[connectionId]/accounts/route';
import { DELETE as disconnectRoute } from '@/app/api/t/[tenantSlug]/pm/chat/connections/[connectionId]/route';
import { GET as connectionsRoute, POST as connectRoute } from '@/app/api/t/[tenantSlug]/pm/chat/connections/route';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { slackSignatureOf } from '@/lib/pm/chat/slack/signature';
import { clearAllRateLimits } from '@/lib/security/rate-limit';

import { prismaTestClient } from '../helpers/db';
import { PmApiWorld } from '../helpers/pm-api-world';
import { withPmPlanLapsed } from '../helpers/pm-plan-lapsed';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const SUITE = `pm-chat-${randomUUID().slice(0, 8)}`;
const TAG = randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
const prisma: PrismaClient = prismaTestClient();
const world = new PmApiWorld(prisma, SUITE);
const APP = 'http://localhost:3000';
const APP_ID = 'A0TESTAPP';
const CLIENT_ID = '111.222';
const SIGNING = 'a-signing-secret-for-tests';
const team = (n: string) => `T${TAG}${n}`;
const slackUser = (n: string) => `U${TAG}${n}`;

type Params = Record<string, string>;
type Handler = (req: NextRequest, ctx: { params: Promise<never> }) => Promise<Response>;

describeFn('Slack in the PM module', () => {
    const KEYS = ['PM_SLACK', 'PM_SLACK_APP_ID', 'PM_SLACK_CLIENT_ID', 'PM_SLACK_CLIENT_SECRET', 'PM_SLACK_SIGNING_SECRET', 'NEXTAUTH_URL', 'AUTH_URL', 'APP_URL'] as const;
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    const logLines: string[] = [];
    /** What Slack answers to each method, and what it was asked. */
    const slack = { install: {} as object, idToken: '', uninstall: { ok: true } as object | number };
    const asked: Array<{ method: string; form: URLSearchParams; auth: string }> = [];
    let key: CryptoKey;
    let jwk: JWK;
    let tenantA = '';
    let tenantB = '';
    let owner: RequestContext;

    beforeAll(async () => {
        const pair = await generateKeyPair('RS256');
        key = pair.privateKey as CryptoKey;
        jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
        for (const k of ['NEXTAUTH_URL', 'AUTH_URL', 'APP_URL'] as const) process.env[k] = APP;
        await world.build();
        owner = world.a.ctx;
        tenantA = world.a.tenantId;
        tenantB = world.b.tenantId;
        for (const who of ['mia', 'ivo', 'max']) await world.person(who, tenantA, 'EDITOR');
        await prisma.tenantMembership.create({ data: { tenantId: tenantB, userId: world.users.mia!, role: 'EDITOR' } });
        for (const level of ['debug', 'info', 'warn', 'error'] as const) {
            jest.spyOn(logger, level).mockImplementation((message: string, fields?: unknown) => {
                logLines.push(`${message} ${JSON.stringify(fields ?? {})}`);
            });
        }
    });

    afterAll(async () => {
        jest.restoreAllMocks();
        for (const k of KEYS) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        clearAllRateLimits();
        await world.destroy();
    });

    beforeEach(async () => {
        Object.assign(process.env, { PM_SLACK: '1', PM_SLACK_APP_ID: APP_ID, PM_SLACK_CLIENT_ID: CLIENT_ID, PM_SLACK_CLIENT_SECRET: 'client-secret-for-tests', PM_SLACK_SIGNING_SECRET: SIGNING }); // pragma: allowlist secret
        clearAllRateLimits();
        enqueueMock.mockReset().mockResolvedValue({ id: 'job' });
        asked.length = 0;
        slack.uninstall = { ok: true };
        safeFetchMock.mockReset().mockImplementation(async (url, init) => {
            const u = new URL(String(url));
            if (u.origin !== 'https://slack.com') throw new Error(`unexpected host ${u.origin}`);
            if (u.pathname === '/openid/connect/keys') return Response.json({ keys: [jwk] });
            const method = u.pathname.slice('/api/'.length);
            asked.push({ method, form: new URLSearchParams(String(init?.body)), auth: new Headers(init?.headers).get('authorization') ?? '' });
            const answer = method === 'oauth.v2.access' ? slack.install : method === 'openid.connect.token' ? { ok: true, id_token: slack.idToken } : slack.uninstall;
            return typeof answer === 'number' ? new Response('', { status: answer }) : Response.json(answer);
        });
        await prisma.chatConnection.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
    });

    const as = (who: string, pmRole = 'MEMBER', role: Role = 'EDITOR', tenantId = tenantA) => world.as(who, tenantId, pmRole, role);
    const signIn = (who: string, tenantId = tenantA) => mockSession.mockResolvedValue({ userId: world.users[who], tenantId, email: '', role: 'READER', membershipTenantIds: [tenantA, tenantB], mfaPendingTenantIds: [] });

    async function call(handler: unknown, path: string, init: { method?: string; body?: unknown; cookie?: string; params?: Params } = {}) {
        const req = new NextRequest(`${APP}${path}`, {
            method: init.method ?? 'GET',
            headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.cookie ? { cookie: init.cookie } : {}) },
            ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        });
        const res = await (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: tenantA, ...init.params } as never) });
        const location = res.headers.get('location');
        return { status: res.status, body: location ? null : ((await res.json()) as Record<string, never>), setCookie: res.headers.get('set-cookie') ?? '', back: location ? location.slice(APP.length) : null };
    }
    const cookieOf = (setCookie: string, name: string) => `${name}=${new RegExp(`${name}=([^;]+)`).exec(setCookie)?.[1] ?? ''}`;

    const installAnswer = (teamId: string, over: object = {}) => ({ ok: true, token_type: 'bot', access_token: `xoxb-${teamId}-secret`, scope: 'commands,chat:write,links:read', app_id: APP_ID, team: { id: teamId, name: `Acme <b>${teamId}</b>` }, authed_user: { id: slackUser('X') }, is_enterprise_install: false, ...over });
    /** A connection made through the usecase, as `who`. */
    async function connected(n: string, ctx: RequestContext = owner) {
        slack.install = installAnswer(team(n));
        const outcome = await completeSlackConnect(ctx, { code: 'code', redirectUri: `${APP}/x` });
        const row = await prisma.chatConnection.findFirst({ where: { tenantId: ctx.tenantId, providerWorkspaceId: team(n) } });
        return { outcome, id: row?.id ?? '' };
    }
    const linked = (connectionId: string, who: string, n: string, tenantId = tenantA) => prisma.chatIdentity.create({ data: { tenantId, connectionId, userId: world.users[who]!, providerUserId: slackUser(n) } });

    // ─── Closed ──────────────────────────────────────────────────────

    it('closed on the deployment, or without its own app: every route is a 404, and Slack is not called', async () => {
        signIn('olive');
        for (const close of [() => (process.env.PM_SLACK = '0'), () => ((process.env.PM_SLACK = '1'), delete process.env.PM_SLACK_SIGNING_SECRET)]) {
            close();
            const answers = [
                await call(connectionsRoute, '/c'),
                await call(connectRoute, '/c', { method: 'POST' }),
                await call(disconnectRoute, '/c', { method: 'DELETE', params: { connectionId: 'x' } }),
                await call(connectionAccountsRoute, '/c', { params: { connectionId: 'x' } }),
                await call(accountsRoute, '/c'),
                await call(linkRoute, '/c', { method: 'POST', body: { connectionId: 'x' } }),
                await call(unlinkRoute, '/c', { method: 'DELETE', params: { identityId: 'x' } }),
                await call(installCallback, '/c?code=1&state=1'),
                await call(identityCallback, '/c?code=1&state=1'),
                await event({ type: 'url_verification', challenge: 'c' }),
            ];
            expect(answers.map((a) => a.status)).toEqual(answers.map(() => 404));
        }
        expect(await runChatTeardown({ tenantId: tenantA, connectionId: 'x' })).toBe('closed');
        expect(safeFetchMock).not.toHaveBeenCalled();
    });

    // ─── Connecting ──────────────────────────────────────────────────

    describe('connecting', () => {
        async function start(who = 'olive') {
            signIn(who);
            const res = await call(connectRoute, '/c', { method: 'POST' });
            const url = res.body && 'authorizeUrl' in res.body ? new URL(res.body.authorizeUrl as string) : null;
            return { ...res, url, cookie: cookieOf(res.setCookie, 'isl_chat_connect'), state: url?.searchParams.get('state') ?? '' };
        }
        const finish = (state: string, cookie: string, query = 'code=the-code') => call(installCallback, `/api/pm-chat/slack/callback?${query}&state=${state}`, { cookie });

        it('asks for the seven bot scopes and no user scope, stores the token encrypted, and says so without a name', async () => {
            const { status, url, setCookie, cookie, state } = await start();
            expect(status).toBe(200);
            expect(url!.origin + url!.pathname).toBe('https://slack.com/oauth/v2/authorize');
            expect(Object.fromEntries(url!.searchParams)).toEqual({ client_id: CLIENT_ID, scope: 'commands,chat:write,links:read,links:write,users:read,channels:read,groups:read', redirect_uri: `${APP}/api/pm-chat/slack/callback`, state });
            expect(setCookie).toMatch(/Path=\/api\/pm-chat\/slack;.*HttpOnly;.*SameSite=lax/i);

            slack.install = installAnswer(team('1'));
            const done = await finish(state, cookie);
            expect(done).toMatchObject({ status: 307, back: `/t/${tenantA}/admin/pm/chat?slack=connected` });
            expect(done.setCookie).toMatch(/isl_chat_connect=;.*Max-Age=0/i);
            expect(asked).toEqual([{ method: 'oauth.v2.access', form: new URLSearchParams({ code: 'the-code', redirect_uri: `${APP}/api/pm-chat/slack/callback` }), auth: `Basic ${Buffer.from('111.222:client-secret-for-tests').toString('base64')}` }]); // pragma: allowlist secret

            const [raw] = await prisma.$queryRaw<{ token: string; name: string; id: string }[]>`SELECT "id", "tokenEncrypted" AS "token", "workspaceNameEncrypted" AS "name" FROM pm."ChatConnection" WHERE "tenantId" = ${tenantA}`;
            expect([raw!.token.slice(0, 3), raw!.name.slice(0, 3)]).toEqual(['v2:', 'v2:']);
            signIn('olive');
            const settings = await call(connectionsRoute, '/c');
            expect(settings.body).toMatchObject({ mayManage: true, connectionLimit: 5, connections: [{ id: raw!.id, provider: 'SLACK', name: `Acme ${team('1')}`, state: 'CONNECTED', stopReason: null, linkedAccounts: 0, lastReceivedAt: null }] });
            expect(JSON.stringify(settings.body)).not.toMatch(/xoxb|token|scope/i);
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: tenantA, action: 'CHAT_CONNECTED' }, orderBy: { createdAt: 'desc' } });
            expect(entry).toMatchObject({ entityId: raw!.id, userId: world.users.olive, metadataJson: { provider: 'SLACK', scopeCount: 3, reconnected: false } });

            // The state is used once.
            expect((await finish(state, cookie)).back).toBe(`/t/${tenantA}/admin/pm/chat?slack=failed`);
            expect(asked).toHaveLength(1);
        });

        it('exchanges nothing for a wrong state, no cookie, another person, a state of the other flow, a refusal at Slack or no code', async () => {
            const mine = await start();
            expect((await finish('x'.repeat(32), mine.cookie)).back).toBe(`/t/${tenantA}/admin/pm/chat?slack=failed`);
            expect((await finish(mine.state, '')).back).toBe('/tenants?slack=failed');
            expect((await call(identityCallback, `/x?code=1&state=${mine.state}`, { cookie: mine.cookie.replace('isl_chat_connect', 'isl_chat_link') })).back).toBe('/tenants?slack=failed');
            const theirs = await start();
            const second = await world.person('second', tenantA, 'OWNER').then(() => signIn('second'));
            void second;
            expect((await finish(theirs.state, theirs.cookie)).back).toBe(`/t/${tenantA}/admin/pm/chat?slack=failed`);
            const declined = await start();
            expect((await finish(declined.state, declined.cookie, 'error=access_denied')).back).toBe(`/t/${tenantA}/admin/pm/chat?slack=declined`);
            const empty = await start();
            expect((await finish(empty.state, empty.cookie, 'x=1')).back).toBe(`/t/${tenantA}/admin/pm/chat?slack=failed`);
            expect(asked).toEqual([]);
        });

        it('is refused, audited, to a member who does not manage integrations, to an API key and to an agent', async () => {
            expect((await start('mia')).status).toBe(403);
            const uri = `${APP}/x`;
            await expect(startSlackConnect(as('mia'), uri)).rejects.toMatchObject({ status: 403 });
            await expect(startSlackConnect({ ...owner, apiKeyId: 'key-1' }, uri)).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
            await expect(completeSlackConnect({ ...owner, apiKeyId: 'key-1' }, { code: 'c', redirectUri: uri })).rejects.toMatchObject({ status: 403 });
            await expect(disconnectChatConnection({ ...owner, apiKeyId: 'key-1' }, 'x')).rejects.toMatchObject({ status: 403 });
            await expect(completeSlackConnect({ ...owner, heldModules: [], tenantId: `${tenantA}-none`, tenantSlug: 'none' }, { code: 'c', redirectUri: uri })).rejects.toMatchObject({ status: 404 });
            expect(asked).toEqual([]);
        });

        it('leaves the app of the workspace that holds the Slack team, and takes back an org-wide install, a sixth, and none of another app', async () => {
            expect((await connected('1')).outcome).toBe('connected');
            asked.length = 0;
            expect((await connected('1', world.b.ctx)).outcome).toBe('in_use');
            expect(asked.map((a) => a.method)).toEqual(['oauth.v2.access']);
            expect(await prisma.chatConnection.count({ where: { tenantId: tenantB } })).toBe(0);

            const install = (answer: object) => ((slack.install = answer), (asked.length = 0), completeSlackConnect(owner, { code: 'c', redirectUri: `${APP}/x` }));
            expect(await install(installAnswer(team('9'), { is_enterprise_install: true, team: null, enterprise: { id: 'E1' } }))).toBe('org_install');
            expect(asked[1]).toMatchObject({ method: 'apps.uninstall', auth: `Bearer xoxb-${team('9')}-secret` });
            expect(await install(installAnswer(team('9'), { app_id: 'A0OTHER' }))).toBe('wrong_app');
            expect(asked).toHaveLength(1);
            expect(await install({ ok: false, error: 'invalid_code' })).toBe('refused');
            expect(await install({ ok: false, error: 'bad_client_secret' })).toBe('refused');

            for (const n of ['2', '3', '4', '5']) expect((await connected(n)).outcome).toBe('connected');
            await expect(startSlackConnect(owner, `${APP}/x`)).rejects.toMatchObject({ status: 409, details: { reason: 'CHAT_CONNECTION_LIMIT' } });
            asked.length = 0;
            expect((await connected('6')).outcome).toBe('limit');
            expect(asked.map((a) => a.method)).toEqual(['oauth.v2.access', 'apps.uninstall']);
            // At the limit, a Slack team held elsewhere is still `in_use`, its app left alone.
            await connected('7', world.b.ctx);
            asked.length = 0;
            expect((await connected('7')).outcome).toBe('in_use');
            expect(asked.map((a) => a.method)).toEqual(['oauth.v2.access']);
            expect(await prisma.chatConnection.count({ where: { tenantId: tenantA } })).toBe(5);
            // One of the five installed again is the same connection.
            expect((await connected('2')).outcome).toBe('connected');
            expect(await prisma.chatConnection.count({ where: { tenantId: tenantA } })).toBe(5);
        });
    });

    // ─── Linking ─────────────────────────────────────────────────────

    describe("a member's linked account", () => {
        const idToken = (claims: object, over: { iss?: string; aud?: string } = {}) =>
            new SignJWT({ ...claims } as Record<string, unknown>).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(over.iss ?? 'https://slack.com').setAudience(over.aud ?? CLIENT_ID).setSubject(slackUser('SUB')).setIssuedAt().setExpirationTime('5m').sign(key);

        async function link(who: string, connectionId: string, n: string, over: { teamId?: string; nonce?: string; iss?: string; aud?: string } = {}) {
            signIn(who);
            const res = await call(linkRoute, '/c', { method: 'POST', body: { connectionId } });
            const url = new URL((res.body as unknown as { authorizeUrl: string }).authorizeUrl);
            slack.idToken = await idToken({ nonce: over.nonce ?? url.searchParams.get('nonce'), 'https://slack.com/user_id': slackUser(n), 'https://slack.com/team_id': over.teamId ?? team('1'), name: 'A Slack Name', email: 'slack@example.com' }, over);
            const done = await call(identityCallback, `/x?code=c&state=${url.searchParams.get('state')}`, { cookie: cookieOf(res.setCookie, 'isl_chat_link') });
            return { url, back: done.back };
        }
        const home = (outcome: string) => `/t/${tenantA}/pm/inbox/linked-accounts?slack=${outcome}`;

        it('is proved by a verified ID token of the connected Slack team, and keeps the Slack user alone', async () => {
            const { id } = await connected('1');
            const { url, back } = await link('mia', id, 'MIA');
            expect(url.origin + url.pathname).toBe('https://slack.com/openid/connect/authorize');
            expect(Object.fromEntries(url.searchParams)).toMatchObject({ scope: 'openid profile', team: team('1'), response_type: 'code', redirect_uri: `${APP}/api/pm-chat/slack/identity-callback` });
            expect(back).toBe(home('linked'));
            const row = await prisma.chatIdentity.findFirst({ where: { tenantId: tenantA } });
            expect(row).toEqual({ id: expect.any(String), tenantId: tenantA, connectionId: id, userId: world.users.mia, providerUserId: slackUser('MIA'), linkedAt: expect.any(Date), lastActedAt: null });
            signIn('mia');
            expect((await call(accountsRoute, '/c')).body).toEqual({ accounts: [{ connectionId: id, provider: 'SLACK', name: `Acme ${team('1')}`, state: 'CONNECTED', identity: { id: row!.id, linkedAt: row!.linkedAt.toISOString(), lastActedAt: null } }] });
            signIn('olive');
            expect((await call(connectionAccountsRoute, '/c', { params: { connectionId: id } })).body).toEqual({ identities: [{ id: row!.id, userId: world.users.mia, name: 'mia', linkedAt: row!.linkedAt.toISOString(), lastActedAt: null }], nextCursor: null });
            expect((await getChatSettings(owner)).connections[0]!.linkedAccounts).toBe(1);

            expect((await link('mia', id, 'MIA')).back).toBe(home('linked'));
            expect((await link('mia', id, 'MIA2')).back).toBe(home('already_linked'));
            expect((await link('ivo', id, 'MIA')).back).toBe(home('in_use'));
            expect(await prisma.chatIdentity.count({ where: { tenantId: tenantA } })).toBe(1);
        });

        it('is refused for another nonce, issuer or audience, a Slack team not connected, a stopped connection and an API key', async () => {
            const { id } = await connected('1');
            expect((await link('mia', id, 'MIA', { nonce: 'n'.repeat(32) })).back).toBe(home('refused'));
            expect((await link('mia', id, 'MIA', { iss: 'https://evil.example' })).back).toBe(home('refused'));
            expect((await link('mia', id, 'MIA', { aud: '999.999' })).back).toBe(home('refused'));
            expect((await link('mia', id, 'MIA', { teamId: team('8') })).back).toBe(home('not_connected'));
            await expect(startSlackLink({ ...as('mia'), apiKeyId: 'key-1' }, id, APP)).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
            await expect(startSlackLink(as('mia'), 'missing', APP)).rejects.toMatchObject({ status: 404 });
            await expect(startSlackLink(world.b.ctx, id, APP)).rejects.toMatchObject({ status: 404 });
            await processSlackEvent({ tenantId: tenantA, connectionId: id, kind: 'tokens_revoked', at: new Date().toISOString() });
            await expect(startSlackLink(as('mia'), id, APP)).rejects.toMatchObject({ status: 409, details: { reason: 'CHAT_NOT_CONNECTED' } });
            expect(await prisma.chatIdentity.count({ where: { tenantId: tenantA } })).toBe(0);
        });

        it('is ended by the member and by whoever manages integrations, and by no other member', async () => {
            const { id } = await connected('1');
            const mia = await linked(id, 'mia', 'MIA');
            const ivo = await linked(id, 'ivo', 'IVO');
            const unlink = (who: string, identityId: string) => (signIn(who), call(unlinkRoute, '/c', { method: 'DELETE', params: { identityId } }));
            expect((await unlink('ivo', mia.id)).status).toBe(403);
            expect((await unlink('mia', mia.id)).status).toBe(200);
            expect((await unlink('mia', mia.id)).status).toBe(404);
            expect((await unlink('olive', ivo.id)).status).toBe(200);
            const said = await prisma.auditLog.findMany({ where: { tenantId: tenantA, action: 'CHAT_ACCOUNT_UNLINKED' }, orderBy: { createdAt: 'asc' }, select: { entityId: true, metadataJson: true } });
            expect(said).toEqual([
                { entityId: mia.id, metadataJson: { provider: 'SLACK', connectionId: id, own: true } },
                { entityId: ivo.id, metadataJson: { provider: 'SLACK', connectionId: id, own: false, memberUserId: world.users.ivo } },
            ]);
        });

        it('ends with a sign-out of everything, everywhere for one person and here for everybody; not with "other sessions"', async () => {
            const a = await connected('1');
            const b = await connected('2', world.b.ctx);
            const links = async () => (await prisma.chatIdentity.findMany({ where: { tenantId: { in: [tenantA, tenantB] } }, select: { providerUserId: true, tenantId: true } })).map((l) => `${l.tenantId === tenantA ? 'a' : 'b'}:${l.providerUserId.slice(1 + TAG.length)}`).sort();
            await linked(a.id, 'mia', 'MIA');
            await linked(a.id, 'ivo', 'IVO');
            await linked(b.id, 'mia', 'MIA', tenantB);
            await linked(b.id, 'bea', 'BEA', tenantB);
            await revokeOtherSessions(as('mia'), null);
            expect(await links()).toEqual(['a:IVO', 'a:MIA', 'b:BEA', 'b:MIA']);
            await revokeUserSessions(owner, world.users.mia);
            expect(await links()).toEqual(['a:IVO', 'b:BEA']);
            await linked(b.id, 'mia', 'MIA', tenantB);
            await revokeAllTenantSessions(owner, null);
            expect(await links()).toEqual(['b:BEA', 'b:MIA']);
            // Also where the module may only be read for now (8.1b): the link would come alive again with the plan.
            await linked(a.id, 'mia', 'MIA');
            await withPmPlanLapsed(prisma, tenantA, () => revokeUserSessions(owner, world.users.mia));
            expect(await links()).toEqual(['b:BEA']);
            await linked(b.id, 'mia', 'MIA', tenantB);
            const ended = await prisma.auditLog.findMany({ where: { action: 'CHAT_ACCOUNTS_ENDED', tenantId: { in: [tenantA, tenantB] } }, select: { tenantId: true, metadataJson: true } });
            expect(ended).toHaveLength(5);
            expect(ended).toContainEqual({ tenantId: tenantB, metadataJson: { provider: 'SLACK', count: 1, memberUserId: world.users.mia } });
            expect(await endChatLinks([], null)).toBe(0);
        });

        it('goes with the membership', async () => {
            const { id } = await connected('1');
            await world.person('leaver', tenantA, 'EDITOR');
            await linked(id, 'leaver', 'LEFT');
            await prisma.tenantMembership.delete({ where: { tenantId_userId: { tenantId: tenantA, userId: world.users.leaver! } } });
            expect(await prisma.chatIdentity.count({ where: { tenantId: tenantA } })).toBe(0);
        });
    });

    // ─── The receiver ────────────────────────────────────────────────

    async function event(body: unknown, over: { secret?: string; age?: number; unsigned?: boolean } = {}) {
        const raw = JSON.stringify(body);
        const ts = String(Math.floor(Date.now() / 1000) - (over.age ?? 0));
        const res = await eventsRoute(
            new NextRequest(`${APP}/api/pm-chat/slack/events`, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', ...(over.unsigned ? {} : { 'x-slack-request-timestamp': ts, 'x-slack-signature': slackSignatureOf(over.secret ?? SIGNING, ts, raw) }) } }),
            { params: Promise.resolve({}) } as never,
        );
        return { status: res.status, body: (await res.json()) as object };
    }
    let events = 0;
    const callback = (type: string, teamId: string, over: object = {}, inner: object = {}) => ({ type: 'event_callback', team_id: teamId, api_app_id: APP_ID, event_id: `Ev${TAG}${++events}`, event_time: Math.floor(Date.now() / 1000), event: { type, ...inner }, ...over });
    const jobs = () => enqueueMock.mock.calls.map(([name, data, opts]) => ({ name, data, opts }));

    describe('the receiver', () => {
        it('answers nothing without Slack’s signature, and Slack’s challenge with it', async () => {
            const { id } = await connected('1');
            void id;
            const gone = callback('app_uninstalled', team('1'));
            expect((await event(gone, { unsigned: true })).status).toBe(401);
            expect((await event(gone, { secret: 'another-secret' })).status).toBe(401);
            expect((await event(gone, { age: 301 })).status).toBe(401);
            expect(jobs()).toEqual([]);
            expect(await event({ type: 'url_verification', challenge: 'abc' })).toEqual({ status: 200, body: { challenge: 'abc' } });
        });

        it('queues one job an event, and gives a stranger, another app, a person’s token and a workspace without PM the same answer and none', async () => {
            const { id } = await connected('1');
            const gone = callback('app_uninstalled', team('1'));
            const same = { status: 200, body: { ok: true } };
            expect(await event(gone)).toEqual(same);
            expect(await event(gone)).toEqual(same);
            expect(jobs()).toEqual([{ name: 'pm-chat-event', data: { tenantId: tenantA, connectionId: id, kind: 'app_uninstalled', at: new Date(gone.event_time * 1000 + 999).toISOString() }, opts: { jobId: `pm-chat-event-${gone.event_id}` } }]);
            expect((await prisma.chatConnection.findUnique({ where: { id } }))!.lastReceivedAt).toBeInstanceOf(Date);

            for (const other of [
                callback('app_uninstalled', team('8')),
                callback('app_uninstalled', team('1'), { api_app_id: 'A0OTHER' }),
                callback('tokens_revoked', team('1'), {}, { tokens: { oauth: ['U1'] } }),
                callback('message', team('1')),
                { nonsense: true },
            ]) expect(await event(other)).toEqual(same);
            const flag = process.env.MODULE_PREVIEW_PM_TENANTS;
            process.env.MODULE_PREVIEW_PM_TENANTS = tenantB;
            expect(await event(callback('app_uninstalled', team('1')))).toEqual(same);
            process.env.MODULE_PREVIEW_PM_TENANTS = flag;
            expect(jobs()).toHaveLength(1);

            // A queue that fails is asked again when Slack repeats the event.
            const again = callback('tokens_revoked', team('1'), {}, { tokens: { bot: ['U1'] } });
            enqueueMock.mockRejectedValueOnce(new Error('no queue'));
            expect((await event(again)).status).toBe(500);
            expect(await event(again)).toEqual(same);
            expect(jobs()).toHaveLength(3);
        });

        it('what Slack stopped loses its token and rings those who manage integrations once; not when connected again since', async () => {
            const { id } = await connected('1');
            const stop = (at: Date) => processSlackEvent({ tenantId: tenantA, connectionId: id, kind: 'app_uninstalled', at: at.toISOString() });
            expect(await stop(new Date(Date.now() - 60_000))).toBe('unchanged');
            expect(await stop(new Date())).toBe('stopped');
            expect(await stop(new Date())).toBe('unchanged');
            expect(await prisma.chatConnection.findUnique({ where: { id }, select: { state: true, stopReason: true, tokenEncrypted: true } })).toEqual({ state: 'REMOVED_AT_PROVIDER', stopReason: 'UNINSTALLED_AT_PROVIDER', tokenEncrypted: null });
            const bells = await prisma.notification.findMany({ where: { tenantId: tenantA, type: 'PM_CHAT_CONNECTION_STOPPED' }, select: { userId: true, message: true, linkUrl: true } });
            const managers = [world.users.olive, ...(world.users.second ? [world.users.second] : [])].sort();
            expect(bells.map((b) => b.userId).sort()).toEqual(managers);
            expect(bells[0]).toMatchObject({ message: expect.stringContaining(`"Acme ${team('1')}"`), linkUrl: expect.stringContaining(`/t/${tenantA}/admin/pm/chat`) });
            expect((await listPmInbox(owner, { view: 'unread' })).items.map((i) => i.type)).toContain('PM_CHAT_CONNECTION_STOPPED');
            expect((await connected('1')).outcome).toBe('connected');
            expect(await prisma.chatConnection.findUnique({ where: { id }, select: { state: true, stopReason: true } })).toEqual({ state: 'CONNECTED', stopReason: null });
        });
    });

    // ─── Disconnecting ───────────────────────────────────────────────

    it('a disconnect asks Slack first, then removes the token, the links and the row; Slack failing leaves it to a retry', async () => {
        const { id } = await connected('1');
        await linked(id, 'mia', 'MIA');
        signIn('olive');
        expect((await call(disconnectRoute, '/c', { method: 'DELETE', params: { connectionId: id } })).body).toEqual({ state: 'DISCONNECTING' });
        expect(jobs()).toEqual([{ name: 'pm-chat-teardown', data: { tenantId: tenantA, connectionId: id }, opts: { jobId: expect.stringMatching(new RegExp(`^pm-chat-teardown-${id}-\\d+$`)) } }]);
        expect((await connected('1')).outcome).toBe('disconnecting');
        const teardown = () => runChatTeardown({ tenantId: tenantA, connectionId: id });
        for (const failing of [429, 503, { ok: false, error: 'bad_client_secret' }, { ok: false, error: 'fatal_error' }]) {
            slack.uninstall = failing;
            await expect(teardown()).rejects.toThrow();
        }
        expect(await prisma.chatIdentity.count({ where: { connectionId: id } })).toBe(1);
        slack.uninstall = { ok: true };
        asked.length = 0;
        expect(await teardown()).toBe('removed');
        expect(asked).toEqual([{ method: 'apps.uninstall', form: new URLSearchParams({ client_id: CLIENT_ID, client_secret: 'client-secret-for-tests' }), auth: `Bearer xoxb-${team('1')}-secret` }]); // pragma: allowlist secret
        expect([await prisma.chatConnection.count({ where: { id } }), await prisma.chatIdentity.count({ where: { connectionId: id } })]).toEqual([0, 0]);
        expect(await teardown()).toBe('nothing');

        // An app Slack no longer knows is gone already.
        const second = await connected('2');
        await disconnectChatConnection(owner, second.id);
        slack.uninstall = { ok: false, error: 'account_inactive' };
        expect(await runChatTeardown({ tenantId: tenantA, connectionId: second.id })).toBe('removed');
        const entry = await prisma.auditLog.findFirst({ where: { tenantId: tenantA, action: 'CHAT_TORN_DOWN', entityId: second.id } });
        expect(entry!.metadataJson).toMatchObject({ uninstall: 'already_gone', linkedAccountsRemoved: 0 });
        await expect(disconnectChatConnection(owner, id)).rejects.toMatchObject({ status: 404 });
    });

    // ─── The tables ──────────────────────────────────────────────────

    describe('the tables', () => {
        const TABLES = ['ChatConnection', 'ChatIdentity'];

        it("show one workspace nothing of another's, and nobody without PM", async () => {
            const { id } = await connected('1');
            await linked(id, 'mia', 'MIA');
            const counts = (ctx: RequestContext) => runInTenantContext(ctx, async (db) => [await db.chatConnection.count({ where: { id } }), await db.chatIdentity.count({ where: { connectionId: id } })]);
            expect(await counts(owner)).toEqual([1, 1]);
            expect(await counts(world.b.ctx)).toEqual([0, 0]);
            expect(await counts({ ...owner, heldModules: [] })).toEqual([0, 0]);
            const foreign = await runInTenantContext(world.b.ctx, async (db) => [
                (await db.chatConnection.updateMany({ where: { tenantId: tenantA }, data: { version: 9 } })).count,
                (await db.chatIdentity.deleteMany({ where: { tenantId: tenantA } })).count,
                (await db.chatConnection.deleteMany({ where: { tenantId: tenantA } })).count,
            ]);
            expect(foreign).toEqual([0, 0, 0]);
            await expect(runInTenantContext(world.b.ctx, (db) => db.chatIdentity.create({ data: { tenantId: tenantA, connectionId: id, userId: world.users.ivo!, providerUserId: slackUser('IVO') } }))).rejects.toThrow();
        });

        it('force row-level security with the module policy, and hold their CHECKs and the grants', async () => {
            const rows = await prisma.$queryRaw<{ name: string; forced: boolean; policies: string[]; grants: string[] }[]>`
                SELECT c."relname" AS "name", c."relforcerowsecurity" AS "forced",
                       ARRAY(SELECT p."policyname"::text FROM pg_policies p WHERE p."schemaname" = 'pm' AND p."tablename" = c."relname" ORDER BY 1) AS "policies",
                       ARRAY(SELECT g."privilege_type"::text FROM information_schema.role_table_grants g WHERE g."table_schema" = 'pm' AND g."grantee" = 'app_user' AND g."table_name" = c."relname" ORDER BY 1) AS "grants"
                FROM pg_class c JOIN pg_namespace n ON n."oid" = c."relnamespace"
                WHERE n."nspname" = 'pm' AND c."relkind" = 'r' AND c."relname" = ANY(${TABLES}) ORDER BY 1`;
            expect(rows).toEqual(TABLES.map((name) => ({ name, forced: true, policies: ['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert'], grants: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'] })));
            const { id } = await connected('1');
            const set = (column: string, value: string) => prisma.$executeRawUnsafe(`UPDATE pm."ChatConnection" SET ${column} = ${value} WHERE "id" = '${id}'`);
            await expect(set('"tokenEncrypted"', "'xoxb-plain'")).rejects.toThrow(/ciphertext_shape/);
            await expect(set('"workspaceNameEncrypted"', "'Acme'")).rejects.toThrow(/ciphertext_shape/);
            await expect(set('"tokenEncrypted"', 'NULL')).rejects.toThrow(/token_while_connected/);
            await expect(set('"stopReason"', "'TOKEN_REFUSED'")).rejects.toThrow(/stop_reason_with_state/);
            await expect(set('"providerWorkspaceId"', "'not a team'")).rejects.toThrow(/provider_workspace_shape/);
            await expect(set('"grantedScopes"', "array_fill('s'::text, ARRAY[51])")).rejects.toThrow(/scopes_bounded/);
            await expect(prisma.chatIdentity.create({ data: { tenantId: tenantA, connectionId: id, userId: world.users.ivo!, providerUserId: 'ivo@example.com' } })).rejects.toThrow(/provider_user_shape/);
        });
    });

    it('keeps the audit chain whole, and no token, name, code, Slack user or secret in it or in a log line', async () => {
        const { id } = await connected('1');
        await linked(id, 'mia', 'MIA');
        await disconnectChatConnection(owner, id);
        expect((await verifyAuditChain(tenantA)).valid).toBe(true);
        const said = `${JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }))}${logLines.join('\n')}`;
        const secrets = ['xoxb-', 'Acme', team('1'), slackUser('MIA'), 'the-code', 'client-secret-for-tests', SIGNING, 'A Slack Name', 'slack@example.com'];
        expect(secrets.filter((s) => said.includes(s))).toEqual([]);
    });
});
