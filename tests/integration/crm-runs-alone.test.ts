/**
 * P03.H — CRM RUNS ALONE (Inflect Business), against the real database with
 * row-level security live.
 *
 * The hardening review asks for CRM "with ERP, GRC and Audit off", and for
 * the disabled side to hold too: CRM's routes, search, exports and jobs
 * refused where CRM is not held. Three workspaces:
 *
 *   - ALONE, under an organization in EXPLICIT module mode granted CRM and
 *     nothing else: the Platform and CRM, no GRC, no Audit, no ERP (flagged
 *     for ERP too, so the refusal is the grant's, not the flag's);
 *   - SWITCHED, a second workspace of that organization, which opts out of
 *     CRM part way through and back in;
 *   - LEGACY, a legacy workspace flagged for CRM whose organization holds no
 *     grant.
 *
 * P04.H adds the deal pipeline: the five-deal fixture through the real deal
 * routes in ALONE (a move replayed, refused when changed, across a stage
 * reorder, totals reconciled by currency), a demoted seller refused at the
 * next request, the deal usecases and routes refused in LEGACY, and in
 * SWITCHED a move's consumer held back while CRM is switched off.
 *
 * Every gate is the real one: the API gate the context builders call, the
 * page gates the layouts call, the usecases' own module check, and the route
 * handlers themselves, reached with a workspace API key (`*`, which resolves
 * to ADMIN's permissions before the module mask). Contexts come from the same
 * reader the request builders use; none sets `heldModules` by hand.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import {
    readOwnershipMap,
    routeId,
    routePopulation,
    routeTemplateId,
    type Module,
    type RouteOnDisk,
} from '../helpers/module-ownership';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey, verifyApiKey } from '@/lib/auth/api-key-auth';
import { assertModuleAdmitsRequest, explicitPolicyRefusesPage, readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { classifyModulePath, MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import { moduleClosedHome } from '@/lib/modules/closed-home';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { CRM_MANIFEST } from '@/lib/modules/crm/manifest';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount, getCrmAccount, listCrmAccounts } from '@/app-layer/usecases/crm/accounts';
import { createCrmLead, listCrmLeads } from '@/app-layer/usecases/crm/leads';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { readCrmConsentEligibility } from '@/app-layer/usecases/crm/consent';
import { createCrmIntakeForm, publishCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';
import { submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';
import { exportCrmImportRejects, getCrmImport, listCrmImports, mapCrmImport, stageCrmImport } from '@/app-layer/usecases/crm/imports';
import { commitCrmImport } from '@/app-layer/usecases/crm/import-commit';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import { createCrmDeal, getCrmDeal, listCrmAccountDeals, listCrmDeals, summarizeCrmPipeline } from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as leadsRoute from '@/app/api/t/[tenantSlug]/crm/leads/route';
import * as convertRoute from '@/app/api/t/[tenantSlug]/crm/leads/[leadId]/convert/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/crm/search/route';
import * as importsRoute from '@/app/api/t/[tenantSlug]/crm/imports/route';
import * as mappingRoute from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/mapping/route';
import * as commitRoute from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/commit/route';
import * as rejectsRoute from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/rejects/route';
import * as erpAccessRoute from '@/app/api/t/[tenantSlug]/erp/access/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as intakeRoute from '@/app/api/crm-intake/[publicId]/route';
import * as dealsRoute from '@/app/api/t/[tenantSlug]/crm/deals/route';
import * as dealRoute from '@/app/api/t/[tenantSlug]/crm/deals/[dealId]/route';
import * as movesRoute from '@/app/api/t/[tenantSlug]/crm/deals/[dealId]/moves/route';
import * as pipelinesRoute from '@/app/api/t/[tenantSlug]/crm/pipelines/route';
import * as reportRoute from '@/app/api/t/[tenantSlug]/crm/reports/pipeline/route';
import * as adminPipelinesRoute from '@/app/api/t/[tenantSlug]/admin/crm/pipelines/route';
import * as stageOrderRoute from '@/app/api/t/[tenantSlug]/admin/crm/pipelines/[pipelineId]/stage-order/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
/** EXPLICIT mode, CRM granted, nothing else. */
const ORG_X = `alone-x-${SUITE}`;
/** Legacy mode, nothing granted. */
const ORG_L = `alone-l-${SUITE}`;
const ALONE = `alone-1-${SUITE}`;
const SWITCHED = `alone-2-${SUITE}`;
const LEGACY = `alone-3-${SUITE}`;
const TENANTS = [ALONE, SWITCHED, LEGACY];

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
const owner: Record<string, string> = {};
const key: Record<string, string> = {};
/** People added by a test (a seller, later demoted), deleted with the owners. */
const extraUsers: string[] = [];

async function ctxOf(tenantId: string, userId: string = owner[tenantId]): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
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

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One request to a real route handler, as an API client sends it. */
async function call(
    handler: unknown,
    method: string,
    path: string,
    params: Record<string, string>,
    opts: { key?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
    const headers = new Headers(opts.headers);
    if (opts.key) headers.set('authorization', `Bearer ${opts.key}`);
    let body: BodyInit | undefined;
    if (opts.body instanceof FormData) body = opts.body;
    else if (opts.body !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(opts.body);
    }
    const req = new NextRequest(`http://localhost${path}`, { method, headers, body });
    return (handler as Handler)(req, { params: Promise.resolve(params) });
}

const gate = async (tenantId: string, pathname: string) => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, slug: true, organizationId: true } });
    return assertModuleAdmitsRequest(tenant, new NextRequest(`http://localhost${pathname}`));
};
const notGranted = { status: 404, details: { reason: MODULE_NOT_GRANTED } };

const map = readOwnershipMap();
const ownerOf = (r: RouteOnDisk): Module | undefined =>
    map.routeOverrides[routeTemplateId(r)]?.owner ?? map.routes[routeId(r)]?.owner;
/** An Audit route the map carves out of a Platform root: the policy lists roots, and the route's own gate decides. */
const carvedOut = (r: RouteOnDisk) =>
    map.routeOverrides[routeTemplateId(r)] !== undefined && map.routes[routeId(r)]?.owner === 'PLATFORM';
const tenantApis = routePopulation().filter((r) => r.surface === 'api');
const tenantPages = routePopulation().filter((r) => r.surface === 'page');
/** CRM's own routes and its section of the admin console (`admin/crm…`, P04.2b), which the module gate holds like the root. */
const isCrm = (r: RouteOnDisk) => /^(admin\/)?crm(\/|$)/.test(r.template);
const at = (r: RouteOnDisk, slug: string) =>
    r.surface === 'api' ? r.url.replace(/^\/api\/t\/acme\//, `/api/t/${slug}/`) : r.url.replace(/^\/t\/acme(?=\/|$)/, `/t/${slug}`);

const ACCOUNTS_FILE = ['name,company_number', 'Solitary Trading Ltd,BG209999991', ',209999992'].join('\n') + '\n';

function importForm(importKey: string, csv = ACCOUNTS_FILE): FormData {
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'accounts.csv');
    form.append('kind', 'ACCOUNTS');
    form.append('importKey', importKey);
    form.append('sourceCode', 'old-ledger');
    return form;
}

async function publishedForm(tenantId: string) {
    const ctx = await ctxOf(tenantId);
    const form = await createCrmIntakeForm(ctx, { title: `Contact ${randomUUID().slice(0, 6)}` });
    const published = await publishCrmIntakeForm(ctx, form.id, {
        expectedVersion: form.version,
        definition: {
            fields: [
                { field: 'personName', required: true },
                { field: 'email', required: true },
            ],
            consents: [],
            sourceCode: 'website-contact',
            assigneeUserIds: [owner[tenantId]],
        } as never,
    });
    return published.form;
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    orgId[ORG_X] = (await prisma.organization.create({ data: { name: ORG_X, slug: ORG_X, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_X], module: 'CRM' } });
    const orgOf: Record<string, string> = { [ALONE]: ORG_X, [SWITCHED]: ORG_X, [LEGACY]: ORG_L };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
        const email = `${t}-owner@example.test`;
        owner[t] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Owner ${t}` } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: t, userId: owner[t], role: Role.OWNER } });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: t, name: `alone-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: owner[t] },
        });
        key[t] = plaintext;
    }
});

afterAll(async () => {
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmImportJournalEntry.deleteMany(inTenants);
    await prisma.crmImportAlias.deleteMany(inTenants);
    await prisma.crmImportRow.deleteMany(inTenants);
    await prisma.crmImportBatch.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmIntakeSubmission.deleteMany(inTenants);
    await prisma.crmIntakeFormVersion.deleteMany(inTenants);
    await prisma.crmIntakeForm.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    // The system user a CRM job would act as, if one ran.
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = [...Object.values(owner), ...extraUsers];
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('a workspace holding CRM and nothing else (GRC, Audit and ERP off)', () => {
    it('the API gate admits every CRM and Platform route on disk, and refuses every GRC, Audit and ERP route', async () => {
        const wrong: string[] = [];
        let crmAdmitted = 0;
        for (const r of tenantApis) {
            const owned = ownerOf(r);
            const expected = owned === 'PLATFORM' || owned === 'CRM' || carvedOut(r);
            const admitted = await gate(ALONE, at(r, ALONE)).then(
                () => true,
                (e: { status?: number; details?: { reason?: string } }) => {
                    if (e.status !== 404 || e.details?.reason !== MODULE_NOT_GRANTED) throw e;
                    return false;
                },
            );
            if (admitted !== expected) wrong.push(`${r.template} (${owned}): ${admitted ? 'admitted' : 'refused'}`);
            if (admitted && owned === 'CRM') crmAdmitted++;
        }
        expect(wrong).toEqual([]);
        // Not vacuous: every CRM route the manifest lists is on disk and was admitted, and GRC, Audit and ERP routes were judged.
        expect(crmAdmitted).toBe(tenantApis.filter(isCrm).length);
        expect(new Set(tenantApis.filter(isCrm).map((r) => r.template))).toEqual(new Set([...CRM_MANIFEST.apis, ...CRM_MANIFEST.adminApis]));
        for (const owned of ['GRC', 'AUDIT', 'ERP'] as const) {
            expect({ owned, judged: tenantApis.some((r) => ownerOf(r) === owned) }).toEqual({ owned, judged: true });
        }
    });

    it('the page gates render every CRM page and refuse every GRC, Audit and ERP page', async () => {
        expect(await modulePageRefusalTarget('CRM', ALONE)).toBeNull();
        expect(await modulePageRefusalTarget('ERP', ALONE)).toBe(moduleClosedHome(ALONE));
        const wrong: string[] = [];
        for (const r of tenantPages) {
            const path = classifyModulePath(at(r, ALONE));
            const owned = ownerOf(r);
            const shown =
                path.kind === 'module'
                    ? (await modulePageRefusalTarget(path.module, ALONE)) === null
                    : !(await explicitPolicyRefusesPage(ALONE, at(r, ALONE)));
            const expected = owned === 'PLATFORM' || owned === 'CRM' || carvedOut(r);
            if (shown !== expected) wrong.push(`${r.template} (${owned}): ${shown ? 'shown' : 'refused'}`);
        }
        expect(wrong).toEqual([]);
        expect(new Set(tenantPages.filter(isCrm).map((r) => r.template))).toEqual(new Set([...CRM_MANIFEST.pages, ...CRM_MANIFEST.adminPages]));
    });

    it('a workspace key works the whole of CRM through the real routes, and reaches no GRC or ERP route', async () => {
        const k = key[ALONE];
        const base = `/api/t/${ALONE}/crm`;
        const p = { tenantSlug: ALONE };
        // The key's set: every CRM key, because the workspace holds CRM.
        const verified = await verifyApiKey(k, null);
        if (!verified.valid) throw new Error(verified.reason);
        expect(Object.values(verified.ctx.appPermissions.crm).every(Boolean)).toBe(true);

        const created = await call(accountsRoute.POST, 'POST', `${base}/accounts`, p, { key: k, body: { name: 'Lonely Mountain Ltd' } });
        expect(created.status).toBe(201);
        const account = (await created.json()) as { id: string };
        const listed = await call(accountsRoute.GET, 'GET', `${base}/accounts`, p, { key: k });
        expect(listed.status).toBe(200);
        expect(((await listed.json()) as { items: { id: string }[] }).items.map((a) => a.id)).toContain(account.id);

        const lead = await call(leadsRoute.POST, 'POST', `${base}/leads`, p, {
            key: k,
            body: { companyName: 'Hermit Supplies', personName: 'Ана Иванова', email: `hermit-${SUITE}@example.test`, submissionKey: `alone-${SUITE}` },
        });
        expect(lead.status).toBe(201);
        const { lead: made } = (await lead.json()) as { lead: { id: string; version: number } };
        const replay = await call(leadsRoute.POST, 'POST', `${base}/leads`, p, {
            key: k,
            body: { companyName: 'Hermit Supplies', personName: 'Ана Иванова', email: `hermit-${SUITE}@example.test`, submissionKey: `alone-${SUITE}` },
        });
        expect(replay.status).toBe(200);
        const converted = await call(convertRoute.POST, 'POST', `${base}/leads/${made.id}/convert`, { ...p, leadId: made.id }, {
            key: k,
            body: { version: made.version },
        });
        expect(converted.status).toBe(200);
        expect(await converted.json()).toMatchObject({ leadId: made.id, accountCreated: true, replayed: false });

        const found = await call(searchRoute.GET, 'GET', `${base}/search?q=${encodeURIComponent('ана')}`, p, { key: k });
        expect(found.status).toBe(200);
        expect(((await found.json()) as { leads: { id: string }[] }).leads.map((l) => l.id)).toContain(made.id);

        // A CSV import: stage, map, commit, and the rejects export.
        const staged = await call(importsRoute.POST, 'POST', `${base}/imports`, p, { key: k, body: importForm(`alone-${SUITE}`) });
        expect(staged.status).toBe(201);
        const { batch } = (await staged.json()) as { batch: { id: string; version: number } };
        const q = { ...p, importId: batch.id };
        const mapped = await call(mappingRoute.PUT, 'PUT', `${base}/imports/${batch.id}/mapping`, q, {
            key: k,
            body: { expectedVersion: batch.version, mapping: { name: 0, companyNumber: 1 }, defaultJurisdiction: 'BG' },
        });
        expect(mapped.status).toBe(200);
        const committed = await call(commitRoute.POST, 'POST', `${base}/imports/${batch.id}/commit`, q, { key: k, body: {} });
        expect(committed.status).toBe(200);
        expect(await committed.json()).toMatchObject({ created: 1, remaining: 0 });
        const rejects = await call(rejectsRoute.GET, 'GET', `${base}/imports/${batch.id}/rejects`, q, { key: k });
        expect(rejects.status).toBe(200);
        expect(rejects.headers.get('content-type')).toMatch(/^text\/csv/);
        expect(await rejects.text()).toContain('209999992');

        // Nothing of GRC or ERP, through the same key.
        expect((await call(controlsRoute.GET, 'GET', `/api/t/${ALONE}/controls`, p, { key: k })).status).toBe(404);
        expect((await call(erpAccessRoute.GET, 'GET', `/api/t/${ALONE}/erp/access`, p, { key: k })).status).toBe(404);
    });

    it('a visitor’s enquiry through the public form, sent twice, reaches one assigned lead', async () => {
        const form = await publishedForm(ALONE);
        const email = `visitor-${SUITE}@example.test`;
        const body = { submissionKey: `visit-${SUITE}`, formVersion: 1, fields: { personName: 'Мария Петрова', email }, consents: {} };
        for (let i = 0; i < 2; i++) {
            const res = await call(intakeRoute.POST, 'POST', `/api/crm-intake/${form.publicId}`, { publicId: form.publicId }, { body });
            expect(res.status).toBe(202);
        }
        const leads = await prisma.crmLead.findMany({ where: { tenantId: ALONE, emailHash: crmEmailHash(email) } });
        expect(leads).toHaveLength(1);
        expect(leads[0].ownerUserId).toBe(owner[ALONE]);
    });
});


interface MoneyTotal { currency: string; count: number; sumMinor: string; sum: string }
interface Summary {
    stages: Array<{ stageId: string; name: string; kind: string; count: number; totals: MoneyTotal[] }>;
    totals: { all: MoneyTotal[]; open: MoneyTotal[]; won: MoneyTotal[]; lost: MoneyTotal[] };
    filters: Record<string, string>;
}
interface DealBody { id: string; version: number; stageId: string; amountMinor: number; currency: string }
interface PipelineBody { id: string; version: number; stages: Array<{ id: string; name: string; kind: string }> }
const eurOf = (totals: MoneyTotal[]) => totals.find((x) => x.currency === 'EUR')?.sum ?? '0.00';
/** A refusal's reason, from the error envelope every route answers. */
const reasonOf = async (res: Response) => ((await res.json()) as { error?: { details?: { reason?: string } } }).error?.details?.reason;

describe('the deal pipeline in a workspace holding CRM alone (P04.H)', () => {
    /** The five deals' ids by title, made through the routes in the first case and read by the next. */
    const deals: Record<string, string> = {};

    it('runs the five-deal fixture through the real routes: a move replayed, refused when changed, across a reorder, and totals by currency', async () => {
        const k = key[ALONE];
        const base = `/api/t/${ALONE}/crm`;
        const p = { tenantSlug: ALONE };
        const json = async <T,>(res: Response, status: number): Promise<T> => {
            expect({ status: res.status }).toEqual({ status });
            return (await res.json()) as T;
        };

        const accounts: Record<string, string> = {};
        for (const name of ['Albatross Holdings', 'Brightwater Supply', 'Cedar Partners']) {
            accounts[name] = (await json<{ id: string }>(await call(accountsRoute.POST, 'POST', `${base}/accounts`, p, { key: k, body: { name } }), 201)).id;
        }
        const { items: pipelines } = await json<{ items: PipelineBody[] }>(await call(pipelinesRoute.GET, 'GET', `${base}/pipelines`, p, { key: k }), 200);
        const pipeline = pipelines[0];
        const stage = (name: string) => pipeline.stages.find((x) => x.name === name)!.id;
        const seed: Array<[string, string, string, string]> = [
            ['Albatross renewal', 'Albatross Holdings', '1250', 'New'],
            ['Brightwater fit-out', 'Brightwater Supply', '4800.00', 'Quote'],
            ['Cedar support', 'Cedar Partners', '3400', 'Negotiation'],
            ['Albatross licences', 'Albatross Holdings', '12000', 'Negotiation'],
            ['Brightwater rollout', 'Brightwater Supply', '8500', 'Quote'],
        ];
        for (const [title, account, amount, at] of seed) {
            const body = { accountId: accounts[account], title, amount, stageId: stage(at), expectedCloseDate: '2027-03-31' };
            const headers = { 'idempotency-key': `create-${SUITE}-${title.replace(/\W/g, '')}` };
            const made = await json<{ deal: DealBody; replayed: boolean }>(await call(dealsRoute.POST, 'POST', `${base}/deals`, p, { key: k, body, headers }), 201);
            deals[title] = made.deal.id;
            // A retried create returns the recorded deal.
            const again = await json<{ deal: DealBody; replayed: boolean }>(await call(dealsRoute.POST, 'POST', `${base}/deals`, p, { key: k, body, headers }), 200);
            expect({ id: again.deal.id, replayed: again.replayed }).toEqual({ id: made.deal.id, replayed: true });
        }
        const read = async (title: string) =>
            (await json<{ deal: DealBody }>(await call(dealRoute.GET, 'GET', `${base}/deals/${deals[title]}`, { ...p, dealId: deals[title] }, { key: k }), 200)).deal;
        const move = (title: string, body: Record<string, unknown>, headers?: Record<string, string>) =>
            call(movesRoute.POST, 'POST', `${base}/deals/${deals[title]}/moves`, { ...p, dealId: deals[title] }, { key: k, body, headers });
        for (const title of ['Albatross licences', 'Brightwater rollout']) {
            const deal = await read(title);
            await json(await move(title, { stageId: stage('Won'), expectedVersion: deal.version, commandId: `won-${SUITE}-${deal.version}-${title.length}` }), 201);
        }
        const report = async () => json<Summary>(await call(reportRoute.GET, 'GET', `${base}/reports/pipeline`, p, { key: k }), 200);
        const before = await report();
        expect(before.totals.all).toEqual([{ currency: 'EUR', count: 5, sumMinor: '2995000', sum: '29950.00' }]);
        expect([eurOf(before.totals.open), eurOf(before.totals.won)]).toEqual(['9450.00', '20500.00']);

        // The gate: €1,250 from New to Negotiation, sent with the Idempotency-Key header.
        const renewal = await read('Albatross renewal');
        const command = { 'idempotency-key': `move-${SUITE}-gate` };
        const toNegotiation = { stageId: stage('Negotiation'), expectedVersion: renewal.version };
        const first = await json<{ result: unknown; change: { id: string }; replayed: boolean }>(await move('Albatross renewal', toNegotiation, command), 201);
        expect(first.result).toEqual({ stageId: stage('Negotiation'), version: renewal.version + 1 });
        // Submitted twice: the first result.
        const second = await json<typeof first>(await move('Albatross renewal', toNegotiation, command), 200);
        expect({ change: second.change.id, result: second.result, replayed: second.replayed }).toEqual({ change: first.change.id, result: first.result, replayed: true });
        // The stages are reordered during the retry (the admin console's own route): still the first result.
        const open = pipeline.stages.filter((x) => x.kind === 'OPEN').map((x) => x.id);
        await json(
            await call(stageOrderRoute.PUT, 'PUT', `/api/t/${ALONE}/admin/crm/pipelines/${pipeline.id}/stage-order`, { ...p, pipelineId: pipeline.id }, {
                key: k,
                body: { stageIds: [...open].reverse(), expectedVersion: pipeline.version },
            }),
            200,
        );
        const third = await json<typeof first>(await move('Albatross renewal', toNegotiation, command), 200);
        expect(third.change.id).toBe(first.change.id);
        // The destination changed on a later submission: refused, and the deal stays where the first move put it.
        const changed = await move('Albatross renewal', { stageId: stage('Quote'), expectedVersion: renewal.version }, command);
        expect({ status: changed.status, reason: await reasonOf(changed) }).toEqual({
            status: 409,
            reason: 'CRM_DEAL_COMMAND_REUSED',
        });
        // Two commands reusing one identifier: the same id on another deal is refused too.
        const cedar = await read('Cedar support');
        expect((await move('Cedar support', { stageId: stage('Quote'), expectedVersion: cedar.version }, command)).status).toBe(409);
        expect((await read('Albatross renewal')).stageId).toBe(stage('Negotiation'));
        // One transition and one outbox event for the command.
        const changes = await prisma.crmStageChange.findMany({ where: { tenantId: ALONE, commandId: command['idempotency-key'] } });
        expect(changes).toHaveLength(1);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: ALONE, entityType: 'CrmStageChange', entityId: changes[0].id } })).toBe(1);

        const after = await report();
        const column = (name: string) => after.stages.find((x) => x.name === name)!;
        expect({ count: column('New').count, new: eurOf(column('New').totals), negotiation: eurOf(column('Negotiation').totals) }).toEqual({
            count: 0,
            new: '0.00',
            negotiation: '4650.00',
        });
        expect([eurOf(after.totals.won), eurOf(after.totals.open), eurOf(after.totals.all), after.totals.all[0].count]).toEqual([
            '20500.00',
            '9450.00',
            '29950.00',
            5,
        ]);

        // A move into another pipeline without an explicit transfer is refused.
        const other = await json<PipelineBody>(
            await call(adminPipelinesRoute.POST, 'POST', `/api/t/${ALONE}/admin/crm/pipelines`, p, { key: k, body: { name: `Partners ${SUITE}` } }),
            201,
        );
        const across = await move('Cedar support', { stageId: other.stages[0].id, expectedVersion: cedar.version, commandId: `across-${SUITE}` });
        expect({ status: across.status, reason: await reasonOf(across) }).toEqual({
            status: 400,
            reason: 'CRM_DEAL_MOVE_ACROSS_PIPELINES',
        });

        // Reconcile by currency: a dollar deal is its own total, and each currency's list sums to its report total.
        await json(
            await call(dealsRoute.POST, 'POST', `${base}/deals`, p, {
                key: k,
                body: { accountId: accounts['Cedar Partners'], title: 'Cedar US pilot', amount: '2500.50', currency: 'USD', createKey: `usd-${SUITE}` },
            }),
            201,
        );
        const mixed = await report();
        expect(mixed.totals.all.map((x) => [x.currency, x.count, x.sum])).toEqual([
            ['EUR', 5, '29950.00'],
            ['USD', 1, '2500.50'],
        ]);
        for (const total of mixed.totals.all) {
            const query = new URLSearchParams({ ...mixed.filters, currency: total.currency }).toString();
            const listed = await json<{ items: DealBody[] }>(await call(dealsRoute.GET, 'GET', `${base}/deals?${query}`, p, { key: k }), 200);
            expect({ currency: total.currency, count: listed.items.length, sumMinor: String(listed.items.reduce((n, d) => n + d.amountMinor, 0)) }).toEqual({
                currency: total.currency,
                count: total.count,
                sumMinor: total.sumMinor,
            });
        }
    });

    it('a seller demoted to a reader is refused at the next request, and a missing key never moves a deal', async () => {
        const email = `seller-${SUITE}@example.test`;
        const seller = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Seller Alone' } })).id;
        extraUsers.push(seller);
        const membership = await prisma.tenantMembership.create({ data: { tenantId: ALONE, userId: seller, role: Role.EDITOR } });
        const asSeller = await ctxOf(ALONE, seller);
        expect(asSeller.appPermissions.crm.deals_manage).toBe(true);
        const accountId = (await createCrmAccount(asSeller, { name: 'Demotion Trading' })).id;
        const { deal } = await createCrmDeal(asSeller, { accountId, title: 'Demotion trial', amount: '700' });
        const [pipeline] = await listCrmPipelines(asSeller);
        const quote = pipeline.stages.find((x) => x.name === 'Quote')!.id;
        const moved = await moveCrmDeal(asSeller, deal.id, { toStageId: quote, expectedVersion: deal.version, commandId: `demote-${SUITE}-1` });

        await prisma.tenantMembership.update({ where: { id: membership.id }, data: { role: Role.READER } });
        // The next request builds its context from the membership as it is now.
        const asReader = await ctxOf(ALONE, seller);
        expect(asReader.appPermissions.crm.deals_manage).toBe(false);
        const newStage = pipeline.stages.find((x) => x.name === 'New')!.id;
        await expect(
            moveCrmDeal(asReader, deal.id, { toStageId: newStage, expectedVersion: moved.result.version, commandId: `demote-${SUITE}-2` }),
        ).rejects.toMatchObject({ status: 403 });
        // Seeing stays; working does not.
        expect((await getCrmDeal(asReader, deal.id)).deal).toMatchObject({ stageId: quote, version: moved.result.version, canWork: false });
        expect(await prisma.crmStageChange.count({ where: { tenantId: ALONE, dealId: deal.id } })).toBe(2);
    });
});

describe('a workspace without CRM', () => {
    it('the API gate refuses every CRM route on disk, and the page gate sends every CRM page home', async () => {
        const admitted: string[] = [];
        for (const r of tenantApis.filter(isCrm)) {
            await gate(LEGACY, at(r, LEGACY)).then(
                () => admitted.push(r.template),
                (e) => expect(e).toMatchObject(notGranted),
            );
        }
        expect(admitted).toEqual([]);
        expect(await modulePageRefusalTarget('CRM', LEGACY)).toBe(moduleClosedHome(LEGACY));
        // The legacy product is untouched: a GRC route is admitted by this gate.
        await expect(gate(LEGACY, `/api/t/${LEGACY}/controls`)).resolves.toBeUndefined();
    });

    it('refuses every CRM usecase, search and export, whatever the role holds', async () => {
        const ctx = await ctxOf(LEGACY);
        expect(ctx.heldModules).toEqual([]);
        expect(Object.values(ctx.appPermissions.crm).some(Boolean)).toBe(false);
        // A context claiming CRM is refused too: the usecases read the workspace, not the claim.
        const forged = { ...ctx, heldModules: ['CRM'], appPermissions: { ...ctx.appPermissions, crm: Object.fromEntries(Object.keys(ctx.appPermissions.crm).map((k) => [k, true])) } } as unknown as RequestContext;
        for (const c of [ctx, forged]) {
            await expect(listCrmAccounts(c)).rejects.toMatchObject(notGranted);
            await expect(createCrmAccount(c, { name: 'Nobody Ltd' })).rejects.toMatchObject(notGranted);
            await expect(listCrmLeads(c)).rejects.toMatchObject(notGranted);
            await expect(createCrmLead(c, { personName: 'Nobody' })).rejects.toMatchObject(notGranted);
            await expect(searchCrm(c, 'anything')).rejects.toMatchObject(notGranted);
            await expect(listCrmImports(c)).rejects.toMatchObject(notGranted);
            await expect(
                stageCrmImport(c, { importKey: 'k', kind: 'ACCOUNTS', sourceCode: 's', bytes: new TextEncoder().encode(ACCOUNTS_FILE) }),
            ).rejects.toMatchObject(notGranted);
            await expect(exportCrmImportRejects(c, 'missing', { locale: 'en' })).rejects.toMatchObject(notGranted);
            await expect(readCrmConsentEligibility(c, { channel: 'EMAIL', value: 'a@example.test', purposeKey: 'news' } as never)).rejects.toMatchObject(notGranted);
            await expect(createCrmIntakeForm(c, { title: 'Contact' })).rejects.toMatchObject(notGranted);
            // The deal pipeline (P04.H): reads, writes, the report and the account's Deals tab.
            await expect(listCrmPipelines(c)).rejects.toMatchObject(notGranted);
            await expect(listCrmDeals(c, {})).rejects.toMatchObject(notGranted);
            await expect(summarizeCrmPipeline(c)).rejects.toMatchObject(notGranted);
            await expect(createCrmDeal(c, { accountId: 'acc-missing', title: 'Nobody', amount: '1' })).rejects.toMatchObject(notGranted);
            await expect(
                moveCrmDeal(c, 'deal-missing', { toStageId: 'stage-missing', expectedVersion: 1, commandId: `nobody-${SUITE}` }),
            ).rejects.toMatchObject(notGranted);
            await expect(listCrmAccountDeals(c, 'acc-missing')).rejects.toMatchObject(notGranted);
        }
        expect(await prisma.crmAccount.count({ where: { tenantId: LEGACY } })).toBe(0);
        expect(await prisma.crmImportBatch.count({ where: { tenantId: LEGACY } })).toBe(0);
        expect(await prisma.crmPipeline.count({ where: { tenantId: LEGACY } })).toBe(0);
        expect(await prisma.crmDeal.count({ where: { tenantId: LEGACY } })).toBe(0);
    });

    it('a workspace key holds no CRM key and every CRM route answers 404', async () => {
        const verified = await verifyApiKey(key[LEGACY], null);
        if (!verified.valid) throw new Error(verified.reason);
        expect(Object.values(verified.ctx.appPermissions.crm).some(Boolean)).toBe(false);
        const p = { tenantSlug: LEGACY };
        for (const [handler, method, path, body] of [
            [accountsRoute.GET, 'GET', 'accounts', undefined],
            [accountsRoute.POST, 'POST', 'accounts', { name: 'Nobody Ltd' }],
            [searchRoute.GET, 'GET', 'search?q=x', undefined],
            [importsRoute.GET, 'GET', 'imports', undefined],
            [pipelinesRoute.GET, 'GET', 'pipelines', undefined],
            [dealsRoute.GET, 'GET', 'deals', undefined],
            [dealsRoute.POST, 'POST', 'deals', { accountId: 'acc-missing', title: 'Nobody', amount: '1' }],
            [reportRoute.GET, 'GET', 'reports/pipeline', undefined],
        ] as const) {
            const res = await call(handler, method, `/api/t/${LEGACY}/crm/${path}`, p, { key: key[LEGACY], body });
            expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
        }
    });
});

describe('a workspace that switches CRM off, then on', () => {
    it('refuses everything at the next request, a context built while held included, and keeps the records for its return', async () => {
        const before = await ctxOf(SWITCHED);
        expect(before.heldModules).toEqual(['CRM']);
        const account = await createCrmAccount(before, { name: 'Interrupted Ltd' });
        const staged = await stageCrmImport(before, {
            importKey: `switch-${SUITE}`,
            kind: 'ACCOUNTS',
            sourceCode: 'old-ledger',
            bytes: new TextEncoder().encode(ACCOUNTS_FILE),
        });
        await mapCrmImport(before, staged.batch.id, {
            expectedVersion: staged.batch.version,
            mapping: { name: 0, companyNumber: 1 },
            defaultJurisdiction: 'BG',
        });
        const form = await publishedForm(SWITCHED);

        await prisma.tenantModuleOptOut.create({ data: { tenantId: SWITCHED, module: 'CRM' } });

        // The context built while CRM was held still says so; every usecase reads the workspace again.
        expect(before.heldModules).toEqual(['CRM']);
        await expect(getCrmAccount(before, account.id)).rejects.toMatchObject(notGranted);
        await expect(listCrmAccounts(before)).rejects.toMatchObject(notGranted);
        await expect(searchCrm(before, 'Interrupted')).rejects.toMatchObject(notGranted);
        await expect(commitCrmImport(before, staged.batch.id)).rejects.toMatchObject(notGranted);
        await expect(exportCrmImportRejects(before, staged.batch.id, { locale: 'en' })).rejects.toMatchObject(notGranted);
        await expect(createCrmLead(before, { personName: 'Late Lead' })).rejects.toMatchObject(notGranted);
        // A context built now holds nothing of CRM.
        const after = await ctxOf(SWITCHED);
        expect(after.heldModules).toEqual([]);
        expect(Object.values(after.appPermissions.crm).some(Boolean)).toBe(false);
        // The routes, the page and the public form refuse; in explicit mode the workspace now reaches the Platform alone.
        const p = { tenantSlug: SWITCHED };
        expect((await call(accountsRoute.GET, 'GET', `/api/t/${SWITCHED}/crm/accounts`, p, { key: key[SWITCHED] })).status).toBe(404);
        expect(
            (await call(rejectsRoute.GET, 'GET', `/api/t/${SWITCHED}/crm/imports/${staged.batch.id}/rejects`, { ...p, importId: staged.batch.id }, { key: key[SWITCHED] })).status,
        ).toBe(404);
        expect((await call(controlsRoute.GET, 'GET', `/api/t/${SWITCHED}/controls`, p, { key: key[SWITCHED] })).status).toBe(404);
        expect(await modulePageRefusalTarget('CRM', SWITCHED)).toBe(moduleClosedHome(SWITCHED));
        const enquiry = { submissionKey: `switch-${SUITE}`, formVersion: 1, fields: { personName: 'Late Visitor', email: `late-${SUITE}@example.test` }, consents: {} };
        await expect(submitCrmIntake(form.publicId, enquiry)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmLead.count({ where: { tenantId: SWITCHED } })).toBe(0);
        // The other workspace of the organization keeps CRM.
        expect((await ctxOf(ALONE)).heldModules).toEqual(['CRM']);

        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: SWITCHED, module: 'CRM' } });

        // Back: the records are as they were, and the import commits where it left off.
        const back = await ctxOf(SWITCHED);
        expect((await getCrmAccount(back, account.id)).name).toBe('Interrupted Ltd');
        expect((await getCrmImport(back, staged.batch.id)).status).toBe('READY');
        expect(await commitCrmImport(back, staged.batch.id)).toMatchObject({ created: 1, remaining: 0 });
        expect(await submitCrmIntake(form.publicId, enquiry)).toEqual({ status: 'RECEIVED' });
        expect(await prisma.crmLead.count({ where: { tenantId: SWITCHED } })).toBe(1);
    });
});

describe('a deal moved while CRM is held, then CRM switched off (P04.H)', () => {
    it('refuses the deal to a context built while held, and its consumer never applies the move: the dispatcher holds it back and the job pauses', async () => {
        const held = await ctxOf(SWITCHED);
        const account = await createCrmAccount(held, { name: 'Paused Outcome Ltd' });
        const { deal } = await createCrmDeal(held, { accountId: account.id, title: 'Paused win', amount: '900' });
        const [pipeline] = await listCrmPipelines(held);
        const won = pipeline.stages.find((x) => x.kind === 'WON')!.id;
        const moved = await moveCrmDeal(held, deal.id, { toStageId: won, expectedVersion: deal.version, commandId: `paused-${SUITE}` });
        const event = await prisma.moduleOutboxEvent.findFirstOrThrow({ where: { tenantId: SWITCHED, entityId: moved.change.id } });

        await prisma.tenantModuleOptOut.create({ data: { tenantId: SWITCHED, module: 'CRM' } });
        try {
            await expect(getCrmDeal(held, deal.id)).rejects.toMatchObject(notGranted);
            await expect(summarizeCrmPipeline(held)).rejects.toMatchObject(notGranted);
            await expect(
                moveCrmDeal(held, deal.id, { toStageId: won, expectedVersion: moved.result.version, commandId: `paused-${SUITE}-2` }),
            ).rejects.toMatchObject(notGranted);
            const p = { tenantSlug: SWITCHED };
            expect((await call(dealsRoute.GET, 'GET', `/api/t/${SWITCHED}/crm/deals`, p, { key: key[SWITCHED] })).status).toBe(404);
            expect(
                (
                    await call(movesRoute.POST, 'POST', `/api/t/${SWITCHED}/crm/deals/${deal.id}/moves`, { ...p, dealId: deal.id }, {
                        key: key[SWITCHED],
                        body: { stageId: won, expectedVersion: moved.result.version, commandId: `paused-${SUITE}-3` },
                    })
                ).status,
            ).toBe(404);

            // The job, delivered anyway, pauses: the registry asks the grant when it runs.
            const payload = {
                tenantId: SWITCHED,
                outboxEventId: event.id,
                entityType: event.entityType,
                entityId: event.entityId,
                policyRevision: event.policyRevision,
            };
            const ran = await executorRegistry.execute('crm-deal-stage-changed', payload);
            expect(ran).toMatchObject({ success: true, pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' } });
            // The dispatcher holds the event back for good, and publishes nothing.
            const published: string[] = [];
            const pass = await dispatchModuleOutbox(
                { tenantId: SWITCHED },
                { isConsumer: async (name) => executorRegistry.has(name), publish: async (name) => void published.push(name) },
            );
            expect({ published, heldBack: pass.heldBack >= 1 }).toEqual({ published: [], heldBack: true });
            expect(await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: event.id }, select: { heldBackCode: true, publishedAt: true, consumedAt: true } })).toEqual({
                heldBackCode: 'MODULE_NOT_HELD',
                publishedAt: null,
                consumedAt: null,
            });
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: SWITCHED, module: 'CRM' } });
        }

        // Back on: the deal is as it was, and the held-back event is never published, so the account stays a prospect.
        const back = await ctxOf(SWITCHED);
        expect((await getCrmDeal(back, deal.id)).deal).toMatchObject({ stageId: won, version: moved.result.version });
        const again: string[] = [];
        await dispatchModuleOutbox({ tenantId: SWITCHED }, { isConsumer: async () => true, publish: async (name) => void again.push(name) });
        expect(again).toEqual([]);
        expect((await prisma.crmAccount.findUniqueOrThrow({ where: { id: account.id }, select: { status: true } })).status).toBe('PROSPECT');
    });
});

describe('CRM’s background work follows the grant, and nothing of CRM is in the legacy search', () => {
    it('every registered crm- job is one CRM declares, and the palette asks CRM on CRM’s own route', () => {
        expect(CRM_MANIFEST.search).toEqual(['crm.search.quick']);
        expect(CRM_MANIFEST.apis).toContain('crm/search/quick');
        const registered = executorRegistry.listRegistered();
        expect(registered.length).toBeGreaterThan(0);
        expect(registered.filter((name) => /^crm-/.test(name)).sort()).toEqual([...CRM_MANIFEST.jobs].sort());
    });

    it('a crm- job is admitted only for a workspace that holds CRM when it runs', async () => {
        expect(await readModuleJobAdmission('CRM', { tenantId: ALONE })).toMatchObject({ admitted: true, heldModules: ['CRM'] });
        expect(await readModuleJobAdmission('ERP', { tenantId: ALONE })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(await readModuleJobAdmission('CRM', { tenantId: LEGACY })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(await readModuleJobAdmission('CRM', {})).toEqual({ admitted: false, reason: 'NO_TENANT' });

        await prisma.tenantModuleOptOut.create({ data: { tenantId: SWITCHED, module: 'CRM' } });
        expect(await readModuleJobAdmission('CRM', { tenantId: SWITCHED })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: SWITCHED, module: 'CRM' } });
        expect(await readModuleJobAdmission('CRM', { tenantId: SWITCHED })).toMatchObject({ admitted: true });
    });
});
