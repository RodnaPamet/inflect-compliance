/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/client-edge-allowlist.test.ts. */
/**
 * Evidence reaches a Client only through its request (Infleqt Audit 2H, #6235;
 * owner decision 55).
 *
 * A Client uploads, links and reads evidence only on an evidence request it
 * can see (2b's scope: `clientEvidenceRequestWhere`, `assertClientMay`). Its
 * pages and upload arrive in Phase 3 (3b); this guard is in place first, so
 * they are written against it. Three parts:
 *
 *   NAMESPACE   every declaration reachable from a file in the Client's
 *               namespace (pages, layout, loaders, routes) that reads
 *               evidence or a file, or calls a firm-side evidence read,
 *               asks the request scope in the SAME declaration. A read of
 *               an evidence row, a file record or an evidence link with no
 *               scope beside it fails, naming the declaration and its trail.
 *   FIRM ONLY   none of those declarations reads what the firm keeps on a
 *               request for itself (4Ue-4Uo): a note, a tag, a relation, a
 *               bell, a release date, whether through its own delegate, a
 *               nested select, raw SQL or the firm's own read. The request
 *               scope beside it does not clear it: a Client who sees the
 *               request still never sees these. A template file is the one
 *               exception (4Uf), and only the request's own, read beside the
 *               request scope; any other library of templates is the firm's.
 *   EVERYWHERE  a Client session reaches no general evidence or file route:
 *               the edge refuses every tenant one, by every method, and every
 *               legacy one builds a context that refuses a Client (held in
 *               tests/unit/client-confinement-every-route.test.ts).
 *
 * The behaviour (a Client uploads to one request and another Client, or the
 * same Client through another request, cannot read the file) is 3H's test;
 * what a Client is sent, key by key, is
 * tests/integration/client-request-payloads.test.ts.
 */
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import * as ts from 'typescript';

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
    'src/app-layer/services/stored-upload-store.ts#clearUploadBytes':
        'Counts the records naming the bytes of the Client\'s own ended upload, so bytes a record holds are never deleted; returns only whether they are gone.',
};

/** A declaration that reads evidence and does not ask the request scope beside it. */
function unscopedEvidenceRead(text: string): string | null {
    const code = codeOf(text);
    const read = code.match(DIRECT_READ)?.[0] ?? code.match(FIRM_SIDE_READ)?.[0] ?? null;
    if (!read) return null;
    return REQUEST_SCOPE.test(code) ? null : read;
}

/** A read of a firm-only table of a request, by the Prisma client or in raw SQL. */
const FIRM_ONLY_TABLE =
    /\.auditEvidenceRequest(?:Note|Tag|Relation|Bell)\s*\.\s*(?:find\w*|count|aggregate|groupBy)\b|"AuditEvidenceRequest(?:Note|Tag|Relation|Bell)"/;

/** The same data asked for beside a request: a nested relation, by a select in place or a named one, its count, or a release column. */
const FIRM_ONLY_SELECT =
    /\b(?:notes|tags|bells|relationsAsFirst|relationsAsSecond)\s*:\s*(?:true\b|\{|[A-Za-z_]\w*\s*[,}])|\brelease(?:On|NotifyByEmail|ScheduledByUserId|ScheduledAt|FailedOn|Failure)\s*:\s*true\b/;

/** The firm's own reads of it. */
const FIRM_ONLY_CALL =
    /\b(?:listRequestNotes|countRequestNotes|listWorkspaceRequestTags|listRelatedRequests|getEvidenceRequestBell|listRequestTemplates|downloadRequestTemplate)\s*\(/;

/** A read of any table of templates: a request's files, or one of the workspace's or the product's libraries. */
const TEMPLATE_READ = /\.(\w*[tT]emplate\w*)\s*\.\s*(?:findFirst\w*|findMany|findUnique\w*|count|aggregate|groupBy)\b/g;

/**
 * Reads a Client's own act makes to decide which of the FIRM's people it rings
 * (4Uk): none of it is answered to the Client. Keyed by file and declaration,
 * each with its reason.
 */
const BELL_ROUTING_READS: Readonly<Record<string, string>> = {
    'src/app-layer/notifications/evidence-request-bells.ts#readRequestBellChoices':
        'Which of the firm\'s people switched this request\'s bell on or off, so a submission, a recall or a comment by a Client rings the right ones; the Client is told nothing of it.',
};

/** What a declaration reads of the firm's own, or null. The request scope beside it clears the request's templates and nothing else. */
function firmOnlyRead(text: string): string | null {
    const code = codeOf(text);
    const read =
        code.match(FIRM_ONLY_TABLE)?.[0] ?? code.match(FIRM_ONLY_SELECT)?.[0] ?? code.match(FIRM_ONLY_CALL)?.[0] ?? null;
    if (read) return read;
    for (const m of code.matchAll(TEMPLATE_READ)) {
        if (m[1] !== 'auditEvidenceRequestTemplate' || !REQUEST_SCOPE.test(code)) return m[0];
    }
    return null;
}

/** The top-level constants of a module, by name: where a query's `select` is usually written. */
const constantsByFile = new Map<string, ReadonlyMap<string, string>>();
function constantsOf(file: string, source?: string): ReadonlyMap<string, string> {
    const cached = source === undefined ? constantsByFile.get(file) : undefined;
    if (cached) return cached;
    const sf = ts.createSourceFile(file, source ?? readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const out = new Map<string, string>();
    for (const st of sf.statements) {
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) out.set(d.name.getText(sf), d.getText(sf));
    }
    if (source === undefined) constantsByFile.set(file, out);
    return out;
}

/** The names a module imports from the repository, each with the file and the name it has there. */
function importsOf(file: string): ReadonlyMap<string, { file: string; name: string }> {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const out = new Map<string, { file: string; name: string }>();
    for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
        const spec = st.moduleSpecifier.text;
        const base = spec.startsWith('@/')
            ? path.join(REPO_ROOT, 'src', spec.slice(2))
            : spec.startsWith('.')
              ? path.resolve(path.dirname(path.resolve(REPO_ROOT, file)), spec)
              : null;
        const from = base && ['.ts', '.tsx', '/index.ts'].map((end) => base + end).find((f) => existsSync(f));
        const named = st.importClause?.namedBindings;
        if (!from || !named || !ts.isNamedImports(named)) continue;
        for (const e of named.elements) out.set(e.name.text, { file: from, name: (e.propertyName ?? e.name).text });
    }
    return out;
}

/**
 * A declaration with the constants its queries select by, those of its own
 * module and those it imports: the call graph follows calls, and
 * `select: requestSelect` is not one. `constants` is its own module's, given
 * where the module is read mutated.
 */
function withItsSelects(text: string, file: string, constants: ReadonlyMap<string, string> = constantsOf(file)): string {
    const seen = new Set<string>();
    let all = text;
    const queue = [{ text, file, constants }];
    while (queue.length > 0) {
        const at = queue.pop()!;
        for (const m of codeOf(at.text).matchAll(/\b(?:select|include)\s*:\s*([A-Za-z_]\w*)\b|\.\.\.([A-Za-z_]\w*)\b/g)) {
            const name = m[1] ?? m[2];
            const elsewhere = at.constants.has(name) ? undefined : importsOf(at.file).get(name);
            const holder = elsewhere ? { file: elsewhere.file, constants: constantsOf(elsewhere.file) } : at;
            const constant = holder.constants.get(elsewhere?.name ?? name);
            const key = `${holder.file}#${elsewhere?.name ?? name}`;
            if (!constant || seen.has(key)) continue;
            seen.add(key);
            all += `\n${constant}`;
            queue.push({ text: constant, file: holder.file, constants: holder.constants });
        }
    }
    return all;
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

    it('its uploads in pieces go through its own door, which takes one purpose and asks the request scope at every step', () => {
        // The call graph follows calls, and a door's rules are called through the
        // door: so each route is held to naming this one, and its rules are read here.
        const routes = namespaceFiles.filter((rel) => rel.startsWith('src/app/api/t/[tenantSlug]/client/uploads/'));
        expect(routes.length).toBe(5);
        for (const rel of routes) {
            const doors = new Set(codeOf(readFileSync(rel, 'utf8')).match(/\b[A-Z_]*UPLOADS\b/g));
            expect({ rel, doors: [...doors] }).toEqual({ rel, doors: ['CLIENT_UPLOADS'] });
        }

        const usecase = 'src/app-layer/usecases/client-evidence-requests.ts';
        const own = analyzer.reachedBodies(usecase, { roots: 'all' }).filter((b) => !b.trail.includes('/'));
        const body = (name: string) => codeOf(own.find((b) => b.trail === name)!.text);
        const door = body('CLIENT_UPLOADS');
        expect(door.match(/\b[A-Z_]+(?=: \{)/g)).toEqual(['CLIENT_REQUEST_FILE']);
        expect(door).toMatch(/authorize: \(ctx, subject\) => assertClientFileWelcome\(ctx,/);
        expect(door).toMatch(/record: async \([^)]*\) => \{\s*const recordId = await recordClientFileInTx\(/);
        // Taken and recorded with the request's row locked, which submitting takes too.
        expect(door).toMatch(/assertTakenInTx: async \(db, ctx, subject\) => void \(await lockRequestForFile\(db, ctx, targetOf\(subject\)\)\)/);
        expect(body('recordClientFileInTx')).toContain('await lockRequestForFile(db, ctx, requestId)');
        expect(body('lockRequestForFile')).toContain('await lockVisibleRequest(db, ctx, requestId)');
        for (const rule of ['assertClientFileWelcome', 'lockRequestForFile']) expect(body(rule)).toContain('await assertClientMayAddFile(db, ctx, requestId,');
        expect(body('assertClientMayAddFile')).toMatch(/await assertClientMay\(ctx, requestId, factsOf\(row\), 'LINK'\)/);
        // And nothing in the module, a door's rule included, reads evidence without it.
        expect(own.filter((b) => unscopedEvidenceRead(b.text)).map((b) => b.trail)).toEqual([]);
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

// ─── FIRM ONLY ─────────────────────────────────────────────────────

describe('FIRM ONLY — the Client’s code reads nothing the firm keeps on a request for itself', () => {
    const nameOf = (b: ReachedBody) => `${repoRelative(b.file)}#${b.trail.split('/').pop()}`;
    const read = (b: ReachedBody) => firmOnlyRead(withItsSelects(b.text, b.file));

    it('no reached declaration reads a note, a tag, a relation, a bell, a release date or another library of templates', () => {
        const offenders = namespaceFiles.flatMap((rel) =>
            reachedFrom(rel)
                .map((b) => ({ from: rel, trail: b.trail, declaration: nameOf(b), read: read(b) }))
                .filter((o) => o.read !== null)
                .filter((o) => !BELL_ROUTING_READS[o.declaration]),
        );
        expect(offenders).toEqual([]);
    });

    it('the Client’s own template reads are among what was looked at, each beside the request scope', () => {
        const templates = new Map<string, boolean>();
        for (const b of namespaceFiles.flatMap(reachedFrom)) {
            const code = codeOf(b.text);
            if ([...code.matchAll(TEMPLATE_READ)].length > 0) templates.set(nameOf(b), REQUEST_SCOPE.test(code));
        }
        const usecase = 'src/app-layer/usecases/client-evidence-requests.ts';
        expect(Object.fromEntries(templates)).toMatchObject({
            [`${usecase}#getClientEvidenceRequest`]: true,
            [`${usecase}#downloadClientRequestTemplate`]: true,
            [`${usecase}#readClientRequestsForExport`]: true,
        });
        expect([...templates.values()]).not.toContain(false);
    });

    it('each bell-routing exemption is still reached, and still reads a bell and nothing else', () => {
        const reached = namespaceFiles.flatMap(reachedFrom);
        for (const key of Object.keys(BELL_ROUTING_READS)) {
            const body = reached.find((b) => nameOf(b) === key);
            expect({ key, reads: body ? read(body) : 'NOT REACHED' }).toEqual({ key, reads: '.auditEvidenceRequestBell.findMany' });
            const without = codeOf(body!.text).replace(/\.auditEvidenceRequestBell\b/g, '.gone');
            expect({ key, reads: firmOnlyRead(without) }).toEqual({ key, reads: null });
        }
    });

    it('the detector is not blind: each shape is caught, and the request scope beside it clears only the request’s own templates', () => {
        const scoped = (body: string) => `async function load(ctx) { const where = clientEvidenceRequestWhere(ctx); return ${body}; }`;
        for (const shape of [
            `db.auditEvidenceRequestNote.findMany({ where: { requestId } })`,
            `db.auditEvidenceRequestNote.count({ where: { requestId } })`,
            `tx.auditEvidenceRequestTag.groupBy({ by: ['tagKey'] })`,
            `db.auditEvidenceRequestRelation.findFirst({ where })`,
            `prisma.auditEvidenceRequestBell.findUnique({ where })`,
            `db.$queryRaw\`SELECT "noteText" FROM "AuditEvidenceRequestNote"\``,
            `db.auditEvidenceRequest.findMany({ where, select: { id: true, tags: { select: { tagLabel: true } } } })`,
            `db.auditEvidenceRequest.findMany({ where, select: { _count: { select: { notes: true } } } })`,
            `db.auditEvidenceRequest.findMany({ where, select: { id: true, tags: tagSelect } })`,
            `db.auditEvidenceRequest.findFirst({ where, include: { relationsAsFirst: true } })`,
            `db.auditEvidenceRequest.findFirst({ where, select: { releaseOn: true } })`,
            `db.auditEvidenceRequest.findFirst({ where, select: { releaseFailure: true } })`,
            `await listRequestNotes(ctx, id)`,
            `await listRelatedRequests(ctx, id)`,
            `await listRequestTemplates(ctx, id)`,
            `db.policyTemplate.findMany({})`,
            `db.reportTemplate.findFirst({ where: { tenantId } })`,
            `db.crmDeliveryNoteTemplateVersion.findFirst({ where })`,
        ]) {
            expect({ shape, caught: firmOnlyRead(scoped(shape)) !== null }).toEqual({ shape, caught: true });
        }
        const own = `db.auditEvidenceRequestTemplate.findMany({ where: { requestId } })`;
        expect(firmOnlyRead(scoped(own))).toBeNull();
        expect(firmOnlyRead(`async function load(db) { return ${own}; }`)).not.toBeNull();
        // Writing no more than a name, finding in an array, or a comment is not a read.
        expect(firmOnlyRead(`function f(view) { return view.templates.find((t) => t.id === id); }`)).toBeNull();
        expect(firmOnlyRead(`function f() { /* db.auditEvidenceRequestNote.findMany */ return 1; }`)).toBeNull();
        expect(firmOnlyRead(scoped(`db.auditEvidenceRequest.findMany({ where, select: { id: true, description: true } })`))).toBeNull();
    });

    it('a planted read in a namespace loader would be found through the call graph', () => {
        const rel = 'src/app/t/[tenantSlug]/client/load.ts';
        const clean = analyzer.reachedBodies(rel, { roots: 'all' });
        expect(clean.filter((b) => read(b) !== null).map(nameOf)).toEqual([]);
        for (const planted of [
            `prisma.auditEvidenceRequestNote.findMany({ where: { AND: [{ request: clientEvidenceRequestWhere(ctx) }] } })`,
            `prisma.auditEvidenceRequestTemplate.findMany({ where: { tenantId: ctx.tenantId } })`,
        ]) {
            const source = `${readFileSync(rel, 'utf8')}\nexport async function planted(ctx: any) { return ${planted}; }\n`;
            const reached = analyzer.reachedBodies(rel, { roots: 'all', source });
            expect({ planted, found: reached.some((b) => firmOnlyRead(b.text) !== null) }).toEqual({ planted, found: true });
        }
    });

    it('the real reads, mutated in memory, are caught: a tag in the shared select, a template read without its scope', () => {
        const rel = 'src/app-layer/usecases/client-evidence-requests.ts';
        const source = readFileSync(rel, 'utf8');
        const offendersIn = (text: string) => {
            const constants = constantsOf(rel, text);
            return analyzer
                .reachedBodies(rel, { roots: 'all', source: text })
                .filter((b) => !b.trail.includes('/'))
                .filter((b) => firmOnlyRead(withItsSelects(b.text, rel, constants)) !== null)
                .map((b) => b.trail)
                .sort();
        };
        expect(offendersIn(source)).toEqual([]);

        // One line in the constant every client read selects by: the readers are named, not only the constant.
        const tagged = source.replace('const requestSelect = {', 'const requestSelect = {\n    tags: { select: { tagLabel: true } },');
        expect(tagged).not.toBe(source);
        expect(offendersIn(tagged)).toEqual(
            expect.arrayContaining(['listClientEvidenceRequests', 'loadVisibleRequest', 'readClientRequestsForExport', 'requestSelect']),
        );

        // The same line in the constant another module holds for this one's template reads: it is followed there.
        const holder = 'src/app-layer/usecases/evidence-request-templates.ts';
        const imported = importsOf(rel).get('TEMPLATE_SELECT');
        expect(imported && repoRelative(imported.file)).toBe(holder);
        const templateRead = analyzer.reachedBodies(rel, { roots: 'all' }).find((b) => b.trail === 'getClientEvidenceRequest')!;
        expect(withItsSelects(templateRead.text, rel)).toContain(constantsOf(imported!.file).get('TEMPLATE_SELECT'));

        const start = source.indexOf('export async function downloadClientRequestTemplate');
        const unscoped = source.slice(0, start) + source.slice(start).replace(/await assertClientMay\([^;]*;/, '');
        expect(unscoped).not.toBe(source);
        expect(offendersIn(unscoped)).toEqual(['downloadClientRequestTemplate']);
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
