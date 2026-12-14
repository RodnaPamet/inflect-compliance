/**
 * P06.H — CRM QUOTES: THE HARDENING REVIEW (Inflect Business), against the
 * real database with row-level security live and the local storage provider.
 *
 * The review's challenge, proof and recovery, end to end, in a workspace
 * holding CRM and nothing else (GRC, Audit and ERP off):
 *
 *   - the challenge: revision 2 approved and presented, replaced by revision
 *     3, and both accepted from separate tabs at once: only the approved
 *     current revision advances, and two tabs accepting it record one
 *     acceptance;
 *   - the proof: the accepted digest is the one the screen, both stored PDFs
 *     and the finance handoff name, and two units at €2,000 net with a
 *     synthetic 20% tax are €4,800 gross on all three;
 *   - a discount exactly at the limit needs no approval, and one cent off the
 *     price after approval is a new digest that needs a fresh one;
 *   - fractional quantities, tax-exclusive and tax-inclusive, rounded once per
 *     line, and the same figures printed and handed off;
 *   - an offer that expires before its acceptance is recorded is refused, and
 *     never reaches finance;
 *   - a stored offer survives a product, buyer, seller address and template
 *     change byte for byte, and the renderer is never asked again;
 *   - a customer link and a person's reach after revocation, demotion and
 *     restoration, read at the next request;
 *   - the recovery rehearsal: presenting and accepting paused, signed-off
 *     offers readable, a faulty draft superseded, an accepted error offered
 *     to finance and held, and no invoice or message issued;
 *   - the real routes with a workspace key where CRM is held alone, and
 *     every quote route, usecase and link refused where it is not, a
 *     workspace that switches CRM off included.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
// pdf-parse's index runs a self-test on import; the library entry does not.
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import { priceQuote, type QuoteLineInput } from '@/lib/crm/quote-pricing';
import { revisionContentHash } from '@/lib/crm/quote-content';
import { formatDocumentAmount, type QuoteDocumentLocale } from '@/lib/crm/quote-document/format';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount, getCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { createCrmProduct, listCrmProducts, updateCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import {
    createCrmQuote,
    getCrmQuote,
    getCrmQuoteRevision,
    listCrmQuotes,
    reviseCrmQuote,
    type CrmQuoteLineInput,
} from '@/app-layer/usecases/crm/quotes';
import { contentInputOf, quoteRevisionSelect, type QuoteRevisionRow } from '@/app-layer/usecases/crm/quote-views';
import { decideCrmQuoteRevision, type DecideCrmQuoteRevisionInput } from '@/app-layer/usecases/crm/quote-decisions';
import {
    createCrmQuoteDocumentLink,
    getCrmQuoteDocument,
    revokeCrmQuoteDocumentLink,
    sha256Hex,
} from '@/app-layer/usecases/crm/quote-documents';
import { openCrmQuoteDocumentLink } from '@/app-layer/usecases/crm/quote-document-public';
import { logCrmQuotePresentation } from '@/app-layer/usecases/crm/quote-presentations';
import {
    getCrmInvoiceIntent,
    holdCrmInvoiceIntent,
    listCrmInvoiceIntents,
    offerCrmInvoiceIntents,
} from '@/app-layer/usecases/crm/invoice-intents';
import * as quotesRoute from '@/app/api/t/[tenantSlug]/crm/quotes/route';
import * as quoteRoute from '@/app/api/t/[tenantSlug]/crm/quotes/[quoteId]/route';
import * as revisionsRoute from '@/app/api/t/[tenantSlug]/crm/quotes/[quoteId]/revisions/route';
import * as revisionRoute from '@/app/api/t/[tenantSlug]/crm/quote-revisions/[revisionId]/route';
import * as decisionsRoute from '@/app/api/t/[tenantSlug]/crm/quote-revisions/[revisionId]/decisions/route';
import * as documentRoute from '@/app/api/t/[tenantSlug]/crm/quote-revisions/[revisionId]/document/route';
import * as linksRoute from '@/app/api/t/[tenantSlug]/crm/quote-revisions/[revisionId]/document-links/route';
import * as presentationsRoute from '@/app/api/t/[tenantSlug]/crm/quote-revisions/[revisionId]/presentations/route';
import * as intentsRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/route';
import * as intentRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/route';
import * as productsRoute from '@/app/api/t/[tenantSlug]/crm/products/route';
import * as quoteSettingsRoute from '@/app/api/t/[tenantSlug]/crm/quote-settings/route';
import * as adminProductsRoute from '@/app/api/t/[tenantSlug]/admin/crm/products/route';
import * as adminQuoteSettingsRoute from '@/app/api/t/[tenantSlug]/admin/crm/quote-settings/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as publicDocumentRoute from '@/app/api/crm-quote-document/[token]/route';

const mockBrake = { active: true };
jest.mock('@/lib/crm/quote-brake', () => ({
    get CRM_QUOTE_PRESENTATION_ACTIVE() {
        return mockBrake.active;
    },
}));

/** A template change: while set, every render goes through it; `calls` counts every render. */
const mockRender = { calls: 0, nextTemplate: null as null | (() => Buffer) };
jest.mock('@/lib/crm/quote-document/render', () => {
    const actual = jest.requireActual('@/lib/crm/quote-document/render');
    return {
        ...actual,
        renderQuoteDocument: (input: unknown) => {
            mockRender.calls += 1;
            return mockRender.nextTemplate ? Promise.resolve(mockRender.nextTemplate()) : actual.renderQuoteDocument(input);
        },
    };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
/** EXPLICIT mode, CRM granted, nothing else. */
const ORG_X = `cqrev-x-${SUITE}`;
/** Legacy mode, nothing granted. */
const ORG_L = `cqrev-l-${SUITE}`;
/** CRM and the Platform; GRC, Audit and ERP off (flagged for ERP too, so the refusal is the grant's). */
const ALONE = `cqrev-1-${SUITE}`;
/** A second workspace of that organization, which opts out of CRM part way through and back in. */
const SWITCHED = `cqrev-2-${SUITE}`;
/** A legacy workspace flagged for CRM whose organization holds no grant. */
const LEGACY = `cqrev-3-${SUITE}`;
const TENANTS = [ALONE, SWITCHED, LEGACY];

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
/** ALONE's people. */
const user = { owner: '', manager: '', seller: '', lateSeller: '', lateManager: '' };
/** Each workspace's owner (ALONE's is `user.owner`) and workspace key. */
const owner: Record<string, string> = {};
const key: Record<string, string> = {};

const fixture: Record<string, { productId: string; dealId: string; accountId: string }> = {};
const notGranted = { status: 404, details: { reason: MODULE_NOT_GRANTED } };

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
    opts: { key?: string; body?: unknown } = {},
): Promise<Response> {
    const headers = new Headers();
    if (opts.key) headers.set('authorization', `Bearer ${opts.key}`);
    let body: BodyInit | undefined;
    if (opts.body !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(opts.body);
    }
    const req = new NextRequest(`http://localhost${path}`, { method, headers, body });
    return (handler as Handler)(req, { params: Promise.resolve(params) });
}

/** Two packages at €2,000 list, 20% VAT. */
const packages = (tenantId = ALONE, extra: Partial<CrmQuoteLineInput> = {}): CrmQuoteLineInput[] => [
    { productId: fixture[tenantId].productId, quantity: '2', ...extra },
];

const acceptance = (at: Date = new Date(), signatoryName = 'Maria Customerova') => ({
    method: 'SIGNED_DOCUMENT' as const,
    customerAcceptedAt: at.toISOString(),
    signatoryName,
    reference: 'PO-2026-0042',
});

type Action = DecideCrmQuoteRevisionInput['action'];
function decide(ctx: RequestContext, revisionId: string, action: Action, expectedHash: string, extra: Partial<DecideCrmQuoteRevisionInput> = {}) {
    return decideCrmQuoteRevision(ctx, revisionId, {
        action,
        expectedHash,
        commandId: randomUUID(),
        ...(action === 'ACCEPT' ? { acceptance: acceptance() } : {}),
        ...extra,
    });
}

interface Rev {
    quoteId: string;
    revisionId: string;
    hash: string;
}

async function newQuote(ctx: RequestContext, lines: CrmQuoteLineInput[], extra: { priceBasis?: 'NET' | 'GROSS' } = {}): Promise<Rev> {
    const { detail } = await createCrmQuote(ctx, { dealId: fixture[ctx.tenantId].dealId, lines, ...extra });
    return { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash };
}

async function revise(ctx: RequestContext, quoteId: string, lines: CrmQuoteLineInput[]): Promise<Rev> {
    const version = (await getCrmQuote(ctx, quoteId)).quote.version;
    const { detail } = await reviseCrmQuote(ctx, quoteId, { expectedVersion: version, commandId: randomUUID(), lines });
    return { quoteId, revisionId: detail.current.id, hash: detail.current.contentHash };
}

/** Within the limits: the seller's submission is the approval. */
async function approved(ctx: RequestContext, lines = packages(ctx.tenantId)): Promise<Rev> {
    const q = await newQuote(ctx, lines);
    expect((await decide(ctx, q.revisionId, 'SUBMIT', q.hash)).revision.status).toBe('APPROVED');
    return q;
}

async function presented(ctx: RequestContext, lines = packages(ctx.tenantId)): Promise<Rev> {
    const q = await approved(ctx, lines);
    await decide(ctx, q.revisionId, 'PRESENT', q.hash);
    return q;
}

async function accepted(ctx: RequestContext, lines = packages(ctx.tenantId)): Promise<Rev> {
    const q = await presented(ctx, lines);
    expect((await decide(ctx, q.revisionId, 'ACCEPT', q.hash)).revision.status).toBe('ACCEPTED');
    return q;
}

async function textOf(bytes: Buffer): Promise<string> {
    const parsed = await pdfParse(new Uint8Array(bytes) as unknown as Buffer, { max: 10 });
    return parsed.text.replace(/[\s ]+/g, ' ');
}

/** An amount as the document prints it, spaces folded as `textOf` folds them. */
const printed = (minor: number, locale: QuoteDocumentLocale) => formatDocumentAmount(minor, 'EUR', locale).replace(/[\s ]+/g, ' ');

/** Move a revision's last valid day into the past, as the passing of time would, keeping its digest true. */
async function expireRevision(revisionId: string, day: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`UPDATE "CrmQuoteRevision" SET "validUntil" = $1::date WHERE "id" = $2`, day, revisionId);
        const row = await tx.crmQuoteRevision.findUniqueOrThrow({
            where: { id: revisionId },
            select: { ...quoteRevisionSelect, tenantId: true, quote: { select: { quoteNumber: true } } },
        });
        const { quote, tenantId, ...rest } = row;
        const hash = revisionContentHash(contentInputOf(tenantId, quote.quoteNumber, rest as unknown as QuoteRevisionRow));
        await tx.$executeRawUnsafe(`UPDATE "CrmQuoteRevision" SET "contentHash" = $1 WHERE "id" = $2`, hash, revisionId);
    });
}

async function setRole(tenantId: string, userId: string, role: Role): Promise<void> {
    await prisma.tenantMembership.updateMany({ where: { tenantId, userId }, data: { role } });
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    orgId[ORG_X] = (await prisma.organization.create({ data: { name: ORG_X, slug: ORG_X, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_X], module: 'CRM' } });
    const orgOf: Record<string, string> = { [ALONE]: ORG_X, [SWITCHED]: ORG_X, [LEGACY]: ORG_L };
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqrev-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQREV ${k}` } })).id;
    }
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
        if (t === ALONE) owner[t] = user.owner;
        else {
            const email = `${t}-owner@example.test`;
            owner[t] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Owner ${t}` } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: t, userId: owner[t], role: Role.OWNER } });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `cqrev-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: owner[t] } });
        key[t] = plaintext;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: ALONE, userId: user.manager, role: Role.ADMIN },
            { tenantId: ALONE, userId: user.seller, role: Role.EDITOR },
            { tenantId: ALONE, userId: user.lateSeller, role: Role.EDITOR },
            { tenantId: ALONE, userId: user.lateManager, role: Role.ADMIN },
        ],
    });

    for (const [tenantId, manager, seller] of [
        [ALONE, user.manager, user.seller],
        [SWITCHED, owner[SWITCHED], owner[SWITCHED]],
    ] as const) {
        const asManager = await ctxOf(tenantId, manager);
        const settings = await getCrmQuoteSettings(asManager);
        await updateCrmQuoteSettings(asManager, {
            expectedVersion: settings.version,
            seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
        });
        const productId = (await createCrmProduct(asManager, {
            productName: 'Пакет обзавеждане',
            unitLabel: 'бр.',
            unitPrice: '2000',
            taxRatePercent: '20',
        })).id;
        const asSeller = await ctxOf(tenantId, seller);
        const account = await createCrmAccount(asSeller, { name: 'Пример Трейд ООД' });
        const quoteStage = (await listCrmPipelines(asSeller))[0].stages.find((s) => s.name === 'Quote')!;
        const { deal } = await createCrmDeal(asSeller, { accountId: account.id, title: 'Fit-out', amount: '4800', stageId: quoteStage.id });
        fixture[tenantId] = { productId, dealId: deal.id, accountId: account.id };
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
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceIntent.deleteMany(inTenants);
    await prisma.crmQuotePresentation.deleteMany(inTenants);
    await prisma.crmQuoteDocumentLink.deleteMany(inTenants);
    await prisma.crmQuoteDocument.deleteMany(inTenants);
    await prisma.fileRecord.deleteMany(inTenants);
    await prisma.crmQuoteDecision.deleteMany(inTenants);
    await prisma.crmQuoteLine.deleteMany(inTenants);
    await prisma.crmQuoteRevision.deleteMany(inTenants);
    await prisma.crmQuote.deleteMany(inTenants);
    await prisma.crmProduct.deleteMany(inTenants);
    await prisma.crmQuoteSettings.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = [...new Set([...Object.values(user), ...Object.values(owner)])];
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the challenge: revision 2 approved, replaced by revision 3, both accepted from separate tabs', () => {
    it('advances only the approved current revision, and its digest is the one the screen, both PDFs and the handoff name: €4,800 gross', async () => {
        const seller = await ctxOf(ALONE, user.seller);
        const manager = await ctxOf(ALONE, user.manager);
        const finance = await ctxOf(ALONE, user.owner);

        // Revision 1, then revision 2 at a discount only a manager may approve.
        const q = await newQuote(seller, packages());
        const rev2 = await revise(seller, q.quoteId, packages(ALONE, { discountPercent: '15' }));
        expect((await decide(seller, rev2.revisionId, 'SUBMIT', rev2.hash)).revision.status).toBe('PENDING_APPROVAL');
        await decide(manager, rev2.revisionId, 'APPROVE', rev2.hash);
        await decide(seller, rev2.revisionId, 'PRESENT', rev2.hash);
        // Tab A holds revision 2, presented, about to record the customer's acceptance.
        const tabA = await getCrmQuoteRevision(seller, rev2.revisionId);
        expect(tabA).toMatchObject({ status: 'PRESENTED', contentHash: rev2.hash });

        // Revision 3 replaces it: the plain package, approved by its own submission, presented.
        const rev3 = await revise(seller, q.quoteId, packages());
        expect((await getCrmQuoteRevision(seller, rev2.revisionId)).status).toBe('SUPERSEDED');
        await decide(seller, rev3.revisionId, 'SUBMIT', rev3.hash);
        await decide(seller, rev3.revisionId, 'PRESENT', rev3.hash);
        // Tab B holds revision 3. Both tabs accept at once.
        const [tabAccept2, tabAccept3] = await Promise.allSettled([
            decide(seller, rev2.revisionId, 'ACCEPT', tabA.contentHash),
            decide(seller, rev3.revisionId, 'ACCEPT', rev3.hash),
        ]);
        expect(tabAccept2).toMatchObject({ status: 'rejected', reason: { status: 409, details: { reason: 'CRM_QUOTE_NOT_CURRENT', latestRevision: 3 } } });
        expect(tabAccept3).toMatchObject({ status: 'fulfilled', value: { revision: { status: 'ACCEPTED' } } });
        // In sequence too: tab A again, after revision 3 was accepted.
        await expect(decide(seller, rev2.revisionId, 'ACCEPT', tabA.contentHash))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_NOT_CURRENT' } });

        const decisions = await prisma.crmQuoteDecision.findMany({
            where: { tenantId: ALONE, quoteId: q.quoteId, action: 'ACCEPT' },
            select: { revisionId: true, contentHash: true },
        });
        expect(decisions).toEqual([{ revisionId: rev3.revisionId, contentHash: rev3.hash }]);
        expect(
            await prisma.crmQuoteRevision.findMany({ where: { quoteId: q.quoteId }, select: { revisionNumber: true, status: true }, orderBy: { revisionNumber: 'asc' } }),
        ).toEqual([
            { revisionNumber: 1, status: 'SUPERSEDED' },
            { revisionNumber: 2, status: 'SUPERSEDED' },
            { revisionNumber: 3, status: 'ACCEPTED' },
        ]);

        // The screen: €4,000 net, €800 tax, €4,800 gross, the stored digest re-derived.
        const screen = (await getCrmQuote(seller, q.quoteId)).current;
        expect(screen).toMatchObject({ id: rev3.revisionId, netMinor: 400000, taxMinor: 80000, grossMinor: 480000, contentHash: rev3.hash, integrity: 'VERIFIED' });

        // Both PDFs: the stored offer of revision 3, printing the same figures.
        const pdfs: Record<QuoteDocumentLocale, { sha256: string; bytes: Buffer }> = {} as never;
        for (const locale of ['en', 'bg'] as const) {
            const file = await getCrmQuoteDocument(seller, rev3.revisionId, locale);
            expect(file).toMatchObject({ draft: false, contentHash: rev3.hash, sha256: sha256Hex(file.bytes) });
            const text = await textOf(file.bytes);
            for (const minor of [400000, 80000, 480000]) expect(text).toContain(printed(minor, locale));
            pdfs[locale] = { sha256: file.sha256, bytes: file.bytes };
        }

        // The handoff: only revision 3 is eligible, and the intent names its digest, its acceptance and both PDFs.
        const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [rev2.revisionId, rev3.revisionId] });
        expect(rows.map((r) => [r.revisionId, r.outcome, r.exclusion?.code ?? null])).toEqual([
            [rev2.revisionId, 'EXCLUDED', 'NOT_ACCEPTED'],
            [rev3.revisionId, 'CREATED', null],
        ]);
        const detail = await getCrmInvoiceIntent(finance, rows[1].intent!.id);
        const acceptDecision = await prisma.crmQuoteDecision.findFirstOrThrow({ where: { revisionId: rev3.revisionId, action: 'ACCEPT' }, select: { id: true } });
        expect(detail.intent).toMatchObject({
            revisionId: rev3.revisionId,
            revisionNumber: 3,
            currency: 'EUR',
            netMinor: 400000,
            taxMinor: 80000,
            grossMinor: 480000,
            contentHash: rev3.hash,
            acceptanceDecisionId: acceptDecision.id,
        });
        expect(new Map(detail.intent.documents.map((d) => [d.locale, d.sha256]))).toEqual(new Map([['BG', pdfs.bg.sha256], ['EN', pdfs.en.sha256]]));
        expect(detail.reconciliation).toMatchObject({ state: 'RECONCILED', revisionIntegrity: 'VERIFIED', matchesRevision: true });
        expect(detail.reconciliation.documents.map((d) => d.state)).toEqual(['MATCH', 'MATCH']);
        // Nothing invoiced and nothing sent: no message, no notice, no background work.
        expect(await prisma.notificationOutbox.count({ where: { tenantId: ALONE } })).toBe(0);
        expect(await prisma.notification.count({ where: { tenantId: ALONE } })).toBe(0);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: ALONE } })).toBe(0);
    });

    it('lets one of two tabs accepting the current revision win, and records one acceptance', async () => {
        const seller = await ctxOf(ALONE, user.seller);
        for (let round = 0; round < 3; round += 1) {
            const q = await presented(seller);
            const results = await Promise.allSettled([
                decide(seller, q.revisionId, 'ACCEPT', q.hash, { acceptance: acceptance(new Date(), 'Tab One') }),
                decide(seller, q.revisionId, 'ACCEPT', q.hash, { acceptance: acceptance(new Date(), 'Tab Two') }),
            ]);
            expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            const loser = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
            expect(loser.reason).toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_STATE', status: 'ACCEPTED', needs: 'PRESENTED' } });
            expect(await prisma.crmQuoteDecision.count({ where: { revisionId: q.revisionId, action: 'ACCEPT' } })).toBe(1);
        }
    });
});

describe('a discount at the limit, then one cent more after approval', () => {
    it('needs no approval at the limit, and a fresh one for a new digest one cent below it', async () => {
        const seller = await ctxOf(ALONE, user.seller);
        const manager = await ctxOf(ALONE, user.manager);
        const policyOf = async (revisionId: string) =>
            (await prisma.crmQuoteDecision.findFirstOrThrow({ where: { revisionId, action: 'SUBMIT' }, select: { policyJson: true } })).policyJson;

        // €1,800 against the €2,000 list price is a 10% discount, exactly the workspace's limit.
        const atLimit = await newQuote(seller, packages(ALONE, { unitPrice: '1800' }));
        expect((await decide(seller, atLimit.revisionId, 'SUBMIT', atLimit.hash)).revision.status).toBe('APPROVED');
        expect(await policyOf(atLimit.revisionId)).toMatchObject({ required: false, reasons: [], maxDiscountBp: 1000, approvalDiscountBp: 1000 });

        // One cent less after approval: a new digest, a draft, and the approved revision superseded.
        const cent = await revise(seller, atLimit.quoteId, packages(ALONE, { unitPrice: '1799.99' }));
        expect(cent.hash).not.toBe(atLimit.hash);
        expect((await getCrmQuoteRevision(seller, atLimit.revisionId)).status).toBe('SUPERSEDED');
        await expect(decide(seller, atLimit.revisionId, 'PRESENT', atLimit.hash))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_NOT_CURRENT' } });
        await expect(decide(seller, cent.revisionId, 'PRESENT', cent.hash))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_STATE', status: 'DRAFT', needs: 'APPROVED' } });
        // The old approval does not carry over to the new digest.
        await expect(decide(seller, cent.revisionId, 'PRESENT', atLimit.hash))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_HASH_CHANGED', contentHash: cent.hash } });

        // A fraction of a basis point over the limit is over it: a manager must approve.
        expect((await decide(seller, cent.revisionId, 'SUBMIT', cent.hash)).revision.status).toBe('PENDING_APPROVAL');
        expect(await policyOf(cent.revisionId)).toMatchObject({ required: true, reasons: ['DISCOUNT_ABOVE_LIMIT'], maxDiscountBp: 1001 });
        await expect(decide(seller, cent.revisionId, 'APPROVE', cent.hash)).rejects.toMatchObject({ status: 403 });
        await expect(decide(seller, cent.revisionId, 'ACCEPT', cent.hash))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_STATE', status: 'PENDING_APPROVAL' } });
        const approval = await decide(manager, cent.revisionId, 'APPROVE', cent.hash);
        expect(approval.decision).toMatchObject({ action: 'APPROVE', toStatus: 'APPROVED' });
        expect((await prisma.crmQuoteDecision.findUniqueOrThrow({ where: { id: approval.decision.id }, select: { contentHash: true } })).contentHash).toBe(cent.hash);
        // The approved current digest advances.
        await decide(seller, cent.revisionId, 'PRESENT', cent.hash);
        expect((await decide(seller, cent.revisionId, 'ACCEPT', cent.hash)).revision.status).toBe('ACCEPTED');

        // A stated discount works the same way: 10% passes, 10.01% needs approval.
        const stated = await newQuote(seller, packages(ALONE, { discountPercent: '10' }));
        expect((await decide(seller, stated.revisionId, 'SUBMIT', stated.hash)).revision.status).toBe('APPROVED');
        const over = await revise(seller, stated.quoteId, packages(ALONE, { discountPercent: '10.01' }));
        expect((await decide(seller, over.revisionId, 'SUBMIT', over.hash)).revision.status).toBe('PENDING_APPROVAL');
    });
});

describe('rounding, through the server, the document and the handoff', () => {
    /** 1.5 × €333.33 is €499.995: it rounds once, half up, to €500.00. */
    const lines: CrmQuoteLineInput[] = [
        { lineLabel: 'Монтаж', unitLabel: 'ч.', quantity: '1.5', unitPrice: '333.33', taxRatePercent: '20' },
        { lineLabel: 'Консумативи', unitLabel: 'бр.', quantity: '3', unitPrice: '19.99', taxRatePercent: '9' },
    ];
    const asPricing: QuoteLineInput[] = [
        { quantity: '1.5', unitPrice: '333.33', discountBp: 0, taxRateBp: 2000 },
        { quantity: '3', unitPrice: '19.99', discountBp: 0, taxRateBp: 900 },
    ];

    it.each([
        // Tax-exclusive: net per line, tax on the rounded net.
        ['NET', { netMinor: 55997, taxMinor: 10540, grossMinor: 66537 }, [{ taxRateBp: 900, netMinor: 5997, taxMinor: 540, grossMinor: 6537 }, { taxRateBp: 2000, netMinor: 50000, taxMinor: 10000, grossMinor: 60000 }]],
        // Tax-inclusive: gross per line, net the gross over one plus the rate, tax the rest.
        ['GROSS', { netMinor: 47169, taxMinor: 8828, grossMinor: 55997 }, [{ taxRateBp: 900, netMinor: 5502, taxMinor: 495, grossMinor: 5997 }, { taxRateBp: 2000, netMinor: 41667, taxMinor: 8333, grossMinor: 50000 }]],
    ] as const)('%s prices: fractional quantities stored as priced once per line, printed and handed off as stored', async (basis, totals, breakdown) => {
        const seller = await ctxOf(ALONE, user.seller);
        const manager = await ctxOf(ALONE, user.manager);
        const independent = priceQuote(asPricing, 'EUR', basis);
        if (!independent.ok) throw new Error(independent.reason);
        expect(independent.quote).toMatchObject(totals);

        const q = await newQuote(seller, lines, { priceBasis: basis });
        const stored = (await getCrmQuote(seller, q.quoteId)).current;
        expect(stored).toMatchObject({ priceBasis: basis, ...totals, integrity: 'VERIFIED' });
        expect(stored.taxBreakdown.map((b) => ({ taxRateBp: b.taxRateBp, netMinor: b.netMinor, taxMinor: b.taxMinor, grossMinor: b.grossMinor }))).toEqual(breakdown);
        expect(stored.lines.map((l) => l.grossMinor)).toEqual(independent.quote.lines.map((l) => l.grossMinor));
        // The lines add up to the total: no total is rounded again.
        expect(stored.lines.reduce((s, l) => s + l.netMinor, 0)).toBe(totals.netMinor);
        expect(stored.lines.reduce((s, l) => s + l.taxMinor, 0)).toBe(totals.taxMinor);

        // Lines of its own need a manager's approval; then presented and accepted.
        await decide(seller, q.revisionId, 'SUBMIT', q.hash);
        await decide(manager, q.revisionId, 'APPROVE', q.hash);
        await decide(seller, q.revisionId, 'PRESENT', q.hash);
        await decide(seller, q.revisionId, 'ACCEPT', q.hash);
        for (const locale of ['en', 'bg'] as const) {
            const text = await textOf((await getCrmQuoteDocument(seller, q.revisionId, locale)).bytes);
            for (const minor of [totals.netMinor, totals.taxMinor, totals.grossMinor]) expect(text).toContain(printed(minor, locale));
            expect(text).toContain(locale === 'en' ? '1.5' : '1,5');
        }
        const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
        expect(rows[0].intent).toMatchObject({ ...totals, contentHash: q.hash });
    });
});

describe('an offer that expires before its acceptance is recorded', () => {
    it('refuses the stale acceptance, stamps the revision expired, and never reaches finance', async () => {
        const seller = await ctxOf(ALONE, user.seller);
        const q = await presented(seller);
        await expireRevision(q.revisionId, '2026-01-31');
        const hash = (await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: q.revisionId }, select: { contentHash: true } })).contentHash;
        expect(await getCrmQuoteRevision(seller, q.revisionId)).toMatchObject({ status: 'PRESENTED', effectiveStatus: 'EXPIRED', integrity: 'VERIFIED' });

        await expect(decide(seller, q.revisionId, 'ACCEPT', hash)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_EXPIRED' } });
        expect((await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: q.revisionId }, select: { status: true } })).status).toBe('EXPIRED');
        expect(await prisma.crmQuoteDecision.count({ where: { revisionId: q.revisionId, action: 'ACCEPT' } })).toBe(0);
        const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
        expect(rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'NOT_ACCEPTED' } });
        // A new revision is the way on.
        const next = await revise(seller, q.quoteId, packages());
        expect((await decide(seller, next.revisionId, 'SUBMIT', next.hash)).revision.status).toBe('APPROVED');
    });
});

describe('a stored offer is frozen', () => {
    it('serves the same bytes after the product, buyer, seller address and template change, and the renderer is never asked again', async () => {
        const seller = await ctxOf(ALONE, user.seller);
        const manager = await ctxOf(ALONE, user.manager);
        const q = await accepted(seller);
        const first: Record<QuoteDocumentLocale, Buffer> = {} as never;
        for (const locale of ['en', 'bg'] as const) first[locale] = (await getCrmQuoteDocument(seller, q.revisionId, locale)).bytes;
        const made = await createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'bg', expiresInDays: 7, commandId: randomUUID() });
        expect((await openCrmQuoteDocumentLink(made.token!)).bytes.equals(first.bg)).toBe(true);
        expect(await textOf(first.en)).toContain('Пример Трейд ООД');
        expect(await textOf(first.en)).toContain('ул. Примерна 1, София');

        // Everything the offer was written from changes.
        const versionOf = async (id: string) => (await prisma.crmProduct.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
        const product = { id: fixture[ALONE].productId, version: await versionOf(fixture[ALONE].productId) };
        await updateCrmProduct(manager, product.id, { expectedVersion: product.version, productName: 'Пакет Премиум', unitPrice: '2500' });
        const account = await getCrmAccount(seller, fixture[ALONE].accountId);
        await updateCrmAccount(seller, account.id, { version: account.version, name: 'Преименувана ООД' });
        const settings = await getCrmQuoteSettings(manager);
        await updateCrmQuoteSettings(manager, { expectedVersion: settings.version, seller: { address: 'бул. Нов 99, Пловдив' } });
        mockRender.calls = 0;
        mockRender.nextTemplate = () => Buffer.from('%PDF-1.7 a later template');
        try {
            for (const locale of ['en', 'bg'] as const) {
                const again = await getCrmQuoteDocument(seller, q.revisionId, locale);
                expect(again.bytes.equals(first[locale])).toBe(true);
                expect(again.sha256).toBe(sha256Hex(first[locale]));
            }
            expect((await openCrmQuoteDocumentLink(made.token!)).bytes.equals(first.bg)).toBe(true);
            expect(mockRender.calls).toBe(0);
            // The swap is live: a draft of a new quote is drawn by the later template.
            const draft = await newQuote(seller, packages());
            expect((await getCrmQuoteDocument(seller, draft.revisionId, 'en')).bytes.toString()).toBe('%PDF-1.7 a later template');
            expect(mockRender.calls).toBe(1);
        } finally {
            mockRender.nextTemplate = null;
        }
        const text = await textOf(first.en);
        expect(text).not.toContain('Преименувана');
        expect(text).not.toContain('Пловдив');
        expect(text).not.toContain('Премиум');
        // The finance handoff still reconciles against the frozen bytes.
        const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
        const detail = await getCrmInvoiceIntent(await ctxOf(ALONE, user.owner), rows[0].intent!.id);
        expect(detail.reconciliation.state).toBe('RECONCILED');

        // Restore the shared fixture for later cases.
        await updateCrmProduct(manager, product.id, { expectedVersion: await versionOf(product.id), productName: 'Пакет обзавеждане', unitPrice: '2000' });
        const a2 = await getCrmAccount(seller, account.id);
        await updateCrmAccount(seller, account.id, { version: a2.version, name: 'Пример Трейд ООД' });
        const s2 = await getCrmQuoteSettings(manager);
        await updateCrmQuoteSettings(manager, { expectedVersion: s2.version, seller: { address: 'ул. Примерна 1, София' } });
    });
});

describe('access after revocation and stale permissions', () => {
    it('reads a customer link as its creator at every open, keeps a revoked link closed, and refuses a demoted person at the next request', async () => {
        const manager = await ctxOf(ALONE, user.manager);
        const lateSeller = await ctxOf(ALONE, user.lateSeller);
        const account = await createCrmAccount(lateSeller, { name: 'Revocation Trading' });
        const { deal } = await createCrmDeal(lateSeller, { accountId: account.id, title: 'Revocation trial', amount: '4800' });
        const { detail } = await createCrmQuote(lateSeller, { dealId: deal.id, lines: packages() });
        const q = { revisionId: detail.current.id, hash: detail.current.contentHash };
        await decide(lateSeller, q.revisionId, 'SUBMIT', q.hash);
        const made = await createCrmQuoteDocumentLink(lateSeller, q.revisionId, { locale: 'en', expiresInDays: 7, commandId: randomUUID() });
        const offer = (await openCrmQuoteDocumentLink(made.token!)).bytes;

        // The creator loses CRM: the link opens nothing, and neither does the creator's own read.
        await setRole(ALONE, user.lateSeller, Role.AUDITOR);
        await expect(openCrmQuoteDocumentLink(made.token!)).rejects.toMatchObject({ status: 404 });
        const demoted = await ctxOf(ALONE, user.lateSeller);
        expect(demoted.appPermissions.crm.view).toBe(false);
        await expect(getCrmQuoteDocument(demoted, q.revisionId, 'en')).rejects.toMatchObject({ status: 403 });
        await expect(createCrmQuoteDocumentLink(demoted, q.revisionId, { locale: 'en', commandId: randomUUID() })).rejects.toMatchObject({ status: 403 });
        // Its reach restored, the live link opens again: it follows its creator at every open.
        await setRole(ALONE, user.lateSeller, Role.EDITOR);
        expect((await openCrmQuoteDocumentLink(made.token!)).bytes.equals(offer)).toBe(true);

        // A manager revokes it: closed for good, whoever's reach comes back.
        await revokeCrmQuoteDocumentLink(manager, made.link.id);
        await expect(openCrmQuoteDocumentLink(made.token!)).rejects.toMatchObject({ status: 404 });
        await expect(revokeCrmQuoteDocumentLink(manager, made.link.id)).resolves.toMatchObject({ state: 'REVOKED' });
        await expect(openCrmQuoteDocumentLink(made.token!)).rejects.toMatchObject({ status: 404 });
        // The signed-off offer itself stays readable to whoever may read the deal.
        expect((await getCrmQuoteDocument(manager, q.revisionId, 'en')).bytes.equals(offer)).toBe(true);

        // An approver demoted between reading and deciding is refused at the next request; the revision waits.
        const seller = await ctxOf(ALONE, user.seller);
        const pending = await newQuote(seller, packages(ALONE, { discountPercent: '20' }));
        await decide(seller, pending.revisionId, 'SUBMIT', pending.hash);
        const lateManager = await ctxOf(ALONE, user.lateManager);
        expect((await listCrmInvoiceIntents(lateManager)).items).toBeDefined();
        await setRole(ALONE, user.lateManager, Role.EDITOR);
        const stale = await ctxOf(ALONE, user.lateManager);
        await expect(decide(stale, pending.revisionId, 'APPROVE', pending.hash)).rejects.toMatchObject({ status: 403 });
        await expect(listCrmInvoiceIntents(stale)).rejects.toMatchObject({ status: 403 });
        expect((await getCrmQuoteRevision(seller, pending.revisionId)).status).toBe('PENDING_APPROVAL');
        await setRole(ALONE, user.lateManager, Role.ADMIN);
    });
});

describe('the recovery rehearsal: presenting and accepting paused', () => {
    it('refuses new presentations, acceptances and links, keeps signed-off offers readable, supersedes a faulty draft and routes an accepted error to finance', async () => {
        const seller = await ctxOf(ALONE, user.seller);
        const finance = await ctxOf(ALONE, user.owner);
        const ready = await approved(seller);
        const waiting = await presented(seller);
        const signed = await accepted(seller);
        const signedOffer = (await getCrmQuoteDocument(seller, signed.revisionId, 'bg')).bytes;
        const link = await createCrmQuoteDocumentLink(seller, signed.revisionId, { locale: 'bg', expiresInDays: 7, commandId: randomUUID() });
        const faulty = await newQuote(seller, packages(ALONE, { unitPrice: '200' }));

        mockBrake.active = false;
        try {
            const paused = { status: 409, details: { reason: 'CRM_QUOTE_PRESENTATION_PAUSED' } };
            await expect(decide(seller, ready.revisionId, 'PRESENT', ready.hash)).rejects.toMatchObject(paused);
            await expect(decide(seller, waiting.revisionId, 'ACCEPT', waiting.hash)).rejects.toMatchObject(paused);
            await expect(
                logCrmQuotePresentation(seller, ready.revisionId, {
                    commandId: randomUUID(),
                    expectedHash: ready.hash,
                    channel: 'IN_PERSON',
                    presentedAt: new Date().toISOString(),
                }),
            ).rejects.toMatchObject(paused);
            await expect(createCrmQuoteDocumentLink(seller, signed.revisionId, { locale: 'en', commandId: randomUUID() })).rejects.toMatchObject(paused);
            expect((await getCrmQuoteRevision(seller, ready.revisionId)).decision).toMatchObject({
                canDecide: { PRESENT: false },
                canRecord: { presentation: false, link: false },
            });

            // Signed-off offers stay readable, through the page and the customer's link.
            expect((await getCrmQuoteDocument(seller, signed.revisionId, 'bg')).bytes.equals(signedOffer)).toBe(true);
            expect((await openCrmQuoteDocumentLink(link.token!)).bytes.equals(signedOffer)).toBe(true);

            // A faulty draft is superseded by its correction, which is submitted and approved as before.
            const corrected = await revise(seller, faulty.quoteId, packages());
            expect((await getCrmQuoteRevision(seller, faulty.revisionId)).status).toBe('SUPERSEDED');
            expect((await decide(seller, corrected.revisionId, 'SUBMIT', corrected.hash)).revision.status).toBe('APPROVED');

            // An error found in an accepted offer goes to finance and is held there for review.
            const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [signed.revisionId] });
            expect(rows[0].outcome).toBe('CREATED');
            const held = await holdCrmInvoiceIntent(seller, rows[0].intent!.id, {
                reasonCode: 'PRICE_ERROR',
                note: 'Delivery was quoted twice.',
                expectedVersion: rows[0].intent!.version,
                commandId: randomUUID(),
            });
            expect(held.intent).toMatchObject({ status: 'HELD', holdReasonCode: 'PRICE_ERROR' });
            const queue = await listCrmInvoiceIntents(finance, { status: 'HELD' });
            expect(queue.items.map((i) => i.id)).toContain(rows[0].intent!.id);
        } finally {
            mockBrake.active = true;
        }

        // Released: presenting resumes where it stopped.
        expect((await decide(seller, ready.revisionId, 'PRESENT', ready.hash)).revision.status).toBe('PRESENTED');
        expect((await decide(seller, waiting.revisionId, 'ACCEPT', waiting.hash)).revision.status).toBe('ACCEPTED');
        // No invoice and no message: nothing was sent or queued for anybody.
        expect(await prisma.notificationOutbox.count({ where: { tenantId: ALONE } })).toBe(0);
        expect(await prisma.notification.count({ where: { tenantId: ALONE } })).toBe(0);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: ALONE } })).toBe(0);
    });
});

describe('CRM held alone: the real routes', () => {
    it('a workspace key works a quote from draft to the finance handoff; the approval and the queue stay a person’s; GRC answers 404', async () => {
        const k = key[ALONE];
        const p = { tenantSlug: ALONE };
        const base = `/api/t/${ALONE}/crm`;
        const created = await call(quotesRoute.POST, 'POST', `${base}/quotes`, p, {
            key: k,
            body: { dealId: fixture[ALONE].dealId, lines: [{ productId: fixture[ALONE].productId, quantity: '2' }] },
        });
        expect(created.status).toBe(201);
        const { detail } = (await created.json()) as { detail: { quote: { id: string }; current: { id: string; contentHash: string; grossMinor: number } } };
        expect(detail.current.grossMinor).toBe(480000);
        const r = { ...p, revisionId: detail.current.id };
        const step = (action: string, extra: Record<string, unknown> = {}) =>
            call(decisionsRoute.POST, 'POST', `${base}/quote-revisions/${r.revisionId}/decisions`, r, {
                key: k,
                body: { action, expectedHash: detail.current.contentHash, commandId: randomUUID(), ...extra },
            });
        expect((await step('SUBMIT')).status).toBe(201);
        expect((await step('PRESENT')).status).toBe(201);
        expect((await step('ACCEPT', { acceptance: acceptance() })).status).toBe(201);

        const pdf = await call(documentRoute.GET, 'GET', `${base}/quote-revisions/${r.revisionId}/document?locale=en`, r, { key: k });
        expect(pdf.status).toBe(200);
        expect(pdf.headers.get('content-type')).toBe('application/pdf');
        expect(pdf.headers.get('x-quote-document')).toBe('offer');
        expect(pdf.headers.get('x-quote-content-hash')).toBe(detail.current.contentHash);
        const offered = await call(intentsRoute.POST, 'POST', `${base}/finance/intents`, p, { key: k, body: { revisionIds: [r.revisionId] } });
        expect(offered.status).toBe(200);
        const { rows } = (await offered.json()) as { rows: { outcome: string; intent: { id: string; grossMinor: number; contentHash: string } }[] };
        expect(rows[0]).toMatchObject({ outcome: 'CREATED', intent: { grossMinor: 480000, contentHash: detail.current.contentHash } });

        // The finance queue and an approval are a person's acts, whatever a key's scopes say.
        expect((await call(intentsRoute.GET, 'GET', `${base}/finance/intents`, p, { key: k })).status).toBe(403);
        const pending = await call(quotesRoute.POST, 'POST', `${base}/quotes`, p, {
            key: k,
            body: { dealId: fixture[ALONE].dealId, lines: [{ productId: fixture[ALONE].productId, quantity: '2', discountPercent: '25' }] },
        });
        const pendingDetail = ((await pending.json()) as { detail: { current: { id: string; contentHash: string } } }).detail.current;
        const pr = { ...p, revisionId: pendingDetail.id };
        const submit = await call(decisionsRoute.POST, 'POST', `${base}/quote-revisions/${pr.revisionId}/decisions`, pr, {
            key: k,
            body: { action: 'SUBMIT', expectedHash: pendingDetail.contentHash, commandId: randomUUID() },
        });
        expect(((await submit.json()) as { revision: { status: string } }).revision.status).toBe('PENDING_APPROVAL');
        const approve = await call(decisionsRoute.POST, 'POST', `${base}/quote-revisions/${pr.revisionId}/decisions`, pr, {
            key: k,
            body: { action: 'APPROVE', expectedHash: pendingDetail.contentHash, commandId: randomUUID() },
        });
        expect(approve.status).toBe(403);

        // Nothing of GRC through the same key.
        expect((await call(controlsRoute.GET, 'GET', `/api/t/${ALONE}/controls`, p, { key: k })).status).toBe(404);
    });
});

describe('CRM not held', () => {
    it('a workspace without CRM: every quote route answers 404, and every quote usecase refuses, a forged context included', async () => {
        const k = key[LEGACY];
        const p = { tenantSlug: LEGACY };
        const base = `/api/t/${LEGACY}`;
        const id = 'cmissingmissingmissing00';
        const routes: [unknown, string, string, Record<string, string>, unknown?][] = [
            [quotesRoute.GET, 'GET', 'crm/quotes', {}],
            [quotesRoute.POST, 'POST', 'crm/quotes', {}, { dealId: id, lines: [{ quantity: '1', lineLabel: 'x', unitPrice: '1' }] }],
            [quoteRoute.GET, 'GET', `crm/quotes/${id}`, { quoteId: id }],
            [revisionsRoute.POST, 'POST', `crm/quotes/${id}/revisions`, { quoteId: id }, { expectedVersion: 1, commandId: 'c1', lines: [{ quantity: '1', lineLabel: 'x', unitPrice: '1' }] }],
            [revisionRoute.GET, 'GET', `crm/quote-revisions/${id}`, { revisionId: id }],
            [decisionsRoute.POST, 'POST', `crm/quote-revisions/${id}/decisions`, { revisionId: id }, { action: 'SUBMIT', expectedHash: 'a'.repeat(64), commandId: 'c2' }],
            [documentRoute.GET, 'GET', `crm/quote-revisions/${id}/document?locale=en`, { revisionId: id }],
            [linksRoute.POST, 'POST', `crm/quote-revisions/${id}/document-links`, { revisionId: id }, { locale: 'en', commandId: 'c3' }],
            [presentationsRoute.GET, 'GET', `crm/quote-revisions/${id}/presentations`, { revisionId: id }],
            [intentsRoute.GET, 'GET', 'crm/finance/intents', {}],
            [intentsRoute.POST, 'POST', 'crm/finance/intents', {}, { revisionIds: [id] }],
            [intentRoute.GET, 'GET', `crm/finance/intents/${id}`, { intentId: id }],
            [productsRoute.GET, 'GET', 'crm/products', {}],
            [quoteSettingsRoute.GET, 'GET', 'crm/quote-settings', {}],
            [adminProductsRoute.POST, 'POST', 'admin/crm/products', {}, { productName: 'x', unitLabel: 'x', unitPrice: '1', taxRatePercent: '20' }],
            [adminQuoteSettingsRoute.PUT, 'PUT', 'admin/crm/quote-settings', {}, { expectedVersion: 1, defaultValidityDays: 30 }],
        ];
        for (const [handler, method, path, params, body] of routes) {
            const res = await call(handler, method, `${base}/${path}`, { ...p, ...params }, { key: k, body });
            expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
        }

        const ctx = await ctxOf(LEGACY);
        expect(ctx.heldModules).toEqual([]);
        const forged = {
            ...ctx,
            heldModules: ['CRM'],
            appPermissions: { ...ctx.appPermissions, crm: Object.fromEntries(Object.keys(ctx.appPermissions.crm).map((x) => [x, true])) },
        } as unknown as RequestContext;
        for (const c of [ctx, forged]) {
            await expect(listCrmQuotes(c)).rejects.toMatchObject(notGranted);
            await expect(createCrmQuote(c, { dealId: id, lines: [{ quantity: '1', lineLabel: 'x', unitPrice: '1' }] })).rejects.toMatchObject(notGranted);
            await expect(getCrmQuote(c, id)).rejects.toMatchObject(notGranted);
            await expect(decide(c, id, 'SUBMIT', 'a'.repeat(64))).rejects.toMatchObject(notGranted);
            await expect(getCrmQuoteDocument(c, id, 'en')).rejects.toMatchObject(notGranted);
            await expect(createCrmQuoteDocumentLink(c, id, { locale: 'en', commandId: randomUUID() })).rejects.toMatchObject(notGranted);
            await expect(offerCrmInvoiceIntents(c, { revisionIds: [id] })).rejects.toMatchObject(notGranted);
            await expect(listCrmInvoiceIntents(c)).rejects.toMatchObject(notGranted);
            await expect(listCrmProducts(c)).rejects.toMatchObject(notGranted);
            await expect(getCrmQuoteSettings(c)).rejects.toMatchObject(notGranted);
            await expect(searchCrm(c, 'Пример')).rejects.toMatchObject(notGranted);
        }
        expect(await prisma.crmQuote.count({ where: { tenantId: LEGACY } })).toBe(0);
        expect(await prisma.crmQuoteSettings.count({ where: { tenantId: LEGACY } })).toBe(0);
        // A malformed or unknown token opens nothing, and says no more than 404.
        for (const token of ['nope', `cql_${'A'.repeat(43)}`]) {
            const res = await call(publicDocumentRoute.GET, 'GET', `/api/crm-quote-document/${token}`, { token });
            expect(res.status).toBe(404);
        }
    });

    it('a workspace that switches CRM off refuses every quote read, link, handoff and job at the next request, and finds them unchanged on its return', async () => {
        const before = await ctxOf(SWITCHED);
        const q = await accepted(before);
        const offer = (await getCrmQuoteDocument(before, q.revisionId, 'bg')).bytes;
        const made = await createCrmQuoteDocumentLink(before, q.revisionId, { locale: 'bg', expiresInDays: 7, commandId: randomUUID() });
        const { rows } = await offerCrmInvoiceIntents(before, { revisionIds: [q.revisionId] });
        const intentId = rows[0].intent!.id;

        await prisma.tenantModuleOptOut.create({ data: { tenantId: SWITCHED, module: 'CRM' } });
        try {
            // The context built while CRM was held is refused too: every usecase reads the workspace again.
            await expect(getCrmQuote(before, q.quoteId)).rejects.toMatchObject(notGranted);
            await expect(getCrmQuoteDocument(before, q.revisionId, 'bg')).rejects.toMatchObject(notGranted);
            await expect(getCrmInvoiceIntent(before, intentId)).rejects.toMatchObject(notGranted);
            await expect(decide(before, q.revisionId, 'DECLINE', q.hash, { reasonCode: 'PRICE' })).rejects.toMatchObject(notGranted);
            await expect(openCrmQuoteDocumentLink(made.token!)).rejects.toMatchObject({ status: 404 });
            const linkRes = await call(publicDocumentRoute.GET, 'GET', `/api/crm-quote-document/${made.token}`, { token: made.token! });
            expect(linkRes.status).toBe(404);
            const p = { tenantSlug: SWITCHED, revisionId: q.revisionId };
            expect((await call(documentRoute.GET, 'GET', `/api/t/${SWITCHED}/crm/quote-revisions/${q.revisionId}/document?locale=bg`, p, { key: key[SWITCHED] })).status).toBe(404);
            expect(await readModuleJobAdmission('CRM', { tenantId: SWITCHED })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: SWITCHED, module: 'CRM' } });
        }

        // Back: the accepted revision, its stored offer, the link and the handoff are as they were.
        const back = await ctxOf(SWITCHED);
        expect((await getCrmQuote(back, q.quoteId)).current).toMatchObject({ status: 'ACCEPTED', contentHash: q.hash, integrity: 'VERIFIED' });
        expect((await getCrmQuoteDocument(back, q.revisionId, 'bg')).bytes.equals(offer)).toBe(true);
        expect((await openCrmQuoteDocumentLink(made.token!)).bytes.equals(offer)).toBe(true);
        expect((await getCrmInvoiceIntent(back, intentId)).reconciliation.state).toBe('RECONCILED');
    });
});
