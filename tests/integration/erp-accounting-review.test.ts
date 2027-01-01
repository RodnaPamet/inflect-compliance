/**
 * P14.H — THE ACCOUNTING AUTHORITY HARDENING REVIEW (Inflect Business),
 * against the real database with row-level security live, through the real
 * usecases and route handlers.
 *
 * It re-checks P14.1 to P14.3 and tries to disprove the release gate:
 *
 *   - an ERP-only workspace (an EXPLICIT organization granted ERP alone, so
 *     no CRM, GRC or Audit) imports suppliers, opens a book and previews a
 *     sale, as an API client and as a person;
 *   - "the cutover permits two issuers": one event submitted the day before
 *     the cutoff and replayed after it, a late prior-period correction, a
 *     direct ERP sale with CRM off, then CRM enabled and a quote replayed
 *     during the cutover; concurrent replays, and a cutover racing bindings;
 *   - one revision never carries two external documents, and a correction
 *     is never confirmed on the new issuer while the old one still holds an
 *     earlier revision open (the two defects this review fixed);
 *   - recovery in isolation: intake frozen by the brake, the last effective
 *     issuer restored for an untouched period, every in-flight source
 *     reconciled, then intake resumed and the refused source sent again;
 *   - two workspaces, stale permissions, a withdrawn grant, historical
 *     totals, the purge keeping every statutory row, and the boundaries.
 *
 * Every fixture is synthetic. Nothing is issued, posted, filed or sent.
 */
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
import { withoutNamedAddresses } from '../helpers/erp-public-sources';
import { prismaTestClient } from '../helpers/db';
import { lockPeriodForTest } from '../helpers/erp-close';
import { repoRelativeFiles, REPO_ROOT } from '../helpers/repo-files';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import {
    createErpBook,
    decideErpAccountingPolicy,
    draftErpAccountingPolicy,
    getErpBook,
    openErpFiscalPeriod,
} from '@/app-layer/usecases/erp/books';
import {
    bindErpSource,
    createErpIssuerRoute,
    getErpRouting,
    listErpRoutedSources,
    recordErpExternalResult,
    reviewErpRoutedSource,
    type ErpSourceInput,
} from '@/app-layer/usecases/erp/routing';
import { activateNapAuthority, createErpFiling, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import * as importsRoute from '@/app/api/t/[tenantSlug]/erp/imports/route';
import * as booksRoute from '@/app/api/t/[tenantSlug]/erp/books/route';
import * as previewRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/sale-preview/route';
import * as routedRoute from '@/app/api/t/[tenantSlug]/erp/routed-sources/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/search/route';
import { openErpAreas } from '../helpers/erp-cutover-fixture';

// The brake is a leaf module, so the recovery is rehearsed without editing it.
const brake = { active: true };
jest.mock('@/lib/erp/routing-brake', () => ({
    get ERP_ROUTING_INTAKE_ACTIVE() {
        return brake.active;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
/** An EXPLICIT organization granted ERP alone: no CRM, GRC or Audit. */
const SOLO = `erph-solo-${SUITE}`;
/** Granted ERP; CRM is granted half-way through the cutover. */
const DUAL = `erph-dual-${SUITE}`;
/** Another organization's ERP workspace. */
const OTHER = `erph-other-${SUITE}`;
/** Soft-deleted long ago and purged. */
const PURGE = `erph-purge-${SUITE}`;
/** Soft-deleted ten days ago: inside the grace, never chosen. */
const RECENT = `erph-recent-${SUITE}`;
const TENANTS = [SOLO, DUAL, OTHER, PURGE, RECENT];

const savedErp = process.env.MODULE_PREVIEW_ERP_TENANTS;
const savedCrm = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgIds: Record<string, string> = {};
const keys: Record<string, string> = {};
const users: Record<string, string> = {};
const userIds: string[] = [];

async function makeUser(name: string): Promise<string> {
    const email = `erph-${name}-${SUITE}@example.test`;
    const id = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `ERP ${name}` } })).id;
    users[name] = id;
    userIds.push(id);
    return id;
}

async function ctxOf(tenantId: string, name: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, users[name]);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId: users[name],
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return e.details?.reason ?? `status-${e.status ?? 'none'}`;
    }
    return 'resolved';
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** One request to a real route handler, as an API client holding a `*` key. */
async function call(handler: unknown, method: string, url: string, tenant: string, body?: unknown, params: Record<string, string> = {}) {
    const headers = new Headers({ authorization: `Bearer ${keys[tenant]}` });
    if (body !== undefined) headers.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const res = await (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: tenant, ...params }) });
    const json = (await res.json().catch(() => null)) as { error?: { details?: { reason?: string } } } | null;
    return { status: res.status, json, reason: json?.error?.details?.reason ?? null };
}

const LINES = [
    { label: 'Service', netMinor: 10000, vatRateBp: 2000 },
    { label: 'Book', netMinor: 1000, vatRateBp: 900 },
];
const SERIES = [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }];

function source(bookId: string, over: Partial<ErpSourceInput> = {}): ErpSourceInput {
    return {
        bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: 'SO-1', sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: '2026-02-27', currency: 'EUR', lines: LINES, ...over,
    };
}

/** A book with 2026-01 to 2026-04 open and an approved VAT-registered policy. */
async function openBook(tenant: string, code: string): Promise<string> {
    const clerk = await ctxOf(tenant, 'clerk');
    const owner = await ctxOf(tenant, 'owner');
    const book = await createErpBook(clerk, { code, entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', openingPeriod: '2026-01' });
    for (const p of ['2026-02', '2026-03', '2026-04']) await openErpFiscalPeriod(clerk, book.id, { periodCode: p });
    const draft = await draftErpAccountingPolicy(clerk, book.id, { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: SERIES });
    await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: tenant, bookId: book.id, ownerUserId: owner.userId, controllerUserId: clerk.userId });
    return book.id;
}

function dayOffset(days: number): string {
    return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_CRM_TENANTS = [DUAL].join(',');
    for (const name of ['owner', 'admin', 'clerk', 'reader']) await makeUser(name);
    for (const t of TENANTS) {
        orgIds[t] = (await prisma.organization.create({
            data: { name: t, slug: t, ...(t === SOLO ? { modulePolicy: 'EXPLICIT' as const } : {}) },
        })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[t], module: 'ERP' } });
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgIds[t] } });
        await prisma.tenantMembership.createMany({
            data: [
                { tenantId: t, userId: users.owner, role: Role.OWNER },
                { tenantId: t, userId: users.admin, role: Role.ADMIN },
                { tenantId: t, userId: users.clerk, role: Role.EDITOR },
                { tenantId: t, userId: users.reader, role: Role.READER },
            ],
        });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `erph-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: users.owner } });
        keys[t] = plaintext;
    }
});

afterAll(async () => {
    if (savedErp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = savedErp;
    if (savedCrm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedCrm;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.control.deleteMany(inTenants);
    await prisma.erpRoutedSource.deleteMany(inTenants);
    await prisma.erpIssuerRoute.deleteMany(inTenants);
    await prisma.erpFilingObligation.deleteMany(inTenants);
    await prisma.erpNapAuthority.deleteMany(inTenants);
    await prisma.erpAccountingPolicy.deleteMany(inTenants);
    await prisma.erpFiscalPeriod.deleteMany(inTenants);
    await prisma.erpBook.deleteMany(inTenants);
    await prisma.erpTaxRegistration.deleteMany(inTenants);
    await prisma.erpSupplier.deleteMany(inTenants);
    await prisma.erpImportBatch.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

// ─── An ERP-only workspace ───

describe('an ERP-only workspace', () => {
    it('imports suppliers, opens a book and previews a sale with no CRM, GRC or Audit', async () => {
        const owner = await ctxOf(SOLO, 'owner');
        expect(owner.heldModules).toEqual(['ERP']);
        const body = { importKey: `suppliers-${SUITE}`, importKind: 'SUPPLIERS', lines: [{ legalName: 'Parts Ltd', countryCode: 'BG' }] };
        const first = await call(importsRoute.POST, 'POST', `/api/t/${SOLO}/erp/imports`, SOLO, body);
        expect(first.status).toBe(201);
        expect((await call(importsRoute.POST, 'POST', `/api/t/${SOLO}/erp/imports`, SOLO, body)).status).toBe(200);
        expect(await prisma.erpSupplier.count({ where: { tenantId: SOLO } })).toBe(1);

        const bookId = await openBook(SOLO, 'SOLO');
        const books = await call(booksRoute.GET, 'GET', `/api/t/${SOLO}/erp/books`, SOLO);
        expect(books.status).toBe(200);
        const preview = await call(previewRoute.POST, 'POST', `/api/t/${SOLO}/erp/books/${bookId}/sale-preview`, SOLO,
            { documentDay: '2026-02-10', lines: LINES }, { bookId });
        expect(preview.status).toBe(200);
        expect(preview.json).toMatchObject({ issuer: null, posted: false, balanced: true, vatRegistered: true, policyRevision: 1 });
        expect(await prisma.erpRoutedSource.count({ where: { tenantId: SOLO } })).toBe(0);

        // An API key never binds a source: keeping the books is a person's act.
        const bind = await call(routedRoute.POST, 'POST', `/api/t/${SOLO}/erp/routed-sources`, SOLO, source(bookId));
        expect([bind.status, bind.reason]).toEqual([403, 'ERP_PERSON_REQUIRED']);
        // Nor opens a book.
        const keyBook = await call(booksRoute.POST, 'POST', `/api/t/${SOLO}/erp/books`, SOLO,
            { code: 'KEY', entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', openingPeriod: '2026-01' });
        expect([keyBook.status, keyBook.reason]).toEqual([403, 'ERP_PERSON_REQUIRED']);
        expect(await prisma.erpBook.count({ where: { tenantId: SOLO } })).toBe(1);
        // CRM and GRC answer nothing, by URL and through the shared search.
        expect((await call(accountsRoute.GET, 'GET', `/api/t/${SOLO}/crm/accounts`, SOLO)).status).toBe(404);
        const controls = await call(controlsRoute.GET, 'GET', `/api/t/${SOLO}/controls`, SOLO);
        expect([403, 404]).toContain(controls.status);
        // The shared search is Platform's: it answers, and finds neither the
        // ERP supplier nor a GRC row planted in the workspace.
        await prisma.control.create({ data: { tenantId: SOLO, name: 'Parts control' } });
        const search = await call(searchRoute.GET, 'GET', `/api/t/${SOLO}/search?q=Parts`, SOLO);
        expect(search.status).toBe(200);
        expect((search.json as unknown as { hits: unknown[] }).hits).toEqual([]);
    });
});

// ─── The cutover ───

describe('the cutover permits two issuers (the challenge)', () => {
    let bookId = '';
    const E1 = `evt-before-cutoff-${SUITE}`;

    beforeAll(async () => {
        bookId = await openBook(DUAL, 'DUAL');
    });

    it('keeps the event before the cutoff with its issuer, holds the late correction, and sells directly without CRM', async () => {
        const clerk = await ctxOf(DUAL, 'clerk');
        const owner = await ctxOf(DUAL, 'owner');
        expect(clerk.heldModules).not.toContain('CRM');
        const ext = await createErpIssuerRoute(owner, bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01' });

        // First attempt: the day before the cutoff.
        const first = await bindErpSource(clerk, source(bookId, { eventId: E1, sourceRef: 'SO-100', documentDay: '2026-02-28' }));
        expect(first).toMatchObject({ issuer: 'EXTERNAL_HANDOFF', status: 'ROUTED', routeId: ext.id, replayed: false });
        // A quote's invoice request, received by value before CRM is held.
        const quote = await bindErpSource(clerk, source(bookId, {
            sourceKind: 'CRM_INVOICE_REQUEST', contractVersion: 'crm-invoice-request/1', sourceRef: 'Q-7', documentDay: '2026-02-27',
        }));
        expect(quote).toMatchObject({ issuer: 'EXTERNAL_HANDOFF' });
        const totalsBefore = await totals(owner);

        const jan = (await getErpBook(clerk, bookId)).periods.find((p) => p.periodCode === '2026-01')!;
        // January closes; the cutover lands on 2026-03-01. A registered month would ask for its return first.
        await lockPeriodForTest(prisma, jan.id, owner.userId);
        const native = await createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-03-01' });

        // Retry after the cutoff: eight concurrent replays, by the event id and
        // under new event ids. One binding, the original issuer.
        const replays = await Promise.all([
            ...Array.from({ length: 4 }, () => bindErpSource(clerk, source(bookId, { eventId: E1, sourceRef: 'SO-100', documentDay: '2026-02-28' }))),
            ...Array.from({ length: 4 }, () => bindErpSource(clerk, source(bookId, { sourceRef: 'SO-100', documentDay: '2026-02-28' }))),
        ]);
        expect(new Set(replays.map((r) => r.id))).toEqual(new Set([first.id]));
        expect(replays.every((r) => r.issuer === 'EXTERNAL_HANDOFF' && r.replayed)).toBe(true);
        expect(await prisma.erpRoutedSource.count({ where: { tenantId: DUAL, sourceRef: 'SO-100' } })).toBe(1);

        // The late prior-period correction goes to review, on January's issuer.
        const late = await bindErpSource(clerk, source(bookId, { sourceKind: 'MANUAL_ENTRY', sourceRef: 'JE-31', documentDay: '2026-01-31' }));
        expect(late).toMatchObject({ issuer: 'EXTERNAL_HANDOFF', status: 'HELD_FOR_REVIEW', holdCode: 'LATE_PRIOR_PERIOD' });

        // A direct ERP sale after the cutover, with CRM not held.
        const direct = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-200', documentDay: '2026-03-02' }));
        expect(direct).toMatchObject({ issuer: 'NATIVE_ERP', status: 'ROUTED', routeId: native.id });
        expect((await call(accountsRoute.GET, 'GET', `/api/t/${DUAL}/crm/accounts`, DUAL)).status).toBe(404);

        // CRM is enabled, and the quote is replayed during the cutover.
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[DUAL], module: 'CRM' } });
        const both = await ctxOf(DUAL, 'clerk');
        expect([...(both.heldModules ?? [])].sort()).toEqual(['CRM', 'ERP']);
        expect((await call(accountsRoute.GET, 'GET', `/api/t/${DUAL}/crm/accounts`, DUAL)).status).toBe(200);
        const quoteAgain = await bindErpSource(both, source(bookId, {
            sourceKind: 'CRM_INVOICE_REQUEST', contractVersion: 'crm-invoice-request/1', sourceRef: 'Q-7', documentDay: '2026-02-27',
        }));
        expect(quoteAgain).toMatchObject({ id: quote.id, issuer: 'EXTERNAL_HANDOFF', replayed: true });

        // Both authority revisions and the event ids are kept, each event
        // routed once in the trail.
        const routing = await getErpRouting(owner, bookId, '2026-03-02');
        expect(routing.routes.map((r) => [r.revision, r.issuer, r.effectiveFrom])).toEqual([
            [1, 'EXTERNAL_HANDOFF', '2026-01-01'], [2, 'NATIVE_ERP', '2026-03-01'],
        ]);
        const routedRows = await prisma.auditLog.findMany({ where: { tenantId: DUAL, action: 'ERP_SOURCE_ROUTED' }, select: { detailsJson: true } });
        const eventIds = routedRows.map((r) => (r.detailsJson as { eventId?: string }).eventId);
        expect(eventIds.filter((e) => e === E1)).toHaveLength(1);
        expect((await prisma.erpRoutedSource.findUniqueOrThrow({ where: { id: first.id } })).eventId).toBe(E1);
        // Historical totals before the cutoff are what they were.
        expect(await totals(owner, ['2026-02'])).toEqual(totalsBefore);
    });

    it('one revision never carries two external documents', async () => {
        const clerk = await ctxOf(DUAL, 'clerk');
        const first = await prisma.erpRoutedSource.findFirstOrThrow({ where: { tenantId: DUAL, sourceRef: 'SO-100' } });
        const issued = await recordErpExternalResult(clerk, first.id, { outcome: 'ISSUED', externalDocumentRef: 'INV-0001', expectedVersion: first.version });
        expect(issued.status).toBe('EXTERNAL_CONFIRMED');
        expect((await recordErpExternalResult(clerk, first.id, { outcome: 'ISSUED', externalDocumentRef: 'INV-0001', expectedVersion: first.version })).replayed).toBe(true);
        expect(await reasonOf(recordErpExternalResult(clerk, first.id, { outcome: 'ISSUED', externalDocumentRef: 'INV-0002', expectedVersion: first.version })))
            .toBe('ERP_EXTERNAL_RESULT_DIFFERS');
        expect(await reasonOf(recordErpExternalResult(clerk, first.id, { outcome: 'UNRESOLVED', expectedVersion: issued.version })))
            .toBe('ERP_SOURCE_STATE');
        expect((await prisma.erpRoutedSource.findUniqueOrThrow({ where: { id: first.id } })).externalDocumentRef).toBe('INV-0001');
    });

    it('a correction across the cutover waits until the other issuer settles the earlier revision', async () => {
        const clerk = await ctxOf(DUAL, 'clerk');
        const owner = await ctxOf(DUAL, 'owner');
        const rev1 = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-300', documentDay: '2026-02-20' }));
        const rev2 = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-300', sourceRevision: 2, documentDay: '2026-03-03' }));
        expect(rev2).toMatchObject({ issuer: 'NATIVE_ERP', status: 'HELD_FOR_REVIEW', holdCode: 'CROSSES_CUTOVER' });
        // Confirming now would leave both issuers holding SO-300 open.
        expect(await reasonOf(reviewErpRoutedSource(owner, rev2.id, { decision: 'CONFIRMED', expectedVersion: rev2.version })))
            .toBe('ERP_EARLIER_REVISION_IN_FLIGHT');
        const held = await recordErpExternalResult(clerk, rev1.id, { outcome: 'UNRESOLVED', expectedVersion: rev1.version });
        expect(await reasonOf(reviewErpRoutedSource(owner, rev2.id, { decision: 'CONFIRMED', expectedVersion: rev2.version })))
            .toBe('ERP_EARLIER_REVISION_IN_FLIGHT');
        await reviewErpRoutedSource(owner, rev1.id, { decision: 'VOIDED', expectedVersion: held.version });
        const confirmed = await reviewErpRoutedSource(owner, rev2.id, { decision: 'CONFIRMED', expectedVersion: rev2.version });
        expect(confirmed).toMatchObject({ status: 'REVIEWED', reviewCode: 'CONFIRMED', issuer: 'NATIVE_ERP' });
        // Voiding never waits.
        const rev3 = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-301', documentDay: '2026-02-21' }));
        const rev4 = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-301', sourceRevision: 2, documentDay: '2026-03-04' }));
        expect((await reviewErpRoutedSource(owner, rev4.id, { decision: 'VOIDED', expectedVersion: rev4.version })).reviewCode).toBe('VOIDED');
        expect(rev3.status).toBe('ROUTED');
    });

    it('a cutover racing bindings never leaves a source on the wrong issuer', async () => {
        const clerk = await ctxOf(DUAL, 'clerk');
        const owner = await ctxOf(DUAL, 'owner');
        const raceBook = await openBook(DUAL, 'RACE');
        await createErpIssuerRoute(owner, raceBook, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01' });
        const outcomes: string[] = [];
        for (const [i, day] of ['2026-02-10', '2026-02-20', '2026-03-10', '2026-04-05'].entries()) {
            const issuer = i % 2 === 0 ? 'NATIVE_ERP' : 'EXTERNAL_HANDOFF';
            const settled = await Promise.allSettled([
                createErpIssuerRoute(owner, raceBook, { issuer, effectiveFrom: day }),
                ...Array.from({ length: 3 }, (_, k) => bindErpSource(clerk, source(raceBook, { sourceRef: `R-${i}-${k}`, documentDay: day }))),
            ]);
            outcomes.push(settled[0].status === 'fulfilled' ? 'route-first' : `route-refused:${await reasonOf(Promise.reject(settled[0].reason))}`);
        }
        // Whatever won each race, every binding is on the route in force on its day.
        const routes = (await getErpRouting(owner, raceBook)).routes;
        const bound = await prisma.erpRoutedSource.findMany({ where: { tenantId: DUAL, bookId: raceBook } });
        expect(bound.length).toBe(12);
        for (const b of bound) {
            const day = b.documentDay.toISOString().slice(0, 10);
            const inForce = routes.filter((r) => r.effectiveFrom <= day).at(-1)!;
            expect([b.routeId, b.issuer]).toEqual([inForce.id, inForce.issuer]);
        }
        expect(outcomes.every((o) => o === 'route-first' || o === 'route-refused:ERP_ROUTE_BEHIND_BOUND_SOURCES' || o === 'route-refused:ERP_ROUTE_UNCHANGED')).toBe(true);
    });

    it('recovery: intake frozen, the last effective issuer restored for an untouched period, in-flight sources reconciled, then resumed', async () => {
        const clerk = await ctxOf(DUAL, 'clerk');
        const owner = await ctxOf(DUAL, 'owner');
        brake.active = false;
        try {
            const count = await prisma.erpRoutedSource.count({ where: { tenantId: DUAL } });
            expect(await reasonOf(bindErpSource(clerk, source(bookId, { sourceRef: 'SO-400', documentDay: '2026-04-02' })))).toBe('ERP_ROUTING_PAUSED');
            expect(await prisma.erpRoutedSource.count({ where: { tenantId: DUAL } })).toBe(count);
            // April is untouched: the external issuer is restored from its first day.
            const restored = await createErpIssuerRoute(owner, bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-04-01' });
            expect(restored.revision).toBe(3);
            // Every in-flight source is reconciled while intake is frozen.
            const inFlight = (await listErpRoutedSources(owner, { bookId })).filter((b) => b.status === 'ROUTED' || b.status === 'HELD_FOR_REVIEW');
            expect(inFlight.length).toBeGreaterThan(0);
            for (const b of inFlight) {
                if (b.status === 'ROUTED' && b.issuer === 'EXTERNAL_HANDOFF') {
                    await recordErpExternalResult(clerk, b.id, { outcome: 'ISSUED', externalDocumentRef: `INV-R-${b.sourceRef}`, expectedVersion: b.version });
                } else if (b.status === 'HELD_FOR_REVIEW') {
                    await reviewErpRoutedSource(owner, b.id, { decision: 'CONFIRMED', expectedVersion: b.version });
                }
            }
            const open = (await listErpRoutedSources(owner, { bookId })).filter((b) => b.status === 'HELD_FOR_REVIEW' || (b.status === 'ROUTED' && b.issuer === 'EXTERNAL_HANDOFF'));
            expect(open).toEqual([]);
        } finally {
            brake.active = true;
        }
        // Resumed: the refused source is sent again and binds once, on the restored issuer.
        const resumed = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-400', documentDay: '2026-04-02' }));
        expect(resumed).toMatchObject({ issuer: 'EXTERNAL_HANDOFF', status: 'ROUTED', replayed: false });
        expect((await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-400', documentDay: '2026-04-02' }))).id).toBe(resumed.id);
        // A March sale stays native: the restored authority took nothing routed.
        expect((await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-401', documentDay: '2026-03-20' }))).issuer).toBe('NATIVE_ERP');
    });

    it('stale permissions and a withdrawn grant refuse at once; another workspace sees nothing', async () => {
        const other = await ctxOf(OTHER, 'owner');
        expect(await listErpRoutedSources(other)).toEqual([]);
        expect(await reasonOf(getErpRouting(other, bookId))).toBe('status-404');
        // Event ids are the workspace's own: the same id binds independently elsewhere.
        const otherBook = await openBook(OTHER, 'OTH');
        await createErpIssuerRoute(other, otherBook, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
        const otherClerk = await ctxOf(OTHER, 'clerk');
        const mirrored = await bindErpSource(otherClerk, source(otherBook, { eventId: E1, sourceRef: 'SO-100', documentDay: '2026-02-28' }));
        expect(mirrored).toMatchObject({ issuer: 'NATIVE_ERP', replayed: false });
        expect(await reasonOf(bindErpSource(otherClerk, source(bookId, { sourceRef: 'SO-X' })))).toBe('status-404');

        // The clerk is demoted: the next request refuses.
        await prisma.tenantMembership.updateMany({ where: { tenantId: OTHER, userId: users.clerk }, data: { role: Role.READER } });
        expect(await reasonOf(bindErpSource(await ctxOf(OTHER, 'clerk'), source(otherBook, { sourceRef: 'SO-Y' })))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        // The grant is withdrawn: the next request holds no ERP.
        await prisma.organizationModuleGrant.updateMany({ where: { organizationId: orgIds[OTHER], module: 'ERP' }, data: { revokedAt: new Date() } });
        const withdrawn = await ctxOf(OTHER, 'owner');
        expect(withdrawn.heldModules).not.toContain('ERP');
        expect(await reasonOf(listErpRoutedSources(withdrawn))).not.toBe('resolved');
        expect((await call(routedRoute.GET, 'GET', `/api/t/${OTHER}/erp/routed-sources`, OTHER)).status).toBe(404);
        // The bindings themselves stay.
        expect(await prisma.erpRoutedSource.count({ where: { tenantId: OTHER } })).toBe(1);
    });
});

async function totals(ctx: RequestContext, periods?: string[]) {
    const rows = await listErpRoutedSources(ctx);
    const out: Record<string, number> = {};
    for (const r of rows) {
        const key = `${r.documentDay.slice(0, 7)}:${r.issuer}`;
        if (periods && !periods.includes(r.documentDay.slice(0, 7))) continue;
        out[key] = (out[key] ?? 0) + r.grossMinor;
    }
    return out;
}

// ─── The purge ───

describe('the purge keeps every statutory record', () => {
    it('purges a workspace soft-deleted past the grace and keeps its books, routing and filings readable', async () => {
        const owner = await ctxOf(PURGE, 'owner');
        const admin = await ctxOf(PURGE, 'admin');
        const clerk = await ctxOf(PURGE, 'clerk');
        await createErpSupplier(clerk, { legalName: 'Purged Supplier', countryCode: 'BG' });
        const bookId = await openBook(PURGE, 'PURGE');
        await createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
        await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-P', documentDay: '2026-02-03' }));
        await createErpFiling(owner, { bookId, service: 'VAT_RETURN', periodLabel: '2026-02', deadline: '2026-03-14' });
        const req = await requestNapAuthority(owner, {
            taxpayerId: '123456789', representativeRef: 'MANDATE-2026/9', services: ['VAT_RETURN'], credentialKind: 'KEP', secretRef: 'vault://hsm-1/nap/signer',
            delegationEvidenceRef: 'DOC-2026-0009', validFrom: dayOffset(-1), validTo: dayOffset(200),
        });
        await activateNapAuthority(admin, req.authority.id, { activationCode: req.activationCode, expectedVersion: 1 });

        const statutory = async () => ({
            books: await prisma.erpBook.count({ where: { tenantId: PURGE } }),
            periods: await prisma.erpFiscalPeriod.count({ where: { tenantId: PURGE } }),
            policies: await prisma.erpAccountingPolicy.count({ where: { tenantId: PURGE } }),
            routes: await prisma.erpIssuerRoute.count({ where: { tenantId: PURGE } }),
            sources: await prisma.erpRoutedSource.count({ where: { tenantId: PURGE } }),
            filings: await prisma.erpFilingObligation.count({ where: { tenantId: PURGE } }),
            authorities: await prisma.erpNapAuthority.count({ where: { tenantId: PURGE } }),
        });
        const before = await statutory();
        expect(Object.values(before).every((n) => n > 0)).toBe(true);

        const now = new Date();
        await prisma.tenant.update({ where: { id: PURGE }, data: { deletedAt: new Date(now.getTime() - 100 * 86_400_000) } });
        await prisma.tenant.update({ where: { id: RECENT }, data: { deletedAt: new Date(now.getTime() - 10 * 86_400_000) } });
        const chosen = (await purgeSoftDeletedTenants({ dryRun: true, now })).map((r) => r.tenantId);
        expect(chosen).toContain(PURGE);
        expect(chosen).not.toContain(RECENT);

        await purgeSoftDeletedTenants({ tenantId: PURGE, now });
        expect(await statutory()).toEqual(before);
        expect(await prisma.erpSupplier.count({ where: { tenantId: PURGE } })).toBe(0);
        expect(await prisma.tenantMembership.count({ where: { tenantId: PURGE } })).toBe(0);
        expect(await prisma.tenantApiKey.count({ where: { tenantId: PURGE } })).toBe(0);
        // A restore reads the retained rows whole, with the tombstone.
        const kept = await prisma.erpRoutedSource.findFirstOrThrow({ where: { tenantId: PURGE }, include: { route: true } });
        expect(kept).toMatchObject({ sourceRef: 'SO-P', issuer: 'NATIVE_ERP', route: { revision: 1 } });
        expect(await prisma.tenant.count({ where: { id: PURGE } })).toBe(1);
        expect(await prisma.erpRoutedSource.count({ where: { tenantId: RECENT } })).toBe(0);
    });
});

// ─── The boundaries ───

describe('the boundaries', () => {
    it('adds no second app, reads no CRM code but its published contracts, calls out nowhere and makes no video', () => {
        const files = repoRelativeFiles();
        expect(files.filter((f) => /(^|\/)next\.config\.(js|mjs|ts|cjs)$/.test(f))).toEqual(['next.config.js']);
        const P14 = /^(src\/lib\/erp\/|src\/app-layer\/usecases\/erp\/|src\/app-layer\/schemas\/erp\/|src\/app\/api\/t\/\[tenantSlug\]\/erp\/)/;
        const scanned = files.filter((f) => P14.test(f) && /\.(ts|tsx)$/.test(f));
        expect(scanned.length).toBeGreaterThan(30);
        const findings: string[] = [];
        for (const f of scanned) {
            const src = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
            // A screen may call its own API: CRM's rule (crm-sales-review).
            const browserSide = src.includes("'use client'") || /-ui\.ts$/.test(f);
            // D8: a module answers another through the contract the other publishes, and nothing else of it.
            if (/from '@\/(?!lib\/modules\/crm\/contract\/)[^']*\bcrm\b/i.test(src)) findings.push(`crm ${f}`);
            if (/(organizationModuleGrant|tenantModuleOptOut)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/.test(src)) findings.push(`grant ${f}`);
            if (!browserSide && /\bfetch\(/.test(src)) findings.push(`fetch ${f}`);
            // An XML namespace is a name at www.w3.org, never an address the code reads.
            if ([...withoutNamedAddresses(f, src).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].some(([, host]) => host !== 'www.w3.org')) findings.push(`url ${f}`);
            if (/\b(video|youtube|vimeo|ffmpeg|webrtc)\b/i.test(src)) findings.push(`video ${f}`);
        }
        expect(findings).toEqual([]);
    });
});
