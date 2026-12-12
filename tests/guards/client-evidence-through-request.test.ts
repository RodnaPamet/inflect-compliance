/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/client-edge-allowlist.test.ts. */
/**
 * Evidence reaches a Client only through its request (Infleqt Audit 2H, #6235;
 * owner decision 55).
 *
 * A Client uploads, links and reads evidence only on an evidence request it
 * can see (2b's scope: `clientEvidenceRequestWhere`, `assertClientMay`). Its
 * pages and upload arrive in Phase 3 (3b); this guard is in place first, so
 * they are written against it. Two halves:
 *
 *   NAMESPACE   every declaration reachable from a file in the Client's
 *               namespace (pages, layout, loaders, routes) that reads
 *               evidence or a file, or calls a firm-side evidence read,
 *               asks the request scope in the SAME declaration. A read of
 *               an evidence row, a file record or an evidence link with no
 *               scope beside it fails, naming the declaration and its trail.
 *   EVERYWHERE  a Client session reaches no general evidence or file route:
 *               the edge refuses every tenant one, by every method, and every
 *               legacy one builds a context that refuses a Client (held in
 *               tests/unit/client-confinement-every-route.test.ts).
 *
 * The behaviour (a Client uploads to one request and another Client, or the
 * same Client through another request, cannot read the file) is 3H's test.
 */
import { readFileSync } from 'fs';
import { NextRequest } from 'next/server';

jest.mock('../../src/lib/rate-limit/authRateLimit', () => ({
    checkAuthRateLimit: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../../src/lib/rate-limit/apiReadRateLimit', () => ({
    checkApiReadRateLimit: jest.fn().mockResolvedValue({ ok: true }),
    isApiReadRateLimited: jest.fn().mockReturnValue(false),
    extractTenantSlug: jest.fn().mockReturnValue(null),
}));
jest.mock('next-auth/jwt', () => ({ getToken: jest.fn() }));

import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';
import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { createAnalyzer, type ReachedBody } from '../helpers/route-authorization-graph';

const NAMESPACE_DIRS = ['src/app/t/[tenantSlug]/client/', 'src/app/api/t/[tenantSlug]/client/'];

/**
 * A read of an evidence row, a file record, an evidence link or an item a
 * Client provided on a request (3b: it holds a file), by the Prisma client.
 */
const DIRECT_READ =
    /\.(evidence\w*|fileRecord|auditEvidenceRequestEvidence|auditEvidenceRequestClientItem|controlEvidenceLink|findingEvidence|incidentEvidence|policyEvidenceItem)\s*\.\s*(find\w*|count|aggregate|groupBy)\b/;

/**
 * A firm-side evidence or file read: the evidence usecases, the download seam,
 * the evidence repository, and the file repository's READS (3b: storing a
 * Client's upload creates a file record through `FileRepository.createPending`
 * and `markStored`, which return nothing that was already there).
 */
const FIRM_SIDE_READ =
    /\b(getEvidence\w*|listEvidence\w*|listExpiringEvidence|listExpiredEvidence|serveEvidenceFile\w*|downloadEvidence\w*|EvidenceRepository)\s*[.(]|\bFileRepository\s*\.\s*(?:get\w*|find\w*|list\w*)\s*\(/;

/** The request scope (2b): the only way a Client's code may decide which evidence it sees. */
const REQUEST_SCOPE = /\b(clientEvidenceRequestWhere|assertClientMay)\s*\(/;

/**
 * Reads an upload makes for SAFETY, not for the Client (3b): each returns
 * nothing it read to the caller, and refuses the upload on what it found. Keyed
 * by file and declaration, each with its reason. Not a way round the rule for a
 * read that answers the caller.
 */
const UPLOAD_SAFETY_READS: Readonly<Record<string, string>> = {
    'src/app-layer/usecases/evidence.ts#refuseIfHashKnownInfected':
        'Looks the uploaded bytes\' SHA-256 up in the tenant\'s quarantine verdicts to refuse a known-infected file; returns nothing, throws FILE_INFECTED.',
};

/** A declaration that reads evidence and does not ask the request scope beside it. */
function unscopedEvidenceRead(text: string): string | null {
    const code = codeOf(text);
    const read = code.match(DIRECT_READ)?.[0] ?? code.match(FIRM_SIDE_READ)?.[0] ?? null;
    if (!read) return null;
    return REQUEST_SCOPE.test(code) ? null : read;
}

const analyzer = createAnalyzer(REPO_ROOT);

const namespaceFiles = repoFiles({ under: 'src/app', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .filter((rel) => NAMESPACE_DIRS.some((d) => rel.startsWith(d)))
    .sort();

function reachedFrom(rel: string): ReachedBody[] {
    return analyzer.reachedBodies(rel, { roots: rel.endsWith('/route.ts') ? 'handlers' : 'all' });
}

describe('NAMESPACE — every evidence read the Client’s code reaches asks the request scope', () => {
    it('the namespace is on disk (an empty population would pass everything below)', () => {
        expect(namespaceFiles).toContain('src/app/t/[tenantSlug]/client/page.tsx');
        expect(namespaceFiles).toContain('src/app/t/[tenantSlug]/client/load.ts');
        expect(namespaceFiles.flatMap(reachedFrom).length).toBeGreaterThan(5);
    });

    it('no reached declaration reads evidence or a file outside the request scope', () => {
        const offenders = namespaceFiles.flatMap((rel) =>
            reachedFrom(rel)
                .map((b) => ({ from: rel, trail: b.trail, file: repoRelative(b.file), read: unscopedEvidenceRead(b.text) }))
                .filter((o) => o.read !== null)
                .filter((o) => !UPLOAD_SAFETY_READS[`${o.file}#${o.trail.split('/').pop()}`]),
        );
        expect(offenders).toEqual([]);
    });

    it('each upload-safety exemption names a declaration that exists and still reads', () => {
        for (const key of Object.keys(UPLOAD_SAFETY_READS)) {
            const [file, name] = key.split('#');
            const src = readFileSync(file, 'utf8');
            expect({ key, declared: new RegExp(`function\\s+${name}\\b`).test(src) }).toEqual({ key, declared: true });
        }
    });

    it('the detector is not blind: each shape of read is caught, and the scope beside it clears it', () => {
        for (const read of [
            `prisma.evidence.findMany({ where: { tenantId } })`,
            `db.fileRecord.findUnique({ where: { id } })`,
            `tx.auditEvidenceRequestEvidence.findMany({ where: { requestId } })`,
            `prisma.evidenceReview.count({})`,
            `await getEvidence(ctx, id)`,
            `await listEvidencePaginated(ctx, {})`,
            `await serveEvidenceFileInTx(tx, ctx, fileId)`,
            `await EvidenceRepository.getById(db, ctx, id)`,
            `await FileRepository.findBySha256(db, tenantId, sha)`,
            `await FileRepository.getById(db, ctx, id)`,
            `tx.auditEvidenceRequestClientItem.findMany({ where: { requestId } })`,
        ]) {
            const body = `async function load(ctx) { return ${read}; }`;
            expect({ read, caught: unscopedEvidenceRead(body) !== null }).toEqual({ read, caught: true });
            const scoped = `async function load(ctx) { const where = clientEvidenceRequestWhere(ctx); return ${read}; }`;
            expect({ read, scoped: unscopedEvidenceRead(scoped) }).toEqual({ read, scoped: null });
        }
        // Creating a file record reads nothing that was there.
        expect(unscopedEvidenceRead(`async function f() { return FileRepository.createPending(db, ctx, {}); }`)).toBeNull();
        // A request read is not an evidence read.
        expect(unscopedEvidenceRead(`async function f() { return prisma.auditEvidenceRequest.findMany({}); }`)).toBeNull();
        // A mention in a comment is not a read.
        expect(unscopedEvidenceRead(`async function f() { /* prisma.evidence.findMany */ return 1; }`)).toBeNull();
    });

    it('a planted unscoped read in a namespace loader would be found through the call graph', () => {
        const rel = 'src/app/t/[tenantSlug]/client/load.ts';
        const planted =
            readFileSync(rel, 'utf8') +
            `\nexport async function plantedEvidence(ctx: any) { return prisma.evidence.findMany({ where: { tenantId: ctx.tenantId } }); }\n`;
        const reached = analyzer.reachedBodies(rel, { roots: 'all', source: planted });
        expect(reached.some((b) => unscopedEvidenceRead(b.text) !== null)).toBe(true);
    });
});

// ─── EVERYWHERE ────────────────────────────────────────────────────

const mockGetToken = getToken as jest.Mock;

/** `src/app/api/t/[tenantSlug]/a/[id]/route.ts` → `/api/t/acme/a/id-1`. */
function apiUrlOf(rel: string): string {
    return rel
        .replace(/^src\/app/, '')
        .replace(/\/route\.ts$/, '')
        .replace('[tenantSlug]', 'acme')
        .replace(/\[\.\.\.([^\]]+)\]/g, '$1-1')
        .replace(/\[([^\]]+)\]/g, '$1-1');
}

const evidenceRoutes = repoFiles({ under: 'src/app/api/t/[tenantSlug]', extensions: ['route.ts'] })
    .map(repoRelative)
    .filter((rel) => /evidence|\/(files?|uploads?|attachments?)(\/|$)/i.test(rel.replace(/^src\/app\/api\/t\/\[tenantSlug\]/, '')))
    .filter((rel) => !NAMESPACE_DIRS.some((d) => rel.startsWith(d)))
    .sort();

describe('EVERYWHERE — a Client session reaches no general evidence or file route', () => {
    beforeAll(() =>
        mockGetToken.mockResolvedValue({
            sub: 'client-1',
            userId: 'client-1',
            role: 'CLIENT',
            mfaPending: false,
            tenantId: 'tenant-1',
            tenantSlug: 'acme',
            memberships: [{ slug: 'acme', role: 'CLIENT', tenantId: 'tenant-1', edition: 'AUDIT' }],
            orgMemberships: [],
        }),
    );

    it('the population is real: the evidence, file and audit-request routes are on disk', () => {
        expect(evidenceRoutes.length).toBeGreaterThan(20);
        expect(evidenceRoutes.some((r) => r.includes('/evidence/'))).toBe(true);
        expect(evidenceRoutes.some((r) => /\/audits\/.*requests?/.test(r) || r.includes('evidence-request'))).toBe(true);
    });

    it('the edge refuses every one of them, by every method', async () => {
        const admitted: string[] = [];
        for (const rel of evidenceRoutes) {
            const url = apiUrlOf(rel);
            for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
                const res = await middleware(
                    new NextRequest(`http://localhost:3000${url}`, {
                        method,
                        headers: new Headers({ 'sec-fetch-site': 'same-origin' }),
                    }),
                    {} as any,
                );
                if (res.headers.get('x-middleware-next') === '1') admitted.push(`${method} ${url}`);
            }
        }
        expect(admitted).toEqual([]);
    });
});
