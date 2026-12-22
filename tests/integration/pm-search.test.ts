/**
 * Search over the PM module (Islestone module A11b), against a real database:
 *
 *   - titles by substring and by words in any order, project names and key
 *     prefixes, a typed key (current, or left by a move) first, `%` and `_` as
 *     text;
 *   - descriptions and comments by stem in both languages and by phrase, below
 *     every title, with where and a snippet;
 *   - what is never offered, counted, quoted or hinted at: a deleted item or
 *     comment, an archived project, another workspace, anything to a GUEST;
 *     projects only to a role without the work items; nothing without the
 *     module;
 *   - the bound on content matches (Islestone's decision 250): past 2,000
 *     recent matches the older ones are left out and the answer says so, by
 *     the caller's own workspace and visible projects only;
 *   - the list's `q` over the same texts, under its own filters, and what an
 *     archived project's list keeps finding by title;
 *   - the route: the key, the limit's bound, the denial's audit entry.
 *
 * Islestone's `tests/integration/search.test.ts`, `search-content-bound.test.ts`
 * and the search half of `search-vectors.test.ts` (sub-phases 2.7b and 2.7f),
 * same licensor. The functions and vectors: `pm-search-definer.test.ts`,
 * `pm-search-vectors.test.ts`; the indexes' use: `tests/pm-perf`.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

const getTenantCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    ...jest.requireActual('@/app-layer/context'),
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { CONTENT_CANDIDATE_BOUND, SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import type { RequestContext } from '@/app-layer/types';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { searchWorkspace } from '@/app-layer/usecases/pm/search';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, listWorkItems } from '@/app-layer/usecases/pm/work-item';
import { addComment, deleteComment } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { MAX_PER_TYPE_LIMIT, type SearchResponse } from '@/lib/pm/search/types';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-srch-a-${SUITE}`;
const B = `pm-srch-b-${SUITE}`;
const ORG = `pm-srch-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A, heldModules: GrantedModuleId[] = ['PM']): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('olive', 'OWNER', 'OWNER');
const max = () => as('max');
const bea = () => as('bea', 'OWNER', 'OWNER', B);
/** Max, without one of a domain's keys. */
function without(domain: 'pm_projects' | 'pm_work_items'): RequestContext {
    const ctx = max();
    const permissions = structuredClone(ctx.appPermissions) as unknown as Record<string, Record<string, boolean>>;
    permissions[domain]!.view = false;
    return { ...ctx, appPermissions: permissions as unknown as RequestContext['appPermissions'] };
}

const of = (r: SearchResponse, type: 'workItem' | 'project') => r.hits.filter((h) => h.type === type);
const titles = (r: SearchResponse, type: 'workItem' | 'project' = 'workItem') => of(r, type).map((h) => h.title);

describeFn('search over the PM module', () => {
    let teamId = '';
    let projectId = '';
    let archivedId = '';
    let typeId = '';
    let otherProjectId = '';
    let otherTypeId = '';
    const items: Record<string, { id: string; number: number }> = {};

    const make = async (name: string, title: string, description?: string, project = projectId) => {
        const row = await createWorkItem(owner(), { projectId: project, typeId, title, ...(description ? { description } : {}) });
        items[name] = { id: row.id, number: row.number };
        return row.id;
    };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.createMany({ data: [A, B].map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, string, Role]> = [
            ['olive', A, 'OWNER'],
            ['max', A, 'EDITOR'],
            ['bea', B, 'OWNER'],
        ];
        for (const [key, tenantId, role] of people) {
            const email = `pm-srch-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        teamId = (await createTeam(owner(), { name: 'Ядро' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Login revamp', keyPrefix: 'SRA' })).id;
        archivedId = (await createProject(owner(), { teamId, name: 'Login archive', keyPrefix: 'SRZ' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        const otherTeam = await createTeam(bea(), { name: 'Other' });
        otherProjectId = (await createProject(bea(), { teamId: otherTeam.id, name: 'Login elsewhere', keyPrefix: 'SRB' })).id;
        otherTypeId = (await listWorkItemTypes(bea()))[0]!.id;

        await make('fix', 'Fix the login redirect');
        await make('copy', 'Login page copy');
        await make('after', 'Redirect after login');
        await make('percent', '100% done');
        await make('plain', '100 done');
        await make('thousand', '1000 done');
        await make('deleted', 'Deleted login item', 'фактура в изтрита задача');
        await deleteWorkItem(owner(), items.deleted!.id);
        await make('archived', 'Login in an archived project', 'фактура в архивиран проект', archivedId);
        await setProjectArchived(owner(), archivedId, true);
        const other = await createWorkItem(bea(), { projectId: otherProjectId, typeId: otherTypeId, title: 'Fix the login redirect elsewhere', description: 'фактура другаде' });
        items.other = { id: other.id, number: other.number };
        // A key left by a move: SRA-90 names "Redirect after login".
        await prisma.workItemKeyAlias.create({ data: { tenantId: A, projectId, number: 90, workItemId: items.after!.id } });

        await make('titled', 'Задачата за фактурите');
        await make('described', 'Счетоводство', `${'Въведение. '.repeat(30)}Задачите по фактурите чакат одобрение от счетоводството.`);
        await make('commented', 'Plain title');
        await addComment(max(), items.commented!.id, { body: 'Фактурата е изпратена на клиента.' });
        await make('deletedComment', 'Another title');
        const gone = await addComment(max(), items.deletedComment!.id, { body: 'фактура в изтрит коментар' });
        await deleteComment(max(), items.deletedComment!.id, gone.id);
        await make('english', 'Release', 'The invoices were running late again.');
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
        await prisma.$disconnect();
    });

    describe('titles, keys and projects', () => {
        it('finds titles by substring and project names, with the key and a link to each', async () => {
            const r = await searchWorkspace(max(), 'login');
            expect(titles(r).sort()).toEqual(['Fix the login redirect', 'Login page copy', 'Redirect after login']);
            expect(titles(r, 'project')).toEqual(['Login revamp']);
            expect(r.meta).toEqual({ query: 'login', perTypeCounts: { workItem: 3, project: 1 }, truncated: false, perTypeLimit: 5, contentMatchesBounded: false });
            const key = `SRA-${items.copy!.number}`;
            expect(of(r, 'workItem')[0]).toMatchObject({ id: items.copy!.id, subtitle: key, href: `/t/${A}/pm/work-items/${key}`, matchedIn: 'title', snippet: null });
            expect(of(r, 'project')[0]!.href).toBe(`/t/${A}/pm/projects/SRA`);
        });

        it('finds the words of a title in any order', async () => {
            expect(titles(await searchWorkspace(max(), 'redirect login')).sort()).toEqual(['Fix the login redirect', 'Redirect after login']);
        });

        it('a typed key ranks its item first, in any case, and one left by a move still finds it', async () => {
            const key = `SRA-${items.plain!.number}`;
            expect((await searchWorkspace(max(), key.toLowerCase())).hits[0]).toMatchObject({ id: items.plain!.id, subtitle: key, matchedIn: 'key' });
            expect((await searchWorkspace(max(), 'SRA-90')).hits[0]?.id).toBe(items.after!.id);
            // Another workspace's key, a deleted item's and an archived project's find no item.
            const none = [`SRB-${items.other!.number}`, `SRA-${items.deleted!.number}`, `SRZ-${items.archived!.number}`];
            const found: string[] = [];
            for (const k of none) found.push(...titles(await searchWorkspace(max(), k)));
            expect(found).toEqual([]);
        });

        it('a key prefix finds its project as an exact match', async () => {
            expect(of(await searchWorkspace(max(), 'sra'), 'project')[0]).toMatchObject({ title: 'Login revamp', score: 100, matchedIn: 'key' });
        });

        it('matches % and _ as text', async () => {
            const percent = titles(await searchWorkspace(max(), '100%'));
            expect([percent[0], percent.includes('1000 done')]).toEqual(['100% done', false]);
            expect(titles(await searchWorkspace(max(), '100_'))).not.toContain('1000 done');
        });

        it('caps each kind and says so; an empty query asks nothing', async () => {
            const r = await searchWorkspace(max(), 'login', { perTypeLimit: 1 });
            expect(r.meta).toMatchObject({ truncated: true, perTypeLimit: 1, perTypeCounts: { workItem: 1, project: 1 } });
            expect(await searchWorkspace(max(), '   ')).toEqual({
                hits: [],
                meta: { query: '', perTypeCounts: { workItem: 0, project: 0 }, truncated: false, perTypeLimit: 5, contentMatchesBounded: false },
            });
        });
    });

    describe('descriptions and comments', () => {
        it('finds a stem in a description and a comment, below the title match, with where and a snippet', async () => {
            const r = await searchWorkspace(max(), 'фактура', { perTypeLimit: 10 });
            const hits = of(r, 'workItem');
            expect(hits.map((h) => h.id).sort()).toEqual([items.titled!.id, items.described!.id, items.commented!.id].sort());
            expect(hits[0]).toMatchObject({ id: items.titled!.id, matchedIn: 'title', snippet: null });
            const described = hits.find((h) => h.id === items.described!.id)!;
            expect(described.matchedIn).toBe('description');
            expect(described.snippet).toContain('фактурите');
            expect(described.snippet!.startsWith('…')).toBe(true);
            expect(hits.find((h) => h.id === items.commented!.id)).toMatchObject({ matchedIn: 'comment', snippet: 'Фактурата е изпратена на клиента.' });
            expect(Math.max(...hits.slice(1).map((h) => h.score))).toBeLessThan(hits[0]!.score);
        });

        it('stems English, and a phrase must match as a phrase', async () => {
            const ids = async (q: string) => (await searchWorkspace(max(), q)).hits.map((h) => h.id);
            expect(await ids('invoice run')).toEqual([items.english!.id]);
            expect(await ids('"invoices were running"')).toEqual([items.english!.id]);
            expect(await ids('"running invoices"')).toEqual([]);
        });

        it('a deleted item or comment, an archived project and another workspace are never offered, counted or hinted at', async () => {
            const nothing = { workItem: 0, project: 0 };
            const answers = [];
            for (const q of ['изтрит', 'архивиран', 'другаде']) {
                const r = await searchWorkspace(owner(), q);
                answers.push([r.hits, r.meta.perTypeCounts, r.meta.truncated, r.meta.contentMatchesBounded]);
            }
            expect(answers).toEqual([1, 2, 3].map(() => [[], nothing, false, false]));
            expect((await searchWorkspace(bea(), 'фактура')).hits.map((h) => h.id)).toEqual([items.other!.id]);
        });
    });

    describe('who may ask', () => {
        it('a GUEST is refused; one holding the read keys with no project granted finds nothing', async () => {
            await expect(searchWorkspace(as('max', 'GUEST'), 'login')).rejects.toMatchObject({ status: 403 });
            const granted = { ...as('max', 'GUEST'), appPermissions: as('max', 'VIEWER').appPermissions };
            const r = await searchWorkspace(granted, 'фактура');
            expect([r.hits, r.meta.perTypeCounts, r.meta.contentMatchesBounded]).toEqual([[], { workItem: 0, project: 0 }, false]);
        });

        it('a role without the work items is offered projects only; without the projects it is refused', async () => {
            const r = await searchWorkspace(without('pm_work_items'), 'login');
            expect([titles(r), r.meta.perTypeCounts, titles(r, 'project')]).toEqual([[], { workItem: 0, project: 1 }, ['Login revamp']]);
            expect((await searchWorkspace(without('pm_work_items'), 'фактура')).hits).toEqual([]);
            await expect(searchWorkspace(without('pm_projects'), 'login')).rejects.toMatchObject({ status: 403 });
        });

        it('a workspace without the module is refused, and a context that does not hold it finds nothing', async () => {
            process.env.MODULE_PREVIEW_PM_TENANTS = B;
            try {
                await expect(searchWorkspace(owner(), 'login')).rejects.toMatchObject({ details: { reason: 'MODULE_NOT_GRANTED' } });
            } finally {
                process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
            }
            expect((await searchWorkspace(as('olive', 'OWNER', 'OWNER', A, []), 'login')).hits).toEqual([]);
        });
    });

    describe("the list's q", () => {
        const listed = async (ctx: RequestContext, query: Parameters<typeof listWorkItems>[1]) => (await listWorkItems(ctx, query)).items.map((i) => i.title).sort();

        it('finds titles, keys, stems, descriptions and comments, under the list\'s own filters', async () => {
            expect(await listed(max(), { q: 'login' })).toEqual(['Fix the login redirect', 'Login page copy', 'Redirect after login']);
            expect(await listed(max(), { q: `SRA-${items.copy!.number}` })).toEqual(['Login page copy']);
            expect(await listed(max(), { q: 'фактура' })).toEqual(['Plain title', 'Задачата за фактурите', 'Счетоводство'].sort());
            expect(await listed(max(), { q: 'фактура', assigneeId: users.max! })).toEqual([]);
            expect(await listed(max(), { q: '0%' })).toEqual(['100% done']);
        });

        it('an archived project keeps being found by title where a list includes it', async () => {
            expect(await listed(max(), { q: 'archived project', projectId: archivedId })).toEqual([]);
            expect(await listed(max(), { q: 'archived project', projectId: archivedId, includeArchived: true })).toEqual(['Login in an archived project']);
        });
    });

    describe('the bound on content matches', () => {
        const WORD = 'кооператив';
        const ALL: ProjectVisibility = { kind: 'ALL' };
        const projects: Record<string, string> = {};
        const ids: Record<string, string> = {};
        const match = (ctx: RequestContext, v: ProjectVisibility = ALL) => runInTenantContext(ctx, (db) => SearchVectorRepository.matchItems(db, ctx, v, WORD, 100));
        const found = async (ctx: RequestContext, v?: ProjectVisibility) => {
            const r = await match(ctx, v);
            return { items: r.matches.map((m) => m.workItemId), bounded: r.bounded };
        };

        /** `n` live comments on `workItemId`, written by the superuser, each with a vector through the seam's bulk path. */
        async function comments(ctx: RequestContext, workItemId: string, n: number, key: string): Promise<void> {
            await prisma.$executeRawUnsafe(
                `INSERT INTO "pm"."PmComment" ("id", "tenantId", "workItemId", "authorUserId", "body", "bodyJson", "createdAt", "updatedAt")
                 SELECT $1 || '-' || g, $2, $3, $4, 'v2:not-read', 'v2:not-read', now(), now() FROM generate_series(1, $5::int) g`,
                `${SUITE}-${key}`,
                ctx.tenantId,
                workItemId,
                ctx.userId,
                n,
            );
            const sources = Array.from({ length: n }, (_, i) => ({ workItemId, commentId: `${SUITE}-${key}-${i + 1}`, plaintext: `Коментар за ${WORD}` }));
            await runInTenantContext(ctx, (db) => SearchVectorRepository.insertBulkForSeed(db, ctx, sources));
        }
        const age = (workItemId: string, interval: string) =>
            prisma.$executeRawUnsafe(`UPDATE "pm"."SearchVector" SET "updatedAt" = now() - $2::interval WHERE "workItemId" = $1`, workItemId, interval);

        beforeAll(async () => {
            projects.old = (await createProject(owner(), { teamId, name: 'Older', keyPrefix: 'SBO' })).id;
            projects.recent = (await createProject(owner(), { teamId, name: 'Current', keyPrefix: 'SBR' })).id;
            ids.oldBest = await make('oldBest', 'Old ledger', `${WORD} ${WORD} ${WORD} ${WORD}`, projects.old);
            ids.oldTitled = await make('oldTitled', `Годишен ${WORD}`, `Описание: ${WORD}`, projects.old);
            ids.newBest = await make('newBest', 'New ledger one', `${WORD} ${WORD} ${WORD}`, projects.recent);
            ids.newOther = await make('newOther', 'New ledger two', `Описание: ${WORD}`, projects.recent);
            // With their descriptions, 2,004 matching vectors newer than any other: past the bound.
            await comments(owner(), ids.newBest, 1001, 'nb');
            await comments(owner(), ids.newOther, 1001, 'no');
            await prisma.$executeRawUnsafe(
                `UPDATE "pm"."SearchVector" SET "updatedAt" = now() - interval '1 minute' WHERE "commentId" IS NOT NULL AND "workItemId" = ANY($1::text[])`,
                [ids.newBest, ids.newOther],
            );
            await age(ids.oldBest, '3 days');
            await age(ids.oldTitled, '3 days');
            ids.b = (await createWorkItem(bea(), { projectId: otherProjectId, typeId: otherTypeId, title: 'B one', description: WORD })).id;
        });

        it('past the bound only the most recently written matches are ranked, and the read says so', async () => {
            expect(CONTENT_CANDIDATE_BOUND).toBe(2000);
            expect(await found(owner())).toEqual({ items: [ids.newBest, ids.newOther], bounded: true });
        });

        it("the bound counts only what the caller sees: another workspace's or a hidden project's texts never cut a read or set the flag", async () => {
            expect(await found(owner(), { kind: 'GRANTED', projectIds: [projects.old!] })).toEqual({ items: [ids.oldBest, ids.oldTitled], bounded: false });
            expect(await found(bea())).toEqual({ items: [ids.b], bounded: false });
        });

        it('the search says so and still finds a title in full; so does the list', async () => {
            const r = await searchWorkspace(owner(), WORD, { perTypeLimit: 10 });
            expect(r.meta.contentMatchesBounded).toBe(true);
            expect(Object.fromEntries(r.hits.map((h) => [h.id, h.matchedIn]))).toEqual({ [ids.oldTitled!]: 'title', [ids.newBest!]: 'description', [ids.newOther!]: 'description' });
            const list = await listWorkItems(owner(), { q: WORD, limit: 50 });
            expect([list.contentMatchesBounded, list.items.map((i) => i.id).sort()]).toEqual([true, [ids.newBest!, ids.newOther!, ids.oldTitled!].sort()]);
            expect((await listWorkItems(owner(), { limit: 5 })).contentMatchesBounded).toBe(false);
        });
    });

    describe('GET /api/t/<slug>/pm/search', () => {
        type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
        let GET: Handler;
        beforeAll(async () => {
            GET = ((await import('@/app/api/t/[tenantSlug]/pm/search/route')) as unknown as { GET: Handler }).GET;
        });
        const get = (qs: string) =>
            GET(new NextRequest(`http://localhost/api/t/${A}/pm/search${qs}`, { headers: { 'x-forwarded-for': '10.0.0.9' } }), { params: Promise.resolve({ tenantSlug: A }) });

        it('answers a member with ranked hits, and refuses a page past the bound', async () => {
            getTenantCtxMock.mockResolvedValue(max());
            const res = await get('?q=login&limit=2');
            const body = (await res.json()) as SearchResponse;
            expect([res.status, body.meta.perTypeLimit, of(body, 'workItem').length]).toEqual([200, 2, 2]);
            expect((await get(`?q=login&limit=${MAX_PER_TYPE_LIMIT + 1}`)).status).toBe(400);
        });

        it('refuses a caller without the key with a 403 and an AUTHZ_DENIED row', async () => {
            getTenantCtxMock.mockResolvedValue(without('pm_projects'));
            const denials = () => prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED' } });
            const before = await denials();
            expect((await get('?q=login')).status).toBe(403);
            expect(await denials()).toBe(before + 1);
        });
    });
});
