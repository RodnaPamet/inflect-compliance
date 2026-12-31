/**
 * Slack channels automation rules post to (Islestone module A38e; Islestone's
 * `tests/integration/chat-channels.test.ts`, sub-phase 5.4b, same licensor; its
 * owner decisions 710 to 712 and 790 to 795), against a real database as
 * `app_user`. Slack is a fake at `safeFetch`, the queue is read by hand.
 *
 *   - `/islestone channel add` and `remove`: by a linked member who manages
 *     integrations, in a channel the app is in that is the organisation's own;
 *   - Settings: the list with the rules that name each channel, and Remove;
 *   - a rule names only the workspace's channels, saved by whoever manages them;
 *   - a notice posts its words and the item's preview, once a channel, of the rule
 *     and the item as they are when it is sent;
 *   - a throttle and an outage are tried again, three times; a channel that takes
 *     no more posts stops, with one bell; every other answer is final;
 *   - nothing of it crosses a workspace, reaches a log line or an audit entry.
 */
import { randomUUID } from 'node:crypto';

import type { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';

const enqueueMock = jest.fn(async (..._a: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...a: unknown[]) => enqueueMock(...a) }));
const safeFetchMock = jest.fn<Promise<Response>, [string | URL, RequestInit?]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string | URL, init?: RequestInit) => safeFetchMock(url, init),
}));

import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import type { RequestContext } from '@/app-layer/types';
import { runRuleAction, readItemSnapshot, type ActionResult } from '@/app-layer/usecases/pm/automation-actions';
import { archiveAutomationRule, createAutomationRule } from '@/app-layer/usecases/pm/automation-rule';
import { chatPostJobId, listChatChannels, removeChatChannel, type ChannelPost } from '@/app-layer/usecases/pm/chat-channel';
import { CHAT_POST_ATTEMPTS, runChatChannelPost } from '@/app-layer/usecases/pm/chat-channel-post';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { POST as commandsRoute } from '@/app/api/pm-chat/slack/commands/route';
import { verifyAuditChain } from '@/lib/audit';
import { logger } from '@/lib/observability/logger';
import { slackSignatureOf } from '@/lib/pm/chat/slack/signature';
import { runInPmContext } from '@/lib/pm/db-context';
import { runInTenantContext } from '@/lib/db-context';
import { clearAllRateLimits } from '@/lib/security/rate-limit';

import { prismaTestClient } from '../helpers/db';
import { PmApiWorld } from '../helpers/pm-api-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const SUITE = `pm-chat-channels-${randomUUID().slice(0, 8)}`;
const TAG = randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
const prisma: PrismaClient = prismaTestClient();
const world = new PmApiWorld(prisma, SUITE);
const APP = 'http://localhost:3000';
const SIGNING = 'a-signing-secret-for-tests';
const TEAM = `T${TAG}A`;
const CHANNEL = 'C0SITEWORK';
const NAME = 'site-work-private';
const OWN = { ok: true, channel: { id: CHANNEL, name: NAME, is_member: true, is_ext_shared: false } };

describeFn('Slack channels automation rules post to', () => {
    const KEYS = ['PM_SLACK', 'PM_SLACK_APP_ID', 'PM_SLACK_CLIENT_ID', 'PM_SLACK_CLIENT_SECRET', 'PM_SLACK_SIGNING_SECRET', 'APP_URL'] as const;
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    const logLines: string[] = [];
    /** What Slack answers to a method: a body, or a status and headers. */
    let slack: Record<string, object | (() => Response)> = {};
    const asked: Array<{ method: string; body: Record<string, unknown> }> = [];
    let connectionId = '';
    let a: PmApiWorld['a'];
    let itemId = '';
    let elsewhereId = '';

    beforeAll(async () => {
        process.env.APP_URL = APP;
        await world.build();
        a = world.a;
        await world.person('mia', a.tenantId, 'EDITOR');
        itemId = (await createWorkItem(a.ctx, { projectId: a.projectId, typeId: a.typeId, title: 'Pour & cure slab', assigneeId: world.users.mia })).id;
        elsewhereId = (await createWorkItem(a.ctx, { projectId: a.otherProjectId, typeId: a.typeId, title: 'Another thing' })).id;
        for (const level of ['info', 'warn', 'error'] as const) {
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
        await world.destroy();
    });

    beforeEach(async () => {
        Object.assign(process.env, { PM_SLACK: '1', PM_SLACK_APP_ID: 'A0TESTAPP', PM_SLACK_CLIENT_ID: '111.222', PM_SLACK_CLIENT_SECRET: 'client-secret-for-tests', PM_SLACK_SIGNING_SECRET: SIGNING }); // pragma: allowlist secret
        clearAllRateLimits();
        enqueueMock.mockReset().mockResolvedValue({ id: 'job' });
        asked.length = 0;
        slack = { 'conversations.info': OWN };
        safeFetchMock.mockReset().mockImplementation(async (url, init) => {
            const method = new URL(String(url)).pathname.slice('/api/'.length);
            const raw = String(init?.body);
            asked.push({ method, body: raw.startsWith('{') ? (JSON.parse(raw) as Record<string, unknown>) : Object.fromEntries(new URLSearchParams(raw)) });
            const answer = slack[method] ?? { ok: true };
            return typeof answer === 'function' ? (answer as () => Response)() : Response.json(answer);
        });
        await prisma.pmAutomationRule.deleteMany({ where: { tenantId: a.tenantId } });
        await prisma.chatConnection.deleteMany({ where: { tenantId: a.tenantId } });
        await prisma.notification.deleteMany({ where: { tenantId: a.tenantId } });
        connectionId = await runInPmContext(a.ctx, (db) => ChatRepository.createConnected(db, a.ctx, TEAM, { workspaceNameEncrypted: 'Acme', tokenEncrypted: 'xoxb-the-token', grantedScopes: ['commands'], connectedByUserId: world.users.olive! }));
        for (const [who, n] of [['olive', 'OLI'], ['mia', 'MIA']] as const) {
            await prisma.chatIdentity.create({ data: { tenantId: a.tenantId, connectionId, userId: world.users[who]!, providerUserId: `U${TAG}${n}` } });
        }
    });

    /** `/islestone <text>` typed by a linked member in a channel, signed as Slack signs it. */
    async function typed(n: string, text: string, channel = CHANNEL) {
        const at = Math.floor(Date.now() / 1000);
        const body = new URLSearchParams({ team_id: TEAM, user_id: `U${TAG}${n}`, text, channel_id: channel, trigger_id: 'tr.1', command: '/islestone' }).toString();
        const req = new NextRequest(`${APP}/api/pm-chat/slack/commands`, { method: 'POST', headers: { 'x-slack-request-timestamp': String(at), 'x-slack-signature': slackSignatureOf(SIGNING, at, body) }, body });
        const res = await commandsRoute(req, { params: Promise.resolve({} as never) });
        return (await res.json()) as { response_type: string; text: string };
    }
    /** A channel as `channel add` stores it. */
    const added = (channel = CHANNEL, name = NAME) =>
        runInPmContext(a.ctx, (db) => ChatRepository.createChannel(db, a.ctx, { connectionId, providerChannelId: channel, channelNameEncrypted: name, addedByUserId: world.users.olive! }));
    const channels = () => prisma.chatChannel.findMany({ where: { tenantId: a.tenantId }, orderBy: { createdAt: 'asc' } });
    const rule = (over: Record<string, unknown> = {}, config: Record<string, unknown> = {}, ctx: RequestContext = a.ctx) =>
        createAutomationRule(ctx, { name: 'Tell the site', triggerEvent: 'WORK_ITEM_CREATED', actionType: 'NOTIFY', actionConfig: { words: 'New: {key} {title}', ...config }, status: 'ENABLED', ...over } as never);
    const queued = () => enqueueMock.mock.calls.filter(([name]) => name === 'pm-chat-channel-post').map(([, payload, options]) => ({ post: payload as ChannelPost, options: options as { jobId: string; delay?: number } }));
    const audited = async () => (await prisma.auditLog.findMany({ where: { tenantId: a.tenantId, entity: 'ChatChannel', action: { startsWith: 'CHAT_' } }, orderBy: { createdAt: 'asc' }, select: { action: true, metadataJson: true, userId: true } }));
    const askedOf = (method: string) => asked.filter((x) => x.method === method).map((x) => x.body);

    // ─── From Slack ──────────────────────────────────────────────────

    it('is added where it is, by whoever manages integrations, and the channel is told', async () => {
        const before = (await audited()).length;
        const answer = await typed('OLI', 'channel add');
        expect(answer).toMatchObject({ response_type: 'in_channel', text: expect.stringContaining('may now post to this channel') });
        const [row] = await channels();
        expect(row).toMatchObject({ providerChannelId: CHANNEL, status: 'ENABLED', sharedOutside: false, addedByUserId: world.users.olive });
        expect(row!.channelNameEncrypted).toMatch(/^v[12]:/);
        expect(await typed('OLI', 'channel add')).toMatchObject({ response_type: 'ephemeral', text: expect.stringContaining('already added') });
        expect(await typed('OLI', 'channel remove')).toMatchObject({ response_type: 'in_channel' });
        expect(await typed('OLI', 'channel remove')).toMatchObject({ response_type: 'ephemeral', text: expect.stringContaining('not added') });
        expect(await channels()).toEqual([]);
        const entries = (await audited()).slice(before);
        expect(entries.map((e) => e.action)).toEqual(['CHAT_CHANNEL_ADDED', 'CHAT_CHANNEL_REMOVED']);
        expect(entries[0]).toMatchObject({ userId: world.users.olive, metadataJson: { connectionId, via: 'slack' } });
        expect(JSON.stringify(entries)).not.toContain(NAME);
    });

    it.each([
        ['one shared with another organisation', { ...OWN.channel, is_ext_shared: true }, CHANNEL, 'another organisation'],
        ['one about to be', { ...OWN.channel, is_pending_ext_shared: true }, CHANNEL, 'another organisation'],
        ['one Slack does not say it of', { id: CHANNEL, name: NAME, is_member: true }, CHANNEL, 'another organisation'],
        ['one the app is not in', { ...OWN.channel, is_member: false }, CHANNEL, 'Invite Islestone'],
        ['an archived one', { ...OWN.channel, is_archived: true }, CHANNEL, 'archived'],
        ['a direct message', null, 'D0DIRECT', 'in the channel you want'],
    ])('%s is not added', async (_what, channel, at, words) => {
        slack['conversations.info'] = channel ? { ok: true, channel } : { ok: false, error: 'channel_not_found' };
        expect(await typed('OLI', 'channel add', at)).toMatchObject({ response_type: 'ephemeral', text: expect.stringContaining(words) });
        expect(await channels()).toEqual([]);
    });

    it('nobody without the key adds or removes one, and the refusal is audited; a fifty-first is refused', async () => {
        await added();
        const refusals = () => prisma.auditLog.count({ where: { tenantId: a.tenantId, action: 'AUTHZ_DENIED', userId: world.users.mia } });
        const before = await refusals();
        expect((await typed('MIA', 'channel add', 'C0OTHER')).text).toContain('manages integrations');
        expect((await typed('MIA', 'channel remove')).text).toContain('manages integrations');
        expect([await refusals(), (await channels()).length, askedOf('conversations.info').length]).toEqual([before + 2, 1, 0]);
        for (let i = 1; i < 50; i++) await added(`C0MANY${i}`, `many-${i}`);
        expect((await typed('OLI', 'channel add', 'C0OTHER')).text).toContain('as many Slack channels');
        expect((await channels()).length).toBe(50);
    });

    it('a token Slack no longer honours stops the connection', async () => {
        slack['conversations.info'] = { ok: false, error: 'token_revoked' };
        expect((await typed('OLI', 'channel add')).response_type).toBe('ephemeral');
        expect((await prisma.chatConnection.findUnique({ where: { id: connectionId } }))!.state).toBe('REMOVED_AT_PROVIDER');
    });

    // ─── Settings and the rule's save ────────────────────────────────

    it('Settings lists each with its live rules, and removes one', async () => {
        const [id, other] = [await added(), await added('C0QUIET', 'quiet')];
        await rule({ projectId: a.projectId }, { chatChannelIds: [id] });
        await rule({}, { chatChannelIds: [id], userIds: [world.users.mia] });
        const gone = await rule({ name: 'Old' }, { chatChannelIds: [other] });
        await archiveAutomationRule(a.ctx, gone.id, gone.version);
        const view = await listChatChannels(a.ctx);
        expect(view).toEqual({
            mayManage: true,
            channels: [
                expect.objectContaining({ id, name: NAME, postable: true, addedBy: 'olive', rules: { count: 2, ofWorkspace: 1, projects: ['Launch plan'] } }),
                expect.objectContaining({ id: other, name: 'quiet', rules: { count: 0, ofWorkspace: 0, projects: [] } }),
            ],
        });
        await expect(listChatChannels(world.as('mia', a.tenantId, 'MEMBER', 'EDITOR' as Role))).rejects.toMatchObject({ status: 403 });
        await expect(removeChatChannel(world.b.ctx, id)).rejects.toMatchObject({ status: 404 });
        expect(await removeChatChannel(a.ctx, id)).toEqual({ removed: true });
        await expect(removeChatChannel(a.ctx, id)).rejects.toMatchObject({ status: 404 });
        expect((await channels()).map((c) => c.id)).toEqual([other]);
    });

    it("a rule names the workspace's own channels alone, saved by whoever manages integrations", async () => {
        const id = await added();
        await expect(rule({}, { chatChannelIds: ['c-elsewhere'] })).rejects.toMatchObject({ status: 404 });
        await expect(rule({}, { chatChannelIds: [id, id] })).rejects.toMatchObject({ status: 400 });
        const ctx = world.as('olive', a.tenantId);
        const withoutKey: RequestContext = { ...ctx, appPermissions: { ...ctx.appPermissions, pm_integrations: { ...ctx.appPermissions.pm_integrations, manage: false } } };
        await expect(rule({}, { chatChannelIds: [id] }, withoutKey)).rejects.toMatchObject({ status: 403 });
        expect((await rule({}, { chatChannelIds: [id] })).actionConfig).toMatchObject({ chatChannelIds: [id] });
    });

    // ─── A notice's posts ────────────────────────────────────────────

    /** Run a saved rule's notice for an item, as the engine does. */
    async function fire(saved: { id: string; name: string; actionConfig: unknown }, about = itemId, executionId = `run-${randomUUID().slice(0, 8)}`): Promise<ActionResult> {
        const item = await readItemSnapshot(a.ctx, about);
        const event = { event: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: about, projectId: item!.projectId, at: new Date(), data: {} };
        return runRuleAction(a.ctx, { ruleId: saved.id, ruleName: saved.name, ruleProjectId: null, executionId, asksAsUserId: null, action: { actionType: 'NOTIFY', config: saved.actionConfig as never }, event }, item);
    }
    const postOf = (ruleId: string, channelId: string, over: Partial<ChannelPost> = {}): ChannelPost => ({ tenantId: a.tenantId, ruleId, executionId: 'run-1', channelId, workItemId: itemId, pageId: null, attempt: 1, ...over });

    it('queues one post a channel after its bells, and each says the words and the item\'s preview', async () => {
        const id = await added();
        const saved = await rule({}, { chatChannelIds: [id], userIds: [world.users.mia] });
        expect(await fire(saved, itemId, 'run-7')).toEqual({ status: 'SUCCEEDED', outcome: { notified: 1, mailed: 0, channels: [id] } });
        const [job] = queued();
        expect(job).toEqual({ post: postOf(saved.id, id, { executionId: 'run-7' }), options: { jobId: chatPostJobId({ executionId: 'run-7', channelId: id, attempt: 1 }) } });
        expect(job!.options.jobId).not.toContain(':');
        expect(await runChatChannelPost(job!.post)).toBe('posted');
        const [post] = askedOf('chat.postMessage') as Array<{ channel: string; text: string; unfurl_links: boolean; blocks: Array<{ text?: { type: string; text: string }; elements?: Array<{ text: string }>; accessory?: { url: string } }> }>;
        expect(post).toMatchObject({ channel: CHANNEL, unfurl_links: false, unfurl_media: false });
        expect(post!.text).toMatch(/^New: APA-\d+ Pour &amp; cure slab$/);
        expect(post!.blocks[0]!.text).toMatchObject({ type: 'plain_text', text: expect.stringMatching(/^New: APA-\d+ Pour & cure slab$/) });
        expect(post!.blocks[1]!.accessory!.url).toMatch(new RegExp(`^${APP}/t/${a.tenantId}/pm/work-items/APA-\\d+$`));
        expect(post!.blocks[2]!.elements!.map((e) => e.text).join(' ')).toContain('mia');
    });

    it('posts the rule and the item as they are when it is sent, and a project\'s rule its own items alone', async () => {
        const id = await added();
        const own = await rule({ projectId: a.projectId }, { chatChannelIds: [id] });
        expect(await runChatChannelPost(postOf(own.id, id, { workItemId: elsewhereId }))).toBe('nothing');
        expect(await runChatChannelPost(postOf(own.id, id, { workItemId: 'gone' }))).toBe('nothing');
        const other = await rule({ name: 'People only' }, { userIds: [world.users.mia] });
        // Stored without the field, so the release before the channels, which reads a configuration strictly, still reads it.
        expect(Object.keys(other.actionConfig as object).sort()).toEqual(['recipientListIds', 'roles', 'userIds', 'words']);
        expect(await runChatChannelPost(postOf(other.id, id))).toBe('nothing');
        await archiveAutomationRule(a.ctx, own.id, own.version);
        expect(await runChatChannelPost(postOf(own.id, id))).toBe('nothing');
        process.env.PM_SLACK = '';
        expect(await runChatChannelPost(postOf(own.id, id))).toBe('closed');
        expect(asked).toEqual([]);
    });

    it('fails the execution when no channel takes the post, though people were told', async () => {
        const [id, live] = [await added(), await added('C0LIVE', 'live')];
        const saved = await rule({}, { chatChannelIds: [id], userIds: [world.users.mia] });
        const both = await rule({ name: 'Both' }, { chatChannelIds: [id, live] });
        await prisma.chatChannel.update({ where: { id }, data: { sharedOutside: true } });
        expect(await fire(saved)).toMatchObject({ status: 'FAILED', code: 'CHAT_CHANNEL_SHARED' });
        expect(await prisma.notification.count({ where: { tenantId: a.tenantId, type: 'PM_AUTOMATION_NOTICE' } })).toBe(1);
        expect(await fire(both)).toMatchObject({ status: 'SUCCEEDED', outcome: { channels: [live] } });
        await removeChatChannel(a.ctx, id);
        expect(await fire(saved)).toMatchObject({ status: 'FAILED', code: 'CHAT_CHANNEL_GONE' });
        enqueueMock.mockRejectedValue(new Error('redis is down'));
        expect(await fire(both)).toMatchObject({ status: 'FAILED' });
        process.env.PM_SLACK = '';
        expect(await fire(both)).toMatchObject({ status: 'FAILED', code: 'CHAT_UNAVAILABLE' });
    });

    it('a throttle waits as long as Slack asked, up to a minute, an outage five then thirty seconds, three times in all', async () => {
        const id = await added();
        const saved = await rule({}, { chatChannelIds: [id] });
        const throttled = (after: string) => () => new Response('{}', { status: 429, headers: { 'retry-after': after } });
        slack['chat.postMessage'] = throttled('7');
        expect(await runChatChannelPost(postOf(saved.id, id))).toBe('retried');
        slack['chat.postMessage'] = throttled('3600');
        expect(await runChatChannelPost(postOf(saved.id, id))).toBe('retried');
        slack['chat.postMessage'] = () => new Response('oops', { status: 503 });
        expect(await runChatChannelPost(postOf(saved.id, id))).toBe('retried');
        expect(await runChatChannelPost(postOf(saved.id, id, { attempt: 2 }))).toBe('retried');
        expect(queued().map(({ post, options }) => [post.attempt, options.delay, options.jobId.endsWith(`-${post.attempt}`)])).toEqual([[2, 7000, true], [2, 60_000, true], [2, 5000, true], [3, 30_000, true]]);
        expect(await runChatChannelPost(postOf(saved.id, id, { attempt: CHAT_POST_ATTEMPTS }))).toBe('failed');
        slack['chat.postMessage'] = { ok: false, error: 'msg_too_long' };
        expect(await runChatChannelPost(postOf(saved.id, id))).toBe('failed');
        expect(queued()).toHaveLength(4);
        expect((await channels())[0]).toMatchObject({ status: 'ENABLED', sharedOutside: false });
    });

    it.each([
        ['is no longer Slack\'s', { ok: false, error: 'channel_not_found' }, undefined, { status: 'REMOVED', removalReason: 'CHANNEL_NOT_FOUND' }, 'no longer finds'],
        ['the app left', { ...OWN, channel: { ...OWN.channel, is_member: false } }, undefined, { status: 'REMOVED', removalReason: 'NOT_IN_CHANNEL' }, 'no longer in a Slack channel'],
        ['was archived meanwhile', OWN, { ok: false, error: 'is_archived' }, { status: 'REMOVED', removalReason: 'ARCHIVED' }, 'archived'],
        ['is shared outside', { ...OWN, channel: { ...OWN.channel, is_ext_shared: true } }, undefined, { status: 'ENABLED', sharedOutside: true, removalReason: null }, 'another organisation'],
    ])('a channel that %s stops taking posts, with one bell to whoever manages integrations', async (_why, info, answer, row, words) => {
        const id = await added();
        const saved = await rule({}, { chatChannelIds: [id] });
        slack['conversations.info'] = info;
        if (answer) slack['chat.postMessage'] = answer;
        expect(await runChatChannelPost(postOf(saved.id, id))).toBe('stopped');
        expect(await runChatChannelPost(postOf(saved.id, id))).toBe('nothing');
        expect((await channels())[0]).toMatchObject(row);
        expect(askedOf('chat.postMessage')).toHaveLength(answer ? 1 : 0);
        const bells = await prisma.notification.findMany({ where: { tenantId: a.tenantId, type: 'PM_CHAT_CHANNEL_REMOVED' }, select: { userId: true, message: true, linkUrl: true } });
        expect(bells).toEqual([{ userId: world.users.olive, message: expect.stringContaining(words), linkUrl: expect.stringContaining('/admin/pm/chat') }]);
        expect(bells[0]!.message).not.toContain(NAME);
        // Added again, it takes them again.
        slack = { 'conversations.info': OWN };
        expect((await typed('OLI', 'channel add')).response_type).toBe('in_channel');
        expect((await channels()).map((c) => [c.id, c.status, c.sharedOutside, c.removalReason])).toEqual([[id, 'ENABLED', false, null]]);
    });

    it('a post Slack refuses for the token stops the connection, and its channels go with it', async () => {
        const id = await added();
        const saved = await rule({}, { chatChannelIds: [id] });
        slack['chat.postMessage'] = { ok: false, error: 'token_revoked' };
        expect(await runChatChannelPost(postOf(saved.id, id))).toBe('failed');
        expect((await prisma.chatConnection.findUnique({ where: { id: connectionId } }))!.state).toBe('REMOVED_AT_PROVIDER');
        expect((await listChatChannels(a.ctx)).channels[0]).toMatchObject({ id, postable: false });
        expect(await fire(saved)).toMatchObject({ status: 'FAILED', code: 'CHAT_UNAVAILABLE' });
        await prisma.chatConnection.delete({ where: { id: connectionId } });
        expect(await channels()).toEqual([]);
    });

    // ─── The table ───────────────────────────────────────────────────

    it("shows one workspace nothing of another's, and holds its CHECKs", async () => {
        const id = await added();
        const seen = (ctx: RequestContext) => runInTenantContext(ctx, (db) => db.chatChannel.count({ where: { id } }));
        expect([await seen(a.ctx), await seen(world.b.ctx), await seen({ ...a.ctx, heldModules: [] })]).toEqual([1, 0, 0]);
        const foreign = await runInTenantContext(world.b.ctx, async (db) => [
            (await db.chatChannel.updateMany({ where: { tenantId: a.tenantId }, data: { version: 9 } })).count,
            (await db.chatChannel.deleteMany({ where: { tenantId: a.tenantId } })).count,
        ]);
        expect(foreign).toEqual([0, 0]);
        await expect(runInTenantContext(world.b.ctx, (db) => db.chatChannel.create({ data: { tenantId: a.tenantId, connectionId, providerChannelId: 'C0STOLEN', channelNameEncrypted: 'x', addedByUserId: world.users.bea! } }))).rejects.toThrow();
        const [table] = await prisma.$queryRaw<{ forced: boolean; policies: string[] }[]>`
            SELECT c."relforcerowsecurity" AS "forced", ARRAY(SELECT p."policyname"::text FROM pg_policies p WHERE p."schemaname" = 'pm' AND p."tablename" = c."relname" ORDER BY 1) AS "policies"
            FROM pg_class c JOIN pg_namespace n ON n."oid" = c."relnamespace" WHERE n."nspname" = 'pm' AND c."relname" = 'ChatChannel'`;
        expect(table).toEqual({ forced: true, policies: ['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert'] });
        const set = (column: string, value: string) => prisma.$executeRawUnsafe(`UPDATE pm."ChatChannel" SET "${column}" = ${value} WHERE "id" = '${id}'`);
        await expect(set('channelNameEncrypted', "'plain'")).rejects.toThrow(/ciphertext_shape/);
        await expect(set('providerChannelId', "'D0DIRECT'")).rejects.toThrow(/provider_channel_shape/);
        await expect(set('removalReason', "'ARCHIVED'")).rejects.toThrow(/removal_reason_with_status/);
    });

    it('no log line holds a token, a channel\'s name, a title or a rule\'s words, and the audit chain is whole', async () => {
        const all = logLines.join('\n');
        expect(['xoxb-', NAME, 'slab', 'New: '].filter((secret) => all.includes(secret))).toEqual([]);
        expect((await verifyAuditChain(a.tenantId)).valid).toBe(true);
    });
});
