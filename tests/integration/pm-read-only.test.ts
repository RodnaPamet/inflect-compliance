/**
 * THE MODULE WHILE IT MAY ONLY BE READ (Islestone module 8.1b): the day after a plan
 * lapsed, asked of every way into it with the real readers.
 *
 * One workspace with a record of every kind (`tests/helpers/pm-canary-world.ts`) loses
 * its plan (`tests/helpers/pm-plan-lapsed.ts`). Then:
 *
 *   - people, a guest and an API key: every write of the permission matrix is refused by
 *     the same sentence, and every read answers as the day before;
 *   - agents: what one reads it reads, what it reports is refused, and no session is
 *     picked up or ended by a look at it; a waiting proposal can be read and not made;
 *   - jobs: the nightly pass and the quarter hour's name the workspace nothing, and one
 *     queued before pauses, whichever it is;
 *   - outside: a public form, its confirmation and a public link are not there, a page
 *     cannot be edited live, and a guest's invitation opens nothing and stays;
 *   - the addresses a provider sends a person back to, which the module's own door does
 *     not see: nothing is asked of the provider, nothing is stored, and the page says why;
 *   - and through all of it NO ROW OF THE MODULE CHANGES: every table of its schema is
 *     compared before and after.
 *
 * Then the plan is paid, and everything goes on. Emails that come meanwhile, Slack and
 * an agent's result have suites of their own, each with a test of this day:
 * `pm-intake-email`, `pm-comment-email`, `pm-chat-acts`, `module-agent-runs`.
 */
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockSessionId = jest.fn(async (): Promise<string | null> => null);
jest.mock('@/lib/security/session-tracker', () => ({ __esModule: true, ...jest.requireActual('@/lib/security/session-tracker'), currentSessionIdOf: () => mockSessionId(), boundSessionOf: async () => ({ userSessionId: await mockSessionId(), sessionVersion: 0 }) }));
// It claims a state's one use in Redis, which its own unit test asks.
jest.mock('@/lib/pm/chat/oauth-state', () => ({ __esModule: true, ...jest.requireActual('@/lib/pm/chat/oauth-state'), claimChatStateNonce: async () => true }));
const mockEnqueue = jest.fn(async (..._a: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: (...a: unknown[]) => mockEnqueue(...a) }));

import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import type { PrismaClient } from '@prisma/client';
import { NextRequest, NextResponse } from 'next/server';
import * as Y from 'yjs';

import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { runModuleMaintenanceDispatch } from '@/app-layer/jobs/module-maintenance-dispatch';
import { runModuleQuarterHourDispatch } from '@/app-layer/jobs/module-quarter-hour-dispatch';
import { prepareCalendarOAuthFlow } from '@/app-layer/integrations/providers/calendar/oauth-flow';
import type { RequestContext } from '@/app-layer/types';
import { approveAgentProposal, getAgentProposal, listAgentProposals, rejectAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { confirmIntakeRequesterAddress, getPublicIntakeForm, intakeConfirmLinkOpens, submitPublicIntakeRequest } from '@/app-layer/usecases/pm/intake-public';
import { getDelegatedWork, reportDelegatedWork } from '@/app-layer/usecases/pm/delegated-work';
import { authorizeCollaboration, authorizeServerWrite, getStoredPageContent, loadPageContentState } from '@/app-layer/usecases/pm/page-collaboration';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { makePublicLink } from '@/app-layer/usecases/pm/public-link';
import { openPublicLink } from '@/app-layer/usecases/pm/public-link-read';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { verifyApiKey } from '@/lib/auth/api-key-auth';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { runProposeTool } from '@/lib/mcp/tools/propose-tools';
import { PM_AGENT_TOOLS, PM_PERSON_TOOLS } from '@/lib/modules/pm/agent-tools';
import { pmGuestInviteHook } from '@/lib/modules/pm/guest-invites';
import { PM_MANIFEST } from '@/lib/modules/pm/manifest';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { CHAT_CONNECT_STATE_COOKIE, CHAT_LINK_STATE_COOKIE, newChatNonces, sealChatState } from '@/lib/pm/chat/oauth-state';
import { solveProofOfWork } from '@/lib/pm/intake/pow';
import { resolveTenantContext } from '@/lib/tenant-context';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { QUERIES, TOOL_ARGS } from '../helpers/pm-canary-asks';
import { PLAIN, PmCanaryWorld, type CanaryPerson } from '../helpers/pm-canary-world';
import { isGuestCall, isPublicApiRow, MATRIX, type MatrixRow } from '../helpers/pm-permission-table';
import { withPmPlanLapsed } from '../helpers/pm-plan-lapsed';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

const REFUSED = { status: 403, reason: 'MODULE_READ_ONLY', message: 'This module is read-only for this workspace.' };
type Handler = (req: NextRequest, args: { params: Promise<Record<string, string>> }) => Promise<Response>;
const PARAM = /\[(\w+)\]/g;
/** The module's routes outside its own path, where no door of the module's stands. A new one belongs in one of the two lists. */
const RETURN_ADDRESSES = ['pm-chat/slack/callback', 'pm-chat/slack/identity-callback'];
/** Platform's, which a member comes back to when they connected a calendar for the module (owner decision 825). */
const CALENDAR_RETURN = 'integrations/calendar/callback';
/** Asked by the test OUTSIDE below, or by the suites that the head of this file names. */
const ASKED_OF_THEIR_USECASES = ['pm-chat/slack/commands', 'pm-chat/slack/events', 'pm-chat/slack/interactions', 'pm-chat/slack/options', 'pm-email/resend', 'pm-intake/confirm', 'pm-intake/forms/[publicId]', 'pm-share/[token]/pictures/[ref]'];
const digest = async (s: string) => new Uint8Array(createHash('sha256').update(s).digest());

describeFn('the module on the day after its plan lapsed', () => {
    const w = new PmCanaryWorld(prisma);
    const sessions = new Map<CanaryPerson, string>();
    let publicFormId = '';
    let publicLinkToken = '';
    let invitation = { id: '', tenantId: '' };
    let confirmToken = '';
    /** The form as a visitor opened it the day before. */
    let token = '';
    let sentAt = 0;
    /** What each read answered while the module was held in full. */
    let dayBefore: Record<string, number> = {};
    let rowsBefore: Record<string, string> = {};
    let paid: () => Promise<void> = async () => undefined;
    let dayOver: () => void = () => undefined;
    let lapsed: Promise<void> = Promise.resolve();

    // ─── Asking ─────────────────────────────────────────────────────────────

    function signIn(who: CanaryPerson): void {
        mockSession.mockResolvedValue({ userId: w.users[who], user: { id: w.users[who] } });
        mockSessionId.mockResolvedValue(sessions.get(who)!);
    }

    /** One call of one row of the matrix, about the open project's records, as whoever signed in or as the key. */
    async function call({ route, method }: MatrixRow, headers: Record<string, string> = {}): Promise<{ status: number; reason?: string; message?: string }> {
        const ids = w.open;
        const all: Record<string, string> = { ...w.shared, ...ids, number: '1' };
        if (route.startsWith('pages/')) all.attachmentId = ids.pageAttachmentId!;
        if (route.startsWith('checklist-records/')) all.attachmentId = ids.evidenceId!;
        if (route === 'checklist-records/[recordId]/pdf') all.recordId = ids.finishedRecordId!;
        if (route === 'pages/[pageId]/canvas/export') all.pageId = ids.sketchId!;
        if (route.startsWith('projects/[projectId]/guests/')) all.userId = w.users.guest;
        const params = Object.fromEntries([...route.matchAll(PARAM)].map((m) => [m[1]!, all[m[1]!] ?? `nothing-named-${m[1]}`]));
        const query = method === 'GET' ? (QUERIES[route]?.(w.open, w.shared, PLAIN)[0] ?? '') : '';
        const writes = ['POST', 'PUT', 'PATCH'].includes(method);
        const leave = new AbortController();
        const handler = ((await import(path.join(process.cwd(), 'src/app/api/t/[tenantSlug]/pm', route, 'route.ts'))) as Record<string, Handler>)[method]!;
        const req = new NextRequest(`http://localhost/api/t/${w.tenantId}/pm/${route.replaceAll(PARAM, (_m, n: string) => params[n]!)}${query && `?${query}`}`, {
            method,
            headers: { 'x-request-id': randomUUID(), 'if-match': '"1"', ...(writes ? { 'content-type': 'application/json' } : {}), ...headers },
            signal: leave.signal,
            ...(writes ? { body: '{}' } : {}),
        });
        const res = await handler(req, { params: Promise.resolve({ tenantSlug: w.tenantId, ...params }) });
        let said: { error?: { message?: string; details?: { reason?: string } } } = {};
        // A read's body is read to its end, so that nothing of it is still at work; a stream's never ends.
        if (!(res.headers.get('content-type') ?? '').includes('event-stream')) {
            const body = Buffer.from(await res.arrayBuffer()).toString('utf8');
            if (res.status >= 400) said = JSON.parse(body) as typeof said;
        }
        leave.abort();
        return { status: res.status, ...(res.status >= 400 ? { reason: said.error?.details?.reason, message: said.error?.message } : {}) };
    }

    /** Whoever asks a row: a key the public API, the Owner the rest. */
    async function callAsHolder(row: MatrixRow) {
        if (!isPublicApiRow(row)) {
            signIn('owner');
            return call(row);
        }
        mockSession.mockRejectedValue(new Error('a key was not read as a key'));
        return call(row, { authorization: `Bearer ${w.wholeKey}` });
    }

    async function readEverything(): Promise<Record<string, number>> {
        const said: Record<string, number> = {};
        for (const row of MATRIX) if (row.method === 'GET') said[row.route] = (await callAsHolder(row)).status;
        return said;
    }

    /** Every table of the module's schema: how many rows, and what they hold. */
    async function rowsOfTheModule(): Promise<Record<string, string>> {
        const tables = await prisma.$queryRaw<Array<{ name: string }>>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'pm' ORDER BY 1`;
        const held: Record<string, string> = {};
        for (const { name } of tables) {
            const [row] = await prisma.$queryRawUnsafe<Array<{ held: string }>>(`SELECT count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') AS held FROM pm."${name}" t`);
            held[name] = row!.held;
        }
        return held;
    }
    const changedTables = async () => {
        const now = await rowsOfTheModule();
        return Object.keys(now).filter((name) => now[name] !== rowsBefore[name]);
    };

    /** The person's own context, as a request's gate builds it. */
    async function real(who: CanaryPerson): Promise<RequestContext> {
        const t = await resolveTenantContext({ tenantId: w.tenantId }, w.users[who]);
        return makeRequestContext(t.role, {
            requestId: randomUUID(), userId: w.users[who], tenantId: w.tenantId, tenantSlug: w.tenantId, role: t.role, membershipRole: t.membership.role,
            permissions: t.permissions, appPermissions: t.appPermissions, heldModules: t.heldModules, readOnlyModules: t.readOnlyModules, moduleRoles: t.moduleRoles,
        } as never);
    }
    /** The agent's, with the key it calls with. */
    async function realAgent(): Promise<RequestContext> {
        const verified = await verifyApiKey(w.wholeKey, null);
        if (!verified.valid) throw new Error(verified.reason);
        return { ...verified.ctx, agentId: w.shared.agentId } as RequestContext;
    }
    const refusalOf = (err: unknown) => {
        const { status, message, details } = err as { status?: number; message?: string; details?: { reason?: string } };
        return { status, message, reason: details?.reason };
    };

    // ─── The day before ─────────────────────────────────────────────────────

    beforeAll(async () => {
        await w.build();
        await w.makePrivate();
        for (const who of Object.keys(w.users) as CanaryPerson[]) {
            const row = await prisma.userSession.create({ data: { sessionId: `${who}-${randomUUID()}`, userId: w.users[who], expiresAt: new Date(Date.now() + 86_400_000) } });
            sessions.set(who, row.sessionId);
        }
        const owner = w.as('owner');
        const definition = { intro: '', confirmation: '', fields: [], requester: { name: 'OPTIONAL', email: 'OPTIONAL' } };
        const form = await createIntakeForm(owner, { projectId: w.open.projectId!, name: 'Outside', access: 'PUBLIC', definition, published: true } as never);
        publicFormId = (await prisma.intakeForm.findUniqueOrThrow({ where: { id: form.id } })).publicId!;
        await prisma.publicLink.deleteMany({ where: { tenantId: w.tenantId, projectId: w.open.projectId } });
        const link = await makePublicLink(owner, { projectId: w.open.projectId! } as never, { lastDay: new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10) });
        publicLinkToken = link.address.split('/').at(-1)!;
        const invite = await prisma.tenantInvite.findFirstOrThrow({ where: { tenantId: w.tenantId, email: { startsWith: PLAIN } } });
        invitation = { id: invite.id, tenantId: w.tenantId };
        // Somebody outside asked the day before and has not pressed "Confirm my address" yet.
        token = (await getPublicIntakeForm(publicFormId))!.token;
        sentAt = Date.now() + 10_000;
        await submitPublicIntakeRequest(publicFormId, await filledIn('asked before'), new Date(sentAt));
        const mail = await prisma.notificationOutbox.findFirst({ where: { tenantId: w.tenantId, toEmail: 'eve@example.org' }, orderBy: { createdAt: 'desc' } });
        confirmToken = /\/pm-forms\/confirm\/([\w-]+)/.exec(mail?.bodyText ?? '')?.[1] ?? '';

        dayBefore = await readEverything();
        await new Promise<void>((ready, failed) => {
            lapsed = withPmPlanLapsed(prisma, w.tenantId, async (pay) => {
                paid = pay;
                const over = new Promise<void>((resolve) => { dayOver = resolve; });
                ready();
                await over;
            });
            lapsed.catch(failed);
        });
        rowsBefore = await rowsOfTheModule();
        mockEnqueue.mockClear();
    });
    afterAll(async () => {
        dayOver();
        await lapsed;
        await w.end();
        await prisma.$disconnect();
    });
    afterEach(async () => {
        expect(await changedTables()).toEqual([]);
    });

    /** What the page of a visitor sends: the token it was opened with, and its proof. */
    async function filledIn(title: string) {
        const proof = await solveProofOfWork(token, digest, { batch: 1 << 30, yieldNow: async () => undefined });
        return { token, proof, request: { title, body: 'Please look', answers: {}, requesterEmail: 'eve@example.org', wantsUpdates: true } };
    }

    it('PEOPLE AND KEYS: every write is refused by one sentence', async () => {
        // A HEAD asks how far an upload got: it reads.
        const writes = MATRIX.filter((row) => row.method !== 'GET' && row.method !== 'HEAD');
        expect(writes.length).toBeGreaterThan(250);
        const otherwise: string[] = [];
        for (const row of writes) {
            const said = await callAsHolder(row);
            if (JSON.stringify(said) !== JSON.stringify(REFUSED)) otherwise.push(`${row.method} ${row.route}: ${JSON.stringify(said)}`);
        }
        expect(otherwise).toEqual([]);
        // A guest of a project the same.
        signIn('guest');
        for (const row of writes.filter(isGuestCall)) expect({ row, ...(await call(row)) }).toMatchObject({ row, ...REFUSED });
        // Behind the door, every key that writes is off too, whoever asks.
        for (const ctx of [await real('owner'), await realAgent()]) {
            expect(ctx).toMatchObject({ readOnlyModules: ['PM'] });
            const on = Object.entries(ctx.appPermissions).filter(([domain]) => domain === 'pm' || domain.startsWith('pm_')).flatMap(([domain, keys]) => Object.entries(keys as Record<string, boolean>).filter(([, held]) => held).map(([action]) => `${domain}.${action}`));
            expect(on.length).toBeGreaterThan(3);
            expect(on.filter((key) => !key.endsWith('.view'))).toEqual([]);
        }
    });

    it('PEOPLE AND KEYS: every read answers as the day before, but those that ask a key to manage; its pages open', async () => {
        const now = await readEverything();
        const closed = Object.keys(now).filter((route) => now[route] !== dayBefore[route]);
        expect(closed.filter((route) => now[route] !== 403).map((route) => `${route}: ${dayBefore[route]} -> ${now[route]}`)).toEqual([]);
        // What asks a key that writes (the webhooks, the imports, what was deleted, others' timesheets) is closed with it: exactly that.
        const asksToManage = MATRIX.filter((row) => row.method === 'GET' && !/\.view\b/.test(row.key)).map((row) => row.route);
        expect(closed.filter((route) => !asksToManage.includes(route))).toEqual([]);
        expect(asksToManage.filter((route) => now[route] !== 403)).toEqual([]);
        expect(Object.keys(now).length - closed.length).toBeGreaterThan(140);
        // The hours a person recorded are theirs to read; the key that records them is off.
        expect([now['time-entries'], now['timesheets/week']]).toEqual([200, 200]);
        // Taking one's work along is a read: a page as Markdown, a canvas as a picture.
        expect([now['pages/[pageId]/export'], now['pages/[pageId]/canvas/export']]).toEqual([200, 200]);
        expect(await modulePageRefusalTarget('PM', w.tenantId)).toBeNull();
    });

    it('AGENTS: every tool reads, and none writes, picks work up or ends it', async () => {
        const { sessionId } = w.open as Record<string, string>;
        const session = () => prisma.delegateSession.findUniqueOrThrow({ where: { id: sessionId } });
        expect(await session()).toMatchObject({ status: 'PENDING', lastSignAt: null });
        const [person, agent] = [await real('owner'), await realAgent()];
        for (const [ctx, tools] of [[person, [...PM_AGENT_TOOLS, ...PM_PERSON_TOOLS]], [agent, PM_AGENT_TOOLS]] as const)
            for (const tool of tools)
                for (const args of TOOL_ARGS[tool.name]!(w.open, w.shared, PLAIN)) await Promise.resolve(tool.run(ctx, tool.argsSchema.parse(args))).catch(() => undefined);
        expect(await getDelegatedWork(agent, sessionId!)).toMatchObject({ status: 'PENDING', workItem: { id: w.open.waitsId } });
        for (const kind of ['THOUGHT', 'RESPONSE'] as const) await expect(reportDelegatedWork(agent, { sessionId: sessionId!, kind, text: 'Done.' }).catch(refusalOf)).resolves.toEqual(REFUSED);
        expect(await session()).toMatchObject({ status: 'PENDING', endedAt: null });
    });

    it('AGENTS: nothing is proposed, and what waited can be read and rejected, not made', async () => {
        const [person, id] = [await real('owner'), w.open.commentProposalId!];
        const proposals = () => prisma.agentProposal.count({ where: { tenantId: w.tenantId } });
        const before = await proposals();
        const tool = runProposeTool(await resolveMcpInvocation(person), 'pm_propose_comment', { items: [{ workItem: w.open.key, comment: 'While closed.' }] });
        await expect(tool.catch(refusalOf)).resolves.toMatchObject({ status: 403 });
        expect(await proposals()).toBe(before);
        expect((await listAgentProposals(person, { status: 'PENDING' } as never)).map((p) => p.id)).toContain(id);
        expect(await getAgentProposal(person, id)).toMatchObject({ id, status: 'PENDING' });
        await expect(approveAgentProposal(person, id).catch(refusalOf)).resolves.toMatchObject({ status: 403, reason: 'MODULE_PROPOSAL_APPROVER_NEEDS_KEY' });
        expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'PENDING' });
        // Saying no writes nothing of the module's, so it stays possible.
        await rejectAgentProposal(person, id);
        expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'REJECTED' });
    });

    it('JOBS: none is queued for the workspace, and one that was pauses, whichever it is', async () => {
        await runModuleMaintenanceDispatch();
        await runModuleQuarterHourDispatch();
        expect(mockEnqueue.mock.calls.filter(([, payload]) => (payload as { tenantId?: string }).tenantId === w.tenantId)).toEqual([]);
        const jobs = PM_MANIFEST.jobs ?? [];
        expect(jobs.length).toBeGreaterThan(50);
        for (const name of jobs) {
            const ran = await executorRegistry.execute(name as never, { tenantId: w.tenantId } as never);
            expect({ name, ...ran }).toMatchObject({ name, success: true, pausedFor: { module: 'PM', reason: 'MODULE_READ_ONLY' } });
        }
    });

    it('OUTSIDE: a public form, its confirmation and a public link are not there; nothing is taken and thrown away', async () => {
        expect(await getPublicIntakeForm(publicFormId)).toBeNull();
        const unknown = await submitPublicIntakeRequest('nobody-made-this', {}).catch(refusalOf);
        // The same answer as for an address nobody made: the visitor's page keeps what they typed and says that the form takes nothing.
        expect(await submitPublicIntakeRequest(publicFormId, await filledIn('asked while closed'), new Date(sentAt)).catch(refusalOf)).toEqual(unknown);
        expect(unknown).toMatchObject({ status: 404 });
        expect(confirmToken).not.toBe('');
        expect(await intakeConfirmLinkOpens(confirmToken)).toBe(false);
        await expect(confirmIntakeRequesterAddress(confirmToken)).rejects.toMatchObject({ status: 404 });
        expect(await openPublicLink(publicLinkToken)).toBeNull();
        // An invitation of a guest opens nothing now, and is not spent.
        expect(await pmGuestInviteHook.opens(invitation as never)).toEqual([]);
        expect(await prisma.tenantInvite.findUniqueOrThrow({ where: { id: invitation.id } })).toMatchObject({ acceptedAt: null, revokedAt: null });
    });

    it('RETURN ADDRESSES: who began the day before and comes back now connects nothing, and is told why', async () => {
        const api = path.join(process.cwd(), 'src/app/api');
        const outside = (await readdir(api, { recursive: true })).filter((f) => /^pm-.*\/route\.ts$/.test(f)).map((f) => path.dirname(f)).sort();
        expect(outside).toEqual([...RETURN_ADDRESSES, ...ASKED_OF_THEIR_USECASES].sort());

        const set = { PM_CALENDAR_SYNC: '1', PM_SLACK: '1', PM_SLACK_APP_ID: 'A0', PM_SLACK_CLIENT_ID: '1.2', PM_SLACK_CLIENT_SECRET: 'x', PM_SLACK_SIGNING_SECRET: 'x' };
        const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
        const network = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('a provider was asked'));
        Object.assign(process.env, set);
        try {
            const { nonce, oidcNonce } = newChatNonces();
            const mine = { nonce, tenantSlug: w.tenantId, userId: w.users.owner };
            const calendar = prepareCalendarOAuthFlow({ tenantSlug: w.tenantId, provider: 'google-calendar', userId: w.users.owner, feed: 'PM_WORK_ITEMS' });
            const flow = new NextResponse();
            calendar.bind(flow);
            const cookies = [
                flow.headers.get('set-cookie')!.split(';')[0],
                `${CHAT_CONNECT_STATE_COOKIE}=${sealChatState({ ...mine, purpose: 'connect' })}`,
                `${CHAT_LINK_STATE_COOKIE}=${sealChatState({ ...mine, purpose: 'link', oidcNonce })}`,
            ];
            const said: Record<string, string> = {};
            for (const route of [...RETURN_ADDRESSES, CALENDAR_RETURN]) {
                signIn('owner');
                const { GET } = (await import(path.join(api, route, 'route.ts'))) as { GET: Handler };
                const res = await GET(new NextRequest(`http://localhost/api/${route}?state=${route === CALENDAR_RETURN ? calendar.state : nonce}&code=c`, { headers: { cookie: cookies.join('; ') } }), {} as never);
                const to = new URL(res.headers.get('location')!);
                said[route] = to.pathname.replace(w.tenantId, 'T') + to.search;
            }
            expect(said).toEqual({
                // Connecting a whole Slack workspace asks a key that is off then.
                'pm-chat/slack/callback': '/tenants?slack=failed',
                'pm-chat/slack/identity-callback': '/t/T/pm/inbox/linked-accounts?slack=read_only',
                [CALENDAR_RETURN]: '/t/T/pm/inbox/notification-preferences?calendar=feed_refused',
            });
            expect(network).not.toHaveBeenCalled();
        } finally {
            network.mockRestore();
            for (const [k, v] of Object.entries(before)) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
        }
    });

    it('LIVE EDITING: a page is read, not edited, and no store writes over it', async () => {
        const { pageId } = w.open as Record<string, string>;
        const claims = { tenantId: w.tenantId, userId: w.users.member, pageId: pageId!, userSessionId: sessions.get('member')!, sessionVersion: 0, access: 'write' as const, issuedAt: Date.now() };
        expect(await authorizeCollaboration(claims)).toEqual({ ok: false, reason: 'MODULE' });
        expect(await authorizeServerWrite({ tenantId: w.tenantId, userId: w.users.member, pageId: pageId! })).toBeNull();
        await expect(loadPageContentState(w.tenantId, pageId!)).rejects.toMatchObject({ status: 404 });
        // An empty document, which would leave nothing of the page.
        expect(await storePageContent({ tenantId: w.tenantId, pageId: pageId!, state: Y.encodeStateAsUpdate(new Y.Doc()), auditFor: [w.users.member] })).toMatchObject({ stored: false });
        expect(JSON.stringify(await getStoredPageContent(await real('member'), pageId!))).toContain(PLAIN);
    });

    it('A MEMBER WHO LEAVES still leaves, and the module lets go of them', async () => {
        const { id } = await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: w.tenantId, userId: w.users.insider } } });
        expect(await prisma.projectMember.count({ where: { userId: w.users.insider } })).toBeGreaterThan(0);
        await removeTenantMember(await real('owner'), { membershipId: id } as never);
        expect(await prisma.projectMember.count({ where: { userId: w.users.insider } })).toBe(0);
        // Their removal is the one act that writes: the rows are compared with what it left.
        rowsBefore = await rowsOfTheModule();
    });

    it('PAID, everything goes on at once', async () => {
        await paid();
        const owner = await real('owner');
        expect(owner.readOnlyModules ?? []).toEqual([]);
        const [row] = MATRIX.filter((r) => r.method === 'POST' && r.route === 'work-items');
        expect((await callAsHolder(row!)).status).toBe(400);
        expect((await createWorkItem(owner, { projectId: w.open.projectId!, typeId: (await prisma.workItemType.findFirstOrThrow({ where: { tenantId: w.tenantId, id: { not: w.typeId } } })).id, title: 'After' } as never)).id).toEqual(expect.any(String));
        expect(await getPublicIntakeForm(publicFormId)).not.toBeNull();
        expect(await intakeConfirmLinkOpens(confirmToken)).toBe(true);
        expect(await openPublicLink(publicLinkToken)).not.toBeNull();
        expect(await pmGuestInviteHook.opens(invitation as never)).toHaveLength(1);
        await reportDelegatedWork(await realAgent(), { sessionId: w.open.sessionId!, kind: 'THOUGHT', text: 'x' }).catch(refusalOf).then((said) => expect(said).toMatchObject({ reason: 'DELEGATE_SESSION_NOT_READ' }));
        rowsBefore = await rowsOfTheModule();
    });
});
