/**
 * THE STOP AND REOPEN REHEARSAL (roadmap F6.H), for F5 (the invoice evidence
 * chain, CRM) and F2 (the evidence-gap panel, GRC), in one workspace that has
 * both, through the real route handlers and the real database.
 *
 * CRM is stopped under load while answers are cached and work is queued: the
 * chain is being read, the task list is in the server's cache, a won deal's job
 * is on the queue, another deal's event is committed but not yet dispatched,
 * and a request to the accounting book has no known outcome. Then:
 *
 *   - every read begun after the stop is refused with a 404, a context built
 *     before it included, and no read answers a 500 on the way;
 *   - the cached task list no longer shows the CRM task;
 *   - the queued job pauses (`MODULE_NOT_HELD`) and the waiting event is held
 *     back for good;
 *   - compliance and the Platform go on answering;
 *   - not one CRM row changes; reopened, the chain is the answer it was, the
 *     unknown request still unknown and still listed;
 *   - a worker older than the rules the work was written under leaves it alone.
 *
 * And F2's own switch, on, off and on again, while CRM is served beside it.
 *
 * REDIS. With `REHEARSAL_REDIS_URL` set (a scratch database of a live server,
 * such as redis://localhost:6379/9) the cache is that server's and the job goes
 * through the product's own BullMQ queue and a real worker. Unset, as in CI,
 * where the test shards have no Redis, the cache is `ioredis-mock` and the job
 * is handed to the worker's executor directly. The `[crm-rehearsal]` lines say
 * which ran.
 *
 * WHAT NO SERVER CAN TAKE BACK: the answer already on a person's screen. The
 * sheet keeps showing it until it is refreshed, and then says it was refused:
 * `tests/rendered/crm-finance-evidence-chain-refresh.test.tsx`.
 */
const LIVE_REDIS = process.env.REHEARSAL_REDIS_URL;
process.env.REDIS_URL = LIVE_REDIS ?? 'redis://localhost:6379';
jest.mock('ioredis', () => (process.env.REHEARSAL_REDIS_URL ? jest.requireActual('ioredis') : jest.requireActual('ioredis-mock')));
jest.mock('@/lib/crm/accounting/resolve', () => jest.requireActual('../helpers/crm-finance-workspace').fixtureAccounting());
const mockSession = { userId: '', tenantId: '', email: '', role: 'READER' };
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: async () => mockSession }));

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { Worker } from 'bullmq';

import { prismaTestClient } from '../helpers/db';
import { openCrmFinanceWorkspace, type CrmFinanceWorkspace } from '../helpers/crm-finance-workspace';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { createRedisClient, disconnectRedis, getRedis } from '@/lib/redis';
import { observeQueries } from '@/lib/prisma';
import { MODULE_NOT_GRANTED, MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import { dispatchModuleOutbox, type ModuleOutboxDispatchDeps } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { closeQueue, getQueue } from '@/app-layer/jobs/queue';
import { QUEUE_NAME, type JobName, type JobRunResult } from '@/app-layer/jobs/types';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { createCrmTask } from '@/app-layer/usecases/crm/tasks';
import { getCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-intents';
import { getCrmInvoiceEvidenceChain } from '@/app-layer/usecases/crm/invoice-evidence-chain';
import { updateTenantSecurityConfig } from '@/app-layer/usecases/tenant-security-settings';
import * as chainRoute from '@/app/api/t/[tenantSlug]/crm/finance/evidence-chain/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as tasksRoute from '@/app/api/t/[tenantSlug]/tasks/route';
import * as evidenceGapsRoute from '@/app/api/t/[tenantSlug]/frameworks/[frameworkKey]/evidence-gaps/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JOB = 'crm-deal-stage-changed' as JobName;
const DAY = 86_400_000;
const LATER = new Date(Date.now() + 30 * DAY);
const FW = `REHEARSE-${randomUUID().slice(0, 8)}`;

let w: CrmFinanceWorkspace;
const gaps = evidenceGapFixtures(prisma, FW.toLowerCase());
const lines: string[] = [];
/** One reading of the rehearsal, printed when it ends. */
const say = (line: string) => lines.push(`[crm-rehearsal] ${line}`);

type Handler = (req: NextRequest, args: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** One GET by the finance reviewer, session and all, as their browser sends it. */
async function get(handler: unknown, path: string, params: Record<string, string> = {}): Promise<{ status: number; body: unknown }> {
    const req = new NextRequest(`http://localhost/api/t/${w.tenantId}/${path}`);
    const res = await (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: w.tenantId, ...params }) });
    return { status: res.status, body: await res.json() };
}
const readChain = () => get(chainRoute.GET, 'crm/finance/evidence-chain');
const readGaps = () => get(evidenceGapsRoute.GET, `frameworks/${FW}/evidence-gaps`, { frameworkKey: FW });
const readControls = () => get(controlsRoute.GET, 'controls');
async function taskIds(): Promise<string[]> {
    const { status, body } = await get(tasksRoute.GET, 'tasks');
    expect(status).toBe(200);
    return ((Array.isArray(body) ? body : (body as { rows: unknown[] }).rows) as { id: string }[]).map((t) => t.id).sort();
}

const stopCrm = () => prisma.tenantModuleOptOut.create({ data: { tenantId: w.tenantId, module: 'CRM' } });
const reopenCrm = () => prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: w.tenantId, module: 'CRM' } });

/** Every stored CRM row of the workspace, whole, read as the owning role. */
async function crmRows(): Promise<Record<string, unknown[]>> {
    const tables = await prisma.$queryRaw<{ name: string }[]>`
        SELECT c.table_name AS name FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND c.table_name LIKE 'Crm%' ORDER BY 1`;
    const out: Record<string, unknown[]> = {};
    for (const { name } of tables) {
        const rows = await prisma.$queryRawUnsafe<{ row: unknown }[]>(`SELECT to_jsonb(t) AS row FROM "${name}" t WHERE "tenantId" = $1 ORDER BY t::text`, w.tenantId);
        if (rows.length > 0) out[name] = rows.map((r) => r.row);
    }
    return out;
}
const countOf = (rows: Record<string, unknown[]>) => Object.values(rows).reduce((n, r) => n + r.length, 0);

/** Move a new deal to WON: a committed stage change, with its event in the outbox. */
async function winADeal(title: string): Promise<string> {
    const deal = await w.newDeal(title);
    const won = await prisma.crmStage.findFirstOrThrow({ where: { tenantId: w.tenantId, pipelineId: deal.pipelineId, kind: 'WON' }, select: { id: true } });
    await moveCrmDeal(await w.sellerCtx(), deal.id, { toStageId: won.id, expectedVersion: deal.version, commandId: randomUUID() });
    const event = await prisma.moduleOutboxEvent.findFirstOrThrow({ where: { tenantId: w.tenantId, jobName: JOB }, orderBy: { createdAt: 'desc' } });
    return event.id;
}

/** Without a live Redis: what the dispatcher would have queued. */
const inProcess: { name: string; payload: unknown }[] = [];
const deps: ModuleOutboxDispatchDeps | undefined = LIVE_REDIS
    ? undefined
    : { isConsumer: async (name) => name === JOB, publish: async (name, payload) => void inProcess.push({ name, payload }) };
const dispatch = () => dispatchModuleOutbox({ tenantId: w.tenantId }, deps);

/** Run whatever is queued, as `scripts/worker.ts` does: name and payload to the executor registry. */
async function drainQueue(): Promise<JobRunResult[]> {
    if (!LIVE_REDIS) {
        const out: JobRunResult[] = [];
        for (const job of inProcess.splice(0)) out.push(await executorRegistry.execute(job.name as JobName, job.payload as never));
        return out;
    }
    const waiting = await getQueue().getJobCounts('waiting', 'delayed', 'prioritized');
    const expected = Object.values(waiting).reduce((a, b) => a + b, 0);
    const done: JobRunResult[] = [];
    const worker = new Worker(QUEUE_NAME, async (job) => {
        const payload = Object.fromEntries(Object.entries(job.data as Record<string, unknown>).filter(([k]) => !k.startsWith('_')));
        const result = await executorRegistry.execute(job.name as JobName, payload as never);
        done.push(result);
        return result;
    }, { connection: createRedisClient() });
    for (let i = 0; i < 200 && done.length < expected; i++) await new Promise((r) => setTimeout(r, 50));
    await worker.close();
    return done;
}

beforeAll(async () => {
    w = await openCrmFinanceWorkspace(prisma, 'rehearse');
    Object.assign(mockSession, { userId: w.user.finance, tenantId: w.tenantId });
    if (LIVE_REDIS) await getQueue().obliterate({ force: true });
    // Compliance beside CRM: one control whose only evidence lapses in ten days.
    await gaps.framework(FW, ['R.1', 'R.2']);
    const control = await gaps.control(w.tenantId, 'REH-1', [gaps.requirements[`${FW}:R.1`]]);
    await gaps.evidence(w.tenantId, 'Quarterly access review', [control], { retentionUntil: new Date(Date.now() + 10 * DAY) });
});

afterAll(async () => {
     
    if (lines.length > 0) console.log(lines.join('\n'));
    if (LIVE_REDIS) await getQueue().obliterate({ force: true });
    await closeQueue();
    await disconnectRedis();
    for (const table of ['EvidenceControlLink', 'Evidence', 'ControlRequirementLink', 'Control', 'TenantSecuritySettings']) {
        await prisma.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, w.tenantId);
    }
    await w.cleanup();
    await gaps.cleanup();
    await prisma.$disconnect();
});

it('stops CRM under load with an answer cached, a job queued and a request unresolved, and reopens it unchanged', async () => {
    say(LIVE_REDIS ? 'redis: a live server; the job went through BullMQ and a worker' : 'redis: ioredis-mock; the job was handed to the executor directly');
    const finance = await w.financeCtx();

    // Finance has work in every open state, and one request the book never answered.
    await w.handedOff();
    await w.linked();
    await w.accepted();
    const lost = await w.issued({ afterIssue: 'DROP_REPLY' });
    expect(lost.attempt.state).toBe('UNKNOWN');
    const crmTask = (await createCrmTask(await w.sellerCtx(), { accountId: w.accountId, title: 'Call about the invoice', assigneeUserId: null })).task.id;
    const ownTask = (await prisma.task.create({ data: { tenantId: w.tenantId, title: 'Review the access policy', createdByUserId: w.user.finance } })).id;

    // A won deal's job is on the queue; another's event is committed and not yet dispatched.
    const queuedEvent = await winADeal('Won before the stop');
    expect(await dispatch()).toMatchObject({ published: 1, heldBack: 0 });
    const waitingEvent = await winADeal('Won, not dispatched');

    // Read, and cached.
    const before = await getCrmInvoiceEvidenceChain(finance, { now: LATER });
    expect(before.status === 'COMPLETE' && before.gaps.map((g) => g.code)).toEqual([
        'ATTEMPT_UNRESOLVED', 'HANDED_OFF_NO_LINK', 'ACCEPTED_NOT_OFFERED', 'LINKED_NO_RECORD',
    ]);
    expect((await readChain()).status).toBe(200);
    expect(await taskIds()).toEqual([crmTask, ownTask].sort());
    const cachedKeys = await getRedis()!.keys(`*${w.tenantId}*`);
    expect(cachedKeys.length).toBeGreaterThan(0);
    const rowsBefore = await crmRows();
    expect(countOf(rowsBefore)).toBeGreaterThan(50);

    // ── The stop, with reads under way ──────────────────────────────────────
    const answers: { afterStop: boolean; status: number }[] = [];
    let stopped = false;
    let running = true;
    const readers = Array.from({ length: 8 }, async () => {
        while (running) {
            const afterStop = stopped;
            answers.push({ afterStop, status: (await readChain()).status });
        }
    });
    const reached = async (n: number) => {
        const from = answers.length;
        while (answers.length < from + n) await new Promise((r) => setTimeout(r, 5));
    };
    await reached(16);
    await stopCrm();
    stopped = true;
    await reached(40);
    running = false;
    await Promise.all(readers);
    const tally = (after: boolean) => answers.filter((a) => a.afterStop === after).reduce<Record<number, number>>((t, a) => ({ ...t, [a.status]: (t[a.status] ?? 0) + 1 }), {});
    say(`8 readers: begun before the stop ${JSON.stringify(tally(false))}, begun after it ${JSON.stringify(tally(true))}`);
    expect(Object.keys(tally(true))).toEqual(['404']);
    expect(Object.keys(tally(false)).every((s) => s === '200' || s === '404')).toBe(true);
    expect(tally(false)[200]).toBeGreaterThan(0);

    // The next request, and the context built while CRM was held.
    expect((await readChain()).status).toBe(404);
    await expect(getCrmInvoiceEvidenceChain(finance)).rejects.toMatchObject({ status: 404, details: { reason: MODULE_NOT_GRANTED } });
    // The cache still holds the list with the CRM task; the reader no longer gets that one.
    expect(await getRedis()!.keys(`*${w.tenantId}*`)).toEqual(expect.arrayContaining(cachedKeys));
    expect(await taskIds()).toEqual([ownTask]);
    // Compliance and the Platform go on.
    expect((await readControls()).status).toBe(200);
    expect((await readGaps()).status).toBe(200);

    // The queued job pauses, and the event nobody dispatched is held back.
    const drained = await drainQueue();
    expect(drained.map((r) => [r.success, r.pausedFor])).toEqual([[true, { module: 'CRM', reason: 'MODULE_NOT_HELD' }]]);
    expect(await dispatch()).toMatchObject({ published: 0, heldBack: 1 });
    expect(await drainQueue()).toEqual([]);
    expect(await crmRows()).toEqual(rowsBefore);

    // ── Reopened ────────────────────────────────────────────────────────────
    await reopenCrm();
    expect((await readChain()).status).toBe(200);
    const back = await w.financeCtx();
    expect(await getCrmInvoiceEvidenceChain(back, { now: LATER })).toEqual(before);
    expect((await getCrmInvoiceIntent(back, lost.intent.id)).attempts.map((a) => [a.id, a.state])).toEqual([[lost.attempt.id, 'UNKNOWN']]);
    expect(await taskIds()).toEqual([crmTask, ownTask].sort());
    expect(await crmRows()).toEqual(rowsBefore);
    say(`${countOf(rowsBefore)} CRM rows in ${Object.keys(rowsBefore).length} tables: identical before the stop, while stopped and after reopening`);

    // Neither piece of work comes back by itself: the paused one stays published and unapplied, the held-back one held back.
    expect(await dispatch()).toMatchObject({ published: 0, heldBack: 0 });
    expect(await drainQueue()).toEqual([]);
    expect(await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: queuedEvent } })).toMatchObject({ publishedAt: expect.any(Date), consumedAt: null, heldBackAt: null });
    expect(await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: waitingEvent } })).toMatchObject({ publishedAt: null, heldBackCode: 'MODULE_NOT_HELD' });
    expect(await prisma.crmAccount.findUniqueOrThrow({ where: { id: w.accountId }, select: { status: true } })).toEqual({ status: 'PROSPECT' });
    say('work stopped with the module is not replayed: the account a won deal should have made a customer is still a prospect');
});

it('leaves work written under newer module rules to a worker that knows them, and runs its own after reopening', async () => {
    const { id } = await prisma.moduleOutboxEvent.create({
        data: { tenantId: w.tenantId, module: 'CRM', jobName: JOB, entityType: 'CrmStageChange', entityId: randomUUID(), policyRevision: MODULE_POLICY_REVISION + 1 },
        select: { id: true },
    });
    expect(await dispatch()).toMatchObject({ published: 0, heldBack: 0, deferredNewerPolicy: 1 });
    const older = await executorRegistry.execute(JOB, { tenantId: w.tenantId, outboxEventId: id, policyRevision: MODULE_POLICY_REVISION + 1 } as never);
    expect(older).toMatchObject({ success: false, errorMessage: expect.stringMatching(/^MODULE_POLICY_NEWER/) });
    expect(await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id } })).toMatchObject({ publishedAt: null, heldBackAt: null, consumedAt: null });

    // CRM is held again: a deal won now is applied, once.
    await winADeal('Won after reopening');
    expect(await dispatch()).toMatchObject({ published: 1 });
    expect((await drainQueue()).map((r) => [r.success, r.pausedFor])).toEqual([[true, undefined]]);
    expect(await prisma.crmAccount.findUniqueOrThrow({ where: { id: w.accountId }, select: { status: true } })).toEqual({ status: 'CUSTOMER' });
});

it('turns the evidence-gap panel on, off and on: off computes nothing, and the answer comes back as it was, with CRM served beside it', async () => {
    const owner = await w.financeCtx();
    const settle = (on: boolean) => updateTenantSecurityConfig(owner, { evidenceGapPanelEnabled: on });
    /** What the panel reads: evidence, and the links it stands on. */
    const evidenceReads = async <T>(read: () => Promise<T>) => {
        let reads = 0;
        const stop = observeQueries((q: { query: string }) => {
            if (/"(Evidence|EvidenceControlLink|ControlRequirementLink)"/.test(q.query)) reads += 1;
        });
        try {
            return { answer: await read(), reads };
        } finally {
            stop();
        }
    };

    await settle(true);
    const on = await evidenceReads(readGaps);
    expect(on.answer).toMatchObject({ status: 200, body: { enabled: true } });
    expect(on.reads).toBeGreaterThan(0);

    await settle(false);
    const off = await evidenceReads(readGaps);
    expect(off).toEqual({ answer: { status: 200, body: { enabled: false } }, reads: 0 });
    // Everything else goes on: compliance and CRM alike.
    expect((await readControls()).status).toBe(200);
    expect((await readChain()).status).toBe(200);

    await settle(true);
    const again = await evidenceReads(readGaps);
    // `now` and `horizon` are the clock's; the verdict and every gap are the same.
    const timeless = (a: unknown) => JSON.parse(JSON.stringify(a, (k, v) => (k === 'now' || k === 'horizon' ? undefined : v)));
    expect(timeless(again.answer)).toEqual(timeless(on.answer));
    const switches = await prisma.auditLog.count({ where: { tenantId: w.tenantId, action: 'EVIDENCE_GAP_PANEL_SWITCH_CHANGED' } });
    expect(switches).toBe(3);
    say(`evidence-gap panel on, off, on: ${on.reads} evidence reads, ${off.reads}, ${again.reads}; the same answer on return`);
});
