/**
 * Creating from Slack, and previews (Islestone module A38c; Islestone's
 * `tests/integration/chat-slack.test.ts`, sub-phase 5.4a, same licensor; its
 * owner decisions 706 to 709, 712 and 786), against a real database as
 * `app_user`, through the routes Slack calls. Slack is a fake at `safeFetch`.
 *
 *   - nothing without Slack's signature, and nothing while closed;
 *   - "Create work item" on a message, and `/islestone new`: the form as the
 *     linked member; its submit makes the item as them, with the message's link,
 *     mentioning nobody, audited `via: 'slack'`;
 *   - whoever may not is told so in words, beside the field, and nothing is made;
 *     so is everybody while the module may only be read (8.1b);
 *   - a posted link is previewed for its poster, as the poster sees it, in a
 *     channel of the organisation's own alone;
 *   - a token Slack no longer honours stops the connection.
 */
import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

const enqueueMock = jest.fn(async (..._a: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...a: unknown[]) => enqueueMock(...a) }));
const safeFetchMock = jest.fn<Promise<Response>, [string | URL, RequestInit?]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string | URL, init?: RequestInit) => safeFetchMock(url, init),
}));

import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import { linkedAccountsUrl } from '@/app-layer/usecases/pm/chat-actor';
import { CHAT_CREATE_WAIT_MS, createWithin } from '@/app-layer/usecases/pm/chat-create';
import { runChatPreview, type ChatPreviewJob } from '@/app-layer/usecases/pm/chat-preview';
import { inProjectSequenceQueue } from '@/app-layer/usecases/pm/project-sequence-queue';
import { POST as commandsRoute } from '@/app/api/pm-chat/slack/commands/route';
import { POST as eventsRoute } from '@/app/api/pm-chat/slack/events/route';
import { POST as interactionsRoute } from '@/app/api/pm-chat/slack/interactions/route';
import { POST as optionsRoute } from '@/app/api/pm-chat/slack/options/route';
import { verifyAuditChain } from '@/lib/audit';
import { logger } from '@/lib/observability/logger';
import { slackSignatureOf } from '@/lib/pm/chat/slack/signature';
import { runInPmContext } from '@/lib/pm/db-context';
import { clearAllRateLimits } from '@/lib/security/rate-limit';

import { prismaTestClient } from '../helpers/db';
import { PmApiWorld } from '../helpers/pm-api-world';
import { withPmPlanLapsed } from '../helpers/pm-plan-lapsed';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const SUITE = `pm-chat-acts-${randomUUID().slice(0, 8)}`;
const TAG = randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
const prisma: PrismaClient = prismaTestClient();
const world = new PmApiWorld(prisma, SUITE);
const APP = 'http://localhost:3000';
const SIGNING = 'a-signing-secret-for-tests';
const TEAM = `T${TAG}A`;
const slackUser = (n: string) => `U${TAG}${n}`;
const RESPONSE_URL = 'https://hooks.slack.com/actions/T1/2/abc';
const PERMALINK = 'https://acme.slack.com/archives/C0GENERAL/p1700000000000100';

type Route = (req: NextRequest, ctx: { params: Promise<never> }) => Promise<Response>;
interface Block {
    block_id?: string;
    element?: { type: string; initial_value?: string; initial_option?: { value: string }; options?: Array<{ value: string; text: { text: string } }> };
    elements?: Array<{ text: string }>;
    text?: { type: string; text: string };
    accessory?: { url: string };
}

describeFn('Slack: creating from a message, and previews', () => {
    const KEYS = ['PM_SLACK', 'PM_SLACK_APP_ID', 'PM_SLACK_CLIENT_ID', 'PM_SLACK_CLIENT_SECRET', 'PM_SLACK_SIGNING_SECRET', 'APP_URL'] as const;
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    const logLines: string[] = [];
    /** What Slack answers to a method, beside `{ ok: true }`. */
    let slack: Record<string, object> = {};
    const asked: Array<{ method: string; auth: string; body: Record<string, never> }> = [];
    let connectionId = '';
    let a: PmApiWorld['a'];

    beforeAll(async () => {
        process.env.APP_URL = APP;
        await world.build();
        a = world.a;
        await world.person('mia', a.tenantId, 'EDITOR');
        await world.person('vic', a.tenantId, 'READER');
        await world.person('gus', a.tenantId, 'EDITOR');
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
        enqueueMock.mockClear();
        asked.length = 0;
        slack = {
            'users.info': { ok: true, user: { profile: { display_name: 'Ivo P.' } } },
            'chat.getPermalink': { ok: true, permalink: PERMALINK },
            'conversations.info': { ok: true, channel: { is_ext_shared: false } },
        };
        safeFetchMock.mockReset().mockImplementation(async (url, init) => {
            const u = new URL(String(url));
            const raw = String(init?.body);
            const body = (raw.startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))) as Record<string, never>;
            const method = u.origin === 'https://slack.com' ? u.pathname.slice('/api/'.length) : u.host;
            asked.push({ method, auth: new Headers(init?.headers).get('authorization') ?? '', body });
            return Response.json(slack[method] ?? { ok: true });
        });
        await prisma.chatConnection.deleteMany({ where: { tenantId: a.tenantId } });
        await prisma.workItem.deleteMany({ where: { tenantId: a.tenantId } });
        // Through the module's client, which encrypts the token.
        connectionId = await runInPmContext(a.ctx, (db) => ChatRepository.createConnected(db, a.ctx, TEAM, { workspaceNameEncrypted: 'Acme', tokenEncrypted: 'xoxb-the-token', grantedScopes: ['commands'], connectedByUserId: world.users.olive! }));
        for (const [who, n] of [['mia', 'MIA'], ['vic', 'VIC']] as const) {
            await prisma.chatIdentity.create({ data: { tenantId: a.tenantId, connectionId, userId: world.users[who]!, providerUserId: slackUser(n) } });
        }
    });

    /** What Slack sends, signed as Slack signs it. */
    async function send(route: unknown, body: string, over: { signature?: string } = {}) {
        const at = Math.floor(Date.now() / 1000);
        const req = new NextRequest(`${APP}/api/pm-chat/slack/x`, {
            method: 'POST',
            headers: { 'x-slack-request-timestamp': String(at), 'x-slack-signature': over.signature ?? slackSignatureOf(SIGNING, at, body) },
            body,
        });
        const res = await (route as Route)(req, { params: Promise.resolve({} as never) });
        const text = await res.text();
        return { status: res.status, body: text ? (JSON.parse(text) as Record<string, never>) : null };
    }
    const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
    const by = (n: string) => ({ team: { id: TEAM }, user: { id: slackUser(n) } });
    const onMessage = (n: string, text = 'Fix the *login* page <@U0IVO> &amp; tell <#C1|general>\nIt fails on <https://x.example/a|staging>') =>
        form({ payload: JSON.stringify({ type: 'message_action', callback_id: 'create_work_item', trigger_id: 'tr.1', response_url: RESPONSE_URL, ...by(n), channel: { id: 'C0GENERAL' }, message: { ts: '1700000000.000100', text } }) });
    const command = (n: string, text: string, team = TEAM) => form({ team_id: team, user_id: slackUser(n), text, trigger_id: 'tr.2', command: '/islestone' });
    const metadata = (over: object = {}) => JSON.stringify({ c: connectionId, ch: 'C0GENERAL', ts: '1700000000.000100', ...over });
    const submit = (n: string, over: { projectId?: string | null; typeId?: string; title?: string; description?: string; meta?: string } = {}) => {
        const chosen = (id: string | null | undefined) => (id === null ? { selected_option: null } : { selected_option: { value: id } });
        const values = {
            project: { project: chosen(over.projectId === undefined ? a.projectId : over.projectId) },
            type: { type: chosen(over.typeId ?? a.typeId) },
            title: { title: { value: over.title ?? 'Fix the login page' } },
            description: { description: { value: over.description ?? 'As said, @olive should look' } },
        };
        return form({ payload: JSON.stringify({ type: 'view_submission', ...by(n), view: { callback_id: 'islestone_create_work_item', private_metadata: over.meta ?? metadata(), state: { values } } }) });
    };
    const askedOf = (method: string) => asked.filter((x) => x.method === method);
    const openedForm = () => (askedOf('views.open')[0]?.body as unknown as { trigger_id: string; view: { private_metadata: string; blocks: Block[] } }) ?? null;
    const block = (id: string) => openedForm().view.blocks.find((b) => b.block_id === id)?.element;
    const items = () => prisma.workItem.findMany({ where: { tenantId: a.tenantId }, select: { id: true, title: true, fromOutside: true, links: { select: { type: true, location: true, createdByUserId: true } } } });
    const said = () => (askedOf('hooks.slack.com')[0]?.body as unknown as { text: string; response_type: string } | undefined) ?? null;
    const errorsOf = (r: { body: Record<string, never> | null }) => (r.body as unknown as { errors?: Record<string, string> }).errors ?? {};

    it('nothing without the signature, and nothing while closed', async () => {
        const routes = [interactionsRoute, commandsRoute, optionsRoute];
        const forged = await Promise.all(routes.map((r) => send(r, onMessage('MIA'), { signature: `v0=${'0'.repeat(64)}` })));
        expect(forged.map((r) => r.status)).toEqual([401, 401, 401]);
        process.env.PM_SLACK = '0';
        const closed = await Promise.all(routes.map((r) => send(r, onMessage('MIA'))));
        expect(closed.map((r) => r.status)).toEqual([404, 404, 404]);
        expect(asked).toEqual([]);
    });

    it('a message opens the form as the linked member, its text plain and people by name', async () => {
        expect(await send(interactionsRoute, onMessage('MIA'))).toEqual({ status: 200, body: null });
        const opened = openedForm();
        expect([opened.trigger_id, askedOf('views.open')[0]!.auth]).toEqual(['tr.1', 'Bearer xoxb-the-token']);
        expect(JSON.parse(opened.view.private_metadata)).toEqual({ c: connectionId, ch: 'C0GENERAL', ts: '1700000000.000100' });
        expect(block('title')?.initial_value).toBe('Fix the *login* page @Ivo P. & tell #general');
        expect(block('description')?.initial_value).toBe('Fix the *login* page @Ivo P. & tell #general\nIt fails on staging (https://x.example/a)');
        expect(block('project')?.options?.map((o) => o.text.text).sort()).toEqual(['APA · Launch plan', 'APAX · Elsewhere']);
        expect(await items()).toEqual([]);
        expect((await prisma.chatIdentity.findFirstOrThrow({ where: { providerUserId: slackUser('MIA') } })).lastActedAt).not.toBeNull();
    });

    it('its submit makes the item as the member, with the message linked, mentioning nobody', async () => {
        const answer = await send(interactionsRoute, submit('MIA'));
        const [item] = await items();
        expect((answer.body as unknown as { response_action: string; view: { blocks: Block[] } }).view.blocks[0]).toMatchObject({ text: { type: 'plain_text' }, accessory: { url: expect.stringMatching(/\/pm\/work-items\/APA-\d+$/) } });
        // The words are the message's, whoever wrote it (6.3e2).
        expect(item).toMatchObject({ title: 'Fix the login page', fromOutside: true, links: [{ type: 'URL', location: PERMALINK, createdByUserId: world.users.mia }] });
        const entries = await prisma.auditLog.findMany({ where: { tenantId: a.tenantId, entityId: item!.id, action: { startsWith: 'WORK_ITEM_' } }, select: { action: true, userId: true, metadataJson: true } });
        const identity = await prisma.chatIdentity.findFirstOrThrow({ where: { providerUserId: slackUser('MIA') } });
        expect(entries.map((e) => e.action).sort()).toEqual(['WORK_ITEM_CREATED', 'WORK_ITEM_LINKED']);
        expect(entries.filter((e) => e.userId !== world.users.mia || (e.metadataJson as Record<string, unknown>).via !== 'slack' || (e.metadataJson as Record<string, unknown>).chatIdentityId !== identity.id)).toEqual([]);
        expect(await prisma.mention.count({ where: { tenantId: a.tenantId } })).toBe(0);
    });

    it('`/islestone new` opens the same form with no message behind it; `link` and help are words to the person alone', async () => {
        expect(await send(commandsRoute, command('MIA', 'new  Order the   parts'))).toEqual({ status: 200, body: null });
        expect([block('title')?.initial_value, block('description')?.initial_value, JSON.parse(openedForm().view.private_metadata)]).toEqual(['Order the   parts', undefined, { c: connectionId }]);
        await send(interactionsRoute, submit('MIA', { meta: JSON.stringify({ c: connectionId }) }));
        expect([(await items())[0], askedOf('chat.getPermalink')]).toEqual([expect.objectContaining({ links: [], fromOutside: false }), []]);
        const link = await send(commandsRoute, command('MIA', 'link'));
        expect(link.body).toMatchObject({ response_type: 'ephemeral', text: expect.stringContaining(`<${linkedAccountsUrl(a.tenantId)}|`) });
        expect((await send(commandsRoute, command('MIA', 'what is this'))).body).toMatchObject({ response_type: 'ephemeral', text: expect.stringContaining('/islestone new') });
        expect((await send(commandsRoute, command('MIA', 'new x', `T${TAG}Z`))).body).toMatchObject({ text: expect.stringContaining('not connected') });
    });

    it('whoever has not linked an account, may not create, or is no longer a member makes nothing and is told so alone', async () => {
        await send(interactionsRoute, onMessage('NOBODY'));
        expect(said()).toMatchObject({ response_type: 'ephemeral', text: expect.stringContaining(`${APP}/t/${a.tenantId}/pm/inbox/linked-accounts`) });
        asked.length = 0;
        await send(interactionsRoute, onMessage('VIC'));
        expect(said()?.text).toContain('permission');
        expect(errorsOf(await send(interactionsRoute, submit('VIC'))).project).toContain('permission');
        const denied = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: a.tenantId, action: 'AUTHZ_DENIED', userId: world.users.vic }, select: { metadataJson: true } });
        expect(denied.metadataJson).toMatchObject({ via: 'slack', chatConnectionId: connectionId, reason: 'PM_WORK_ITEMS_CREATE_REQUIRED' });
        await prisma.tenantMembership.updateMany({ where: { tenantId: a.tenantId, userId: world.users.mia }, data: { status: 'DEACTIVATED' } });
        const left = await send(interactionsRoute, submit('MIA'));
        await prisma.tenantMembership.updateMany({ where: { tenantId: a.tenantId, userId: world.users.mia }, data: { status: 'ACTIVE' } });
        expect(errorsOf(left).project).toContain('not active');
        expect([askedOf('views.open'), await items()]).toEqual([[], []]);
    });

    it('while the module may only be read everybody is told that and nothing is made; the form stays open with what was typed', async () => {
        await withPmPlanLapsed(prisma, a.tenantId, async (paid) => {
            const words = 'Islestone is read-only in this workspace for now, so nothing was done.';
            await send(interactionsRoute, onMessage('MIA'));
            expect(said()).toMatchObject({ response_type: 'ephemeral', text: words });
            for (const [who, text] of [['MIA', 'new x'], ['MIA', 'channel add'], ['NOBODY', 'link']] as const) {
                expect((await send(commandsRoute, command(who, text))).body).toMatchObject({ response_type: 'ephemeral', text: words });
            }
            expect(await send(interactionsRoute, submit('MIA'))).toMatchObject({ status: 200, body: { response_action: 'errors', errors: { project: words } } });
            const choices = form({ payload: JSON.stringify({ type: 'block_suggestion', ...by('MIA'), action_id: 'project', value: '' }) });
            expect((await send(optionsRoute, choices)).body).toMatchObject({ options: [] });
            expect([askedOf('views.open'), await items()]).toEqual([[], []]);
            // Sent again from the same form once the plan is paid, it is made.
            await paid();
            expect((await send(interactionsRoute, submit('MIA'))).body).toMatchObject({ response_action: 'update' });
            expect(await items()).toHaveLength(1);
        });
    });

    it('a refusal is said beside its field, and an answer that would come late is not begun', async () => {
        const [other] = await prisma.workItemType.findMany({ where: { tenantId: world.b.tenantId }, take: 1 });
        const answers = [
            await send(interactionsRoute, submit('MIA', { projectId: null })),
            await send(interactionsRoute, submit('MIA', { title: '  ' })),
            await send(interactionsRoute, submit('MIA', { projectId: world.b.projectId })),
            await send(interactionsRoute, submit('MIA', { typeId: other!.id })),
            await send(interactionsRoute, submit('MIA', { meta: metadata({ c: 'another' }) })),
        ];
        expect(answers.map((r) => Object.keys(errorsOf(r)))).toEqual([['project'], ['title'], ['project'], ['project'], ['project']]);
        await prisma.project.update({ where: { id: a.otherProjectId }, data: { archivedAt: new Date() } });
        expect(errorsOf(await send(interactionsRoute, submit('MIA', { projectId: a.otherProjectId }))).project).toBe('This project is archived.');
        await prisma.project.update({ where: { id: a.otherProjectId }, data: { archivedAt: null } });
        expect(await items()).toEqual([]);

        let release = () => {};
        const holding = inProjectSequenceQueue(a.tenantId, a.projectId, () => new Promise<void>((resolve) => (release = resolve)));
        const ran = jest.fn(async () => 'made');
        expect(await createWithin(a.tenantId, a.projectId, 20, ran)).toBe('busy');
        release();
        await holding;
        expect(await createWithin(a.tenantId, a.projectId, CHAT_CREATE_WAIT_MS, async () => 'made')).toBe('made');
        expect(ran).not.toHaveBeenCalled();
    });

    it("the form's further choices are the member's own projects", async () => {
        const load = (n: string, value: string) => form({ payload: JSON.stringify({ type: 'block_suggestion', ...by(n), action_id: 'project', value }) });
        const names = async (n: string, value: string) => ((await send(optionsRoute, load(n, value))).body as unknown as { options: Array<{ text: { text: string } }> }).options.map((o) => o.text.text);
        expect([await names('MIA', 'elsew'), await names('MIA', 'APB'), await names('VIC', ''), await names('NOBODY', '')]).toEqual([['APAX · Elsewhere'], [], [], []]);
    });

    // ─── Previews ────────────────────────────────────────────────────

    /** One posted message's event, and the job it queued. */
    async function posted(n: string, urls: string[], over: object = {}): Promise<ChatPreviewJob | null> {
        enqueueMock.mockClear();
        const event = { type: 'link_shared', channel: 'C0GENERAL', user: slackUser(n), message_ts: '1700000000.000200', unfurl_id: 'C0.1.abc', source: 'conversations_history', links: urls.map((url) => ({ domain: 'localhost', url })), ...over };
        const id = `Ev${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
        const res = await send(eventsRoute, JSON.stringify({ type: 'event_callback', team_id: TEAM, api_app_id: 'A0TESTAPP', event_id: id, event_time: Math.floor(Date.now() / 1000), event }));
        expect(res).toEqual({ status: 200, body: { ok: true } });
        const call = enqueueMock.mock.calls.find(([name]) => name === 'pm-chat-preview');
        return call ? (call[1] as ChatPreviewJob) : null;
    }
    async function madeItem() {
        await send(interactionsRoute, submit('MIA', { description: 'the secret plan' }));
        const [item] = await prisma.workItem.findMany({ where: { tenantId: a.tenantId }, select: { id: true, number: true } });
        await prisma.workItem.update({ where: { id: item!.id }, data: { assigneeId: world.users.mia, dueDate: new Date('2027-03-05') } });
        asked.length = 0;
        return { url: `${APP}/t/${a.tenantId}/pm/work-items/APA-${item!.number}`, key: `APA-${item!.number}` };
    }

    it('a posted link to a work item of the workspace is previewed for its poster, and nothing else is', async () => {
        const { url, key } = await madeItem();
        const job = await posted('VIC', [url, `${url}?x=1`, `${APP}/t/${world.b.tenantId}/pm/work-items/APB-1`, `${APP}/t/${a.tenantId}/pm/projects/APA`, `https://elsewhere.example/t/${a.tenantId}/pm/work-items/${key}`]);
        expect(job?.links).toEqual([url, `${url}?x=1`]);
        expect(await runChatPreview(job!)).toBe('previewed');
        const sent = askedOf('chat.unfurl')[0]!.body as unknown as { unfurl_id: string; source: string; unfurls: Record<string, { blocks: Block[] }> };
        expect([sent.unfurl_id, sent.source, Object.keys(sent.unfurls)]).toEqual(['C0.1.abc', 'conversations_history', [url, `${url}?x=1`]]);
        const [head, line] = sent.unfurls[url]!.blocks;
        expect([head!.text, line!.elements!.map((e) => e.text)]).toEqual([
            { type: 'plain_text', text: `${key} Fix the login page`, emoji: false },
            [expect.stringMatching(/^Status: /), 'Assignee: mia', 'Due 05 Mar 2027', 'Project APA'],
        ]);
        expect(JSON.stringify(sent)).not.toContain('secret plan');
        expect([await posted('VIC', [url], { source: 'composer' }), await posted('VIC', [`${APP}/t/${a.tenantId}/pm`])]).toEqual([null, null]);
    });

    it('none where Slack does not say the channel is the organisation\'s own, nor for whoever may not see it', async () => {
        const { url } = await madeItem();
        const job = (await posted('MIA', [url]))!;
        for (const answer of [{ ok: true, channel: { is_ext_shared: true } }, { ok: true, channel: { is_ext_shared: false, is_pending_ext_shared: true } }, { ok: true, channel: { is_im: true } }, { ok: false, error: 'channel_not_found' }]) {
            slack['conversations.info'] = answer;
            expect(await runChatPreview(job)).toBe('nothing');
        }
        slack['conversations.info'] = { ok: true, channel: { is_ext_shared: false } };
        expect(await runChatPreview({ ...job, links: [url.replace(/\d+$/, '9999')] })).toBe('nothing');
        // An AI admin has no role in the module (decision 817).
        await prisma.tenantMembership.updateMany({ where: { tenantId: a.tenantId, userId: world.users.gus! }, data: { role: 'AI_ADMIN' } });
        await prisma.chatIdentity.create({ data: { tenantId: a.tenantId, connectionId, userId: world.users.gus!, providerUserId: slackUser('GUS') } });
        expect(await runChatPreview((await posted('GUS', [url]))!)).toBe('nothing');
        process.env.PM_SLACK = '0';
        expect(await runChatPreview(job)).toBe('closed');
        expect(askedOf('chat.unfurl')).toEqual([]);
    });

    it('none of an item in a private project, whoever posts it: a channel holds people who are not in it (8.4b)', async () => {
        const { url } = await madeItem();
        const job = (await posted('MIA', [url]))!;
        const { id: projectId } = await prisma.project.findFirstOrThrow({ where: { tenantId: a.tenantId, keyPrefix: 'APA' }, select: { id: true } });
        await prisma.project.update({ where: { id: projectId }, data: { isPrivate: true } });
        await prisma.projectMember.create({ data: { tenantId: a.tenantId, projectId, userId: world.users.mia!, addedById: world.users.mia! } });
        expect(await runChatPreview(job)).toBe('nothing');
        await prisma.projectMember.deleteMany({ where: { projectId } });
        await prisma.project.update({ where: { id: projectId }, data: { isPrivate: false } });
        expect(await runChatPreview(job)).toBe('previewed');
    });

    it('a poster with no link gets the prompt alone, and a token Slack no longer honours stops the connection', async () => {
        const { url } = await madeItem();
        const job = (await posted('NOBODY', [url]))!;
        expect(await runChatPreview(job)).toBe('prompted');
        expect(askedOf('chat.unfurl')[0]!.body).toMatchObject({ unfurls: {}, user_auth_required: true, user_auth_url: `${APP}/t/${a.tenantId}/pm/inbox/linked-accounts` });
        slack['chat.unfurl'] = { ok: false, error: 'token_revoked' };
        expect(await runChatPreview(job)).toBe('failed');
        expect(await prisma.chatConnection.findUniqueOrThrow({ where: { id: connectionId }, select: { state: true, stopReason: true, tokenEncrypted: true } })).toEqual({ state: 'REMOVED_AT_PROVIDER', stopReason: 'TOKEN_REFUSED', tokenEncrypted: null });
        expect((await send(commandsRoute, command('MIA', 'new x'))).body).toMatchObject({ text: expect.stringContaining('not connected') });
    });

    it('no log line holds a token, a name, a title or a message, and the audit chain is whole', async () => {
        expect(logLines.filter((l) => /xoxb-|Fix the login|secret plan|Ivo P|staging/.test(l))).toEqual([]);
        expect((await verifyAuditChain(a.tenantId)).valid).toBe(true);
    });
});
