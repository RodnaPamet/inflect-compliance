/**
 * P18.2 — THE PERIOD CLOSE'S ROUTES (Inflect Business), called as a client
 * calls them. The routes are read from disk, so a new one is walked or fails
 * here: one month goes from its checklist to a lock and a reopening through
 * the API alone; then every write refuses a reader, every route refuses
 * another workspace, and a body with a field nobody asked for is refused.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld } from '../helpers/erp-close';

/** The person a request is signed in as. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
const w = ledgerWorld(prisma, 'erpclrt', { explicitT1: true });
const cw = closeWorld(prisma, w);

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/books/[bookId]/close');
function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}
/** `POST runs/[runId]/freeze` for every handler on disk. */
const ROUTES = routeFiles(ROOT).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`)).sort();
const WRITES = ROUTES.filter((r) => !r.startsWith('GET'));

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
interface Answer { readonly status: number; readonly json: Record<string, unknown> & { readonly error?: { readonly details?: { readonly reason?: string } } } }

const walked = new Set<string>();
const bodies = new Map<string, Record<string, unknown>>();
const params: Record<string, string> = { snapshotNo: '1', itemCode: 'TRIAL_BALANCE' };

async function ask(route: string, person: LedgerPerson, tenant: string, body?: Record<string, unknown>, query = ''): Promise<Answer> {
    const [method, path] = route.split(' ');
    mockSignedIn = { userId: w.user[person], email: `${person}@example.test` };
    try {
        const url = `http://localhost/api/t/${tenant}/erp/books/${params.bookId}/close/${path.replace(/\[(\w+)\]/g, (_, key: string) => params[key])}${query}`;
        const req = new NextRequest(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
        const handler = ((await import(join(ROOT, path, 'route.ts'))) as Record<string, Handler>)[method];
        const res = await handler(req, { params: Promise.resolve({ ...params, tenantSlug: tenant }) });
        return { status: res.status, json: ((await res.json().catch(() => ({}))) ?? {}) as Answer['json'] };
    } finally {
        mockSignedIn = null;
    }
}

/** One step of the walk, remembered so the refusals below send the same body. */
async function step(route: string, person: LedgerPerson, body?: Record<string, unknown>, query = ''): Promise<Answer> {
    walked.add(route);
    if (body) bodies.set(route, body);
    const answer = await ask(route, person, w.T1, body, query);
    if (answer.status >= 300) throw new Error(`${route} answered ${answer.status}: ${JSON.stringify(answer.json)}`);
    return answer;
}

beforeAll(async () => {
    await w.setUp();
    const c = await cw.company(['2026-01', '2026-02']);
    params.bookId = c.bookId;
    await c.post('2026-01-10', [closeLine('503', 'DEBIT', '75.00'), closeLine('702', 'CREDIT', '75.00')], 'BANK');
});
afterAll(async () => {
    await cw.tearDown();
    await prisma.$disconnect();
});

describe('the close routes', () => {
    it('take one month from its checklist to a lock and open it again', async () => {
        const startBody = { periodCode: '2026-01', commandId: closeCommand() };
        const started = await step('POST runs', 'owner', startBody);
        expect([started.status, (await ask('POST runs', 'owner', w.T1, startBody)).status]).toEqual([201, 200]);
        params.runId = String(started.json.id);

        const balances = { periodCode: '2026-01', sourceCode: 'BANK', asOfDay: '2026-01-31', balances: [{ accountCode: '503', balance: '75.00' }], pending: [], evidenceReference: 'STATEMENT-01' };
        const brought = await step('POST imports', 'owner', { ...balances, commandId: closeCommand() });
        params.importId = String(brought.json.id);
        expect((await ask('POST imports/[importId]/decision', 'owner', w.T1, { decision: 'APPROVE', expectedVersion: 1 })).json.error?.details?.reason).toBe('ERP_CLOSE_IMPORT_SELF_APPROVAL');
        await step('POST imports/[importId]/decision', 'controller', { decision: 'APPROVE', expectedVersion: 1 });
        expect((await step('GET imports', 'reader', undefined, '?periodCode=2026-01&sourceCode=BANK')).json.imports).toHaveLength(1);

        const accrual = { adjustmentKind: 'ACCRUAL', lines: [closeLine('602', 'DEBIT', '9.00'), closeLine('498', 'CREDIT', '9.00')], reversesOn: '2026-02-01', evidenceReference: 'NOTE-1' };
        params.adjustmentId = String((await step('POST runs/[runId]/adjustments', 'owner', { ...accrual, commandId: closeCommand() })).json.id);
        await step('POST adjustments/[adjustmentId]/withdrawal', 'owner', { expectedVersion: 1 });
        params.adjustmentId = String((await step('POST runs/[runId]/adjustments', 'owner', { ...accrual, commandId: closeCommand() })).json.id);
        await step('POST adjustments/[adjustmentId]/decision', 'controller', { decision: 'APPROVE', expectedVersion: 1 });
        expect((await step('GET runs/[runId]/adjustments', 'reader')).json.adjustments).toHaveLength(2);

        await step('POST runs/[runId]/refresh', 'owner');
        const run = (await step('GET runs/[runId]', 'reader')).json as { items: Array<{ itemCode: string; itemStatus: string; version: number }> };
        for (const i of run.items.filter((x) => x.itemStatus !== 'NOT_APPLICABLE')) {
            params.itemCode = i.itemCode;
            await step('POST runs/[runId]/items/[itemCode]/sign', 'owner', { expectedVersion: i.version });
        }
        const frozen = await step('POST runs/[runId]/freeze', 'owner', { expectedVersion: 1 });
        await step('GET runs/[runId]/snapshots/[snapshotNo]', 'reader');
        const locked = await step('POST runs/[runId]/lock', 'controller', { expectedVersion: frozen.json.version });
        expect(locked.json.closeStatus).toBe('LOCKED');
        expect((await step('GET runs', 'reader', undefined, '?periodCode=2026-01')).json.runs).toHaveLength(1);
        expect((await step('POST reversals', 'owner', { periodCode: '2026-02' })).json.reversed).toHaveLength(1);

        const reopening = { periodCode: '2026-01', periodVersion: 2, requestCode: 'LATE_DOCUMENT', evidenceReference: 'MEMO-1' };
        params.reopeningId = String((await step('POST reopenings', 'owner', { ...reopening, commandId: closeCommand() })).json.id);
        await step('POST reopenings/[reopeningId]/withdrawal', 'owner', { expectedVersion: 1 });
        params.reopeningId = String((await step('POST reopenings', 'owner', { ...reopening, commandId: closeCommand() })).json.id);
        const opened = await step('POST reopenings/[reopeningId]/decision', 'controller', { decision: 'APPROVE', expectedVersion: 1 });
        expect(opened.json.reopeningStatus).toBe('APPROVED');
        await step('GET reopenings', 'reader');

        expect((await step('GET approver-setting', 'reader')).json).toMatchObject({ secondApprover: true, revision: 0, can: { change: false } });
        expect((await step('PUT approver-setting', 'owner', { secondApprover: false, expectedRevision: 0 })).json).toMatchObject({ secondApprover: false, revision: 1 });

        expect(ROUTES.filter((r) => !walked.has(r))).toEqual([]);
    });

    it('refuse every write to a reader, and everything to another workspace', async () => {
        const reader: string[] = [];
        const stranger: string[] = [];
        for (const route of ROUTES) {
            if (WRITES.includes(route)) reader.push(`${route}: ${(await ask(route, 'reader', w.T1, bodies.get(route))).status}`);
            stranger.push(`${route}: ${(await ask(route, 'owner2', w.T2, bodies.get(route))).status}`);
        }
        expect(reader).toEqual(WRITES.map((r) => `${r}: 403`));
        expect(stranger).toEqual(ROUTES.map((r) => `${r}: 404`));
    });

    it('refuse a body or a query with a field nobody asked for', async () => {
        const withBody = WRITES.filter((r) => bodies.has(r));
        const answers: string[] = [];
        for (const route of withBody) answers.push(`${route}: ${(await ask(route, 'controller', w.T1, { ...bodies.get(route), tenantId: w.T2 })).status}`);
        expect(answers).toEqual(withBody.map((r) => `${r}: 400`));
        expect(WRITES.filter((r) => !bodies.has(r))).toEqual(['POST runs/[runId]/refresh']);
        expect((await ask('GET runs', 'reader', w.T1, undefined, '?tenantId=x')).status).toBe(400);
    });
});
