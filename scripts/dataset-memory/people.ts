/**
 * How long the rest of the product takes while an import or a summary runs: the
 * ordinary reads and writes of people in two workspaces, one of an audit firm
 * and one of Inflect Compliance, called as the routes call them (no web server
 * between). Each begins at its own second whether or not the last has ended,
 * and its time counts from then, so waiting for a slow one counts too.
 *
 * It reads nothing from a cache while REDIS_URL is not set.
 *
 *   tsx people.ts   until GATE_OUT/stop exists; then: node people-sum.mjs $GATE_OUT
 */
import { appendFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import type { RequestContext } from '@/app-layer/types';
import { listAuditDatasets } from '@/app-layer/usecases/audit-datasets';
import { createEvidenceRequest, listEvidenceRequests } from '@/app-layer/usecases/audit-evidence-requests';
import { getControl, listControlsPaginated } from '@/app-layer/usecases/control/queries';
import { getDashboardData } from '@/app-layer/usecases/dashboard';
import { getRisk, listRisksPaginated } from '@/app-layer/usecases/risk';
import { addTaskComment, createTask, getTask, listTasksPaginated, setTaskStatus } from '@/app-layer/usecases/task';
import { prisma } from '@/lib/prisma';

import { openWorkspace } from '../../tests/helpers/pieces-fixture';

const OUT = process.env.GATE_OUT!;
const READS_PER_SECOND = Number(process.env.GATE_READS ?? 40);
const WRITES_PER_SECOND = Number(process.env.GATE_WRITES ?? 5);

type Act = [name: string, run: (n: number) => Promise<unknown>];

async function workspace(who: 'audit' | 'compliance') {
    const id = `gatep${who[0]}${randomUUID().slice(0, 6)}`;
    const opened = await openWorkspace(prisma, id);
    if (who === 'audit') {
        const firm = await prisma.organization.create({ data: { name: id, slug: `${id}-firm`, productEdition: 'AUDIT' } });
        await prisma.tenant.update({ where: { id }, data: { organizationId: firm.id } });
    }
    const ctx = await opened.member('owner', 'OWNER');
    const many = (count: number, prefix: string) => Array.from({ length: count }, (_, n) => ({ id: `${id}${prefix}${n}`, tenantId: id }));
    const [controls, risks, tasks] = [many(1000, 'c'), many(1000, 'r'), many(5000, 't')];
    await prisma.control.createMany({ data: controls.map((row, n) => ({ ...row, code: `C-${n}`, name: `Control ${n}` })) });
    await prisma.risk.createMany({ data: risks.map((row, n) => ({ ...row, title: `Risk ${n}`, likelihood: (n % 5) + 1, impact: (n % 4) + 1, score: ((n % 5) + 1) * ((n % 4) + 1), inherentScore: ((n % 5) + 1) * ((n % 4) + 1) })) });
    await prisma.task.createMany({ data: tasks.map((row, n) => ({ ...row, key: `OLD-${n}`, title: `Task ${n}`, controlId: controls[n % 1000]!.id, createdByUserId: ctx.userId, assigneeUserId: ctx.userId })) });
    return { ctx, one: (rows: { id: string }[]) => (n: number) => rows[(n * 7919) % rows.length]!.id, controls, risks, tasks };
}

async function actsOf(who: 'audit' | 'compliance'): Promise<{ reads: Act[]; writes: Act[] }> {
    const { ctx, one, controls, risks, tasks } = await workspace(who);
    const [control, risk, task] = [one(controls), one(risks), one(tasks)];
    const reads: Act[] = [
        ['tasks', () => listTasksPaginated(ctx, { limit: 50 })],
        ['task', (n) => getTask(ctx, task(n))],
        ['controls', () => listControlsPaginated(ctx, { limit: 50 })],
        ['control', (n) => getControl(ctx, control(n))],
        ['risks', () => listRisksPaginated(ctx, { limit: 50 })],
        ['risk', (n) => getRisk(ctx, risk(n))],
        ['dashboard', () => getDashboardData(ctx)],
    ];
    const writes: Act[] = [
        ['new task', (n) => createTask(ctx, { title: `New task ${n}` })],
        ['task status', (n) => setTaskStatus(ctx, task(n), 'IN_PROGRESS')],
        ['comment', (n) => addTaskComment(ctx, task(n + 1), `A word about it ${n}`)],
    ];
    if (who === 'audit') await auditsOf(ctx, reads, writes);
    return { reads, writes };
}

/** What only an audit firm does. */
async function auditsOf(ctx: RequestContext, reads: Act[], writes: Act[]) {
    const audit = await prisma.audit.create({ data: { tenantId: ctx.tenantId, title: 'FY 2025', status: 'IN_PROGRESS' } });
    reads.push(['client data', () => listAuditDatasets(ctx, { auditId: audit.id })], ['requests', () => listEvidenceRequests(ctx, { auditId: audit.id })]);
    writes.push(['new request', (n) => createEvidenceRequest(ctx, { auditId: audit.id, title: `Request ${n}` } as Parameters<typeof createEvidenceRequest>[1])]);
}

async function main() {
    const worlds = { audit: await actsOf('audit'), compliance: await actsOf('compliance') };
    await prisma.$executeRawUnsafe('ANALYZE');
    const lines: string[] = [];
    const save = () => lines.length > 0 && appendFileSync(`${OUT}/people.jsonl`, `${lines.splice(0).join('\n')}\n`);
    const underWay = new Set<Promise<void>>();
    const began = Date.now();
    const run = (way: 'reads' | 'writes', n: number, at: number) => {
        const who = n % 2 === 0 ? 'audit' : 'compliance';
        const acts = worlds[who][way];
        const [what, act] = acts[Math.floor(n / 2) % acts.length]!;
        const work = act(n).then(() => 'ok', (err: Error & { details?: { reason?: string } }) => `${err.name} ${err.details?.reason ?? err.message}`.slice(0, 200)).then((how) => {
            lines.push(JSON.stringify({ at: new Date(at).toISOString(), who, way: way.slice(0, -1), what, ms: Date.now() - at, ...(how !== 'ok' && { how }) }));
            underWay.delete(work);
        });
        underWay.add(work);
    };
    const every = async (way: 'reads' | 'writes', perSecond: number) => {
        for (let n = 0; !existsSync(`${OUT}/stop`); n++) {
            const at = began + (n * 1000) / perSecond;
            const early = at - Date.now();
            if (early > 0) await new Promise((resolve) => setTimeout(resolve, early));
            run(way, n, at);
        }
    };
    const saving = setInterval(save, 1000);
    await Promise.all([every('reads', READS_PER_SECOND), every('writes', WRITES_PER_SECOND)]);
    await Promise.all(underWay);
    clearInterval(saving);
    save();
}
main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
