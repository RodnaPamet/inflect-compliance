/**
 * Who has the assistant, and what it can reach for them (Islestone module
 * 6.4d), against a real database as `app_user`, through the real routes. Only
 * the session's cookie is stood in for, and where a turn needs a model, the
 * model is a script.
 *
 *   - both routes and the shell give each person one answer, in a workspace
 *     beside the compliance product and in one without it, with the
 *     deployment's switch open and closed;
 *   - a person who has it through the PM module alone reads nothing of the
 *     compliance product by it: no tool, no page context, no count where no
 *     model answers, no word of an error, while the records lie in the same
 *     workspace, and a colleague with inflect's write is told of them;
 *   - what they came for works: the module's own records are read as them.
 */
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockSessionId = jest.fn(async (): Promise<string | null> => null);
jest.mock('@/lib/security/session-tracker', () => {
    const actual = jest.requireActual('@/lib/security/session-tracker');
    const claims = async () => ({ sessionId: await mockSessionId(), sessionVersion: 0 });
    return { __esModule: true, ...actual, currentSessionIdOf: () => mockSessionId(), currentSessionClaimsOf: claims, boundSessionOf: async () => ({ userSessionId: await mockSessionId(), sessionVersion: 0 }) };
});

import { OFFER_FILE, SHOW_CHART } from '@/app-layer/ai/assistant/answer-attachments';
import { randomUUID } from 'crypto';

import type { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { openAnswerTool } from '../helpers/pm-answer-cases';
import { DB_AVAILABLE } from './db-helper';

import { POST as askRoute } from '@/app/api/t/[tenantSlug]/assistant/ask/route';
import { POST as streamRoute } from '@/app/api/t/[tenantSlug]/assistant/stream/route';
import type { ProviderRequest, ProviderTurn } from '@/app-layer/ai/assistant/tool-loop';
import { _resetForTesting as forgetEarlierQuestions } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { resolveMemberContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { askAssistant } from '@/app-layer/usecases/assistant';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { toolMounted } from '@/lib/mcp/mount-gated-tools';
import { MCP_MODULE_PERSON_TOOL_NAMES, MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_OWN_RECORD_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES, MCP_TOOL_NAMES, moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { hashForLookup } from '@/lib/security/encryption';
import { getTenantServerContext } from '@/lib/server/tenant-context.server';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
/** Holds PM beside the compliance product. */
const BESIDE = `pm-who-b-${SUITE}`;
/** Holds PM and no compliance product. */
const ALONE = `pm-who-a-${SUITE}`;
/** CRM alone, which tells the assistant about itself too (#6958). */
const SALES = `pm-who-s-${SUITE}`;
/** No module at all. */
const PLAIN = `pm-who-p-${SUITE}`;
const TENANTS = [BESIDE, ALONE, SALES, PLAIN];
const PM_TENANTS = [BESIDE, ALONE];

const ENV: Record<string, string> = {
    MODULE_PREVIEW_PM_TENANTS: PM_TENANTS.join(','),
    MODULE_PREVIEW_CRM_TENANTS: SALES,
    AI_ASSISTANT_MODULE_ACCESS: '1',
};
const TOUCHED = [...Object.keys(ENV), 'ANTHROPIC_API_KEY'];
const saved = Object.fromEntries(TOUCHED.map((k) => [k, process.env[k]]));

/** Everybody, by inflect's role and their role in the module (`null`: none written, so the one inflect's gives). */
const PEOPLE = {
    owner: ['OWNER', 'OWNER'],
    editor: ['EDITOR', null],
    editorWhoViews: ['EDITOR', 'VIEWER'],
    // A guest of a project has it nowhere (8.4f).
    guest: ['PROJECT_GUEST', 'GUEST'],
    readerWhoWrites: ['READER', 'MEMBER'],
    auditorWhoWrites: ['AUDITOR', 'MEMBER'],
    reader: ['READER', null],
    readerWhoViews: ['READER', 'VIEWER'],
} as const satisfies Record<string, readonly [Role, string | null]>;
type Person = keyof typeof PEOPLE;
const EVERYBODY = Object.keys(PEOPLE) as Person[];

/** Words that stand in the compliance records of every workspace here and nowhere else. */
const HIDDEN = 'Zanzibar';
const users = {} as Record<Person, string>;
const orgIds: string[] = [];
const riskIds: Record<string, string> = {};
const itemKeys: Record<string, string> = {};

const ctxOf = async (who: Person, tenantId: string): Promise<RequestContext> => (await resolveMemberContext({ tenantId, userId: users[who], job: 'test' }))!;

function signIn(who: Person): void {
    const userId = users[who];
    mockSession.mockResolvedValue({ userId, user: { id: userId } });
    mockSessionId.mockResolvedValue(`${who}-${SUITE}`);
}

/** One question by HTTP, and all that came back. */
async function post(route: typeof askRoute | typeof streamRoute, leaf: string, who: Person, tenant: string, question: string) {
    signIn(who);
    forgetEarlierQuestions();
    const req = new NextRequest(`http://localhost/api/t/${tenant}/assistant/${leaf}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question }),
    });
    const res: Response = await route(req, { params: Promise.resolve({ tenantSlug: tenant }) } as never);
    return { status: res.status, text: await res.text() };
}
const askHttp = (who: Person, tenant: string, question = 'How many high risks are there?') => post(askRoute, 'ask', who, tenant, question);
const streamHttp = (who: Person, tenant: string, question = 'How many high risks are there?') => post(streamRoute, 'stream', who, tenant, question);

/** Whether the shell offers it: the launcher, the shortcut, the top bar's button and the palette's row all read this one value. */
const offered = async (who: Person, tenant: string) =>
    (await getTenantServerContext({ tenantSlug: tenant, userId: users[who], ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: [], mfa: {} as never, pathname: `/t/${tenant}` })).assistant;

/** A turn of a model that calls `calls` at once and then says `text`, with everything the model was sent. */
async function turn(ctx: RequestContext, calls: Array<[name: string, args: unknown]>, over: { text?: string; route?: string; question?: string } = {}) {
    forgetEarlierQuestions();
    const sent: ProviderRequest[] = [];
    const script: ProviderTurn[] = [
        ...(calls.length > 0 ? [{ text: null, toolCalls: calls.map(([name, args], i) => ({ id: `call-${i}`, name, args })), stopReason: 'tool_use' as const }] : []),
        { text: over.text ?? 'Done.', toolCalls: [], stopReason: 'end' as const },
    ];
    const answer = await askAssistant(
        ctx,
        { question: over.question ?? 'What is there to know?', ...(over.route ? { pageContext: { route: over.route } } : {}) },
        {
            turnProvider: () => ({
                complete: async (req) => {
                    sent.push(structuredClone({ ...req, signal: undefined }));
                    return script.shift()!;
                },
            }),
        },
    );
    return { answer, sent, tools: sent[0]!.tools.map((t) => t.name).sort(), all: JSON.stringify(sent) };
}

/** What each tool that is not the PM module's answers when the model calls it, offered or not. */
async function callAll(ctx: RequestContext): Promise<Array<{ name: string; content: string }>> {
    const results: Array<{ name: string; content: string }> = [];
    for (let i = 0; i < NOT_PM.length; i += 10) {
        const calls = NOT_PM.slice(i, i + 10).map((name): [string, unknown] => [name, name.startsWith('search_') ? { query: HIDDEN } : {}]);
        const { sent } = await turn(ctx, calls);
        for (const h of sent[1]!.history) if (h.role === 'tool') results.push({ name: h.name, content: h.content });
    }
    return results;
}

/** With those that are a person's alone (6.4e). The search by meaning waits for an evaluation record (6.5d, `pm-find-related.test.ts`). */
const PM_READS = [...MCP_MODULE_READ_TOOL_NAMES.PM.filter((n) => !MCP_OWN_RECORD_TOOL_NAMES.includes(n) && n !== 'pm_find_related'), ...MCP_MODULE_PERSON_TOOL_NAMES.PM];
const NOT_PM = MCP_TOOL_NAMES.filter((name) => moduleOfMcpTool(name) !== 'PM');

describeFn('who has the assistant, and what it reaches for them', () => {
    // Every tool the module proposes with, the one behind a skill too.
    let closeAnswerTool: () => void = () => undefined;
    beforeAll(async () => {
        closeAnswerTool = openAnswerTool();
        Object.assign(process.env, ENV);
        delete process.env.ANTHROPIC_API_KEY;
        for (const who of EVERYBODY) {
            const email = `${who}-${SUITE}@example.com`.toLowerCase();
            users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
            await prisma.userSession.create({ data: { sessionId: `${who}-${SUITE}`, userId: users[who], expiresAt: new Date(Date.now() + 86_400_000) } });
        }
        for (const id of TENANTS) {
            const modulePolicy = id === ALONE || id === SALES ? 'EXPLICIT' : 'LEGACY';
            const organizationId = (await prisma.organization.create({ data: { name: id, slug: id, modulePolicy } })).id;
            orgIds.push(organizationId);
            await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId } });
            if (id !== PLAIN) await prisma.organizationModuleGrant.create({ data: { organizationId, module: id === SALES ? 'CRM' : 'PM' } });
            for (const who of EVERYBODY) {
                const [role, pm] = PEOPLE[who];
                await prisma.tenantMembership.create({ data: { tenantId: id, userId: users[who], role } });
                if (pm && PM_TENANTS.includes(id)) await prisma.tenantModuleRole.create({ data: { tenantId: id, userId: users[who], module: 'PM', role: pm } });
            }
            // Planted in every one, the workspace without the compliance product included: the question is what reads them.
            riskIds[id] = (await prisma.risk.create({ data: { tenantId: id, title: `${HIDDEN} outage`, inherentScore: 20, score: 20 } })).id;
            await prisma.control.create({ data: { tenantId: id, name: `${HIDDEN} backups`, code: 'Z-1' } });
            await prisma.finding.create({ data: { tenantId: id, title: `${HIDDEN} gap`, description: `${HIDDEN} text`, severity: 'HIGH', type: 'NONCONFORMITY' } });
            await prisma.task.create({ data: { tenantId: id, title: `${HIDDEN} chore`, createdByUserId: users.owner, assigneeUserId: users.readerWhoWrites } });
        }
        for (const id of PM_TENANTS) {
            const owner = await ctxOf('owner', id);
            const teamId = (await createTeam(owner, { name: 'Core' })).id;
            const projectId = (await createProject(owner, { teamId, name: 'Portal', keyPrefix: 'WHO' })).id;
            const typeId = (await listWorkItemTypes(owner))[0]!.id;
            itemKeys[id] = (await createWorkItem(owner, { projectId, typeId, title: 'Paint the fence' })).key;
        }
    });

    beforeEach(() => {
        Object.assign(process.env, ENV);
        delete process.env.ANTHROPIC_API_KEY;
    });

    afterAll(async () => {
        closeAnswerTool();
        for (const k of TOUCHED) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        const mine = { where: { tenantId: { in: TENANTS } } };
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.task.deleteMany(mine);
        await prisma.finding.deleteMany(mine);
        await prisma.risk.deleteMany(mine);
        await prisma.control.deleteMany(mine);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
        await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.userSession.deleteMany({ where: { userId: { in: uids } } });
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
        await prisma.$disconnect();
    });

    describe('one answer for each person, from both routes and from the shell', () => {
        const EDITORS: Person[] = ['owner', 'editor', 'editorWhoViews'];
        const MODULE_WRITERS: Person[] = ['readerWhoWrites', 'auditorWhoWrites'];
        it.each<[string, string, string, Person[]]>([
            ['beside the compliance product', BESIDE, '1', [...EDITORS, ...MODULE_WRITERS]],
            ['with the module alone', ALONE, '1', [...EDITORS, ...MODULE_WRITERS]],
            // Who may write in CRM: no built-in role below Editor does.
            ['with CRM alone', SALES, '1', EDITORS],
            ['with no module', PLAIN, '1', EDITORS],
            ['beside the compliance product, not opened to modules', BESIDE, '0', EDITORS],
            ['with the module alone, not opened to modules', ALONE, '0', []],
            ['with CRM alone, not opened to modules', SALES, '0', []],
            ['with no module, not opened to modules', PLAIN, '0', EDITORS],
        ])('%s', async (_where, tenant, open, expected) => {
            process.env.AI_ASSISTANT_MODULE_ACCESS = open;
            const logged = () => prisma.aiDecisionLog.count({ where: { tenantId: tenant } });
            for (const who of EVERYBODY) {
                const has = expected.includes(who);
                const before = await logged();
                const [shell, answered, streamed] = [await offered(who, tenant), await askHttp(who, tenant), await streamHttp(who, tenant)];
                expect({ who, shell: shell !== null, ask: answered.status, stream: streamed.status }).toEqual({ who, shell: has, ask: has ? 200 : 403, stream: has ? 200 : 403 });
                // Judged again before it was delivered, the answer still came.
                expect({ who, delivered: /"type":"answer"/.test(streamed.text), cut: /ACCESS_CHANGED/.test(streamed.text) }).toEqual({ who, delivered: has, cut: false });
                // A refusal is not a turn: nothing is logged as one, and it says nothing of what lies there.
                expect((await logged()) - before).toBe(has ? 2 : 0);
                if (!has) for (const { text } of [answered, streamed]) expect(text.replaceAll('PROJECT_GUEST_SCOPE', '')).not.toMatch(new RegExp(`${HIDDEN}|risk|control|finding|${tenant === SALES ? 'project' : HIDDEN}`, 'i'));
            }
        });

        it('and leaves no denial under the name of a person whose role simply does not have it', async () => {
            const denied = () => prisma.auditLog.count({ where: { tenantId: ALONE, action: 'AUTHZ_DENIED' } });
            const before = await denied();
            // Holds the key to the projects, which is what the route asks for; may not write.
            expect((await askHttp('readerWhoViews', ALONE)).status).toBe(403);
            expect(await denied()).toBe(before);
        });
    });

    describe('a person who has it through the module alone', () => {
        const ALONE_PEOPLE: Array<[Person, string]> = [
            ['readerWhoWrites', BESIDE],
            ['auditorWhoWrites', BESIDE],
            ['readerWhoWrites', ALONE],
            ['editor', ALONE],
            ['owner', ALONE],
        ];

        it.each(ALONE_PEOPLE)('%s in %s is told no count where no model answers', async (who, tenant) => {
            for (const question of ['How many high risks are there?', 'Open findings?', 'What tasks are overdue?', 'Evidence status', 'Give me a posture summary', 'Hello']) {
                const { status, text } = await askHttp(who, tenant, question);
                expect(status).toBe(200);
                const said = JSON.parse(text) as { message: string; sentence: unknown; pages?: string[] };
                expect(said.message).toMatch(/^No AI model is available in this workspace/);
                expect(said.sentence).toMatchObject({ code: 'NO_MODEL' });
                expect(said.message).not.toMatch(/\d|risk|control|finding|evidence|task/i);
                expect(said.pages ?? []).toEqual((said.pages ?? []).filter((p) => p.startsWith('/pm/')));
            }
        });

        it('while a colleague with inflect’s write is told the counts of the same rows', async () => {
            const { text } = await askHttp('editor', BESIDE);
            expect(JSON.parse(text)).toMatchObject({ message: 'You have 1 high-severity risk(s) (inherent score ≥ 15) out of 1 total.', sentence: { code: 'COUNT_HIGH_RISKS', values: { high: 1, total: 1 } } });
        });

        it.each(ALONE_PEOPLE)('%s in %s is offered the module’s tools and no other', async (who, tenant) => {
            process.env.ANTHROPIC_API_KEY = 'test-only';
            const { tools } = await turn(await ctxOf(who, tenant), []);
            const proposes = who === 'editor' || who === 'owner';
            // The assistant's own two read nothing: they show what the module's tools returned.
            expect(tools).toEqual([...PM_READS, SHOW_CHART, OFFER_FILE, ...(proposes ? MCP_MODULE_PROPOSE_TOOL_NAMES.PM.filter(toolMounted) : [])].sort());
        });

        it.each(ALONE_PEOPLE)('%s in %s reaches no compliance record by calling a tool nobody offered', async (who, tenant) => {
            process.env.ANTHROPIC_API_KEY = 'test-only';
            const ctx = await ctxOf(who, tenant);
            const results = await callAll(ctx);
            expect(results.map((r) => r.name)).toEqual(NOT_PM);
            // Each call was answered, with one and the same refusal and nothing else.
            expect(new Set(results.map(({ name, content }) => content.replaceAll(name, '<tool>'))).size).toBe(1);
            expect(JSON.stringify(results)).not.toContain(HIDDEN);
            // Nor was one of them asked: a tool that ran would have left its row.
            expect(await prisma.agentProposal.count({ where: { tenantId: tenant, kind: { not: 'MODULE' } } })).toBe(0);
        });

        it('while the same calls read those records for a colleague with inflect’s write', async () => {
            process.env.ANTHROPIC_API_KEY = 'test-only';
            const read = (await callAll(await ctxOf('editor', BESIDE))).filter(({ content }) => content.includes(HIDDEN)).map((r) => r.name);
            expect(read).toEqual(expect.arrayContaining(['list_risks', 'list_controls', 'list_findings', 'list_tasks']));
        });

        it('is told nothing of a compliance page they ask from, nor of a record on it', async () => {
            process.env.ANTHROPIC_API_KEY = 'test-only';
            for (const [who, tenant] of ALONE_PEOPLE) {
                const here = await turn(await ctxOf(who, tenant), [], { route: `/t/${tenant}/risks/${riskIds[tenant]}` });
                expect(here.all).not.toContain(riskIds[tenant]);
                expect(here.all).not.toContain(HIDDEN);
                expect(here.sent[0]!.system).not.toMatch(/\/risks|\/controls|\/findings|register of risks/);
            }
            // A page of the module they are told of, as everybody is.
            const there = await turn(await ctxOf('readerWhoWrites', BESIDE), [], { route: `/t/${BESIDE}/pm/work-items` });
            expect(there.sent[0]!.system).toContain('/pm/work-items');
        });

        it('is sent to no compliance page by an answer, while a colleague may be', async () => {
            process.env.ANTHROPIC_API_KEY = 'test-only';
            const text = 'You will find it on /risks.';
            const theirs = (await turn(await ctxOf('readerWhoWrites', BESIDE), [], { text })).answer;
            expect(theirs.message).not.toContain('/risks');
            expect(theirs.pages ?? []).toEqual([]);
            expect((await turn(await ctxOf('editor', BESIDE), [], { text })).answer).toMatchObject({ message: text });
        });

        it.each(ALONE_PEOPLE)('%s in %s reads the module’s own records, as themselves', async (who, tenant) => {
            process.env.ANTHROPIC_API_KEY = 'test-only';
            const key = itemKeys[tenant]!;
            const { sent, answer } = await turn(await ctxOf(who, tenant), [['pm_get_work_item', { workItem: key }]], { text: `${key} is open.` });
            expect(JSON.stringify(sent[1]!.history)).toContain('Paint the fence');
            expect(answer.records).toEqual([expect.objectContaining({ module: 'PM', items: [expect.objectContaining({ kind: 'work-item', ref: key })] })]);
        });

        it('suggests a change where they may see it accepted, and is not offered to where they may not', async () => {
            process.env.ANTHROPIC_API_KEY = 'test-only';
            const suggestion = (tenant: string): [string, unknown] => ['pm_propose_comment', { items: [{ workItem: itemKeys[tenant], comment: 'Which colour?' }] }];
            const editor = await turn(await ctxOf('editor', ALONE), [suggestion(ALONE)]);
            expect(editor.answer).toMatchObject({ kind: 'proposal', proposals: [{ kind: 'MODULE', module: 'PM', status: 'PENDING' }] });

            const before = await prisma.agentProposal.count({ where: { tenantId: ALONE } });
            const reader = await turn(await ctxOf('readerWhoWrites', ALONE), [suggestion(ALONE)]);
            expect(reader.answer.proposals).toBeUndefined();
            expect(await prisma.agentProposal.count({ where: { tenantId: ALONE } })).toBe(before);
        });
    });
});
