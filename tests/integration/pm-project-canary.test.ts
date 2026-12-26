/**
 * THE CANARY: does anything of a project reach somebody who may not see it
 * (Islestone module 8.4a; Islestone's roadmap 8.4 calls it the core of the
 * safety, same licensor)?
 *
 * One workspace holds a project whose every record says one word
 * (`tests/helpers/pm-canary-world.ts`; which records, `pm-canary-records.ts`), and
 * an open one that says another. Then everybody of {@link ASKERS} asks:
 *
 *   - every GET of the permission matrix, with the marked project's ids, with the
 *     open one's, and with the queries of `pm-canary-asks.ts`: lists, records,
 *     exports, the public API;
 *   - every tool of an agent and of the assistant, with a person's context, a
 *     limited key's and an agent's;
 *   - every kind of live notice, a calendar's events, a link's preview in Slack, and
 *     the live editing of a page;
 *   - and what writes to people (bells, emails, the reminders, the daily digest) is
 *     made to speak of both projects by the Owner and by the jobs.
 *
 * Numbers hold no word, so those are compared: the two projects are built alike.
 *
 * The word, and the id of any marked record the asker did not name themselves, may
 * come back nowhere. What is known to leak is listed by name with the part that
 * mends it (`KNOWN_LEAKS`), exactly: the list can only shrink.
 *
 * TEETH. Every read has to say the marked word to the Owner, who sees every project,
 * or the open project's word to somebody asking; one that says neither is named in
 * `SAYS_NOTHING` with the reason. And a path that names a marked record answers the
 * others 403 or 404, whatever it would have said.
 *
 * WHO MAY NOT SEE IT. Today that is a Guest, and an API key limited to another
 * project. No project can be private before 8.4b, so for a person with a role the
 * project is closed where 8.4b will read it (`ProjectAccessRepository.accessOf`):
 * that part drops {@link closeTheMarkedProject}, makes the project private with its
 * own act, and adds its people to {@link ASKERS}.
 *
 * NOT ASKED HERE: what Platform shows of the module on its own pages (the queue of
 * proposals, agents' runs, the bell, the audit log: rows 1 to 3, 7 and 8 of the
 * plan's 4.1 C), and search by meaning, which needs an index
 * (`pm-find-related.test.ts` and `pm-knowledge-index.test.ts` hold its scopes).
 */
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockSessionId = jest.fn(async (): Promise<string | null> => null);
jest.mock('@/lib/security/session-tracker', () => ({ __esModule: true, ...jest.requireActual('@/lib/security/session-tracker'), currentSessionIdOf: () => mockSessionId(), boundSessionOf: async () => ({ userSessionId: await mockSessionId(), sessionVersion: 0 }) }));
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import { ringAssigned, ringRuleHeld, ringWaitingOn, ringWebhookHeld, sendAutomationNotice } from '@/app-layer/usecases/pm/bells';
import { generateDesiredEvents } from '@/app-layer/usecases/pm/calendar-sync-run';
import { openChangeNoticeStream } from '@/app-layer/usecases/pm/change-notice-stream';
import { previewFieldsOf } from '@/app-layer/usecases/pm/chat-preview';
import { sendCompletedChecklistRecord } from '@/app-layer/usecases/pm/checklist-record-send';
import { sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { mailWorkspaceDigests } from '@/app-layer/usecases/pm/notification-digest';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { authorizeCollaboration } from '@/app-layer/usecases/pm/page-collaboration';
import { sendFiledStatusReport } from '@/app-layer/usecases/pm/status-report-send';
import { assignWorkItem, createWorkItem, setWorkItemState, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { addComment, addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { remindWorkspaceDueItems, remindWorkspaceDueReviews } from '@/app-layer/usecases/pm/work-item-due';
import { listPmMembers } from '@/app-layer/usecases/pm/work-item-views';
import { PM_AGENT_TOOLS, PM_PERSON_TOOLS } from '@/lib/modules/pm/agent-tools';
import { PM_API_KEY_SCOPES } from '@/lib/modules/pm/contract/api-keys';
import { emailChoicesFor, PREFERENCE_TYPES } from '@/lib/modules/pm/notification-preferences';
import { runInPmContext } from '@/lib/pm/db-context';
import { noticeReaches } from '@/lib/pm/live/notice-filter';
import { CHANGE_NOTICE_KINDS } from '@/lib/pm/live/notice-schema';

import { prismaTestClient } from '../helpers/db';
import { BELLS_THAT_STAY, KNOWN_LEAKS, NOTICES, NOTICES_OF_ANY_PROJECT, NUMBERS, ONLY_THE_ID, QUERIES, SAYS_NOTHING, TOOL_ARGS, TOOLS_ONLY_THE_ID, TOOLS_SAY_NOTHING } from '../helpers/pm-canary-asks';
import { CANARY_RECORDS, CANARY_RECORDS_BY_ID } from '../helpers/pm-canary-records';
import { MARK, PLAIN, PmCanaryWorld, type CanaryIds, type CanaryPerson } from '../helpers/pm-canary-world';
import { isPublicApiRow, MATRIX, type MatrixRow } from '../helpers/pm-permission-table';
import { readPdf } from '../helpers/read-pdf';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

type Handler = (req: NextRequest, args: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** Somebody who may not see the marked project. */
interface Asker {
    readonly name: string;
    readonly by: { session: CanaryPerson } | { key: true };
    /** The module shuts them out as it is today, so for them no leak waits for a later part. */
    readonly today?: true;
}
/** A Viewer holds a Member's keys to read and fewer, so asks nothing a Member does not. */
const ASKERS: readonly Asker[] = [
    { name: 'a Guest', by: { session: 'guest' }, today: true },
    { name: 'an API key limited to another project', by: { key: true }, today: true },
    { name: 'an Admin who is not in it', by: { session: 'admin' } },
    { name: 'a Member who is not in it, assigned to its items and watching them', by: { session: 'member' } },
];

interface Answer {
    readonly route: string;
    readonly at: string;
    readonly status: number;
    /** What it says of the marked project: the word, or a record's id that was not asked by. */
    readonly marked: readonly string[];
    readonly plain: boolean;
    /** Whether the path names a record of the marked project. */
    readonly ofMarked: boolean;
}

const PARAM = /\[(\w+)\]/g;

describeFn('the canary: a project nobody asking may see', () => {
    const w = new PmCanaryWorld(prisma);
    const sessions = new Map<CanaryPerson, string>();
    /** Every record of each project, by its id, with the model it is of. */
    const recordsOf = { marked: new Map<string, string>(), open: new Map<string, string>() };
    const without: string[] = [];
    let closing: jest.SpyInstance | undefined;

    /** 8.4b: `setProjectPrivate(owner, projectId)`, and this stand-in goes. */
    async function closeTheMarkedProject(): Promise<void> {
        const projects = await prisma.project.findMany({ where: { tenantId: w.tenantId }, select: { id: true }, orderBy: { id: 'asc' } });
        closing = jest.spyOn(ProjectAccessRepository, 'accessOf').mockResolvedValue({ privateIds: [w.marked.projectId!], peopleIn: new Map(), allIds: projects.map((p) => p.id) });
    }

    beforeAll(async () => {
        await w.build();
        const rows = prisma as unknown as Record<string, { findMany(args: unknown): Promise<Array<Record<string, unknown>>> }>;
        for (const [name, ids] of [['marked', w.marked], ['open', w.open]] as const) {
            const wheres = [...Object.entries(CANARY_RECORDS).map(([model, of]) => [model, of(ids.projectId!)] as const), ...Object.entries(CANARY_RECORDS_BY_ID).map(([model, of]) => [model, of(ids)] as const)];
            for (const [model, where] of wheres) {
                // guardrail-allow: n+1 — one read per model of the module, once.
                const found = await rows[model[0]!.toLowerCase() + model.slice(1)]!.findMany({ where });
                if (found.length === 0) without.push(`${model} (${name})`);
                for (const { id } of found) if (typeof id === 'string') recordsOf[name].set(id, model);
            }
        }
        for (const who of Object.keys(w.users) as CanaryPerson[]) {
            const row = await prisma.userSession.create({ data: { sessionId: `${who}-${randomUUID()}`, userId: w.users[who], expiresAt: new Date(Date.now() + 86_400_000) } });
            sessions.set(who, row.sessionId);
        }
        await closeTheMarkedProject();
    });
    afterAll(async () => {
        closing?.mockRestore();
        await w.end();
        await prisma.$disconnect();
    });

    // ─── Reading an answer ──────────────────────────────────────────────────

    function said(text: string, asked: string): { marked: string[]; plain: boolean } {
        // A search says back what was searched for: as it was, in a sentence, and in the address of the list it offers.
        const words = [...new URLSearchParams(asked.split('?')[1] ?? '').values()];
        const told = words.reduce((t, word) => t.replaceAll(JSON.stringify(word), '""').replaceAll(`“${word}”`, '').replaceAll(`=${encodeURIComponent(word)}"`, '="'), text);
        const low = told.toLowerCase();
        const named = (of: ReadonlyMap<string, string>) => [...of].filter(([id]) => told.includes(id) && !asked.includes(id));
        return {
            marked: [...(low.includes(MARK) ? [`the word: …${told.slice(Math.max(0, low.indexOf(MARK) - 60), low.indexOf(MARK) + 40)}…`] : []), ...named(recordsOf.marked).map(([, model]) => `the id of a ${model}`)],
            plain: low.includes(PLAIN) || named(recordsOf.open).length > 0,
        };
    }

    /** The addresses a route is asked at: about each project's records, and about the workspace's own that name them. */
    function addressesOf({ route }: MatrixRow): Array<{ at: string; params: Record<string, string>; ofMarked: boolean }> {
        const names = [...route.matchAll(PARAM)].map((m) => m[1]!);
        const own: CanaryIds = { pageId: w.shared.workspacePageId!, viewId: w.shared.workspaceViewId!, listId: w.shared.workspaceListId!, checklistId: w.shared.workspaceChecklistId!, reportId: w.shared.blockedReportId! };
        const out = new Map<string, { at: string; params: Record<string, string>; ofMarked: boolean }>();
        for (const [ids, word, project] of [[w.marked, MARK, w.marked], [w.open, PLAIN, w.open], [{ ...w.open, ...own }, PLAIN, w.open]] as const) {
            const all: Record<string, string> = { ...w.shared, ...ids, number: '1' };
            if (route.startsWith('pages/')) all.attachmentId = ids.pageAttachmentId!;
            if (route.startsWith('checklist-records/')) all.attachmentId = ids.evidenceId!;
            if (route === 'checklist-records/[recordId]/pdf') all.recordId = ids.finishedRecordId!;
            if (route === 'pages/[pageId]/electrical-pdf') all.pageId = ids.sketchId!;
            const params = Object.fromEntries(names.map((n) => [n, all[n] ?? `nothing-named-${n}`]));
            const at = route.replaceAll(PARAM, (_m, n: string) => params[n]!);
            const queries = QUERIES[route]?.(project, w.shared, word) ?? [''];
            for (const q of queries) out.set(`${at}?${q}`, { at: q ? `${at}?${q}` : at, params, ofMarked: names.some((n) => recordsOf.marked.has(params[n]!) || params[n] === w.marked.key) });
        }
        return [...out.values()];
    }

    /** One GET, answered by its own route: what its body says, a PDF's as its text. */
    async function get(route: string, at: string, params: Record<string, string>, headers: Record<string, string> = {}): Promise<{ status: number; head: string; body: string }> {
        const handler = ((await import(path.join(process.cwd(), 'src/app/api/t/[tenantSlug]/pm', route, 'route.ts'))) as Record<string, Handler>).GET!;
        const leave = new AbortController();
        const req = new NextRequest(`http://localhost/api/t/${w.tenantId}/pm/${at}`, { headers: { 'x-request-id': randomUUID(), ...headers }, signal: leave.signal });
        const res = await handler(req, { params: Promise.resolve({ tenantSlug: w.tenantId, ...params }) });
        const type = res.headers.get('content-type') ?? '';
        let body = '';
        if (type.includes('event-stream')) await res.body?.cancel().catch(() => undefined);
        else if (type.includes('pdf')) body = (await readPdf(new Uint8Array(await res.arrayBuffer()))).text;
        else body = Buffer.from(await res.arrayBuffer()).toString('utf8');
        leave.abort();
        return { status: res.status, head: [...res.headers.values()].join('\n'), body };
    }

    async function ask({ route }: MatrixRow, address: ReturnType<typeof addressesOf>[number], headers: Record<string, string>): Promise<Answer> {
        const { status, head, body } = await get(route, address.at, address.params, headers);
        return { route, at: address.at, status, ofMarked: address.ofMarked, ...said(`${head}\n${body}`, address.at) };
    }

    /** Whoever signs in next. */
    function signIn(who: CanaryPerson): void {
        mockSession.mockResolvedValue({ userId: w.users[who], user: { id: w.users[who] } });
        mockSessionId.mockResolvedValue(sessions.get(who)!);
    }

    /** Every GET, as one asker, or as the Owner. */
    async function readEverything(by: Asker['by']): Promise<Answer[]> {
        const key = 'key' in by;
        if (key) mockSession.mockRejectedValue(new Error('a key was not read as a key'));
        else signIn(by.session);
        const answers: Answer[] = [];
        for (const row of MATRIX) {
            // A key is let into the public API alone, and a person into the rest (pm-permission-matrix.test.ts).
            if (row.method !== 'GET' || isPublicApiRow(row) !== key) continue;
            for (const address of addressesOf(row)) answers.push(await ask(row, address, key ? { authorization: `Bearer ${w.key}` } : {}));
        }
        return answers;
    }

    // ─── The tests ──────────────────────────────────────────────────────────

    it('every model that belongs to a project has a record of both', () => {
        expect(without).toEqual([]);
    });

    it('no read says anything of it, and every read says something of a project one may see', async () => {
        const owner = await readEverything({ session: 'owner' });
        const asked: Array<{ who: Asker; answers: Answer[] }> = [];
        for (const who of ASKERS) asked.push({ who, answers: await readEverything(who.by) });
        const closed = asked.flatMap(({ who, answers }) => answers.map((a) => ({ ...a, who: who.name, today: who.today })));

        // Nobody is told, but where it is known: a relation's other end by its id, and, to those a later part shuts out, what that part mends.
        const allowed = (a: (typeof closed)[number]) => {
            const known = a.today ? undefined : KNOWN_LEAKS[a.route];
            return (known !== undefined && !known.idsAlone) || ((known !== undefined || a.route in ONLY_THE_ID) && a.marked.every((m) => m.startsWith('the id')));
        };
        const leaks = closed.filter((a) => a.marked.length > 0);
        expect(leaks.filter((a) => !allowed(a)).map((a) => `${a.who}: GET ${a.at} -> ${a.status}, ${a.marked.slice(0, 4).join(', ')}`)).toEqual([]);
        // A path that names one of its records finds nothing there.
        const opened = closed.filter((a) => a.ofMarked && a.status !== 403 && a.status !== 404);
        expect(opened.filter((a) => a.today || !KNOWN_LEAKS[a.route]?.opens).map((a) => `${a.who}: GET ${a.at} -> ${a.status}`)).toEqual([]);
        expect([...owner, ...closed].filter((a) => a.status >= 500).map((a) => `GET ${a.at} -> ${a.status}`)).toEqual([]);
        // The lists are exact.
        const leaking = new Set(leaks.map((a) => a.route));
        expect([...Object.keys(KNOWN_LEAKS), ...Object.keys(ONLY_THE_ID)].filter((r) => !leaking.has(r))).toEqual([]);
        expect(Object.keys(KNOWN_LEAKS).filter((r) => KNOWN_LEAKS[r]!.opens && !opened.some((a) => a.route === r))).toEqual([]);

        // Teeth: what each read says to somebody who may hear it.
        const speaks = new Set([...owner.filter((a) => a.marked.length > 0 || (a.ofMarked && a.status < 400)), ...closed.filter((a) => a.plain || a.marked.length > 0)].map((a) => a.route));
        const routes = [...new Set([...owner, ...closed].map((a) => a.route))];
        expect(routes.length).toBeGreaterThan(180);
        expect(routes.filter((r) => !speaks.has(r) && !(r in SAYS_NOTHING)).map((r) => `${r}: ${owner.concat(closed).filter((a) => a.route === r).slice(0, 3).map((a) => a.status).join()}`)).toEqual([]);
        expect(Object.keys(SAYS_NOTHING).filter((r) => speaks.has(r) || !routes.includes(r))).toEqual([]);
    });

    it('numbers leave it out: whoever is shut out counts half of what the Owner counts', async () => {
        const [counted, half]: [Record<string, number>, Record<string, number>] = [{}, {}];
        for (const [route, at, number] of NUMBERS) {
            const params = route.includes('[') ? w.shared : {};
            const read = async (who: CanaryPerson) => {
                signIn(who);
                const { status, body } = await get(route, at(w.shared), params);
                return status === 200 ? number(JSON.parse(body) as never) : Number.NaN;
            };
            const [all, one] = [await read('owner'), await read('member')];
            expect(all).toBeGreaterThan(0);
            counted[`${route} ${at(w.shared)}`] = one;
            half[`${route} ${at(w.shared)}`] = all / 2;
        }
        expect(counted).toEqual(half);
    });

    it('no tool of an agent or of the assistant says anything of it', async () => {
        const key = { ...w.as('owner'), apiKeyId: w.keyId, apiKeyScopes: [...PM_API_KEY_SCOPES], apiKeyModuleLimits: { PM: { projectIds: [w.open.projectId!] } } } as RequestContext;
        const callers: ReadonlyArray<readonly [name: string, ctx: () => RequestContext]> = [
            ...(['guest', 'admin', 'member'] as const).map((who) => [who, () => w.as(who)] as const),
            ['a limited key', () => key],
            ['an agent with a limited key', () => ({ ...key, agentId: w.shared.agentId }) as RequestContext],
        ];
        const tools = [...PM_AGENT_TOOLS, ...PM_PERSON_TOOLS];
        expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(TOOL_ARGS).sort());

        const leaks: string[] = [];
        const speaks = new Set<string>();
        for (const [caller, ctx] of callers)
            for (const tool of tools)
                for (const [ids, word] of [[w.marked, MARK], [w.open, PLAIN]] as const)
                    for (const args of TOOL_ARGS[tool.name]!(ids, w.shared, word)) {
                        // A refusal is an answer too: its words are the caller's to read.
                        const answer = await Promise.resolve(tool.run(ctx(), tool.argsSchema.parse(args))).then((out) => JSON.stringify(out), (err: unknown) => (err instanceof Error ? err.message : String(err)));
                        const { marked, plain } = said(answer, `${tool.name}?${new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)])).toString()}`);
                        if (marked.some((m) => !(tool.name in TOOLS_ONLY_THE_ID && m.startsWith('the id')))) leaks.push(`${caller}: ${tool.name} ${JSON.stringify(args)}: ${marked.slice(0, 3).join(', ')}`);
                        if (plain) speaks.add(tool.name);
                    }
        expect(leaks).toEqual([]);
        expect(tools.map((t) => t.name).filter((name) => speaks.has(name) === name in TOOLS_SAY_NOTHING)).toEqual([]);
    });

    it('no live notice of it reaches them, but the kinds that name no project', async () => {
        const viewers = await Promise.all((['admin', 'member', 'viewer'] as const).map(async (who) => (await openChangeNoticeStream(w.as(who), sessions.get(who)!)).viewer));
        const kinds = CHANGE_NOTICE_KINDS.filter((kind) => NOTICES[kind] !== null);
        const heard = (ids: CanaryIds) => kinds.filter((kind) => viewers.some((viewer) => noticeReaches(NOTICES[kind]!(ids, w.shared), viewer)));
        expect(heard(w.marked)).toEqual(kinds.filter((kind) => (NOTICES_OF_ANY_PROJECT as readonly string[]).includes(kind)));
        expect(heard(w.open)).toEqual(kinds);
    });

    it('nothing of it leaves by the other doors: a calendar, a preview in Slack, the editing of a page', async () => {
        const member = w.as('member');
        const { events } = await generateDesiredEvents(member, w.tenantId);
        const previews = await previewFieldsOf(member, w.tenantId, 'en', [w.marked.workItemId!, w.open.workItemId!]);
        expect(said(JSON.stringify([events, [...previews]]), '')).toEqual({ marked: [], plain: true });
        expect([events.some((e) => JSON.stringify(e).toLowerCase().includes(PLAIN)), [...previews.keys()]]).toEqual([true, [w.open.workItemId]]);
        // Live editing asks as the room opens and again every 45 seconds.
        const room = (pageId: string) => authorizeCollaboration({ tenantId: w.tenantId, userId: member.userId, pageId, userSessionId: sessions.get('member')!, sessionVersion: 0, access: 'write', issuedAt: Date.now() });
        expect(await room(w.marked.pageId!)).toEqual({ ok: false, reason: 'PAGE' });
        expect(await room(w.open.pageId!)).toEqual({ ok: true, access: 'write', displayName: 'The member' });
    });

    it('nobody shut out is told of it: bells, emails, reminders and the daily digest', async () => {
        const [owner, job] = [w.as('owner'), await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-canary' })];
        const shutOut = (['admin', 'member', 'viewer', 'guest'] as const).map((who) => ({ who, userId: w.users[who], email: `${who}-${w.tenantId}@example.com` }));
        const { admin, member } = w.users;
        await prisma.notification.deleteMany({ where: { tenantId: w.tenantId, type: { in: [...BELLS_THAT_STAY] } } });
        const since = new Date();

        for (const [ids, word] of [[w.marked, MARK], [w.open, PLAIN]] as const) {
            const { workItemId, partId, projectId } = ids as Record<string, string>;
            await addComment(owner, workItemId!, { body: w.telling(`${word} news`, member) } as never);
            await addPageComment(owner, ids.pageId!, { body: w.telling(`${word} page news`, member) } as never);
            await setWorkItemState(owner, partId!, { stateId: w.shared.startedStateId! });
            await sendIntakeRequest(owner, ids.formId!, { title: `${word} new request`, body: 'Please', answers: {} });
            await sendCompletedChecklistRecord(job, ids.finishedRecordId!);
            await sendFiledStatusReport(job, ids.reportId!);
            await runInPmContext(job, async (db) => {
                ringRuleHeld(db, job, { id: ids.ruleId!, name: `${word} rule`, projectId: projectId!, version: 1 }, 'SETTING_GONE', null);
                ringWebhookHeld(db, job, { id: ids.webhookId!, name: `${word} webhook`, urlHost: 'site.example.com', projectId: projectId! }, 'REPEATED_FAILURES', since);
                ringAssigned(db, owner, partId!, member);
                ringWaitingOn(db, owner, partId!, admin);
                await sendAutomationNotice(db, job, {
                    rule: `${word} rule`, executionId: ids.executionId!, words: `${word} words`, userIds: [member], recipientListIds: [ids.listId!],
                    about: { what: 'workItem', id: workItemId!, path: `/pm/work-items/${workItemId}`, projectId: projectId!, may: (p) => p.pm_work_items.view },
                });
            });
        }
        // Today's window was rung as the items were made, so tomorrow's is asked.
        await remindWorkspaceDueItems(job, new Date(since.getTime() + 86_400_000));
        await remindWorkspaceDueReviews(job);
        // The digest last, with every kind that can be mailed daily: it reads the bells above and those of before the project closed.
        await prisma.pmNotificationPreference.createMany({
            data: shutOut.flatMap(({ userId }) => PREFERENCE_TYPES.filter((type) => emailChoicesFor(type).includes('DAILY')).map((type) => ({ tenantId: w.tenantId, userId, type, inApp: true, emailDelivery: 'DAILY' as const }))),
        });
        await mailWorkspaceDigests(job);

        const told: Array<{ who: string; how: string; text: string }> = [];
        for (const { who, userId, email } of shutOut) {
            const bells = await prisma.notification.findMany({ where: { tenantId: w.tenantId, userId, createdAt: { gte: since } } });
            const mails = await prisma.notificationOutbox.findMany({ where: { tenantId: w.tenantId, toEmail: email, createdAt: { gte: since } } });
            told.push(...bells.map((b) => ({ who, how: `bell ${b.type}`, text: [b.title, b.message, b.linkUrl].join('\n') })), ...mails.map((m) => ({ who, how: `mail ${m.type}`, text: [m.subject, m.bodyText, m.bodyHtml, m.replyTo].join('\n') })));
        }
        const read = told.map((t) => ({ ...t, ...said(t.text, '') }));
        expect(read.filter((t) => t.marked.length > 0).map((t) => `${t.who}: ${t.how}: ${t.marked.slice(0, 3).join(', ')}`)).toEqual([]);
        // The same acts told them of the open project, and told the Owner of the marked one: they see it, manage rules and webhooks, and completed its record.
        expect([...new Set(read.filter((t) => t.plain).map((t) => t.how))].sort()).toEqual([
            'bell PM_AUTOMATION_NOTICE', 'bell PM_AUTOMATION_RULE_HELD', 'bell PM_CHECKLIST_RECORD_COMPLETED', 'bell PM_INTAKE_REQUEST_RECEIVED', 'bell PM_PAGE_MENTIONED', 'bell PM_STATUS_REPORT_FILED', 'bell PM_WEBHOOK_HELD',
            'bell PM_WORK_ITEM_ASSIGNED', 'bell PM_WORK_ITEM_DUE', 'bell PM_WORK_ITEM_MENTIONED', 'bell PM_WORK_ITEM_REVIEW_DUE', 'bell PM_WORK_ITEM_WAITING_ON', 'bell PM_WORK_ITEM_WATCH_UPDATE',
            'mail PM_CHECKLIST_RECORD_COMPLETED', 'mail PM_NOTIFICATION_DIGEST', 'mail PM_PAGE_MENTIONED', 'mail PM_STATUS_REPORT_FILED', 'mail PM_WORK_ITEM_ASSIGNED', 'mail PM_WORK_ITEM_MENTIONED', 'mail PM_WORK_ITEM_WAITING_ON',
        ]);
        const owned = await prisma.notification.findMany({ where: { tenantId: w.tenantId, userId: w.users.owner, createdAt: { gte: since } } });
        expect([...new Set(owned.filter((b) => said([b.title, b.message, b.linkUrl].join('\n'), '').marked.length > 0).map((b) => b.type))].sort()).toEqual(['PM_AUTOMATION_RULE_HELD', 'PM_CHECKLIST_RECORD_COMPLETED', 'PM_WEBHOOK_HELD']);
    });

    it('nobody shut out can be put to work in it, and it lists nobody else', async () => {
        const owner = w.as('owner');
        const { admin, member, viewer, guest } = w.users;
        const make = (projectId: string | undefined, over: Record<string, unknown>) => createWorkItem(owner, { projectId, typeId: w.typeId, title: 'Work for somebody', customFields: { [w.marked.fieldId!]: 'x' }, ...over } as never);
        const item = (await make(w.marked.projectId, {})).id;
        for (const userId of [admin, member, viewer, guest]) {
            const refused = await Promise.allSettled([make(w.marked.projectId, { assigneeId: userId }), assignWorkItem(owner, item, { assigneeId: userId }), setWorkItemWaitingOn(owner, item, { userId }), addWatcher(owner, item, userId)]);
            expect(refused.map((r) => r.status === 'rejected' && (r.reason as { status?: number }).status)).toEqual([400, 400, 400, 400]);
        }
        await expect(assignWorkItem(owner, item, { assigneeId: w.users.owner })).resolves.toMatchObject({ assigneeId: w.users.owner });
        const names = async (projectId: string | undefined) => (await listPmMembers(owner, projectId === undefined ? {} : { projectId })).map((m) => m.id).sort();
        expect(await names(w.marked.projectId)).toEqual([w.users.owner]);
        expect(await names(w.open.projectId)).toEqual([w.users.owner, admin, member, viewer].sort());
        expect(await names(undefined)).toEqual(await names(w.open.projectId));
        // Whoever may not see the project may not ask for its people either.
        await expect(listPmMembers(w.as('member'), { projectId: w.marked.projectId! })).rejects.toMatchObject({ status: 404 });
    });
});
