/**
 * P27.2 — THE ROUTES OF A REHEARSAL (Inflect Business), called as a client
 * calls them. They are read from disk, so a new one is walked or fails here: a
 * workspace is marked, a month is opened, compared, explained and stopped, and
 * an exercise is recorded and reviewed, all through the API. Then every write
 * refuses a reader, a book's routes refuse another workspace, and a body with
 * a field nobody asked for is refused. The signed month and its certificate
 * are walked in `erp-cutover-parallel.test.ts`, on a month worked in full.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeWorld } from '../helpers/erp-close';
import { parallelLineCodes } from '@/lib/erp/cutover/parallel';

/** The person a request is signed in as. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
const w = ledgerWorld(prisma, 'erpparrt', { explicitT1: true });
const cw = closeWorld(prisma, w);

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp');
const AREAS = ['rehearsal', 'parallel-runs', 'drills', 'books/[bookId]/parallel-runs', 'books/[bookId]/parallel-certificates', 'books/[bookId]/drills'];
function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}
/** `POST parallel-runs/[runId]/checks` for every handler on disk. */
const ROUTES = AREAS.flatMap((area) => routeFiles(join(ROOT, area))).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`)).sort();
const WRITES = ROUTES.filter((r) => !r.startsWith('GET'));

type Body = Record<string, unknown>;
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
interface Answer { readonly status: number; readonly json: Body & { readonly error?: { readonly details?: { readonly reason?: string } } } }

const walked = new Set<string>();
const bodies = new Map<string, Body>();
const params: Record<string, string> = {};

async function ask(route: string, person: LedgerPerson, tenant: string, body?: Body, query = ''): Promise<Answer> {
    const [method, path] = route.split(' ');
    mockSignedIn = { userId: w.user[person], email: `${person}@example.test` };
    try {
        const url = `http://localhost/api/t/${tenant}/erp/${path.replace(/\[(\w+)\]/g, (_, key: string) => params[key])}${query}`;
        const req = new NextRequest(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
        const handler = ((await import(join(ROOT, path, 'route.ts'))) as Record<string, Handler>)[method];
        const res = await handler(req, { params: Promise.resolve({ ...params, tenantSlug: tenant }) });
        return { status: res.status, json: ((await res.json().catch(() => ({}))) ?? {}) as Answer['json'] };
    } finally {
        mockSignedIn = null;
    }
}
/** One step of the walk, remembered so the refusals below send the same body. */
async function step(route: string, person: LedgerPerson, body?: Body, query = ''): Promise<Answer> {
    walked.add(route);
    if (body) bodies.set(route, body);
    return ask(route, person, w.T1, body, query);
}
const reason = (a: Answer) => [a.status, a.json.error?.details?.reason];

beforeAll(async () => { await w.setUp(); });
afterAll(async () => {
    const gone = [
        (q) => prisma.erpCutoverDrill.deleteMany(q), (q) => prisma.erpParallelVariance.deleteMany(q), (q) => prisma.erpParallelCheck.deleteMany(q),
        (q) => prisma.erpParallelCertificate.deleteMany(q), (q) => prisma.erpParallelRun.deleteMany(q), (q) => prisma.erpRehearsalWorkspace.deleteMany(q),
    ] as Parameters<typeof cw.tearDown>[0];
    await cw.tearDown(gone);
    await prisma.$disconnect();
});

describe('the routes of a rehearsal', () => {
    it('mark the workspace, once', async () => {
        expect((await step('GET rehearsal', 'reader')).json).toMatchObject({ rehearsal: false, can: { mark: false } });
        expect((await step('POST rehearsal', 'owner', {})).status).toBe(201);
        expect((await ask('POST rehearsal', 'owner', w.T1, {})).status).toBe(200);
        params.bookId = (await cw.company(['2026-01', '2026-02'])).bookId;
    });

    it('take a month from its opening to its differences, and stop it', async () => {
        const opening = { periodCode: '2026-01', formerSystemLabel: 'Former ledger', commandId: closeCommand() };
        const opened = await step('POST books/[bookId]/parallel-runs', 'clerk', opening);
        expect([opened.status, (await ask('POST books/[bookId]/parallel-runs', 'clerk', w.T1, opening)).status]).toEqual([201, 200]);
        params.runId = String(opened.json.id);
        expect((await step('GET books/[bookId]/parallel-runs', 'reader', undefined, '?limit=5')).json).toMatchObject({ rehearsal: true, runs: [{ id: params.runId }], can: { open: false } });

        const former = parallelLineCodes('SALES').map((lineCode) => ({ lineCode, figure: lineCode === 'INVOICE.COUNT' ? '1' : '0' }));
        const made = await step('POST parallel-runs/[runId]/checks', 'clerk', { checkKind: 'SALES', former, evidenceReference: 'REPORT-1' });
        expect([made.status, made.json.checkResult]).toEqual([201, 'DIFFERS']);
        expect((await ask('POST parallel-runs/[runId]/checks', 'clerk', w.T1, bodies.get('POST parallel-runs/[runId]/checks'))).status).toBe(200);
        params.varianceId = (made.json.variances as Array<{ id: string }>)[0].id;
        expect((await step('POST parallel-runs/[runId]/variances/[varianceId]/explain', 'clerk', { causeCode: 'TIMING', evidenceReference: 'MEMO-1', expectedVersion: 1 })).status).toBe(200);

        const seen = (await step('GET parallel-runs/[runId]', 'reader')).json as Body & { run: { version: number } };
        expect(seen).toMatchObject({ gaps: { unexplained: [] }, can: { record: [], explain: [], abandon: false, signOff: false } });
        const { version } = seen.run;
        // Nothing is signed, or carried away, before the month is compared in full.
        expect(reason(await step('POST parallel-runs/[runId]/sign-off', 'owner', { expectedVersion: version }))).toEqual([409, 'ERP_PARALLEL_INCOMPLETE']);
        expect(reason(await step('GET parallel-runs/[runId]/certificate', 'reader'))).toEqual([409, 'ERP_PARALLEL_NOT_SIGNED_OFF']);
        expect((await step('POST parallel-runs/[runId]/abandon', 'clerk', { expectedVersion: version, abandonCode: 'WRONG_MONTH' })).json).toMatchObject({ runStatus: 'ABANDONED' });
    });

    it('keep the certificates of the live workspace out of a rehearsal', async () => {
        expect((await step('GET books/[bookId]/parallel-certificates', 'reader')).json).toMatchObject({ rehearsal: true, certificates: [], can: { take: false } });
        const answer = await step('POST books/[bookId]/parallel-certificates', 'clerk', { certificate: { contract: 'something-else' }, certificateHash: 'a'.repeat(64), seal: 'b'.repeat(64) });
        expect(reason(answer)).toEqual([400, 'ERP_PARALLEL_CERTIFICATE_INVALID']);
    });

    it('record an exercise and have somebody else review it', async () => {
        const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
        const drill = { drillKind: 'RESTORE', outcome: 'PASSED', startedAt: at(3), finishedAt: at(2), measures: { ROWS_COMPARED: 10, ROWS_DIFFERENT: 0 }, evidenceReference: 'DRILL-1', commandId: closeCommand() };
        const recorded = await step('POST books/[bookId]/drills', 'owner', drill);
        expect([recorded.status, (await ask('POST books/[bookId]/drills', 'owner', w.T1, drill)).status]).toEqual([201, 200]);
        params.drillId = String(recorded.json.id);
        const review = { decision: 'CONFIRMED', expectedVersion: 1 };
        expect((await ask('POST drills/[drillId]/review', 'owner', w.T1, review)).status).toBe(403);
        expect((await step('POST drills/[drillId]/review', 'controller', review)).status).toBe(200);
        expect((await step('GET books/[bookId]/drills', 'reader', undefined, '?drillKind=RESTORE')).json).toMatchObject({ standing: { RESTORE: { drillId: params.drillId } }, can: { record: false } });
        expect(ROUTES.filter((r) => !walked.has(r))).toEqual([]);
    });

    it('refuse every write to a reader, and a book to another workspace', async () => {
        const reader: string[] = [];
        for (const route of WRITES) reader.push(`${route}: ${(await ask(route, 'reader', w.T1, bodies.get(route))).status}`);
        expect(reader).toEqual(WRITES.map((r) => `${r}: 403`));
        // What the workspace itself is has no book to look for, and a broken certificate is refused before one is.
        const ofABook = ROUTES.filter((r) => !r.endsWith(' rehearsal') && r !== 'POST books/[bookId]/parallel-certificates');
        const stranger: string[] = [];
        for (const route of ofABook) stranger.push(`${route}: ${(await ask(route, 'owner2', w.T2, bodies.get(route))).status}`);
        expect(stranger).toEqual(ofABook.map((r) => `${r}: 404`));
        expect((await ask('GET rehearsal', 'owner2', w.T2)).json).toMatchObject({ rehearsal: false });
    });

    it('refuse a body or a query with a field nobody asked for', async () => {
        const answers: string[] = [];
        for (const route of WRITES) answers.push(`${route}: ${(await ask(route, 'controller', w.T1, { ...bodies.get(route), tenantId: w.T2 })).status}`);
        expect(answers).toEqual(WRITES.map((r) => `${r}: 400`));
        expect((await ask('GET books/[bookId]/drills', 'reader', w.T1, undefined, '?tenantId=x')).status).toBe(400);
    });
});
