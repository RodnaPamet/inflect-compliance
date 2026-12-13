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

async function ctxOf(tenantId: string): Promise<RequestContext> {
    const userId = owner[tenantId];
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
    opts: { key?: string; body?: unknown } = {},
): Promise<Response> {
    const headers = new Headers();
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
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(owner);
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
        expect(await modulePageRefusalTarget('ERP', ALONE)).toBe(`/t/${ALONE}/dashboard`);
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
        expect(await modulePageRefusalTarget('CRM', LEGACY)).toBe(`/t/${LEGACY}/dashboard`);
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
        }
        expect(await prisma.crmAccount.count({ where: { tenantId: LEGACY } })).toBe(0);
        expect(await prisma.crmImportBatch.count({ where: { tenantId: LEGACY } })).toBe(0);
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
        expect(await modulePageRefusalTarget('CRM', SWITCHED)).toBe(`/t/${SWITCHED}/dashboard`);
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

describe('CRM’s background work follows the grant, and nothing of CRM is in the legacy search', () => {
    it('every registered crm- job is one CRM declares, and CRM has no global search entry', () => {
        expect(CRM_MANIFEST.search).toEqual([]);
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
