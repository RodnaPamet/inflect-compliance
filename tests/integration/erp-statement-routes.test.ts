/**
 * P18.3 — THE STATEMENTS' ROUTES (Inflect Business), called as a client calls
 * them. The routes are read from disk, so a new one is walked or fails here:
 * one year goes from its reporting profile to a filed publication through the
 * API alone; then every write refuses a reader, every route refuses another
 * workspace, and a body with a field nobody asked for is refused.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { command, components, sha, statementsFixture } from '../helpers/erp-statements-fixture';

/** The person a request is signed in as. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
const w = ledgerWorld(prisma, 'erpfr', { explicitT1: true });
const f = statementsFixture(prisma, w);

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/books/[bookId]/financial-statements');
function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}
/** `POST sets/[setId]/submit` for every handler on disk. */
const ROUTES = routeFiles(ROOT).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`)).sort();

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
interface Answer { readonly status: number; readonly json: Record<string, unknown> & { readonly error?: { readonly details?: { readonly reason?: string } } }; readonly headers: Headers }

const walked = new Set<string>();
const bodies = new Map<string, Record<string, unknown>>();
const params: Record<string, string> = { fileKind: 'csv', line: 'BS.B.IV.2' };
const BOOKS = 'erp/books';

async function ask(route: string, person: LedgerPerson, tenant: string, body?: Record<string, unknown>, query = ''): Promise<Answer> {
    const [method, path] = route.split(' ');
    mockSignedIn = { userId: w.user[person], email: `${person}@example.test` };
    try {
        const url = `http://localhost/api/t/${tenant}/${BOOKS}/${params.bookId}/financial-statements/${path.replace(/\[(\w+)\]/g, (_, key: string) => params[key])}${query}`;
        const req = new NextRequest(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
        const handler = ((await import(join(ROOT, path, 'route.ts'))) as Record<string, Handler>)[method];
        const res = await handler(req, { params: Promise.resolve({ ...params, tenantSlug: tenant }) });
        return { status: res.status, json: ((await res.clone().json().catch(() => ({}))) ?? {}) as Answer['json'], headers: res.headers };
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
    const c = await f.companyYear();
    await f.closeYear(c);
    params.bookId = c.bookId;
});
afterAll(async () => {
    await f.tearDown();
    await prisma.$disconnect();
});

describe('ERP statement routes (P18.3)', () => {
    it('takes one year from its profile to a filed publication through the API alone', async () => {
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
        await step('GET catalogue', 'reader');
        const profile = await step('POST profiles', 'owner', {
            commandId: command(), fiscalYear: 2026, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, activityStatus: 'ACTIVE', groupPosition: 'NONE',
            components: components(), evidenceReference: 'DMS-PROFILE-1',
        });
        expect(profile.status).toBe(201);
        params.profileId = String(profile.json.id);
        await step('POST profiles/[profileId]/decision', 'controller', { expectedVersion: 1, decision: 'APPROVE' });
        await step('GET profiles', 'reader', undefined, '?fiscalYear=2026');
        await step('POST mappings', 'owner', { accountCode: '602', cashFlowLine: 'CF.A.8', equityColumn: null, expectedRevision: 0 });
        await step('GET mappings', 'reader');
        const prior = await step('POST comparatives', 'owner', {
            commandId: command(), fiscalYear: 2025, currency: 'BGN', statedIn: 'EXACT', evidenceReference: 'DMS-FS-2025',
            lines: [{ line: 'BS.B.IV.2', amount: '0.00' }, { line: 'BS.C.I', amount: '0.00' }],
        });
        params.comparativeId = String(prior.json.id);
        await step('POST comparatives/[comparativeId]/decision', 'controller', { expectedVersion: 1, decision: 'REJECT', code: 'EVIDENCE_MISSING' });
        await step('GET comparatives', 'reader');

        const draft = await step('POST sets', 'clerk', { commandId: command(), fiscalYear: 2026, basis: 'PROVISIONAL' });
        params.setId = String(draft.json.id);
        await step('POST sets/[setId]/withdraw', 'clerk', { expectedVersion: 1 });
        const set = await step('POST sets', 'clerk', { commandId: command(), fiscalYear: 2026, basis: 'FINAL' });
        params.setId = String(set.json.id);
        await step('POST sets/[setId]/submit', 'clerk', { expectedVersion: 1 });
        await step('POST sets/[setId]/decision', 'controller', { expectedVersion: 2, decision: 'APPROVE' });
        await step('GET sets', 'reader', undefined, '?fiscalYear=2026&basis=FINAL&limit=5');
        await step('GET sets/[setId]', 'reader');
        const cash = await step('GET sets/[setId]/lines/[line]', 'reader');
        params.accountId = (cash.json.line as { accounts: { accountId: string }[] }).accounts[0].accountId;
        await step('GET sets/[setId]/lines/[line]/accounts/[accountId]', 'reader', undefined, '?limit=2');
        const file = await step('GET sets/[setId]/files/[fileKind]', 'reader', undefined, '?lang=en');
        expect(file.headers.get('content-type')).toContain('text/csv');
        expect(file.headers.get('x-statements-file-sha256')).toHaveLength(64);

        for (const signerRole of ['PREPARER', 'MANAGER']) {
            await step('POST sets/[setId]/signatures', 'owner', {
                signerRole, contentHash: set.json.contentHash, signedOn: day, evidenceReference: `DMS-${signerRole}`, evidenceSha256: sha(signerRole),
            });
        }
        expect((await step('GET sets/[setId]/signatures', 'reader')).json.complete).toBe(true);
        const publication = {
            setId: params.setId, route: 'ATTACHED', adoption: { evidenceReference: 'DMS-ADOPT-1', sha256: sha('a'), adoptedOn: day }, representative: { evidenceReference: 'DMS-POWER-1', sha256: sha('p') },
            attachments: [{ component: 'NOTES', evidenceReference: 'DMS-NOTES-1', sha256: sha('n') }, { component: 'ACTIVITY_REPORT', evidenceReference: 'DMS-REPORT-1', sha256: sha('r') }],
        };
        const first = await step('POST publications', 'owner', { commandId: command(), ...publication });
        params.packageId = String(first.json.id);
        await step('POST publications/[packageId]/withdraw', 'owner', { expectedVersion: 1, code: 'ATTACHMENT_WRONG' });
        const second = await step('POST publications', 'owner', { commandId: command(), ...publication });
        params.packageId = String(second.json.id);
        const filed = await step('POST publications/[packageId]/filed', 'owner', { expectedVersion: 1, externalReference: '20270315100000', filedOn: day });
        expect(filed.json.packageStatus).toBe('FILED');
        await step('GET publications/[packageId]', 'reader');
        await step('GET publications', 'reader', undefined, '?fiscalYear=2026');

        expect(ROUTES.filter((r) => !walked.has(r))).toEqual([]);
    });

    it('refuses every write to a reader, and everything to another workspace', async () => {
        const reader: string[] = [];
        const stranger: string[] = [];
        for (const route of ROUTES) {
            if (route.startsWith('POST')) reader.push(`${route}: ${(await ask(route, 'reader', w.T1, bodies.get(route))).status}`);
            stranger.push(`${route}: ${(await ask(route, 'owner2', w.T2, bodies.get(route))).status}`);
        }
        expect(reader).toEqual(ROUTES.filter((r) => r.startsWith('POST')).map((r) => `${r}: 403`));
        expect(stranger).toEqual(ROUTES.map((r) => `${r}: 404`));
    });

    it('refuses a body or a query with a field nobody asked for', async () => {
        const answers: string[] = [];
        for (const route of ROUTES.filter((r) => r.startsWith('POST'))) answers.push(`${route}: ${(await ask(route, 'controller', w.T1, { ...bodies.get(route), tenantId: w.T2 })).status}`);
        expect(answers).toEqual(ROUTES.filter((r) => r.startsWith('POST')).map((r) => `${r}: 400`));
        expect((await ask('GET sets', 'reader', w.T1, undefined, '?tenantId=x')).status).toBe(400);
        params.fileKind = 'pdf';
        expect((await ask('GET sets/[setId]/files/[fileKind]', 'reader', w.T1)).status).toBe(400);
        params.fileKind = 'csv';
    });
});
