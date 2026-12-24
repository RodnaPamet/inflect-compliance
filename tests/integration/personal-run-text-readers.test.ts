/**
 * WHO READS THE TEXT OF AN ANSWER OR A RUN THAT READ ONE PERSON'S RECORDS.
 *
 * An assistant answer and a run's ledger can repeat what the tools returned,
 * and a CRM record made private is its owner's alone, the workspace's Owner
 * included. So the text is shown to the person the answer or run was for, and
 * every other reader is told it is withheld:
 *
 *   - on the AI decision log (an assistant's row and a run's);
 *   - on the run: its context, its steps, its feed, its answer, its files;
 *   - never by losing the row: the record, its digest and its verdict stay.
 *
 * The reads go through the real assistant loop and the real tool funnel, so
 * the mark on the row is the one production writes. Only the model is a
 * script. Suite-unique ids keep it parallel-safe.
 */
import { createHash, randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { runReadTool } from '@/lib/mcp/tools/registry';
import type { ProviderTurn } from '@/app-layer/ai/assistant/tool-loop';
import type { RequestContext } from '@/app-layer/types';
import { logAiDecision } from '@/app-layer/ai/decision-log';
import { readAdHocQuestionResult } from '@/app-layer/usecases/ad-hoc-question-result';
import { listRunCodeFiles, readRunCodeFile } from '@/app-layer/usecases/agent-run-code';
import { readAiDecisionPage } from '@/app-layer/usecases/ai-decision-log';
import { askAssistant } from '@/app-layer/usecases/assistant';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmTask } from '@/app-layer/usecases/crm/tasks';
import { createTask } from '@/app-layer/usecases/task';
import { anyModuleTaskAmong } from '@/app-layer/usecases/task-module-membership';
import { getRunStepFeed } from '@/app-layer/usecases/workflow-run-steps';
import { getWorkflowRun, listWorkflowRuns } from '@/app-layer/usecases/workflow-runs';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `prt-o-${SUITE}`;
const TENANT = `prt-t-${SUITE}`;
/** A deal at an account only the asker may open. */
const SECRET = `Osprey buyout ${SUITE}`;
const WORKFLOW_KEY = 'posture-review';

const saved = {
    crm: process.env.MODULE_PREVIEW_CRM_TENANTS,
    key: process.env.ANTHROPIC_API_KEY,
};
const user = { owner: '', asker: '' };
let organizationId = '';
let accountId = '';
let asker: RequestContext;
let owner: RequestContext;

async function ctxOf(userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId: TENANT }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

/** One question through the real loop: the named tool, then `answer`. */
async function ask(tool: string, answer: string, history: { question: string; answer: string }[] = []) {
    const ctx = { ...asker, requestId: randomUUID() };
    const seen: string[] = [];
    const script: ProviderTurn[] = [
        { text: null, toolCalls: [{ id: 'c1', name: tool, args: {} }], stopReason: 'tool_use' },
        { text: answer, toolCalls: [], stopReason: 'end' },
    ];
    const said = await askAssistant(
        ctx,
        { question: 'How is the work going?', ...(history.length > 0 ? { history } : {}) },
        {
            turnProvider: () => ({
                complete: async (req) => {
                    seen.push(JSON.stringify(req.history));
                    return script.shift() ?? { text: answer, toolCalls: [], stopReason: 'end' };
                },
            }),
        },
    );
    expect(said.message).toBe(answer);
    const row = await prisma.aiDecisionLog.findFirstOrThrow({
        where: { tenantId: TENANT, sessionRef: ctx.requestId },
        select: { id: true, readPersonalData: true },
    });
    return { ...row, toolResults: seen.join('\n') };
}

async function decisionAs(ctx: RequestContext, id: string) {
    const row = (await readAiDecisionPage(ctx)).rows.find((r) => r.id === id);
    if (!row) throw new Error('the decision row must stay on the log for every reader');
    return row;
}

/** A run the asker started: one tool call through the funnel, recorded as an engine records it. */
async function runThatCalled(tool: string, opts: { recorded?: boolean } = {}) {
    const run = await prisma.workflowRun.create({
        data: {
            tenantId: TENANT,
            workflowKey: WORKFLOW_KEY,
            status: 'RUNNING',
            startedByUserId: user.asker,
            contextJson: JSON.stringify({ [tool]: `context ${SECRET}` }),
            readPersonalData: false,
        },
    });
    const inv = await resolveMcpInvocation(asker, { runId: run.id });
    const result = await runReadTool(inv, tool, {});
    const answer = `The answer names ${SECRET}.`;
    await prisma.workflowStep.create({
        data: {
            runId: run.id,
            tenantId: TENANT,
            seq: 1,
            kind: 'TOOL_CALL',
            toolCalled: tool,
            inputJson: JSON.stringify({ search: SECRET }),
            outputJson: JSON.stringify({ result: JSON.stringify(result), note: SECRET }),
            status: 'DONE',
        },
    });
    const decisionId = await runInTenantContext(asker, (db) =>
        logAiDecision(db, asker, {
            feature: `agentic-run:${WORKFLOW_KEY}`,
            provider: 'anthropic',
            model: 'claude-test',
            sanitizedInput: { run: run.id },
            outputSummary: answer,
            sessionRef: run.id,
            humanOutcome: 'AUTONOMOUS',
        }),
    );
    const bytes = Buffer.from(`deal,${SECRET}`);
    const file = await prisma.agentRunCodeArtefact.create({
        data: {
            tenantId: TENANT,
            runId: run.id,
            stepSeq: 1,
            codeFileName: 'deals.csv',
            codeFileContent: bytes.toString('base64'),
            byteSize: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
        },
    });
    await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
    const marked = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id }, select: { readPersonalData: true } });
    if (opts.recorded === false) {
        // A row a container that predates the column wrote.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "WorkflowRun" SET "readPersonalData" = NULL WHERE id = $1`, run.id);
        });
    }
    return { id: run.id, decisionId, fileId: file.id, marked: marked.readPersonalData, answer };
}

/** Everything a reader of the run page and its APIs is given, as one text. */
async function everythingAbout(ctx: RequestContext, run: { id: string; decisionId: string }) {
    const detail = await getWorkflowRun(ctx, run.id);
    const listed = (await listWorkflowRuns(ctx)).find((r) => r.id === run.id);
    const feed = await getRunStepFeed(ctx, run.id);
    const result = await readAdHocQuestionResult(ctx, run.id);
    const decision = await decisionAs(ctx, run.decisionId);
    return { detail, listed, feed, result, decision, text: JSON.stringify([detail, listed, feed, result, decision]) };
}

const refusal = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
        () => 'NO_REFUSAL',
        (err: { details?: { reason?: string }; status?: number }) => ({ status: err.status, reason: err.details?.reason }),
    );

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANT;
    process.env.ANTHROPIC_API_KEY = 'test-only'; // the socket is the script's; no request leaves
    organizationId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId, module: 'CRM' } });
    await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT, organizationId } });
    for (const [k, role] of [['owner', Role.OWNER], ['asker', Role.ADMIN]] as const) {
        const email = `prt-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `PRT ${k}` } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: TENANT, userId: user[k], role } });
    }
    asker = await ctxOf(user.asker);
    owner = await ctxOf(user.owner);
    const account = await createCrmAccount(asker, { name: `Osprey ${SUITE}`, visibility: 'PRIVATE' });
    accountId = account.id;
    await createCrmDeal(asker, { accountId, title: SECRET, amount: '900000' });
});

afterAll(async () => {
    for (const [name, value] of [['MODULE_PREVIEW_CRM_TENANTS', saved.crm], ['ANTHROPIC_API_KEY', saved.key]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenant = { where: { tenantId: TENANT } };
    await deleteAuditRowsForTenants(prisma, [TENANT]);
    await prisma.agentRunCodeArtefact.deleteMany(inTenant);
    await prisma.workflowStep.deleteMany(inTenant);
    await prisma.workflowRun.deleteMany(inTenant);
    await prisma.moduleOutboxEvent.deleteMany(inTenant);
    await prisma.taskReminder.deleteMany(inTenant);
    await prisma.taskLink.deleteMany(inTenant);
    await prisma.task.deleteMany(inTenant);
    await prisma.taskKeySequence.deleteMany(inTenant);
    await prisma.crmStageChange.deleteMany(inTenant);
    await prisma.crmDeal.deleteMany(inTenant);
    await prisma.crmStage.deleteMany(inTenant);
    await prisma.crmPipeline.deleteMany(inTenant);
    await prisma.crmTimelineEvent.deleteMany(inTenant);
    await prisma.crmAccount.deleteMany(inTenant);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "AiDecisionLog" WHERE "tenantId" = $1`, TENANT);
    });
    await prisma.tenant.updateMany({ where: { id: TENANT }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenant);
    await prisma.user.deleteMany({ where: { id: `sys_${TENANT}` } });
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('an assistant answer on the decision log', () => {
    it('written after reading a module’s records is shown to whoever asked, and withheld from everybody else', async () => {
        const answer = `Your largest open deal is ${SECRET}.`;
        const turn = await ask('crm_list_deals', answer);
        // The model really was given the private deal, so the answer repeats a record.
        expect(turn.toolResults).toContain(SECRET);

        expect(await decisionAs(asker, turn.id)).toMatchObject({ outputSummary: answer, outputWithheld: false });
        const seen = await decisionAs(owner, turn.id);
        expect(seen).toMatchObject({ outputSummary: null, outputWithheld: true });
        expect(JSON.stringify(seen)).not.toContain(SECRET);
        // The record itself stays readable: what ran, over what input, with which verdict.
        expect(seen).toMatchObject({ feature: 'assistant', inputDigest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
    });

    it('written from the workspace’s own records is shown to every reader of the log', async () => {
        const turn = await ask('list_risks', 'There are no open risks.');
        expect(turn.readPersonalData).toBe(false);
        expect(await decisionAs(owner, turn.id)).toMatchObject({
            outputSummary: 'There are no open risks.',
            outputWithheld: false,
        });
    });

    it('that follows earlier turns is withheld: an earlier one may have read a module’s record', async () => {
        const answer = `Yes, ${SECRET} closes in March.`;
        const turn = await ask('list_risks', answer, [{ question: 'What is my largest deal?', answer: SECRET }]);
        expect(await decisionAs(asker, turn.id)).toMatchObject({ outputSummary: answer, outputWithheld: false });
        expect(await decisionAs(owner, turn.id)).toMatchObject({ outputSummary: null, outputWithheld: true });
    });

    it('a row that does not say is judged by its day: shown from before any module, else only to whoever asked', async () => {
        const rowFrom = (createdAt: string) =>
            prisma.aiDecisionLog.create({
                data: {
                    tenantId: TENANT,
                    feature: 'assistant',
                    provider: 'anthropic',
                    inputDigest: 'e'.repeat(64),
                    outputSummary: 'An earlier answer.',
                    userId: user.asker,
                    createdAt: new Date(createdAt),
                },
            });
        const before = await rowFrom('2026-12-12T23:59:59.000Z');
        const since = await rowFrom('2026-12-13T00:00:00.000Z');
        expect(await decisionAs(owner, before.id)).toMatchObject({ outputSummary: 'An earlier answer.', outputWithheld: false });
        expect(await decisionAs(owner, since.id)).toMatchObject({ outputSummary: null, outputWithheld: true });
        expect(await decisionAs(asker, since.id)).toMatchObject({ outputSummary: 'An earlier answer.', outputWithheld: false });
    });

    it('the row’s own answer to the question is as append-only as the rest of it', async () => {
        const row = await prisma.aiDecisionLog.findFirstOrThrow({ where: { tenantId: TENANT, readPersonalData: true } });
        await expect(
            prisma.$executeRawUnsafe(`UPDATE "AiDecisionLog" SET "readPersonalData" = false WHERE id = $1`, row.id),
        ).rejects.toThrow(/append-only/);
    });
});

describe('a run that read a module’s records', () => {
    it('shows its text to the person it ran for', async () => {
        const run = await runThatCalled('crm_list_deals');
        expect(run.marked).toBe(true);
        const mine = await everythingAbout(asker, run);
        expect(mine.detail).toMatchObject({ textWithheld: false, contextJson: expect.stringContaining(SECRET) });
        expect(mine.feed.steps[0]).toMatchObject({ textWithheld: false, inputJson: expect.stringContaining(SECRET) });
        expect(mine.result).toMatchObject({ answer: run.answer, answerWithheld: false });
        expect(mine.decision).toMatchObject({ outputSummary: run.answer, outputWithheld: false });
        expect((await listRunCodeFiles(asker, run.id)).map((f) => f.artefactId)).toEqual([run.fileId]);
        expect((await readRunCodeFile(asker, run.id, run.fileId)).content.toString()).toContain(SECRET);
    });

    it.each([
        ['as the read funnel marked it', true],
        ['where the row predates the mark, by its step ledger', false],
    ])('keeps its text from everybody else, and says so (%s)', async (_label, recorded) => {
        const run = await runThatCalled('crm_list_deals', { recorded });
        const theirs = await everythingAbout(owner, run);
        expect(theirs.text).not.toContain(SECRET);

        expect(theirs.detail).toMatchObject({ textWithheld: true, contextJson: null, status: 'COMPLETED' });
        expect(theirs.listed).toMatchObject({ textWithheld: true });
        // The step is still there: what ran, and that its text is kept back.
        expect(theirs.feed.steps).toHaveLength(1);
        expect(theirs.feed.steps[0]).toMatchObject({ tool: 'crm_list_deals', status: 'DONE', textWithheld: true });
        expect(theirs.result).toMatchObject({ answer: null, answerWithheld: true });
        expect(theirs.decision).toMatchObject({ outputSummary: null, outputWithheld: true });

        const withheld = { status: 403, reason: 'RUN_TEXT_WITHHELD' };
        expect(await refusal(listRunCodeFiles(owner, run.id))).toEqual(withheld);
        expect(await refusal(readRunCodeFile(owner, run.id, run.fileId))).toEqual(withheld);
    });

    it('a credential acting as that person is not that person', async () => {
        const run = await runThatCalled('crm_list_deals');
        const asKey = { ...asker, apiKeyId: 'another-key' };
        expect(await getWorkflowRun(asKey, run.id)).toMatchObject({ textWithheld: true, contextJson: null });
    });

    it('keeps the mark for good', async () => {
        const run = await runThatCalled('crm_list_deals');
        for (const value of ['false', 'NULL']) {
            await expect(
                prisma.$executeRawUnsafe(`UPDATE "WorkflowRun" SET "readPersonalData" = ${value} WHERE id = $1`, run.id),
            ).rejects.toThrow(/one-way/);
        }
    });

    it('is not given a result it could not record: a run held elsewhere is refused the read', async () => {
        const run = await prisma.workflowRun.create({
            data: {
                tenantId: TENANT,
                workflowKey: WORKFLOW_KEY,
                status: 'RUNNING',
                startedByUserId: user.asker,
                leaseHolder: 'another-worker',
                leaseExpiresAt: new Date(Date.now() + 60_000),
                readPersonalData: false,
            },
        });
        const inv = await resolveMcpInvocation({ ...asker, runLeaseToken: 'this-worker' }, { runId: run.id });
        expect(await refusal(runReadTool(inv, 'crm_list_deals', {}))).toMatchObject({ reason: 'PERSONAL_READ_NOT_RECORDED' });
    });
});

describe('a run that read only the workspace’s records', () => {
    it.each([
        ['as recorded', true],
        ['where the row predates the mark', false],
    ])('shows its text to every reader of the run (%s)', async (_label, recorded) => {
        const run = await runThatCalled('list_controls', { recorded });
        expect(run.marked).toBe(false);
        const theirs = await everythingAbout(owner, run);
        expect(theirs.detail).toMatchObject({ textWithheld: false, contextJson: expect.stringContaining(SECRET) });
        expect(theirs.feed.steps[0]).toMatchObject({ textWithheld: false, inputJson: expect.stringContaining(SECRET) });
        expect(theirs.result).toMatchObject({ answer: run.answer, answerWithheld: false });
        expect(theirs.decision).toMatchObject({ outputSummary: run.answer, outputWithheld: false });
        expect(await listRunCodeFiles(owner, run.id)).toHaveLength(1);
    });
});

describe('a run that listed tasks', () => {
    // The list is the workspace's and holds the caller's module tasks too, so
    // what came back decides, not the tool's name.
    it('is a person’s own only when a module’s task was among them', async () => {
        const plain = await createTask(asker, { title: `Renew the certificate ${SUITE}`, type: 'TASK' });
        expect((await runThatCalled('list_tasks')).marked).toBe(false);

        const { task } = await createCrmTask(asker, { accountId, title: `Call about ${SECRET}` });
        const run = await runThatCalled('list_tasks');
        expect(run.marked).toBe(true);
        expect((await everythingAbout(owner, run)).text).not.toContain(SECRET);

        expect(await anyModuleTaskAmong(asker, [])).toBe(false);
        expect(await anyModuleTaskAmong(asker, [plain.id])).toBe(false);
        expect(await anyModuleTaskAmong(asker, [plain.id, task.id])).toBe(true);
        // Without a module to read, no task of one can have been in the list.
        expect(await anyModuleTaskAmong({ ...asker, heldModules: [] }, [task.id])).toBe(false);
    });
});
