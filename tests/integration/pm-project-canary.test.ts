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
 *   - what writes to people (bells, emails, the reminders, the daily digest) is made
 *     to speak of both projects by the Owner and by the jobs;
 *   - and the Platform's own pages that show something of a module (8.4c): the queue
 *     of what agents proposed, the runs of agents, the AI decision log, the bell and
 *     the audit log. Their readers need a role in the workspace and none in the
 *     module, so there the Member and the insider are given the Admin's.
 *
 * Numbers hold no word, so those are compared: the two projects are built alike.
 *
 * The word, and the id of any marked record the asker did not name themselves, may
 * come back nowhere, but where a list of `pm-canary-asks.ts` names the answer.
 *
 * TEETH. Every read has to say the marked word to the Owner, who sees every project,
 * or the open project's word to somebody asking; one that says neither is named in
 * `SAYS_NOTHING` with the reason. And a path that names a marked record answers the
 * others 403 or 404, whatever it would have said.
 *
 * WHO MAY NOT SEE IT. A guest of the open project (8.4f), who besides is told nothing
 * of the workspace: `WORDS_OF_THE_WORKSPACE`; since the project is private (8.4b) everybody of the
 * module who is not in it, but its Owners; and an API key, whether it is limited to
 * another project or to none. Somebody who IS in it asks too, and has to be told of
 * it wherever they are told of the open one.
 *
 * NOT ASKED HERE: search by meaning, which needs an index (`pm-find-related.test.ts`
 * and `pm-knowledge-index.test.ts` hold its scopes), and what the audit log holds from
 * before a project was private, which nothing can change: the marked one is private
 * before its first record, and only later loses its people.
 */
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockSessionId = jest.fn(async (): Promise<string | null> => null);
jest.mock('@/lib/security/session-tracker', () => ({ __esModule: true, ...jest.requireActual('@/lib/security/session-tracker'), currentSessionIdOf: () => mockSessionId(), boundSessionOf: async () => ({ userSessionId: await mockSessionId(), sessionVersion: 0 }) }));
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));
/** The path a page is rendered at, as the edge stamps it (`PATHNAME_HEADER`): what a guest's page is judged by. */
let mockPath = '';
jest.mock('next/headers', () => ({ ...jest.requireActual('next/headers'), headers: async () => new Headers({ 'x-inflect-pathname': mockPath }) }));

import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import { listSampleAuditsForReview } from '@/app-layer/usecases/agent-proposal-sample-audit';
import { approveAgentProposal, bulkRejectAgentProposals, countAgentProposalsAwaitingReview, getAgentProposal, listAgentProposals, listQuarantinedAgentProposals, rejectAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { listRunCodeFiles } from '@/app-layer/usecases/agent-run-code';
import { readAiDecisionPage } from '@/app-layer/usecases/ai-decision-log';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { listAuditLogPage } from '@/app-layer/usecases/auditLog';
import { UNSAID } from '@/app-layer/usecases/pm/audit-words';
import { finishBellsOfProject } from '@/app-layer/usecases/pm/bell-projects';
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
import { abortWorkflowRun, resumeWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { PM_AGENT_TOOLS, PM_PERSON_TOOLS } from '@/lib/modules/pm/agent-tools';
import { PM_API_KEY_SCOPES } from '@/lib/modules/pm/contract/api-keys';
import { PM_GUEST_PAGES } from '@/lib/modules/pm/contract/guest-routes';
import { emailChoicesFor, PREFERENCE_TYPES } from '@/lib/modules/pm/notification-preferences';
import { runInPmContext } from '@/lib/pm/db-context';
import { noticeReaches } from '@/lib/pm/live/notice-filter';
import { CHANGE_NOTICE_KINDS } from '@/lib/pm/live/notice-schema';
import { projectChecklistRecordsPageContext, recordPageContext } from '@/lib/pm/server/checklist-pages.server';
import { inboxPageContext, notificationPreferencesPageContext } from '@/lib/pm/server/inbox-pages.server';
import { milestonePageContext, milestonesPageContext } from '@/lib/pm/server/milestone-pages.server';
import { pagePageContext, pageTreePageContext } from '@/lib/pm/server/page-pages.server';
import { statusReportsPageContext } from '@/lib/pm/server/status-report-pages.server';
import { pmWorkItemPageContext } from '@/lib/pm/server/work-item-pages.server';

import { prismaTestClient } from '../helpers/db';
import { NOTICES, NOTICES_OF_ANY_PROJECT, NUMBERS, ONLY_THE_ID, QUERIES, SAYS_NOTHING, TOOL_ARGS, TOOLS_ONLY_THE_ID, TOOLS_SAY_NOTHING, type OnlyTheId } from '../helpers/pm-canary-asks';
import { CANARY_RECORDS, CANARY_RECORDS_BY_ID } from '../helpers/pm-canary-records';
import { MARK, MARK_PREFIX, PLAIN, PmCanaryWorld, type CanaryIds, type CanaryPerson } from '../helpers/pm-canary-world';
import { isGuestCall, isPublicApiRow, MATRIX, type MatrixRow } from '../helpers/pm-permission-table';
import { readPdf } from '../helpers/read-pdf';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

type Handler = (req: NextRequest, args: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** Somebody who may not see the marked project. */
interface Asker {
    readonly name: string;
    readonly by: { session: CanaryPerson } | { key: 'key' | 'wholeKey' };
}
/** A Viewer holds a Member's keys to read and fewer, so asks nothing a Member does not. */
const ASKERS: readonly Asker[] = [
    { name: 'a guest of the open project', by: { session: 'guest' } },
    { name: 'an API key limited to another project', by: { key: 'key' } },
    { name: 'an API key limited to no project', by: { key: 'wholeKey' } },
    { name: 'an Admin who is not in it', by: { session: 'admin' } },
    { name: 'a Member who is not in it, assigned to its items and watching them', by: { session: 'member' } },
];

/** Kinds of a live notice about a project that a guest of it does not hear: what stands behind each is closed to them. */
const CLOSED_TO_A_GUEST = ['cycle', 'savedView', 'automationRule'] as const;
/** What the workspace says of itself, beside its projects: people's addresses, and its own records by the words or the ids they go by. */
const WORDS_OF_THE_WORKSPACE = (w: PmCanaryWorld): readonly string[] => [
    '@example.com', 'Finish the season', 'Outdoor works', 'Everybody', 'Helper',
    ...['goalId', 'initiativeId', 'cycleId', 'workspaceListId', 'agentId', 'workspacePageId', 'workspaceViewId'].map((name) => w.shared[name]!),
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

    beforeAll(async () => {
        await w.build();
        await w.makePrivate();
        await w.withDeletedProjects();
        const rows = prisma as unknown as Record<string, { findMany(args: unknown): Promise<Array<Record<string, unknown>>> }>;
        for (const [name, ids] of [['marked', w.marked], ['open', w.open]] as const) {
            const wheres = [...Object.entries(CANARY_RECORDS).map(([model, of]) => [model, of(ids.projectId!)] as const), ...Object.entries(CANARY_RECORDS_BY_ID).map(([model, of]) => [model, of(ids)] as const)];
            for (const [model, where] of wheres) {
                // guardrail-allow: n+1 — one read per model of the module, once.
                const found = await rows[model[0]!.toLowerCase() + model.slice(1)]!.findMany({ where });
                if (found.length === 0) without.push(`${model} (${name})`);
                for (const { id } of found) if (typeof id === 'string') recordsOf[name].set(id, model);
            }
            // The Platform's own rows about it: a run, what it decided and what it proposed.
            for (const [id, model] of [['runId', 'WorkflowRun'], ['decisionId', 'AiDecisionLog'], ['commentProposalId', 'AgentProposal'], ['riskProposalId', 'AgentProposal']] as const) recordsOf[name].set(ids[id]!, model);
        }
        for (const who of Object.keys(w.users) as CanaryPerson[]) {
            const row = await prisma.userSession.create({ data: { sessionId: `${who}-${randomUUID()}`, userId: w.users[who], expiresAt: new Date(Date.now() + 86_400_000) } });
            sessions.set(who, row.sessionId);
        }
    });
    afterAll(async () => {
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

    /** Whether that is no more than the id of a record the list lets it name. */
    const onlyTheId = (may: OnlyTheId | undefined, marked: readonly string[]) => may !== undefined && marked.every((m) => may.of.some((model) => m === `the id of a ${model}`));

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
            if (route === 'pages/[pageId]/canvas/export') all.pageId = ids.sketchId!;
            if (route === 'pages/[pageId]/electrical-pdf') all.pageId = ids.sketchId!;
            if (route.startsWith('projects/[projectId]/guests/')) all.userId = w.users.guest;
            const params = Object.fromEntries(names.map((n) => [n, all[n] ?? `nothing-named-${n}`]));
            const at = route.replaceAll(PARAM, (_m, n: string) => params[n]!);
            const queries = QUERIES[route]?.(project, w.shared, word) ?? [''];
            for (const q of queries) out.set(`${at}?${q}`, { at: q ? `${at}?${q}` : at, params, ofMarked: names.some((n) => recordsOf.marked.has(params[n]!) || params[n] === w.marked.key) });
        }
        return [...out.values()];
    }

    /** One GET, answered by its own route: what its body says, a PDF's as its text. A route of the Platform's is named from the module's (`../agent-runs`). */
    async function get(route: string, at: string, params: Record<string, string>, headers: Record<string, string> = {}): Promise<{ status: number; head: string; body: string }> {
        const handler = ((await import(path.join(process.cwd(), 'src/app/api/t/[tenantSlug]/pm', route, 'route.ts'))) as Record<string, Handler>).GET!;
        const leave = new AbortController();
        const req = new NextRequest(`http://localhost/api/t/${w.tenantId}/pm/${at}`, { headers: { 'x-request-id': randomUUID(), ...headers }, signal: leave.signal });
        const res = await handler(req, { params: Promise.resolve({ tenantSlug: w.tenantId, ...params }) });
        const type = res.headers.get('content-type') ?? '';
        let body = '';
        if (type.includes('event-stream')) body = await begun(res);
        else if (type.includes('pdf')) body = (await readPdf(new Uint8Array(await res.arrayBuffer()))).text;
        else body = Buffer.from(await res.arrayBuffer()).toString('utf8');
        leave.abort();
        return { status: res.status, head: [...res.headers.values()].join('\n'), body };
    }

    /** What a stream says at once, before it waits for something to happen. */
    async function begun(res: Response): Promise<string> {
        const reader = res.body!.getReader();
        let text = '';
        for (;;) {
            const next = await Promise.race([reader.read(), new Promise<null>((stop) => { setTimeout(() => stop(null), 100); })]);
            if (next === null || next.done) break;
            text += Buffer.from(next.value).toString('utf8');
        }
        await reader.cancel().catch(() => undefined);
        return text;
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
            for (const address of addressesOf(row)) answers.push(await ask(row, address, 'key' in by ? { authorization: `Bearer ${w[by.key]}` } : {}));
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
        const closed = asked.flatMap(({ who, answers }) => answers.map((a) => ({ ...a, who: who.name })));

        // Nobody is told, but of a record that may be named by its id.
        const leaks = closed.filter((a) => a.marked.length > 0);
        expect(leaks.filter((a) => !onlyTheId(ONLY_THE_ID[a.route], a.marked)).map((a) => `${a.who}: GET ${a.at} -> ${a.status}, ${a.marked.slice(0, 4).join(', ')}`)).toEqual([]);
        // A path that names one of its records finds nothing there.
        const opened = closed.filter((a) => a.ofMarked && a.status !== 403 && a.status !== 404);
        expect(opened.map((a) => `${a.who}: GET ${a.at} -> ${a.status}`)).toEqual([]);
        expect([...owner, ...closed].filter((a) => a.status >= 500).map((a) => `GET ${a.at} -> ${a.status}`)).toEqual([]);
        // The list is exact.
        const leaking = new Set(leaks.map((a) => a.route));
        expect(Object.keys(ONLY_THE_ID).filter((r) => !leaking.has(r))).toEqual([]);

        // Teeth: what each read says to somebody who may hear it.
        const speaks = new Set([...owner.filter((a) => a.marked.length > 0 || (a.ofMarked && a.status < 400)), ...closed.filter((a) => a.plain || a.marked.length > 0)].map((a) => a.route));
        const routes = [...new Set([...owner, ...closed].map((a) => a.route))];
        expect(routes.length).toBeGreaterThan(180);
        expect(routes.filter((r) => !speaks.has(r) && !(r in SAYS_NOTHING)).map((r) => `${r}: ${owner.concat(closed).filter((a) => a.route === r).slice(0, 3).map((a) => a.status).join()}`)).toEqual([]);
        expect(Object.keys(SAYS_NOTHING).filter((r) => speaks.has(r) || !routes.includes(r))).toEqual([]);
    });

    it('somebody who is in it is told of it wherever they are told of the open project', async () => {
        const answers = await readEverything({ session: 'insider' });
        const told = (of: (a: Answer) => boolean) => new Set(answers.filter(of).map((a) => a.route));
        const [marked, plain] = [told((a) => a.marked.length > 0 || (a.ofMarked && a.status < 400)), told((a) => a.plain)];
        expect(plain.size).toBeGreaterThan(80);
        expect([...plain].filter((r) => !marked.has(r))).toEqual([]);
        expect(answers.filter((a) => a.ofMarked && a.status === 404 && plain.has(a.route)).map((a) => a.at)).toEqual([]);
    });

    it('a guest is told everything the insider is of the open project, where the list lets them ask, and nothing of the workspace', async () => {
        const [guest, insider] = [await readEverything({ session: 'guest' }), await readEverything({ session: 'insider' })];
        // The list and no other route; a route of the list may still say 404 of what is not theirs, and 403 where it does to the
        // insider (a download's made-up token). One of its filters is closed: a goal is the workspace's.
        const shut = new Set(insider.filter((a) => a.status === 403).map((a) => a.at));
        const otherwise = guest.filter((a) => (isGuestCall({ method: 'GET', route: a.route }) ? a.status === 403 && !shut.has(a.at) : a.status !== 403)).map((a) => `GET ${a.at} -> ${a.status}`);
        expect(otherwise.filter((said) => !said.startsWith('GET work-items?goalId='))).toEqual([]);
        // Of the open project's own records: the insider also reads of it at the end of a link from the marked one, which is not there for a guest.
        const told = (answers: readonly Answer[]) => new Set(answers.filter((a) => a.plain && !a.ofMarked && ![w.marked.projectId!, 'goalId='].some((not) => a.at.includes(not)) && isGuestCall({ method: 'GET', route: a.route })).map((a) => a.at));
        const [theirs, all] = [told(guest), told(insider)];
        expect(all.size).toBeGreaterThan(40);
        expect([...all].filter((at) => !theirs.has(at)).map((at) => `${at} -> ${guest.find((a) => a.at === at)?.status}`)).toEqual([]);

        // Nothing of the workspace: read again for the words, since an answer keeps the project's alone.
        signIn('guest');
        const heard: string[] = [];
        for (const row of MATRIX) {
            if (row.method !== 'GET' || isPublicApiRow(row) || !isGuestCall(row)) continue;
            for (const { at, params } of addressesOf(row)) {
                const { head, body } = await get(row.route, at, params);
                // An id somebody asks by comes back with "not there".
                for (const word of WORDS_OF_THE_WORKSPACE(w)) if (!at.includes(word) && `${head}\n${body}`.includes(word)) heard.push(`GET ${at}: ${word}`);
            }
        }
        expect(heard).toEqual([]);
        // The same of the pages they may open: what each is given to draw.
        const { key, milestoneId, reportId, pageId, recordId } = w.open as Record<string, string>;
        const [slug, prefix] = [w.tenantId, key!.split('-')[0]!];
        const drawn: Record<string, [string, () => Promise<unknown>]> = {
            projects: ['projects', () => pmWorkItemPageContext(slug)],
            'work-items': ['work-items', () => pmWorkItemPageContext(slug)],
            'work-items/[workItemKey]': [`work-items/${key}`, async () => [await pmWorkItemPageContext(slug), key]],
            'projects/[projectKey]': [`projects/${prefix}`, () => pmWorkItemPageContext(slug, { projectKeyPrefix: prefix })],
            'projects/[projectKey]/milestones': [`projects/${prefix}/milestones`, () => milestonesPageContext(slug, prefix)],
            'projects/[projectKey]/milestones/[milestoneId]': [`projects/${prefix}/milestones/${milestoneId}`, () => milestonePageContext(slug, prefix, milestoneId!)],
            'projects/[projectKey]/pages': [`projects/${prefix}/pages`, () => pageTreePageContext(slug, prefix, 'All')],
            'projects/[projectKey]/checklists/records': [`projects/${prefix}/checklists/records`, () => projectChecklistRecordsPageContext(slug, prefix)],
            'projects/[projectKey]/status/reports': [`projects/${prefix}/status/reports`, () => statusReportsPageContext(slug, prefix)],
            'projects/[projectKey]/status/reports/[reportId]': [`projects/${prefix}/status/reports/${reportId}`, () => statusReportsPageContext(slug, prefix, reportId)],
            'pages/[pageId]': [`pages/${pageId}`, () => pagePageContext(slug, pageId!, 'All')],
            'checklists/records/[recordId]': [`checklists/records/${recordId}`, () => recordPageContext(slug, recordId!)],
            inbox: ['inbox', () => inboxPageContext(slug, undefined)],
            'inbox/notification-preferences': ['inbox/notification-preferences', () => notificationPreferencesPageContext(slug)],
        };
        /** About the reader themselves: these name no project, and what the Inbox lists is one of the reads above. */
        const ofThemselves = ['inbox', 'inbox/notification-preferences'];
        expect(Object.keys(drawn).sort()).toEqual(Object.keys(PM_GUEST_PAGES).sort());
        for (const [page, [at, read]] of Object.entries(drawn)) {
            mockPath = `/t/${slug}/pm/${at}`;
            // The caller's own context stays on the server.
            const given = JSON.stringify(await read(), (name, value: unknown) => (name === 'ctx' ? undefined : value));
            expect({ page, marked: said(given, at).marked, workspace: WORDS_OF_THE_WORKSPACE(w).filter((word) => given.includes(word)), plain: said(given, at).plain }).toEqual({ page, marked: [], workspace: [], plain: !ofThemselves.includes(page) });
        }
        // A page that is not theirs has no context at all: they are sent to their projects.
        mockPath = `/t/${slug}/pm/goals`;
        await expect(pmWorkItemPageContext(slug)).rejects.toThrow('NEXT_REDIRECT');
        // Teeth: each of those words is said to a Member by some read.
        signIn('member');
        const lists = ['members', 'goals', 'initiatives', 'recipient-lists', 'delegates', 'views', 'pages?scope=workspace', 'cycles'].map(async (at) => get(at.split('?')[0]!, at, {}));
        // An agent is named on the item it works on.
        const { waitsId } = w.open as Record<string, string>;
        const said_ = (await Promise.all([...lists, get('work-items/[workItemId]', `work-items/${waitsId}`, { workItemId: waitsId! })])).map((a) => a.body).join('\n');
        expect(WORDS_OF_THE_WORKSPACE(w).filter((word) => !said_.includes(word))).toEqual([]);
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
            expect(await read('insider')).toBe(all);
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
                        if (marked.length > 0 && !onlyTheId(TOOLS_ONLY_THE_ID[tool.name], marked)) leaks.push(`${caller}: ${tool.name} ${JSON.stringify(args)}: ${marked.slice(0, 3).join(', ')}`);
                        if (plain) speaks.add(tool.name);
                    }
        expect(leaks).toEqual([]);
        expect(tools.map((t) => t.name).filter((name) => speaks.has(name) === name in TOOLS_SAY_NOTHING)).toEqual([]);
    });

    it('no live notice of it reaches them, but the kinds that name no project', async () => {
        const viewers = await Promise.all((['admin', 'member', 'viewer', 'guest'] as const).map(async (who) => (await openChangeNoticeStream(w.as(who), sessions.get(who)!)).viewer));
        const kinds = CHANGE_NOTICE_KINDS.filter((kind) => NOTICES[kind] !== null);
        const heard = (ids: CanaryIds) => kinds.filter((kind) => viewers.some((viewer) => noticeReaches(NOTICES[kind]!(ids, w.shared), viewer)));
        expect(heard(w.marked)).toEqual(kinds.filter((kind) => (NOTICES_OF_ANY_PROJECT as readonly string[]).includes(kind)));
        expect(heard(w.open)).toEqual(kinds);
        // A guest hears of the open project only what they may read of it, and of nothing that is the workspace's.
        const guest = viewers.at(-1)!;
        expect(kinds.filter((kind) => noticeReaches(NOTICES[kind]!(w.open, w.shared), guest))).toEqual(kinds.filter((kind) => !(CLOSED_TO_A_GUEST as readonly string[]).includes(kind)));
        expect(noticeReaches({ kind: 'pageTree' }, guest)).toBe(false);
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
        const names = async (projectId: string | undefined) => (await listPmMembers(owner, projectId === undefined ? {} : { projectId: [projectId] })).map((m) => m.id).sort();
        expect(await names(w.marked.projectId)).toEqual([w.users.owner, w.users.insider].sort());
        expect(await names(w.open.projectId)).toEqual([w.users.owner, w.users.insider, admin, member, viewer, guest].sort());
        // A guest is offered for their project alone, never for one that is not named.
        expect(await names(undefined)).toEqual([w.users.owner, w.users.insider, admin, member, viewer].sort());
        // Whoever may not see the project may not ask for its people either.
        await expect(listPmMembers(w.as('member'), { projectId: [w.marked.projectId!] })).rejects.toMatchObject({ status: 404 });
    });

    // ─── The Platform's own pages (8.4c) ────────────────────────────────────

    /** Who opens them: the workspace's Admin role, whatever theirs is in the module. */
    const ADMINS = ['admin', 'member', 'insider'] as const;
    const asAdmin = (who: CanaryPerson) => w.as(who, who === 'owner' ? 'OWNER' : 'ADMIN');
    /** What each route shows a person of a module, with the ids it is asked by. */
    const PLATFORM: ReadonlyArray<readonly [route: string, asked?: (ids: CanaryIds) => string]> = [
        ['../agent-proposals'],
        ['../agent-proposals/sample-audits'],
        ['../agent-runs'],
        ['../agent-runs/[id]', (ids) => ids.runId!],
        ['../agent-runs/[id]/steps', (ids) => ids.runId!],
        ['../agent-runs/[id]/checkpoint', (ids) => ids.runId!],
        ['../agent-runs/[id]/decisions', (ids) => ids.runId!],
        ['../agent-runs/[id]/stream', (ids) => ids.runId!],
        ['../notifications'],
    ];
    /** What is read on a page and by no route: the same readers the pages call. */
    const PAGES: Readonly<Record<string, (ctx: RequestContext, ids: CanaryIds) => Promise<unknown>>> = {
        'the queue, as it is reviewed': async (ctx) => {
            const rows = await listAgentProposals(ctx);
            // The page sends no browser the stored payload, only what the review makes of it for this reader.
            return [rows.map(({ payloadJson: _kept, ...row }) => row), [...(await buildProposalDiffs(ctx, rows))]];
        },
        'a proposal': (ctx, ids) => getAgentProposal(ctx, ids.commentProposalId!),
        'what a run proposed for a register': (ctx, ids) => getAgentProposal(ctx, ids.riskProposalId!),
        'the files of a run': async (ctx, ids) => [ids.runId, await listRunCodeFiles(ctx, ids.runId!)],
        // Printed whole there, so its payload is read here too.
        'the quarantine': listQuarantinedAgentProposals,
        'the second look': listSampleAuditsForReview,
        'the AI decision log': readAiDecisionPage,
    };
    const OF_ONE = ['a proposal', 'what a run proposed for a register', 'the files of a run'];

    interface Shown { readonly page: string; readonly status: number; readonly marked: readonly string[]; readonly plain: boolean; readonly ofMarked: boolean }

    /** Every page of the Platform, as somebody signed in with the workspace's Admin role (the Owner with theirs), or as a key. */
    async function readPlatform(who: CanaryPerson | { key: string }): Promise<Shown[]> {
        const shown: Shown[] = [];
        if (typeof who === 'string') signIn(who);
        else mockSession.mockRejectedValue(new Error('a key was not read as a key'));
        for (const [route, asked] of PLATFORM)
            for (const [ids, ofMarked] of asked ? ([[w.marked, true], [w.open, false]] as const) : ([[w.open, false]] as const)) {
                const id = asked?.(ids) ?? '';
                const at = route.replace('[id]', id);
                const { status, body } = await get(route, at, id ? { id } : {}, typeof who === 'string' ? {} : { authorization: `Bearer ${who.key}` });
                shown.push({ page: route, status, ofMarked, ...said(body, at) });
            }
        if (typeof who !== 'string') return shown;
        for (const [page, read] of Object.entries(PAGES))
            for (const [ids, ofMarked] of OF_ONE.includes(page) ? ([[w.marked, true], [w.open, false]] as const) : ([[w.open, false]] as const)) {
                const answer = await read(asAdmin(who), ids).then((out) => ({ status: 200, body: JSON.stringify(out) }), (err: { status?: number }) => ({ status: err.status ?? 500, body: String(err) }));
                shown.push({ page, status: answer.status, ofMarked, ...said(answer.body, '') });
            }
        return shown;
    }

    describe("the Platform's pages", () => {
        let platformKey = '';
        beforeAll(async () => {
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: { in: ADMINS.map((who) => w.users[who]) } }, data: { role: 'ADMIN' } });
            platformKey = (await createApiKey(w.as('owner'), { name: 'canary of the workspace', scopes: ['*', ...PM_API_KEY_SCOPES], moduleLimits: { PM: { projectIds: null } } } as never)).plaintext;
            for (const [ids, word] of [[w.marked, MARK], [w.open, PLAIN]] as const) {
                await prisma.agentProposalSampleAudit.create({ data: { tenantId: w.tenantId, proposalId: ids.commentProposalId!, samplingEpoch: 'canary' } });
                // Whoever is in it is told by the bell, as they are of the open one.
                for (const [from, to] of [['owner', 'insider'], ['insider', 'owner']] as const) await addComment(w.as(from), ids.workItemId!, { body: w.telling(`${word} for one of its people`, w.users[to]) } as never);
            }
            // The open project's plan and its new dates, held back by the content check: the payload still names what its agent had read.
            for (const { id: _id, ...row } of await prisma.agentProposal.findMany({ where: { id: { in: [w.shared.planProposalId!, w.shared.scheduleChangeProposalId!] } } })) {
                await prisma.agentProposal.create({ data: { ...row, status: 'QUARANTINED' } as never });
            }
            // What the job does to the bells of whoever lost the project (row 7); the rest of it is not run (`PmCanaryWorld.makePrivate`).
            await finishBellsOfProject(w.as('owner'), w.marked.projectId!, [w.users.admin, w.users.member, w.users.viewer]);
        });

        it('say nothing of it to an Admin, a Member and a key outside, and everything to whoever is in it', async () => {
            const read = { owner: await readPlatform('owner'), insider: await readPlatform('insider'), admin: await readPlatform('admin'), member: await readPlatform('member'), key: await readPlatform({ key: platformKey }) };
            const lines = (shown: readonly Shown[]) => shown.map((a) => `${a.page} -> ${a.status}, ${a.marked.slice(0, 3).join(', ')}`);

            for (const who of ['admin', 'member', 'key'] as const) {
                expect({ who, told: lines(read[who].filter((a) => a.marked.length > 0)) }).toEqual({ who, told: [] });
                expect({ who, opened: lines(read[who].filter((a) => a.ofMarked && a.status !== 404 && a.status !== 403)) }).toEqual({ who, opened: [] });
            }
            // Teeth: all of them speak of the open project to the same people, and of both to whoever may see both.
            const silent = (shown: readonly Shown[], says: (a: Shown) => boolean) => [...new Set(shown.map((a) => a.page))].filter((page) => !shown.some((a) => a.page === page && a.status === 200 && says(a)));
            expect(silent(read.admin, (a) => a.plain)).toEqual([]);
            expect(silent(read.member, (a) => a.plain)).toEqual([]);
            // No key may hold the register of agents, which the second look and a run's decisions ask for, and the bell is a person's.
            expect(silent(read.key, (a) => a.plain)).toEqual(['../agent-proposals/sample-audits', '../agent-runs/[id]/decisions', '../notifications']);
            for (const who of ['owner', 'insider'] as const) {
                expect({ who, silent: silent(read[who], (a) => a.plain) }).toEqual({ who, silent: [] });
                expect({ who, silent: silent(read[who], (a) => a.marked.length > 0) }).toEqual({ who, silent: [] });
            }
        });

        it('count without it, and leave it to whoever is in it to decide', async () => {
            const waiting = async (who: CanaryPerson) => countAgentProposalsAwaitingReview(asAdmin(who));
            // Of each project a new item and a plan (the job's rows), a comment and a risk; and the open one's own plan and new dates.
            expect([await waiting('owner'), await waiting('insider'), await waiting('admin'), await waiting('member')]).toEqual([10, 10, 6, 6]);

            const { commentProposalId, riskProposalId, runId } = w.marked as Record<string, string>;
            for (const who of ['admin', 'member'] as const) {
                const refused = await Promise.allSettled([
                    approveAgentProposal(asAdmin(who), commentProposalId!), rejectAgentProposal(asAdmin(who), commentProposalId!), approveAgentProposal(asAdmin(who), riskProposalId!), rejectAgentProposal(asAdmin(who), riskProposalId!),
                    resumeWorkflowRun(asAdmin(who), runId!), abortWorkflowRun(asAdmin(who), runId!),
                ]);
                expect(refused.map((r) => r.status === 'rejected' && (r.reason as { status?: number }).status)).toEqual([404, 404, 404, 404, 404, 404]);
                const all = await bulkRejectAgentProposals(asAdmin(who), [commentProposalId!, riskProposalId!] as never);
                expect(JSON.stringify(all)).toContain('NOT_FOUND');
            }
            expect(await prisma.agentProposal.count({ where: { id: { in: [commentProposalId!, riskProposalId!] }, status: 'PENDING' } })).toBe(2);
            expect(await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId! }, select: { status: true } })).toEqual({ status: 'AWAITING_APPROVAL' });

            await rejectAgentProposal(asAdmin('insider'), commentProposalId!);
            expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id: commentProposalId! }, select: { status: true } })).toEqual({ status: 'REJECTED' });
        });

        it.each([
            ['a plan', 'planProposalId'],
            ['a change of dates', 'scheduleChangeProposalId'],
        ] as const)('%s of an open project does not name what its agent read in this one', async (_what, proposal) => {
            const lines = async (who: CanaryPerson) => {
                const ctx = asAdmin(who);
                return JSON.stringify([...(await buildProposalDiffs(ctx, [await getAgentProposal(ctx, w.shared[proposal]!)]))]);
            };
            for (const who of ['admin', 'member'] as const) expect(said(await lines(who), '')).toEqual({ marked: [], plain: true });
            for (const who of ['owner', 'insider'] as const) expect(said(await lines(who), '').marked.length).toBeGreaterThan(0);
        });
    });

    it('the audit log names it by its keys and ids alone, from the day it is private, whatever is done in it', async () => {
        for (const ids of [w.open, w.marked]) await w.changeEverything(ids);
        const rows = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId }, orderBy: { createdAt: 'asc' } });
        const text = (row: (typeof rows)[number]) => [row.details, JSON.stringify(row.detailsJson), JSON.stringify(row.diffJson), JSON.stringify(row.metadataJson)].join('\n');
        const act = (row: (typeof rows)[number]) => `${row.entity} ${row.action}`;

        // Its key is said in capitals, and a key may be: only the word itself is a name.
        const since = rows.filter((row) => row.createdAt > (w.closedAt.get(row.entityId) ?? w.closedAt.get(w.marked.projectId!)!));
        expect(since.filter((row) => text(row).includes(MARK)).map((row) => `${act(row)}: ${text(row).slice(0, 200)}`)).toEqual([]);
        // Teeth: whatever names something of the open project says of the marked one that it names nothing.
        const named = new Set(rows.filter((row) => text(row).includes(PLAIN)).map(act));
        const unsaid = new Set(since.filter((row) => text(row).includes(UNSAID)).map(act));
        // A project's first entry too: the deleted one of the world was private from its first moment.
        expect([...named].filter((a) => !unsaid.has(a)).sort()).toEqual([]);
        expect(named.size).toBeGreaterThan(40);
        // And so it is read, on its page and by its route, by whoever reads the workspace's log.
        signIn('admin');
        const { status, body } = await get('../audit-log', '../audit-log', {});
        const page = JSON.stringify((await listAuditLogPage(asAdmin('admin'))).rows);
        for (const read of [body, page]) expect([read.includes(MARK), read.includes(MARK_PREFIX), read.includes(UNSAID)]).toEqual([false, true, true]);
        expect(status).toBe(200);
    });
});
