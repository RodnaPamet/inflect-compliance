/**
 * The hardening review of corporate tax and SAF-T filings (Inflect Business
 * P19.H): who reaches a filing route. The routes are read from disk, so a new
 * one is reviewed here or fails here. What two people pressing at once leave
 * behind, and what the database refuses by itself, are in
 * erp-filing-review-races.test.ts and erp-filing-review-database.test.ts.
 * Synthetic companies and numbers only; nothing reaches the tax authority.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { day, filingDesk } from '../helpers/erp-filing-stand-in';
import { address, saftProfile } from '../helpers/erp-saft-files';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { runInTenantContext } from '@/lib/db-context';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import { moduleClosedHome } from '@/lib/modules/closed-home';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { moduleRail, switcherEntries } from '@/lib/modules/navigation';
import { hashForLookup } from '@/lib/security/encryption';
import { readHeldModulesById, readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { addErpCitEntry } from '@/app-layer/usecases/erp/cit/entries';
import { prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { getErpFilingRules } from '@/app-layer/usecases/erp/filing/packets';

/** The person a request is signed in as; `null` leaves the API key to answer. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});
jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: jest.requireActual('../helpers/erp-filing-stand-in').packetServiceOf }));
jest.mock('@/lib/erp/filing/brake', () => jest.requireActual('../helpers/erp-filing-stand-in').brake(jest.requireActual('@/lib/erp/filing/brake')));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(400_000);
// T1 is an EXPLICIT organization's workspace: ERP alone, with CRM, GRC and Audit off.
const w = ledgerWorld(prisma, 'erpfilrev', { explicitT1: true });
const t = taxWorld(prisma, w);
const f = filingWorld(prisma, w, t);
const desk = filingDesk(prisma, w, t, f, 'FR');

const suite = randomUUID().slice(0, 8);
const SHA = 'd'.repeat(64);
const SAF_T = { service: 'SAF_T', periodLabel: '2026-01' };

// ─── The routes, as they are on disk ──────────────────────────────────────

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/filings');

function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}

interface FilingRoute {
    /** `POST packets/[packetId]/submit`; the register itself is `GET` and `POST`. */
    readonly name: string;
    readonly method: string;
    readonly file: string;
}
const ROUTES: FilingRoute[] = routeFiles(ROOT).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => ({
        name: `${m[1]} ${file.slice(ROOT.length + 1, -'route.ts'.length).replace(/\/$/, '')}`.trim(), method: m[1], file,
    }))).sort((a, b) => a.name.localeCompare(b.name));
const READS = ROUTES.filter((r) => r.method === 'GET');
const WRITES = ROUTES.filter((r) => r.method !== 'GET');
const FILE = 'GET packets/[packetId]/files/[fileKind]';
const SETTING = 'PUT approver-setting';
/** The route's own refusal names no reason. One about the person's own work does, and would hide a route that asks for less. */
const NO_RIGHT = null;

type Key = 'accounting_manage' | 'accounting_approve' | 'filings_manage';
/** The right each write asks for. A bookkeeper prepares; an owner or an administrator also approves and files. */
const NEEDS: Record<string, Key> = {
    'POST': 'filings_manage', 'POST [filingId]/handoff': 'filings_manage', 'POST [filingId]/outcome': 'filings_manage', 'POST attempts': 'filings_manage',
    'POST attempts/[attemptId]/handoff': 'filings_manage', 'POST attempts/[attemptId]/not-sent': 'filings_manage', 'POST attempts/[attemptId]/owner': 'filings_manage',
    'POST attempts/[attemptId]/processing-decision': 'filings_manage', 'POST attempts/[attemptId]/receipt': 'filings_manage', 'POST attempts/[attemptId]/receipt-withdrawal': 'filings_manage',
    'POST attempts/[attemptId]/signing-refusal': 'filings_manage', 'POST attempts/[attemptId]/uncertain': 'filings_manage', 'POST scope': 'filings_manage',
    'POST packets': 'accounting_manage', 'POST packets/[packetId]/continue': 'accounting_manage', 'POST packets/[packetId]/submit': 'accounting_manage',
    'POST packets/[packetId]/withdraw': 'accounting_manage', 'POST corporate-tax/entries': 'accounting_manage', 'POST corporate-tax/entries/[entryId]/remove': 'accounting_manage',
    'PUT corporate-tax/facts': 'accounting_manage', 'PUT corporate-tax/profile': 'accounting_manage', 'PUT saft/mappings': 'accounting_manage', 'PUT saft/parties/[partyId]': 'accounting_manage', 'PUT saft/profile': 'accounting_manage',
    'PUT approver-setting': 'accounting_approve', 'POST packets/[packetId]/decision': 'accounting_approve', 'POST rules/reviews': 'accounting_approve', 'POST scope/[positionId]/decision': 'accounting_approve',
};

/** The records of T1 every request below names. */
const id = { bookId: '', packetId: '', filingId: '', attemptId: '', authorityId: '', positionId: '', entryId: '', partyId: '', rulesHash: SHA };

const QUERY: Record<string, () => Record<string, string>> = {
    'GET approver-setting': () => ({ bookId: id.bookId }), 'GET attempts': () => ({ bookId: id.bookId }), 'GET attempts/unresolved': () => ({ bookId: id.bookId }),
    'GET calendar': () => ({ bookId: id.bookId, year: '2026' }), 'GET corporate-tax': () => ({ bookId: id.bookId, taxYear: '2026' }), 'GET corporate-tax/estimate': () => ({ bookId: id.bookId, taxYear: '2026' }),
    'GET corporate-tax/profile': () => ({ bookId: id.bookId }), 'GET packets': () => ({ bookId: id.bookId }), 'GET rules': () => ({ bookId: id.bookId, ...SAF_T }), 'GET saft/mappings': () => ({ bookId: id.bookId, mappingKind: 'ACCOUNT' }),
    'GET saft/parties': () => ({ bookId: id.bookId, partyKind: 'CUSTOMER' }), 'GET saft/parties/[partyId]': () => ({ bookId: id.bookId, partyKind: 'CUSTOMER' }), 'GET saft/profile': () => ({ bookId: id.bookId }),
    'GET saft/readiness': () => ({ bookId: id.bookId, periodLabel: '2026-01' }), 'GET saft/units': () => ({ words: 'kilogram' }), 'GET scope': () => ({ bookId: id.bookId }),
    'GET scope/in-force': () => ({ bookId: id.bookId, ...SAF_T }),
};

type Body = Record<string, unknown>;
const now = () => new Date().toISOString();
const act = (over: Body): Body => ({ expectedVersion: 1, commandId: t.cmd(), ...over });
/** A body each write accepts, so a refusal is about the person and never about the form. */
const BODY: Record<string, () => Body> = {
    'POST': () => ({ bookId: id.bookId, service: 'SAF_T', periodLabel: '2026-04', deadline: '2026-05-14' }),
    'POST [filingId]/handoff': () => ({ authorityId: id.authorityId, expectedVersion: 1 }),
    'POST [filingId]/outcome': () => ({ outcome: 'NOT_REQUIRED', expectedVersion: 1 }),
    'POST attempts': () => ({ packetId: id.packetId, authorityId: id.authorityId, ownerUserId: w.user.owner, commandId: t.cmd() }),
    'POST attempts/[attemptId]/handoff': () => act({}),
    'POST attempts/[attemptId]/not-sent': () => act({ code: 'CANCELLED_BEFORE_HANDOFF' }),
    'POST attempts/[attemptId]/owner': () => act({ ownerUserId: w.user.controller }),
    'POST attempts/[attemptId]/processing-decision': () => act({ outcome: 'ACCEPTED', decidedAt: now(), acquisition: 'PORTAL', noticeSha256: SHA }),
    'POST attempts/[attemptId]/receipt': () => act({ incomingNumber: `NAP-${suite}`, receivedAt: now(), acquisition: 'PORTAL' }),
    'POST attempts/[attemptId]/receipt-withdrawal': () => act({ code: 'ANOTHER_FILING', acquisition: 'PORTAL', evidenceSha256: SHA }),
    'POST attempts/[attemptId]/signing-refusal': () => act({ code: 'SIGNER_DECLINED' }),
    'POST attempts/[attemptId]/uncertain': () => act({ code: 'PORTAL_NO_ANSWER' }),
    'POST scope': () => ({
        bookId: id.bookId, scopeDecision: 'IN_SCOPE', effectiveFrom: '2026-01-01', basisCode: 'SAFT_COHORT_1', proofRef: 'DMS-114', proofSha256: SHA, commandId: t.cmd(),
        facts: { service: 'SAF_T', foundedYear: 2001, vatRegistered: true, exemptKind: null, leftScopeOn: null, years: [{ year: 2023, size: 'LARGE', netSales: null, napReceipts: '2000000.00' }] },
    }),
    'POST scope/[positionId]/decision': () => ({ expectedVersion: 1, outcome: 'APPROVED' }),
    'POST packets': () => ({ bookId: id.bookId, service: 'CIT_ANNUAL_RETURN', periodLabel: '2025', commandId: t.cmd() }),
    'POST packets/[packetId]/continue': () => ({ expectedVersion: 1 }),
    'POST packets/[packetId]/submit': () => ({ expectedVersion: 2 }),
    'POST packets/[packetId]/withdraw': () => ({ expectedVersion: 4, code: 'PREPARED_IN_ERROR' }),
    'POST packets/[packetId]/decision': () => ({ decision: 'APPROVE', expectedVersion: 3, contentHash: SHA, acceptedWarnings: [] }),
    'POST rules/reviews': () => ({ bookId: id.bookId, ...SAF_T, rulesetHash: id.rulesHash, reviewOutcome: 'REFUSED', opinionRef: 'Opinion X' }),
    'PUT approver-setting': () => ({ bookId: id.bookId, secondApprover: false, expectedRevision: 0 }),
    'PUT corporate-tax/facts': () => ({ bookId: id.bookId, taxYear: 2026, activity: 'ACTIVE', expectedVersion: 0 }),
    'PUT corporate-tax/profile': () => ({
        bookId: id.bookId, expectedRevision: 0, profile: {
            companyName: 'Synthetic EOOD', entityKind: 'NON_FINANCIAL', address: { region: null, municipality: null, city: 'Sofia', street: '1 Test', postalCode: null },
            representatives: [{ name: 'Person One', personalNumber: '12345678' }], accountant: { kind: 'PERSON', name: 'Person Two', personalNumber: '87654321', tie: 'CONTRACT' },
            activityCode: '62100', activityName: 'Programming', hasPlaceAbroad: false, hasIncomeAbroad: false, refund: null,
        },
    }),
    'POST corporate-tax/entries': () => ({ bookId: id.bookId, taxYear: 2026, entryKind: 'ADVANCE', entryCode: '05', amount: '10.00', occurredOn: '2026-05-15', proofRef: 'BANK-5', commandId: t.cmd() }),
    'POST corporate-tax/entries/[entryId]/remove': () => ({ expectedVersion: 1 }),
    'PUT saft/profile': () => ({ bookId: id.bookId, expectedRevision: 0, profile: saftProfile() }),
    'PUT saft/parties/[partyId]': () => ({ bookId: id.bookId, partyKind: 'CUSTOMER', expectedRevision: 0, details: { address: address(), identifier: { kind: 'FROM_RECORD', value: null }, related: false } }),
    'PUT saft/mappings': () => ({ bookId: id.bookId, mappingKind: 'ACCOUNT', changes: [{ sourceKey: '411', targetCode: '411', expectedRevision: 0 }] }),
};

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Caller = { readonly userId: string } | { readonly key: string };
interface Ask { readonly params?: Record<string, string>; readonly body?: Body; readonly query?: Record<string, string> }

async function send(route: FilingRoute, tenant: string, as: Caller, over: Ask = {}) {
    const params: Record<string, string> = { ...id, fileKind: 'SAFT_XML', ...over.params, tenantSlug: tenant };
    const path = route.name.slice(route.method.length + 1).replace(/\[(\w+)\]/g, (_, key: string) => params[key]);
    const headers = new Headers();
    if ('key' in as) headers.set('authorization', `Bearer ${as.key}`);
    else mockSignedIn = { userId: as.userId, email: 'person@example.test' };
    const body = route.method === 'GET' ? undefined : JSON.stringify({ ...BODY[route.name](), ...over.body });
    if (body) headers.set('content-type', 'application/json');
    const query = new URLSearchParams({ ...QUERY[route.name]?.(), ...over.query }).toString();
    const handler = ((await import(route.file)) as Record<string, Handler>)[route.method];
    try {
        const req = new NextRequest(`http://localhost/api/t/${tenant}/erp/filings${path ? `/${path}` : ''}${query ? `?${query}` : ''}`, { method: route.method, headers, body });
        const res = await handler(req, { params: Promise.resolve(params) });
        const json = (await res.clone().json().catch(() => null)) as (Body & { error?: { details?: { reason?: string } } }) | null;
        return { status: res.status, reason: json?.error?.details?.reason ?? null, json };
    } finally {
        mockSignedIn = null;
    }
}
const routeOf = (name: string): FilingRoute => {
    const found = ROUTES.find((r) => r.name === name);
    if (!found) throw new Error(`no route ${name}`);
    return found;
};
const person = (userId: string): Caller => ({ userId });

/** What the workspaces hold in every table a filing writes, versions included: a refused act leaves it as it was. */
async function counts() {
    const where = { where: { tenantId: { in: [w.T1, w.T2] } } };
    const version = { ...where, _sum: { version: true } } as const;
    return {
        packets: await prisma.erpFilingPacket.aggregate({ ...version, _count: true }), parts: await prisma.erpFilingPacketPart.count(where), scopes: await prisma.erpFilingScope.aggregate({ ...version, _count: true }),
        attempts: await prisma.erpFilingAttempt.aggregate({ ...version, _count: true }), events: await prisma.erpFilingAttemptEvent.count(where), settings: await prisma.erpFilingApproverSetting.count(where),
        filings: await prisma.erpFilingObligation.aggregate({ ...version, _count: true }), reviews: await prisma.erpTaxRulesetReview.count(where), citYears: await prisma.erpCitYear.count(where), citProfiles: await prisma.erpCitProfile.count(where),
        citEntries: await prisma.erpCitEntry.aggregate({ ...version, _count: true }), profiles: await prisma.erpSaftProfile.count(where), parties: await prisma.erpSaftParty.count(where), mappings: await prisma.erpSaftMapping.count(where),
    };
}
const denials = () => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED' } });

// ─── People and workspaces beyond the ledger's own ────────────────────────

const extra = { admin: '', aiAdmin: '', external: '', client: '', outsider: '' };
/** Workspaces that never had ERP: another module, another edition, none, and a grant the deployment has not released. */
const without = { crm: `erpfilrev-crm-${suite}`, audit: `erpfilrev-aud-${suite}`, grc: `erpfilrev-grc-${suite}`, unreleased: `erpfilrev-unr-${suite}` };
const keys: Record<'all' | 'read' | 'write' | 'other' | 'T3' | keyof typeof without, string> = { all: '', read: '', write: '', other: '', T3: '', crm: '', audit: '', grc: '', unreleased: '' };
const savedCrm = process.env.MODULE_PREVIEW_CRM_TENANTS;

async function makeUser(name: string) {
    const email = `erpfilrev-${name}-${suite}@example.test`;
    return (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
}
async function makeKey(tenantId: string, createdById: string, scopes: string[]) {
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId, name: `review-${randomUUID().slice(0, 8)}`, keyPrefix, keyHash, scopes, createdById } });
    return plaintext;
}

beforeAll(async () => {
    await w.setUp();
    process.env.MODULE_PREVIEW_CRM_TENANTS = without.crm;
    for (const k of Object.keys(extra) as Array<keyof typeof extra>) extra[k] = await makeUser(k);
    const roles: Array<[string, Role]> = [[extra.admin, 'ADMIN'], [extra.aiAdmin, 'AI_ADMIN'], [extra.external, 'EXTERNAL_AUDITOR'], [extra.client, 'CLIENT']];
    for (const [userId, role] of roles) await prisma.tenantMembership.create({ data: { tenantId: w.T1, userId, role, ...(role === 'CLIENT' ? { clientLevel: 'MANAGER' as const } : {}) } });
    for (const [kind, tenant] of Object.entries(without) as Array<[keyof typeof without, string]>) {
        const org = await prisma.organization.create({ data: { name: tenant, slug: tenant, ...(kind === 'audit' ? { productEdition: 'AUDIT' as const } : {}) } });
        if (kind === 'crm' || kind === 'unreleased') await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: kind === 'crm' ? 'CRM' : 'ERP' } });
        await prisma.tenant.create({ data: { id: tenant, name: tenant, slug: tenant, organizationId: org.id } });
        await prisma.tenantMembership.create({ data: { tenantId: tenant, userId: extra.outsider, role: 'OWNER' } });
        keys[kind] = await makeKey(tenant, extra.outsider, ['*']);
    }
    keys.all = await makeKey(w.T1, w.user.owner, ['*']);
    keys.read = await makeKey(w.T1, w.user.owner, ['erp_accounting:read']);
    keys.write = await makeKey(w.T1, w.user.owner, ['erp_accounting:write']);
    keys.other = await makeKey(w.T1, w.user.owner, ['controls:read', 'controls:write']);
    keys.T3 = await makeKey(w.T3, w.user.owner3, ['*']);

    const r = await desk.ready();
    const [owner, clerk] = [await t.as('owner'), await t.as('clerk')];
    const attempt = await prepareErpFilingAttempt(owner, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.owner, commandId: t.cmd() });
    const scope = await prisma.erpFilingScope.create({
        data: {
            tenantId: w.T1, bookId: r.bookId, filingService: 'CIT_ANNUAL_RETURN', revision: 1, scopeDecision: 'IN_SCOPE', effectiveFrom: new Date('2025-01-01'), basisCode: 'CIT_COMPANY', scopeFactsJson: {},
            proofRef: 'Memo 1', proofSha256: SHA, rulesetVersion: 'test/1', rulesetHash: SHA, scopeStatus: 'PROPOSED', statedByUserId: w.user.owner, commandId: t.cmd(), commandHash: SHA,
        },
    });
    const entry = await addErpCitEntry(clerk, { bookId: r.bookId, taxYear: 2026, entryKind: 'ADVANCE', entryCode: '04', amount: '10.00', occurredOn: '2026-04-15', proofRef: 'BANK-4', commandId: t.cmd() });
    Object.assign(id, {
        bookId: r.bookId, packetId: r.packetId, authorityId: r.authorityId, attemptId: attempt.id, filingId: (await desk.filingOf(r.bookId)).id, positionId: scope.id, entryId: entry.id,
        partyId: (await createErpCustomer(clerk, { legalName: 'Партньор ООД', countryCode: 'BG' })).id, rulesHash: (await getErpFilingRules(owner, { bookId: r.bookId, service: 'SAF_T', periodLabel: '2026-01' })).hash,
    });
});

afterAll(async () => {
    if (savedCrm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedCrm;
    const slugs = Object.values(without);
    const inThem = { where: { tenantId: { in: slugs } } };
    await deleteAuditRowsForTenants(prisma, slugs);
    await prisma.tenantApiKey.deleteMany(inThem);
    await prisma.tenant.updateMany({ where: { id: { in: slugs } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inThem);
    await prisma.tenant.deleteMany({ where: { id: { in: slugs } } });
    await prisma.organization.deleteMany({ where: { slug: { in: slugs } } });
    await w.tearDown([...f.tables(), (q) => prisma.tenantModuleOptOut.deleteMany(q), (q) => prisma.tenantApiKey.deleteMany(q)]);
    await deleteAuditRowsForUsers(prisma, Object.values(extra));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(extra) } } });
    await prisma.$disconnect();
});

/** Every route asked by one caller, as `name -> status`. */
async function sweep(routes: FilingRoute[], tenant: string, as: Caller) {
    const seen: Record<string, number> = {};
    for (const route of routes) seen[route.name] = (await send(route, tenant, as)).status;
    return seen;
}
const all = (routes: FilingRoute[], status: (r: FilingRoute) => number) => Object.fromEntries(routes.map((r) => [r.name, status(r)]));
/** What an open year answers: neither the estimate nor the file can be worked out yet, whoever asks. */
const open = (r: FilingRoute) => (r.name === 'GET corporate-tax/estimate' ? 409 : 200);

describe('who reaches a filing route', () => {
    test('the routes on disk are the ones reviewed here and the ones the module declares', async () => {
        expect(WRITES.map((r) => r.name).sort()).toEqual(Object.keys(BODY).sort());
        expect(WRITES.map((r) => r.name).sort()).toEqual(Object.keys(NEEDS).sort());
        expect(READS.length).toBe(21);
        const onDisk = [...new Set(ROUTES.map((r) => `erp/filings/${r.name.slice(r.method.length + 1)}`.replace(/\/$/, '')))].sort();
        const declared = ERP_MANIFEST.apis.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).filter((a) => /^erp\/filings(\/|$)/.test(a)).sort();
        expect(declared).toEqual(onDisk);
    });

    test.each(['owner', 'controller', 'admin', 'clerk'] as const)('%s reads everything, the files too', async (who) => {
        expect(await sweep(READS, w.T1, person(who === 'admin' ? extra.admin : w.user[who]))).toEqual(all(READS, open));
    });

    test.each(['reader', 'auditor', 'aiAdmin'] as const)('%s reads the figures but never a file, and writes nothing', async (who) => {
        const as = person(who === 'aiAdmin' ? extra.aiAdmin : w.user[who]);
        const before = await counts();
        expect(await sweep(READS, w.T1, as)).toEqual(all(READS, (r) => (r.name === FILE ? 403 : open(r))));
        for (const route of [...WRITES, routeOf(FILE)]) {
            const rows = await denials();
            const res = await send(route, w.T1, as);
            expect([route.name, res.status, res.reason, (await denials()) - rows]).toEqual([route.name, 403, route.name === FILE ? 'ERP_FILING_FILES_RESTRICTED' : NO_RIGHT, 1]);
        }
        expect(await counts()).toEqual(before);
    });

    test('a bookkeeper prepares, and neither approves nor files', async () => {
        const before = await counts();
        for (const route of WRITES.filter((r) => NEEDS[r.name] !== 'accounting_manage')) {
            const rows = await denials();
            const res = await send(route, w.T1, person(w.user.clerk));
            expect([route.name, res.status, res.reason, (await denials()) - rows]).toEqual([route.name, 403, NO_RIGHT, 1]);
        }
        expect(await counts()).toEqual(before);
    });

    test('an administrator has every right but one: only the workspace\'s owner lets one person approve alone', async () => {
        const before = await counts();
        const res = await send(routeOf(SETTING), w.T1, person(extra.admin));
        expect([res.status, res.reason]).toEqual([403, 'ERP_FILING_APPROVER_OWNER_ONLY']);
        // The rest reach the record: with one that does not exist, what comes back is about the record.
        const nowhere = 'cmnowhere0000000000000000';
        const params = Object.fromEntries(['packetId', 'filingId', 'attemptId', 'positionId', 'entryId', 'partyId'].map((k) => [k, nowhere]));
        const seen: string[] = [];
        for (const route of WRITES.filter((r) => r.name !== SETTING)) {
            const body = Object.fromEntries(Object.keys(BODY[route.name]()).filter((k) => k === 'bookId' || k === 'packetId').map((k) => [k, nowhere]));
            const { status, reason } = await send(route, w.T1, person(extra.admin), { params, body });
            if (status !== 404) seen.push(`${route.name} ${status} ${reason}`);
        }
        expect(seen).toEqual([]);
        expect(await counts()).toEqual(before);
    });

    test('an External auditor and a Client reach none of it', async () => {
        const before = await counts();
        for (const [userId, reason] of [[extra.external, 'EXTERNAL_AUDITOR_SCOPE'], [extra.client, 'CLIENT_SCOPE']]) {
            for (const route of ROUTES) {
                const res = await send(route, w.T1, person(userId));
                expect([route.name, res.status, res.reason]).toEqual([route.name, 403, reason]);
            }
        }
        expect(await counts()).toEqual(before);
    });

    // `erp/…` maps to no scope in api-key-path-scope.ts, so a key naming the ERP scope alone is refused
    // before the route like one without it: only a full-access key reads ERP at all (since P14).
    test('a key with full access or read access to the books reads, and any other does not; no key writes or takes a file', async () => {
        const before = await counts();
        for (const scope of ['all', 'read', 'write', 'other'] as const) {
            const may = scope === 'all' || scope === 'read';
            expect([scope, await sweep(READS, w.T1, { key: keys[scope] })]).toEqual([scope, all(READS, (r) => (!may || r.name === FILE ? 403 : open(r)))]);
            for (const route of WRITES) {
                const rows = await denials();
                const res = await send(route, w.T1, { key: keys[scope] });
                expect([scope, route.name, res.status, (await denials()) - rows]).toEqual([scope, route.name, 403, 1]);
                if (scope === 'all') expect([route.name, res.reason]).toEqual([route.name, 'ERP_PERSON_REQUIRED']);
            }
        }
        expect(await counts()).toEqual(before);
    });

    test.each(['T3', 'crm', 'audit', 'grc', 'unreleased'] as const)('a workspace without ERP (%s) gets 404 from every route, signed in or by key', async (kind) => {
        const [tenant, userId] = kind === 'T3' ? [w.T3, w.user.owner3] : [without[kind], extra.outsider];
        const before = await counts();
        const seen: string[] = [];
        for (const route of ROUTES) {
            for (const as of [person(userId), { key: keys[kind] }]) {
                const res = await send(route, tenant, as);
                if (res.status !== 404) seen.push(`${route.name} ${'key' in as ? 'key' : 'person'} ${res.status} ${res.reason}`);
            }
        }
        expect(seen).toEqual([]);
        expect(await modulePageRefusalTarget('ERP', tenant, userId)).toBe(moduleClosedHome(tenant));
        expect(await counts()).toEqual(before);
    });
});

describe('a right that ends while the work goes on', () => {
    test('ERP switched off after a packet exists: no route, file, page, job or row, and all of it back when it is on again', async () => {
        const before = await counts();
        const ctx = await t.as('owner');
        await prisma.tenantModuleOptOut.create({ data: { tenantId: w.T1, module: 'ERP' } });
        try {
            for (const as of [person(w.user.owner), { key: keys.all }]) expect(await sweep(ROUTES, w.T1, as)).toEqual(all(ROUTES, () => 404));
            const held = await readHeldModulesById(w.T1);
            expect(held).toEqual([]);
            expect(switcherEntries('COMPLIANCE', held)).toEqual([]);
            expect(await modulePageRefusalTarget('ERP', w.T1, w.user.owner)).toBe(moduleClosedHome(w.T1));
            expect(await readModuleJobAdmission('ERP', { tenantId: w.T1 })).toMatchObject({ admitted: false, reason: 'MODULE_NOT_HELD' });
            // Asked past the routes, with what the workspace holds now, the database shows none of it either.
            const off = { ...ctx, heldModules: held };
            expect(await runInTenantContext(off, async (db) => [
                await db.erpFilingPacket.count(), await db.erpFilingPacketPart.count(), await db.erpFilingAttempt.count(), await db.erpFilingAttemptEvent.count(), await db.erpFilingScope.count(), await db.erpFilingObligation.count(),
            ])).toEqual([0, 0, 0, 0, 0, 0]);
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: w.T1 } });
        }
        expect(await counts()).toEqual(before);
        expect(await sweep(READS, w.T1, person(w.user.owner))).toEqual(all(READS, open));
        expect(await readModuleJobAdmission('ERP', { tenantId: w.T1 })).toMatchObject({ admitted: true });
        expect(await modulePageRefusalTarget('ERP', w.T1, w.user.owner)).toBeNull();
        expect(moduleRail('ERP').map((i) => i.href)).toContain('erp/filings');
    });

    test('nothing of a filing is found by search or run as a job', async () => {
        // The palette's search reads items, orders, accounts and assets alone (tests/unit/erp/search-reads.test.ts).
        expect(ERP_MANIFEST.search).toEqual(['erp.search.quick']);
        expect(ERP_MANIFEST.jobs.filter((job) => /filing|saft|cit|packet/i.test(JSON.stringify(job)))).toEqual([]);
        const search = (await import('@/app/api/t/[tenantSlug]/search/route')) as unknown as Record<string, Handler>;
        const taxpayer = (await prisma.erpBook.findUniqueOrThrow({ where: { id: id.bookId } })).taxpayerId;
        for (const [tenant, userId] of [[without.grc, extra.outsider], [w.T3, w.user.owner3]]) {
            for (const q of [taxpayer, 'SAF-T']) {
                mockSignedIn = { userId, email: 'person@example.test' };
                const res = await search.GET(new NextRequest(`http://localhost/api/t/${tenant}/search?q=${q}`), { params: Promise.resolve({ tenantSlug: tenant }) });
                mockSignedIn = null;
                expect([res.status, ((await res.json()) as { hits: unknown[] }).hits]).toEqual([200, []]);
            }
        }
    });

    test('a right taken away between submission and approval is gone at approval, and so is a membership', async () => {
        const book = await desk.open();
        const draft = await f.draft(book.bookId, 'SAF_T', '2026-01');
        const submit = await send(routeOf('POST packets/[packetId]/submit'), w.T1, person(w.user.clerk), { params: { packetId: draft.id }, body: { expectedVersion: draft.version } });
        expect([submit.status, submit.json?.packetStatus]).toEqual([200, 'PENDING_APPROVAL']);
        const approve = () => send(routeOf('POST packets/[packetId]/decision'), w.T1, person(w.user.controller), {
            params: { packetId: draft.id }, body: { expectedVersion: draft.version + 1, contentHash: draft.contentHash },
        });
        const member = { tenantId: w.T1, userId: w.user.controller };
        const before = await counts();
        try {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'EDITOR' } });
            expect((await approve()).status).toBe(403);
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'OWNER', status: 'DEACTIVATED' } });
            expect([401, 403, 404]).toContain((await approve()).status);
            expect(await counts()).toEqual(before);
        } finally {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'OWNER', status: 'ACTIVE' } });
        }
        expect((await approve()).json).toMatchObject({ packetStatus: 'APPROVED', approvedAlone: false });
    });
});

describe('another workspace', () => {
    let theirs = { bookId: '', positionId: '', authorityId: '', partyId: '' };
    beforeAll(async () => {
        const owner2 = await t.as('owner2');
        const book = await createErpBook(owner2, { code: 'FOR', entityLabel: 'Foreign OOD', taxpayerId: '200099901', vatNumber: 'BG200099901', openingPeriod: '2026-01' });
        const scope = await prisma.erpFilingScope.create({
            data: {
                tenantId: w.T2, bookId: book.id, filingService: 'SAF_T', revision: 1, scopeDecision: 'IN_SCOPE', effectiveFrom: new Date('2020-01-01'), basisCode: 'TEST_BASIS', scopeFactsJson: {}, proofRef: 'Memo 1',
                proofSha256: SHA, rulesetVersion: 'test/1', rulesetHash: SHA, scopeStatus: 'PROPOSED', statedByUserId: w.user.owner2, commandId: t.cmd(), commandHash: SHA,
            },
        });
        await prisma.erpFilingScope.update({ where: { id: scope.id }, data: { scopeStatus: 'APPROVED', decidedByUserId: w.user.owner, decidedAt: new Date(), version: 2 } });
        const { requestNapAuthority } = await import('@/app-layer/usecases/erp/filings');
        const { authority } = await requestNapAuthority(owner2, {
            taxpayerId: '200099901', representativeRef: 'REP-2', services: ['SAF_T'], credentialKind: 'KEP', secretRef: 'vault://synthetic/nap2', delegationEvidenceRef: 'DEL-2', validFrom: new Date().toISOString().slice(0, 10), validTo: new Date(Date.now() + 86_400_000 * 9).toISOString().slice(0, 10),
        } as Parameters<typeof requestNapAuthority>[1]);
        theirs = { bookId: book.id, positionId: scope.id, authorityId: authority.id, partyId: (await createErpCustomer(owner2, { legalName: 'Чужд ООД', countryCode: 'BG' })).id };
    });

    test('its owner names our book, packet, attempt, filing, decision and entry in every parameter, and none is there', async () => {
        const before = await counts();
        const seen: Record<string, number> = {};
        for (const route of ROUTES) {
            const { status, json } = await send(route, w.T2, person(w.user.owner2), route.name === 'GET' ? { query: { bookId: id.bookId } } : {});
            if (status !== 404) seen[route.name] = status;
            if (route.name === 'GET') expect(json).toMatchObject({ items: [] });
        }
        // The register filters its own rows, and the unit list belongs to nobody.
        expect(seen).toEqual({ 'GET': 200, 'GET saft/units': 200 });
        for (const route of ROUTES) expect([route.name, [403, 404].includes((await send(route, w.T1, person(w.user.owner2))).status)]).toEqual([route.name, true]);
        expect(await counts()).toEqual(before);
    });

    test('its ids beside our own records are refused too, one parameter at a time', async () => {
        const r = await desk.ready();
        const before = await counts();
        const owner = person(w.user.owner);
        const refusal = async (name: string, tenant: string, as: Caller, over: Ask) => {
            const { status, reason } = await send(routeOf(name), tenant, as, over);
            return `${status} ${reason}`;
        };
        const correcting = (correctsPacketId: string) => refusal('POST packets', w.T2, person(w.user.owner2), { body: { bookId: theirs.bookId, ...SAF_T, correctsPacketId } });
        // Naming our packet answers what naming nothing at all answers.
        const unknownCorrected = await correcting('cmnowhere0000000000000000');
        expect({
            unknownCorrected,
            authority: await refusal('POST attempts', w.T1, owner, { body: { packetId: r.packetId, authorityId: theirs.authorityId } }),
            attemptOwner: await refusal('POST attempts', w.T1, owner, { body: { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.owner2 } }),
            newOwner: await refusal('POST attempts/[attemptId]/owner', w.T1, owner, { body: { ownerUserId: w.user.owner2 } }),
            party: await refusal('PUT saft/parties/[partyId]', w.T1, owner, { params: { partyId: theirs.partyId } }),
            partyRead: await refusal('GET saft/parties/[partyId]', w.T1, owner, { params: { partyId: theirs.partyId } }),
            partyBook: await refusal('PUT saft/parties/[partyId]', w.T1, owner, { body: { bookId: theirs.bookId } }),
            corrected: await correcting(r.packetId),
            packet: await refusal('POST attempts', w.T2, person(w.user.owner2), { body: { packetId: r.packetId, authorityId: theirs.authorityId, ownerUserId: w.user.owner2 } }),
            scope: await refusal('POST scope/[positionId]/decision', w.T1, owner, { params: { positionId: theirs.positionId } }),
        }).toEqual({
            authority: '404 null', attemptOwner: '409 ERP_FILING_OWNER_NOT_ELIGIBLE', newOwner: '409 ERP_FILING_OWNER_NOT_ELIGIBLE', party: '404 null', partyRead: '404 null', partyBook: '404 null',
            corrected: unknownCorrected, unknownCorrected: '409 ERP_FILING_NOTHING_TO_CORRECT', packet: '404 null', scope: '404 null',
        });
        const filtered = await send(routeOf('GET attempts'), w.T2, person(w.user.owner2), { query: { bookId: theirs.bookId, packetId: r.packetId } });
        expect([filtered.status, (filtered.json as { rows: unknown[] }).rows]).toEqual([200, []]);
        expect(await counts()).toEqual(before);
    });
});

describe('ERP alone, without CRM, GRC or Audit', () => {
    test('files a return from the first packet to the decision, by the routes and nothing else', async () => {
        const { bookId, taxpayerId } = await desk.newBook();
        const authorityId = await desk.authorityFor(taxpayerId, ['SAF_T', 'CIT_ANNUAL_RETURN']);
        const partyId = (await createErpCustomer(await t.as('clerk'), { legalName: 'Клиент ООД', countryCode: 'BG' })).id;
        const used = new Set<string>();
        const step = async (name: string, who: 'owner' | 'controller' | 'clerk', params: Record<string, string>, body: Body, status = 200) => {
            const res = await send(routeOf(name), w.T1, person(w.user[who]), { params, body });
            expect([name, res.status, res.reason]).toEqual([name, status, null]);
            used.add(name);
            return res.json as Body & { id: string; version: number };
        };
        const scope = await step('POST scope', 'owner', {}, { bookId }, 201);
        expect(await step('POST scope/[positionId]/decision', 'controller', { positionId: scope.id }, {})).toMatchObject({ scopeStatus: 'APPROVED', approvedAlone: false });
        await step('PUT approver-setting', 'owner', {}, { bookId });
        await step('PUT approver-setting', 'owner', {}, { bookId, secondApprover: true, expectedRevision: 1 });
        await step('POST rules/reviews', 'controller', {}, { bookId, reviewOutcome: 'APPROVED' });
        await step('PUT corporate-tax/facts', 'clerk', {}, { bookId });
        await step('PUT corporate-tax/profile', 'clerk', {}, { bookId });
        const entry = await step('POST corporate-tax/entries', 'clerk', {}, { bookId }, 201);
        await step('POST corporate-tax/entries/[entryId]/remove', 'clerk', { entryId: entry.id }, { expectedVersion: entry.version });
        await step('PUT saft/profile', 'clerk', {}, { bookId });
        await step('PUT saft/parties/[partyId]', 'clerk', { partyId }, { bookId });
        await step('PUT saft/mappings', 'clerk', {}, { bookId });

        const packet = async () => {
            const p = await step('POST packets', 'clerk', {}, { bookId, ...SAF_T }, 201);
            const d = await step('POST packets/[packetId]/continue', 'clerk', { packetId: p.id }, { expectedVersion: p.version });
            const s = await step('POST packets/[packetId]/submit', 'clerk', { packetId: p.id }, { expectedVersion: d.version });
            return step('POST packets/[packetId]/decision', 'controller', { packetId: p.id }, { expectedVersion: s.version, contentHash: s.contentHash });
        };
        const first = await packet();
        await step('POST packets/[packetId]/withdraw', 'controller', { packetId: first.id }, { expectedVersion: first.version });
        const p = await packet();
        const attempt = () => step('POST attempts', 'owner', {}, { packetId: p.id, authorityId }, 201);
        const on = (name: string, a: { id: string; version: number }, body: Body = {}) => step(`POST attempts/[attemptId]/${name}`, 'owner', { attemptId: a.id }, { expectedVersion: a.version, ...body });
        await on('not-sent', await attempt());
        await on('signing-refusal', await attempt());
        let a = await on('owner', await attempt());
        a = await on('handoff', a);
        a = await on('uncertain', a);
        a = await on('receipt', a);
        a = await on('receipt-withdrawal', a);
        a = await on('receipt', a);
        expect((await desk.filingOf(bookId)).status).toBe('HANDED_OFF');
        expect(await on('processing-decision', a)).toMatchObject({ attemptStatus: 'ACCEPTED' });
        const filed = await desk.filingOf(bookId);
        expect(filed).toMatchObject({ status: 'FILED', filingReference: `NAP-${suite}` });

        // The register's own two steps are refused for these filings: they go through an attempt and a decision.
        const added = await step('POST', 'owner', {}, { bookId }, 201);
        for (const [name, body, reason] of [
            ['POST [filingId]/handoff', { authorityId }, 'ERP_FILING_NEEDS_ATTEMPT'], ['POST [filingId]/outcome', {}, 'ERP_FILING_SCOPE_NOT_APPROVED'],
            ['POST [filingId]/outcome', { outcome: 'FILED', filingReference: 'NAP-BY-HAND', filedOn: '2026-05-10' }, 'ERP_FILING_NEEDS_PROCESSING_DECISION'],
        ] as const) {
            const res = await send(routeOf(name), w.T1, person(w.user.owner), { params: { filingId: added.id }, body });
            expect([name, res.status, res.reason]).toEqual([name, 409, reason]);
        }
        // A declaration P19 builds no file for still goes through the register's own steps.
        const social = await desk.authorityFor(taxpayerId, ['SOCIAL_INSURANCE_DECLARATION']);
        const own = await step('POST', 'owner', {}, { bookId, service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: '2026-01', deadline: '2026-02-25' }, 201);
        const sent = await step('POST [filingId]/handoff', 'owner', { filingId: own.id }, { authorityId: social, expectedVersion: own.version });
        await step('POST [filingId]/outcome', 'owner', { filingId: own.id }, { outcome: 'FILED', filingReference: `NOI-${suite}`, filedOn: day(0), expectedVersion: sent.version });
        expect([...used].sort()).toEqual(WRITES.map((r) => r.name).sort());
        expect(await readHeldModulesById(w.T1)).toEqual(['ERP']);
    });

    test('a company of the first SAF-T group states its net sales', async () => {
        const { bookId } = await desk.newBook();
        const facts = { service: 'SAF_T', foundedYear: 2001, vatRegistered: true, exemptKind: null, leftScopeOn: null, years: [{ year: 2023, size: 'LARGE', netSales: '200000000.00', napReceipts: '0' }] };
        expect((await send(routeOf('POST scope'), w.T1, person(w.user.owner), { body: { bookId, facts } })).status).toBe(201);
    });

    test('and CRM and the controls register stay closed to it', async () => {
        for (const path of ['crm/accounts', 'controls'] as const) {
            const route = (await import(join(process.cwd(), `src/app/api/t/[tenantSlug]/${path}/route.ts`))) as Record<string, Handler>;
            mockSignedIn = { userId: w.user.owner, email: 'owner@example.test' };
            const res = await route.GET(new NextRequest(`http://localhost/api/t/${w.T1}/${path}`), { params: Promise.resolve({ tenantSlug: w.T1 }) });
            mockSignedIn = null;
            expect([path, res.status]).toEqual([path, 404]);
        }
    });
});
