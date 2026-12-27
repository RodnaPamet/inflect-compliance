/**
 * THE PM MODULE'S TEXTS IN THE KNOWLEDGE STORE (Islestone module 6.5b1), on
 * records the module's own use cases made, in a real Postgres with RLS live.
 *
 *   1. What is indexed: each of the four sources with its text and its scope;
 *      nothing of a short comment or a deleted record.
 *   2. Again: an unchanged record embeds nothing, an edited one only what
 *      changed, a deleted one loses its passages.
 *   3. What a run refuses, before it reads anything, and when it stops.
 *   4. A move takes the passages along, vectors too, without embedding; a large
 *      one leaves them to the next run. Two races a move must not lose.
 *   5. A purge's delete, by record and by scope.
 *   6. Who sees a passage's source: the live record under the caller's own
 *      visibility decides, whatever the store says.
 *
 * The test calls the Platform's use case itself; what the module's own job, moves
 * and purges make of it is `pm-knowledge-jobs` and `pm-knowledge-marks` (6.5b2).
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as Y from 'yjs';

import { createVectorRepository } from '@/app-layer/repositories/VectorRepository';
import { createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import { MODULE_EMBED_BATCH } from '@/app-layer/services/knowledge-index';
import type { RequestContext } from '@/app-layer/types';
import { deleteModuleSources, indexModuleSources, moveModuleSources, MOVE_NOW_MAX_PASSAGES, type ModuleSourceRef } from '@/app-layer/usecases/module-knowledge';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { createProject, deleteProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, deleteComment } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { StubEmbeddingProvider, type EmbedOptions, type EmbeddingResult } from '@/lib/ai/embeddings';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { moduleKnowledgeSource } from '@/lib/modules/knowledge-sources';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { replaceDocContent } from '@/lib/pm/pages/projection';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-kx-a-${SUITE}`;
const B = `pm-kx-b-${SUITE}`;
/** Of an organization that never got the module. */
const WITHOUT = `pm-kx-n-${SUITE}`;
const TENANTS = [A, B, WITHOUT];
const ORG = `pm-kx-org-${SUITE}`;
const saved = { flag: process.env.MODULE_PREVIEW_PM_TENANTS, open: process.env.PM_KNOWLEDGE };

const restoreEnv = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
};

interface Person {
    userId: string;
    tenantId: string;
    role: Role;
    pmRole: string;
}
const people: Record<string, Person> = {};

function as(name: string, over: Partial<RequestContext> = {}, heldModules: GrantedModuleId[] = ['PM']): RequestContext {
    const p = people[name]!;
    const moduleRoles = { PM: p.pmRole };
    return makeRequestContext(p.role, {
        tenantId: p.tenantId,
        tenantSlug: p.tenantId,
        userId: p.userId,
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(p.role), moduleRoles as never),
        ...over,
    });
}
const olive = () => as('olive');

/** The stub, remembering what it was asked to embed. */
class Recorder extends StubEmbeddingProvider {
    calls: string[][] = [];
    fail: EmbeddingResult | null = null;
    async embed(texts: readonly string[], opts: EmbedOptions): Promise<EmbeddingResult> {
        this.calls.push([...texts]);
        return this.fail ?? super.embed(texts, opts);
    }
}
let embedder = new Recorder(384);
const vectors = createVectorRepository(createPgvectorStore());
const deps = () => ({ vectors, embedder: () => ({ ok: true as const, provider: embedder }) });

const index = (sources: readonly ModuleSourceRef[], opts: { tenantId?: string; passages?: number } = {}) =>
    indexModuleSources({ tenantId: opts.tenantId ?? A, module: 'PM', sources, passages: opts.passages }, deps());
const item = (id: string): ModuleSourceRef => ({ source: 'WorkItem', id });
const itemComment = (id: string): ModuleSourceRef => ({ source: 'WorkItemComment', id });
const page = (id: string): ModuleSourceRef => ({ source: 'Page', id });
const pageComment = (id: string): ModuleSourceRef => ({ source: 'PageComment', id });

/** The stored passages of these records as the owning role sees them, each `source: scope of the passage/scope of its vector`. */
async function stored(...ids: string[]): Promise<string[]> {
    const rows = await prisma.$queryRaw<Array<{ row: string }>>`
        SELECT c."sourceModel" || ' ' || c."sourceModule"::text || ': ' || coalesce(c."moduleScopeId", '-') || '/'
               || CASE WHEN e."id" IS NULL THEN 'no vector' ELSE coalesce(e."moduleScopeId", '-') END AS row
          FROM "KnowledgeChunk" c LEFT JOIN "KnowledgeChunkEmbedding" e ON e."chunkId" = c."id"
         WHERE c."sourceId" = ANY(${ids}) ORDER BY c."sourceModel", c."sourceId", c."chunkIndex"`;
    return rows.map((r) => r.row);
}

const textsOf = (ctx: RequestContext, sourceId: string) =>
    runInTenantContext(ctx, async (db) =>
        (await db.knowledgeChunk.findMany({ where: { tenantId: ctx.tenantId, sourceId }, orderBy: { chunkIndex: 'asc' }, select: { text: true }, take: 100 })).map((c) => c.text),
    );

/** Paragraphs too long to share a passage: `n` of them cut into `n` passages, the first with the title. */
const paragraphs = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i} says something of its own. `.repeat(26).trim()).join('\n\n');

async function storeBody(pageId: string, ...blocks: string[]): Promise<void> {
    const d = new Y.Doc();
    const content = blocks.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
    if (!replaceDocContent(d, { type: 'doc', content })) throw new Error('the fixture does not project');
    await storePageContent({ tenantId: A, pageId, state: Y.encodeStateAsUpdate(d), auditFor: [] });
}

/** Until `n` sessions of this database wait for a lock. */
async function untilWaiting(n: number): Promise<void> {
    for (let i = 0; i < 400; i += 1) {
        const [row] = await prisma.$queryRaw<Array<{ n: number }>>`
            SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (row!.n >= n) return;
        await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`${n} waiting session(s) expected`);
}

function gate(): { opened: Promise<void>; open: () => void } {
    let open = () => {};
    const opened = new Promise<void>((r) => (open = r));
    return { opened, open };
}

describeFn('the PM module’s texts in the knowledge store', () => {
    let orgId = '';
    let teamId = '';
    let one = '';
    let two = '';
    let typeId = '';
    let theirs = '';

    const newItem = async (title: string, description?: string, projectId = one) =>
        (await createWorkItem(olive(), { projectId, typeId, title, ...(description ? { description } : {}) })).id;

    /** A move as the module makes it: its rows locked, the project changed, the passages taken along. */
    const moveItem = (id: string, projectId: string, db: PrismaTx, ctx: RequestContext) =>
        db.$queryRaw`SELECT "id" FROM pm."WorkItem" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id} FOR UPDATE`
            .then(() => db.$executeRaw`UPDATE pm."WorkItem" SET "projectId" = ${projectId}, "number" = "number" + 5000 WHERE "id" = ${id}`)
            .then(() => moveModuleSources(db, ctx, { module: 'PM', source: 'WorkItem', ids: [id], moduleScopeId: projectId }));

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const id of [A, B]) await createTenantWithDek({ id, name: id, slug: id, organization: { connect: { id: orgId } } });
        await createTenantWithDek({ id: WITHOUT, name: WITHOUT, slug: WITHOUT });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const roster: Array<[string, string, Role, string]> = [
            ['olive', A, 'OWNER', 'OWNER'],
            ['vic', A, 'READER', 'VIEWER'],
            ['gus', A, 'PROJECT_GUEST', 'GUEST'],
            ['bea', B, 'OWNER', 'OWNER'],
        ];
        for (const [name, tenantId, role, pmRole] of roster) {
            const email = `pm-kx-${name}-${SUITE}@example.com`;
            const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
            await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: user.id, module: 'PM', role: pmRole } });
            people[name] = { userId: user.id, tenantId, role, pmRole };
        }
        teamId = (await createTeam(olive(), { name: 'Core' })).id;
        one = (await createProject(olive(), { teamId, name: 'One', keyPrefix: 'ONE' })).id;
        two = (await createProject(olive(), { teamId, name: 'Two', keyPrefix: 'TWO' })).id;
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
        const theirTeam = (await createTeam(as('bea'), { name: 'Core' })).id;
        theirs = (await createProject(as('bea'), { teamId: theirTeam, name: 'Theirs', keyPrefix: 'THR' })).id;
    });

    beforeEach(() => {
        process.env.PM_KNOWLEDGE = '1';
        embedder = new Recorder(384);
    });
    afterEach(() => jest.restoreAllMocks());

    afterAll(async () => {
        restoreEnv('MODULE_PREVIEW_PM_TENANTS', saved.flag);
        restoreEnv('PM_KNOWLEDGE', saved.open);
        const userIds = Object.values(people).map((p) => p.userId);
        await prisma.knowledgeChunk.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, userIds);
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await prisma.$disconnect();
    });

    describe('1. what is indexed', () => {
        it('an item, a page and a comment on each, with the module, their project and their text', async () => {
            const i = await newItem('People cannot sign in', 'The reset mail holds an expired link.\n\nIt began on Monday.');
            const ic = (await addComment(olive(), i, { body: `The link expires after one hour, <@${people.vic!.userId}> says.` })).id;
            const p = (await createPage(olive(), { projectId: one, title: 'Sign-in runbook' })).id;
            await storeBody(p, 'Ask for the address.', 'Send the mail again.');
            const pc = (await addPageComment(olive(), p, { body: 'The second step needs an owner' })).id;
            const w = (await createPage(olive(), { projectId: null, title: 'Handbook' })).id;
            const wc = (await addPageComment(olive(), w, { body: 'Who keeps this page up to date?' })).id;

            const run = await index([item(i), itemComment(ic), page(p), pageComment(pc), page(w), pageComment(wc)]);

            expect(run).toMatchObject({ refused: null, embedded: 6, stopped: null });
            expect(run.sources).toEqual([item(i), itemComment(ic), page(p), pageComment(pc), page(w), pageComment(wc)].map((s) => ({ ...s, outcome: 'INDEXED', covered: true })));
            expect(await stored(i, ic, p, pc)).toEqual([`Page PM: ${one}/${one}`, `PageComment PM: ${one}/${one}`, `WorkItem PM: ${one}/${one}`, `WorkItemComment PM: ${one}/${one}`]);
            expect(await stored(w, wc)).toEqual(['Page PM: -/-', 'PageComment PM: -/-']);
            expect(await textsOf(olive(), i)).toEqual(['People cannot sign in\n\nThe reset mail holds an expired link.\n\nIt began on Monday.']);
            expect(await textsOf(olive(), p)).toEqual(['Sign-in runbook\n\nAsk for the address.\n\nSend the mail again.']);
            // A person's id is nobody's meaning.
            expect((await textsOf(olive(), ic))[0]).not.toContain(people.vic!.userId);
        });

        it('the passage is sealed at rest', async () => {
            const i = await newItem('A sealed heading of an item');
            await index([item(i)]);
            const [row] = await prisma.$queryRaw<Array<{ text: string }>>`SELECT "text" FROM "KnowledgeChunk" WHERE "sourceId" = ${i}`;
            expect(row!.text).toMatch(/^v2:/);
        });

        it('a comment of a few words has no passage', async () => {
            const i = await newItem('With a short answer under it');
            const short = (await addComment(olive(), i, { body: 'Done, thanks!' })).id;
            expect((await index([itemComment(short)])).sources).toEqual([{ ...itemComment(short), outcome: 'SOURCE_NOT_INDEXABLE', covered: true }]);
            expect(embedder.calls).toEqual([]);
            expect(await stored(short)).toEqual([]);
        });

        it('an archived project’s item is indexed, and a deleted project’s, whose passages wait for its restore or its purge', async () => {
            const project = (await createProject(olive(), { teamId, name: 'Short lived', keyPrefix: 'SHL' })).id;
            const i = await newItem('In a project that ends', undefined, project);
            await setProjectArchived(olive(), project, true);
            expect((await index([item(i)])).sources[0]!.outcome).toBe('INDEXED');
            await setProjectArchived(olive(), project, false);
            await deleteProject(olive(), project);
            expect((await index([item(i)])).sources[0]!.outcome).toBe('UNCHANGED');
            expect(await stored(i)).toHaveLength(1);
        });

        it('another workspace’s record, named here, is read as gone and touches nothing of theirs', async () => {
            const type = (await listWorkItemTypes(as('bea')))[0]!.id;
            const i = (await createWorkItem(as('bea'), { projectId: theirs, typeId: type, title: 'Known to workspace B alone' })).id;
            expect((await index([item(i)], { tenantId: B })).sources[0]!.outcome).toBe('INDEXED');
            expect((await index([item(i)])).sources[0]!.outcome).toBe('SOURCE_NOT_INDEXABLE');
            expect(await stored(i)).toEqual([`WorkItem PM: ${theirs}/${theirs}`]);
        });
    });

    describe('2. again', () => {
        it('an unchanged item embeds nothing; an edit embeds the passage that changed; two passages a call', async () => {
            const parts = paragraphs(5, 'part').split('\n\n');
            const i = await newItem('A long description', parts.join('\n\n'));
            expect(await index([item(i)])).toMatchObject({ embedded: 5 });
            expect(embedder.calls.map((c) => c.length)).toEqual([2, 2, 1]);
            expect(MODULE_EMBED_BATCH).toBe(2);

            embedder = new Recorder(384);
            expect((await index([item(i)])).sources[0]).toMatchObject({ outcome: 'UNCHANGED', covered: true });
            expect(embedder.calls).toEqual([]);

            const changed = [...parts];
            changed[3] = changed[3]!.replaceAll('part3', 'another');
            const { version } = await prisma.workItem.findUniqueOrThrow({ where: { id: i } });
            await updateWorkItem(olive(), i, { description: changed.join('\n\n') }, version);
            expect(await index([item(i)])).toMatchObject({ embedded: 1 });
            expect(embedder.calls).toEqual([[expect.stringContaining('another')]]);
        });

        it('says nothing in the audit log, where the item itself is told by its own entries', async () => {
            const i = await newItem('Not a word of its passages', paragraphs(3, 'quiet'));
            await index([item(i)]);
            const { version } = await prisma.workItem.findUniqueOrThrow({ where: { id: i } });
            await updateWorkItem(olive(), i, { description: paragraphs(2, 'changed') }, version);
            await index([item(i)]);
            expect(await stored(i)).toHaveLength(2);
            await deleteWorkItem(olive(), i);
            await index([item(i)]);
            expect(await stored(i)).toEqual([]);
            const rows = await prisma.auditLog.findMany({ where: { tenantId: A }, select: { entity: true, entityId: true, action: true } });
            expect(rows.filter((r) => r.entity.startsWith('Knowledge'))).toEqual([]);
            expect(rows.filter((r) => r.entityId === i).map((r) => r.action)).toEqual(expect.arrayContaining(['WORK_ITEM_CREATED', 'WORK_ITEM_UPDATED', 'WORK_ITEM_DELETED']));
        });

        it('a deleted item, comment or page loses its passages', async () => {
            const i = await newItem('An item that is deleted');
            const j = await newItem('An item that stays');
            const c = (await addComment(olive(), j, { body: 'a comment that is deleted soon' })).id;
            const onDeleted = (await addComment(olive(), i, { body: 'a comment on a deleted item' })).id;
            const p = (await createPage(olive(), { projectId: one, title: 'A page that is deleted' })).id;
            const all = [item(i), item(j), itemComment(c), itemComment(onDeleted), page(p)];
            await index(all);
            expect(await stored(i, j, c, onDeleted, p)).toHaveLength(5);

            await deleteComment(olive(), j, c);
            await deleteWorkItem(olive(), i);
            await deletePage(olive(), p);
            const run = await index(all);
            expect(run.sources.map((s) => s.outcome)).toEqual(['SOURCE_NOT_INDEXABLE', 'UNCHANGED', 'SOURCE_NOT_INDEXABLE', 'SOURCE_NOT_INDEXABLE', 'SOURCE_NOT_INDEXABLE']);
            expect(run.sources.every((s) => s.covered)).toBe(true);
            expect(await stored(i, j, c, onDeleted, p)).toEqual([`WorkItem PM: ${one}/${one}`]);
        });
    });

    describe('3. what a run refuses, and when it stops', () => {
        it.each([undefined, '0'])('the deployment’s switch %s: nothing is read and nothing written', async (value) => {
            const i = await newItem('Not while it is closed');
            restoreEnv('PM_KNOWLEDGE', value);
            const read = jest.spyOn(moduleKnowledgeSource('PM', 'WorkItem'), 'read');
            expect(await index([item(i)])).toEqual({ refused: 'MODULE_KNOWLEDGE_OFF', sources: [], embedded: 0, stopped: null });
            expect(read).not.toHaveBeenCalled();
            expect(await stored(i)).toEqual([]);
        });

        it('a workspace that does not hold the module', async () => {
            expect(await index([item('whatever')], { tenantId: WITHOUT })).toMatchObject({ refused: 'MODULE_NOT_HELD', sources: [] });
        });

        it('the store or the embedding service missing', async () => {
            const input = { tenantId: A, module: 'PM' as const, sources: [item('whatever')] };
            expect(await indexModuleSources(input, { ...deps(), vectors: null })).toMatchObject({ refused: 'VECTOR_STORE_DISABLED' });
            expect(await indexModuleSources(input, { vectors, embedder: () => ({ ok: false, reason: 'EMBED_ROUTE_NOT_CONFIGURED' }) })).toMatchObject({ refused: 'EMBEDDING_NOT_CONFIGURED' });
        });

        it('a source the module does not declare is a mistake, not an answer', async () => {
            await expect(index([{ source: 'PolicyVersion', id: 'x' }])).rejects.toThrow(/declares no knowledge source/);
        });

        it('stops before the next record once the budget is spent, and never inside one', async () => {
            const ids = [await newItem('Long', paragraphs(3, 'bud')), await newItem('The second of the budget'), await newItem('The third of the budget')];
            const run = await index(ids.map(item), { passages: 2 });
            expect(run).toMatchObject({ stopped: 'BUDGET', embedded: 3 });
            expect(run.sources.map((s) => s.id)).toEqual([ids[0]]);
        });

        it('stops after three failures of the embedder in a row; what failed is not covered, and its text waits for the next run', async () => {
            const ids = await Promise.all(['a', 'b', 'c', 'd'].map((x) => newItem(`The embedder is down for ${x}`)));
            embedder.fail = { ok: false, reason: 'TIMEOUT' };
            const run = await index(ids.map(item));
            expect(run).toMatchObject({ stopped: 'FAILING', embedded: 0 });
            expect(run.sources).toEqual(ids.slice(0, 3).map((id) => ({ ...item(id), outcome: 'EMBED_FAILED', covered: false })));
            expect(await stored(ids[0]!)).toEqual([`WorkItem PM: ${one}/no vector`]);
            embedder.fail = null;
            expect(await index(ids.map(item))).toMatchObject({ embedded: 4, stopped: null });
        });

        it('a record whose read throws is an ERROR of its own, and the next is indexed', async () => {
            const [bad, good] = [await newItem('Unreadable today'), await newItem('Readable as ever')];
            const source = moduleKnowledgeSource('PM', 'WorkItem');
            const read = source.read;
            jest.spyOn(source, 'read').mockImplementation((db, ctx, ids, opts) => (ids[0] === bad ? Promise.reject(new Error('unreadable')) : read(db, ctx, ids, opts)));
            expect((await index([item(bad), item(good)])).sources).toEqual([
                { ...item(bad), outcome: 'ERROR', covered: false },
                { ...item(good), outcome: 'INDEXED', covered: true },
            ]);
        });
    });

    describe('4. a move', () => {
        it('takes the passages and their vectors along at once, and embeds nothing', async () => {
            const i = await newItem('An item that moves', paragraphs(2, 'mov'));
            const other = await newItem('An item that does not');
            await index([item(i), item(other)]);
            embedder = new Recorder(384);
            expect(await runInTenantContext(olive(), (db) => moveItem(i, two, db, olive()))).toEqual({ moved: 2, left: false });
            expect(await stored(i)).toEqual(Array(2).fill(`WorkItem PM: ${two}/${two}`));
            expect(await stored(other)).toEqual([`WorkItem PM: ${one}/${one}`]);
            expect((await index([item(i)])).sources[0]!.outcome).toBe('UNCHANGED');
            expect(embedder.calls).toEqual([]);
        });

        it('to no scope, and back', async () => {
            const p = (await createPage(olive(), { projectId: one, title: 'A page for the whole workspace' })).id;
            await index([page(p)]);
            const to = (moduleScopeId: string | null) => runInTenantContext(olive(), (db) => moveModuleSources(db, olive(), { module: 'PM', source: 'Page', ids: [p], moduleScopeId }));
            expect(await to(null)).toEqual({ moved: 1, left: false });
            expect(await stored(p)).toEqual(['Page PM: -/-']);
            expect(await to(null)).toEqual({ moved: 0, left: false });
            expect(await to(one)).toEqual({ moved: 1, left: false });
            expect(await stored(p)).toEqual([`Page PM: ${one}/${one}`]);
        });

        it('of more passages than a move may carry leaves them, and the next run brings them without embedding', async () => {
            const i = await newItem('A very long item', paragraphs(MOVE_NOW_MAX_PASSAGES + 1, 'big'));
            await index([item(i)]);
            const before = await stored(i);
            expect(before).toHaveLength(MOVE_NOW_MAX_PASSAGES + 1);
            expect(await runInTenantContext(olive(), (db) => moveItem(i, two, db, olive()))).toEqual({ moved: 0, left: true });
            expect(await stored(i)).toEqual(before);
            embedder = new Recorder(384);
            expect((await index([item(i)])).sources[0]).toMatchObject({ outcome: 'INDEXED', covered: true });
            expect(await stored(i)).toEqual(before.map(() => `WorkItem PM: ${two}/${two}`));
            expect(embedder.calls).toEqual([]);
        });

        it('in a context that does not hold the module is refused, not answered with none', async () => {
            const i = await newItem('Seen only by who holds the module');
            await index([item(i)]);
            const none = as('olive', {}, []);
            await expect(runInTenantContext(none, (db) => moveModuleSources(db, none, { module: 'PM', source: 'WorkItem', ids: [i], moduleScopeId: two }))).rejects.toThrow(/does not hold the PM module/);
            await expect(runInTenantContext(none, (db) => deleteModuleSources(db, none, { module: 'PM', source: 'WorkItem', ids: [i] }))).rejects.toThrow(/does not hold the PM module/);
        });

        it('while a run has read the item and not yet stored it: the move waits, and takes what the run stored', async () => {
            const i = await newItem('Read by a run, then moved');
            const source = moduleKnowledgeSource('PM', 'WorkItem');
            const read = source.read;
            const hasRead = gate();
            const mayGoOn = gate();
            jest.spyOn(source, 'read').mockImplementationOnce(async (...args) => {
                const text = await read(...args);
                hasRead.open();
                await mayGoOn.opened;
                return text;
            });
            const run = index([item(i)]);
            await hasRead.opened;
            const move = runInTenantContext(olive(), (db) => moveItem(i, two, db, olive()));
            await untilWaiting(1);
            mayGoOn.open();
            expect((await run).sources[0]!.outcome).toBe('INDEXED');
            await move;
            expect(await stored(i)).toEqual([`WorkItem PM: ${two}/${two}`]);
        });

        it('while a run stores a vector whose passage it has read: the vector does not stay in the old project', async () => {
            const i = await newItem('Its vector is being stored');
            embedder.fail = { ok: false, reason: 'TIMEOUT' };
            await index([item(i)]);
            expect(await stored(i)).toEqual([`WorkItem PM: ${one}/no vector`]);
            embedder.fail = null;

            // Writes of vectors wait here; reads, the read of the passage among them, do not.
            const held = gate();
            const release = gate();
            const holder = prisma.$transaction(
                async (tx) => {
                    await tx.$executeRaw`LOCK TABLE "KnowledgeChunkEmbedding" IN SHARE ROW EXCLUSIVE MODE`;
                    held.open();
                    await release.opened;
                },
                { timeout: 30_000 },
            );
            await held.opened;
            const run = index([item(i)]);
            await untilWaiting(1);
            const move = runInTenantContext(olive(), (db) => moveItem(i, two, db, olive()));
            await untilWaiting(2);
            release.open();
            await holder;
            await Promise.all([run, move]);
            expect(await stored(i)).toEqual([`WorkItem PM: ${two}/${two}`]);
        });
    });

    describe('5. a purge', () => {
        it('deletes the passages of the records it names, of that source alone', async () => {
            const [i, j] = [await newItem('Purged with its comment'), await newItem('Not purged')];
            const c = (await addComment(olive(), i, { body: 'a comment that goes with it' })).id;
            await index([item(i), item(j), itemComment(c)]);
            const drop = (source: string, ids: string[]) => runInTenantContext(olive(), (db) => deleteModuleSources(db, olive(), { module: 'PM', source, ids }));
            expect(await drop('WorkItem', [i, c])).toBe(1);
            expect(await stored(i, j, c)).toEqual([`WorkItem PM: ${one}/${one}`, `WorkItemComment PM: ${one}/${one}`]);
            expect(await drop('WorkItemComment', [c])).toBe(1);
            expect(await drop('WorkItemComment', [])).toBe(0);
            expect(await stored(c)).toEqual([]);
        });

        it('deletes everything of one scope, whatever the switch says, and nothing of GRC’s or of another workspace', async () => {
            const project = (await createProject(olive(), { teamId, name: 'Purged', keyPrefix: 'PRG' })).id;
            const i = await newItem('In the purged project', undefined, project);
            const p = (await createPage(olive(), { projectId: project, title: 'Its page' })).id;
            const j = await newItem('In another project');
            await index([item(i), page(p), item(j)]);
            delete process.env.PM_KNOWLEDGE;
            const other = as('bea');
            expect(await runInTenantContext(other, (db) => deleteModuleSources(db, other, { module: 'PM', moduleScopeId: project }))).toBe(0);
            expect(await runInTenantContext(olive(), (db) => deleteModuleSources(db, olive(), { module: 'PM', moduleScopeId: project }))).toBe(2);
            expect(await stored(i, p, j)).toEqual([`WorkItem PM: ${one}/${one}`]);
        });
    });

    describe('6. who sees the source of a passage', () => {
        let i = '';
        let ic = '';
        let p = '';
        let pc = '';
        let w = '';
        const cite = (ctx: RequestContext, source: string, ids: readonly string[]) =>
            runInPmReadContext(ctx, (db) => moduleKnowledgeSource('PM', source).cite(db, ctx, ids));
        /** What of the five a caller is shown. */
        const seen = async (ctx: RequestContext) => {
            const found = [
                ...(await cite(ctx, 'WorkItem', [i])),
                ...(await cite(ctx, 'WorkItemComment', [ic])),
                ...(await cite(ctx, 'Page', [p, w])),
                ...(await cite(ctx, 'PageComment', [pc])),
            ].map(([id]) => id);
            return Object.entries({ i, ic, p, w, pc }).flatMap(([name, id]) => (found.includes(id) ? [name] : [])).sort();
        };
        const key = (projectIds: string[] | null | undefined) =>
            as('olive', { apiKeyId: 'key', ...(projectIds === undefined ? {} : { apiKeyModuleLimits: { PM: { projectIds } } }) } as Partial<RequestContext>);
        const without = (domain: 'pm_work_items' | 'pm_pages') => {
            const ctx = olive();
            return { ...ctx, appPermissions: { ...ctx.appPermissions, [domain]: { ...ctx.appPermissions[domain], view: false } } };
        };

        beforeAll(async () => {
            process.env.PM_KNOWLEDGE = '1';
            i = await newItem('A cited item');
            ic = (await addComment(olive(), i, { body: 'a comment on the cited item' })).id;
            p = (await createPage(olive(), { projectId: one, title: 'A cited page' })).id;
            pc = (await addPageComment(olive(), p, { body: 'a comment on the cited page' })).id;
            w = (await createPage(olive(), { projectId: null, title: 'A page of the workspace' })).id;
        });

        it('cites the record a person opens, a comment as the record it is on', async () => {
            const { number } = await prisma.workItem.findUniqueOrThrow({ where: { id: i } });
            const itemRef = { record: { source: 'WorkItem', id: i }, title: 'A cited item', label: `ONE-${number}`, href: `/t/${A}/pm/work-items/ONE-${number}` };
            const pageRef = { record: { source: 'Page', id: p }, title: 'A cited page', label: null, href: `/t/${A}/pm/pages/${p}` };
            expect(await cite(olive(), 'WorkItem', [i])).toEqual(new Map([[i, itemRef]]));
            expect(await cite(olive(), 'WorkItemComment', [ic])).toEqual(new Map([[ic, itemRef]]));
            expect(await cite(olive(), 'Page', [p])).toEqual(new Map([[p, pageRef]]));
            expect(await cite(olive(), 'PageComment', [pc])).toEqual(new Map([[pc, pageRef]]));
        });

        it('a comment is not cited by the source of the other kind', async () => {
            expect((await cite(olive(), 'PageComment', [ic])).size).toBe(0);
            expect((await cite(olive(), 'WorkItemComment', [pc])).size).toBe(0);
        });

        it.each<[string, () => RequestContext, string[]]>([
            ['an owner', olive, ['i', 'ic', 'p', 'pc', 'w']],
            ['a viewer', () => as('vic'), ['i', 'ic', 'p', 'pc', 'w']],
            ['a guest', () => as('gus'), []],
            ['somebody without a role in the module', () => as('olive', { moduleRoles: {}, appPermissions: getPermissionsForRole('OWNER') } as Partial<RequestContext>), []],
            ['a role without the items’ key', () => without('pm_work_items'), ['p', 'pc', 'w']],
            ['a role without the pages’ key', () => without('pm_pages'), ['i', 'ic']],
            ['an API key of every project', () => key(null), ['i', 'ic', 'p', 'pc', 'w']],
            ['an API key of another project', () => key([two]), ['w']],
            ['an API key whose limit was not read', () => key(undefined), ['w']],
            ['the owner of another workspace', () => as('bea'), []],
            ['a request that does not hold the module', () => as('olive', {}, []), []],
        ])('%s', async (_who, ctx, expected) => {
            expect(await seen(ctx())).toEqual(expected);
        });

        it('mayRead says it of the kind before anything is searched', () => {
            const may = (ctx: RequestContext) => ['WorkItem', 'WorkItemComment', 'Page', 'PageComment'].map((s) => moduleKnowledgeSource('PM', s).mayRead(ctx));
            expect(may(olive())).toEqual([true, true, true, true]);
            expect(may(as('gus'))).toEqual([false, false, false, false]);
            expect(may(without('pm_pages'))).toEqual([true, true, false, false]);
        });

        it('a passage still filed under a project the caller sees is not cited once its item is elsewhere', async () => {
            const moved = await newItem('Moved out of sight');
            await index([item(moved)]);
            await prisma.$executeRaw`UPDATE pm."WorkItem" SET "projectId" = ${two}, "number" = "number" + 5000 WHERE "id" = ${moved}`;
            expect(await stored(moved)).toEqual([`WorkItem PM: ${one}/${one}`]);
            expect((await cite(key([one]), 'WorkItem', [moved])).size).toBe(0);
            expect((await cite(key([two]), 'WorkItem', [moved])).size).toBe(1);
        });

        it('nothing of an archived project, a deleted comment or a deleted record, though its passage is still stored', async () => {
            const project = (await createProject(olive(), { teamId, name: 'Archived', keyPrefix: 'ARC' })).id;
            const archived = await newItem('In an archived project', undefined, project);
            const kept = await newItem('With a comment that goes');
            const gone = (await addComment(olive(), kept, { body: 'a comment deleted a moment ago' })).id;
            const deleted = await newItem('Deleted a moment ago');
            const onDeleted = (await addComment(olive(), deleted, { body: 'a comment on what was deleted' })).id;
            await index([item(archived), itemComment(gone), item(deleted), itemComment(onDeleted)]);
            await setProjectArchived(olive(), project, true);
            await deleteComment(olive(), kept, gone);
            await deleteWorkItem(olive(), deleted);
            expect(await stored(archived, gone, deleted, onDeleted)).toHaveLength(4);
            expect((await cite(olive(), 'WorkItem', [archived, deleted])).size).toBe(0);
            expect((await cite(olive(), 'WorkItemComment', [gone, onDeleted])).size).toBe(0);
        });
    });
});
