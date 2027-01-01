/**
 * P06.3b — CRM QUOTES: THE FINANCE QUEUE (Inflect Business), against the real
 * database with row-level security live and the local storage provider.
 *
 * The rules this part carries: two units at €2,000 net and a synthetic 20%
 * tax reach finance as €4,800 gross, the same figure the quote page shows and
 * the stored PDF prints, and the intent names that PDF by its SHA-256; only
 * the accepted revision is eligible, once per workspace and revision (a second
 * offer, by anybody, or two at once, answer the one intent); a revision at a
 * private account, on a lost deal, on somebody else's deal or out of sight is
 * excluded with its reason (out of sight as not found); the queue is read by a
 * finance reviewer, a person, and keeps an entry whose account was made
 * private afterwards; a seller holds a queued entry for review with a closed
 * reason, only finance releases it, each step names the version it read and
 * replays under its command id; the database refuses an intent that is not
 * its accepted revision's, a changed term, a skipped step and a history that
 * disagrees; and a workspace without CRM, or another workspace, sees nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { readPdf } from '../helpers/read-pdf';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote, getCrmQuote, reviseCrmQuote, type CrmQuoteLineInput } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmQuoteDocument, sha256Hex } from '@/app-layer/usecases/crm/quote-documents';
import {
    getCrmInvoiceIntent,
    holdCrmInvoiceIntent,
    listCrmInvoiceIntents,
    offerCrmInvoiceIntents,
    releaseCrmInvoiceIntent,
    type CrmInvoiceIntentView,
} from '@/app-layer/usecases/crm/invoice-intents';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqfin-a-${SUITE}`;
const ORG_B = `cqfin-b-${SUITE}`;
const ORG_C = `cqfin-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqfin-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqfin-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqfin-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
    reader: '',
    owner2: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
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

const fixture = {
    productId: '',
    /** The same package in the other workspace's price list. */
    foreignProductId: '',
    /** The seller's deal at a team account. */
    dealId: '',
    /** The second seller's deal at the same team account. */
    otherSellerDealId: '',
    /** The second seller's deal at a PRIVATE account. */
    privateDealId: '',
    /** A deal in another workspace that holds CRM. */
    foreignDealId: '',
    lostStageId: '',
};

/** Two packages at €2,000 list, 20% VAT. */
const packages = (productId = fixture.productId): CrmQuoteLineInput[] => [{ productId, quantity: '2' }];

const acceptance = (at: Date = new Date()) => ({
    method: 'SIGNED_DOCUMENT' as const,
    customerAcceptedAt: at.toISOString(),
    signatoryName: 'Maria Customerova',
    reference: 'PO-2026-0042',
});

function decide(ctx: RequestContext, revisionId: string, action: 'SUBMIT' | 'PRESENT' | 'ACCEPT', hash: string) {
    return decideCrmQuoteRevision(ctx, revisionId, {
        action,
        expectedHash: hash,
        commandId: randomUUID(),
        ...(action === 'ACCEPT' ? { acceptance: acceptance() } : {}),
    });
}

/** A quote approved by its own submission (within the workspace's limits). */
async function approvedQuote(ctx: RequestContext, dealId = fixture.dealId) {
    const productId = ctx.tenantId === T3 ? fixture.foreignProductId : fixture.productId;
    const { detail } = await createCrmQuote(ctx, { dealId, lines: packages(productId) });
    const q = { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash };
    const { revision } = await decide(ctx, q.revisionId, 'SUBMIT', q.hash);
    expect(revision.status).toBe('APPROVED');
    return q;
}

/** A quote the customer accepted, presented in person first. */
async function acceptedQuote(ctx: RequestContext, dealId = fixture.dealId) {
    const q = await approvedQuote(ctx, dealId);
    await decide(ctx, q.revisionId, 'PRESENT', q.hash);
    const { revision } = await decide(ctx, q.revisionId, 'ACCEPT', q.hash);
    expect(revision.status).toBe('ACCEPTED');
    return q;
}

async function offered(ctx: RequestContext, revisionId: string): Promise<CrmInvoiceIntentView> {
    const { rows } = await offerCrmInvoiceIntents(ctx, { revisionIds: [revisionId] });
    expect(rows[0].outcome).toBe('CREATED');
    return rows[0].intent!;
}

async function textOf(bytes: Buffer): Promise<string> {
    const parsed = await readPdf(bytes, { max: 10 });
    return parsed.text.replace(/[\s ]+/g, ' ');
}

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

/** The values an intent for this revision would carry, read from the database. */
async function intentValues(revisionId: string) {
    const rev = await prisma.crmQuoteRevision.findUniqueOrThrow({
        where: { id: revisionId },
        select: {
            tenantId: true,
            quoteId: true,
            revisionNumber: true,
            currency: true,
            netMinor: true,
            taxMinor: true,
            grossMinor: true,
            contentHash: true,
            quote: { select: { quoteNumber: true, deal: { select: { id: true, accountId: true } } } },
        },
    });
    const decision = await prisma.crmQuoteDecision.findFirst({ where: { revisionId, action: 'ACCEPT' }, select: { id: true } });
    return {
        tenantId: rev.tenantId,
        quoteId: rev.quoteId,
        revisionId,
        dealId: rev.quote.deal.id,
        accountId: rev.quote.deal.accountId,
        quoteNumber: rev.quote.quoteNumber,
        revisionNumber: rev.revisionNumber,
        currency: rev.currency,
        netMinor: rev.netMinor,
        taxMinor: rev.taxMinor,
        grossMinor: rev.grossMinor,
        contentHash: rev.contentHash,
        acceptanceDecisionId: decision?.id ?? 'none',
        documentsJson: '[]',
    };
}

function insertIntent(values: Awaited<ReturnType<typeof intentValues>>) {
    return asAppUser(values.tenantId, (tx) =>
        tx.$executeRawUnsafe(
            `INSERT INTO "CrmInvoiceIntent" ("id", "tenantId", "quoteId", "revisionId", "dealId", "accountId", "contractVersion",
                "quoteNumber", "revisionNumber", "currency", "netMinor", "taxMinor", "grossMinor", "contentHash",
                "acceptanceDecisionId", "documentsJson", "offeredByUserId", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, 'crm-invoice-intent/1', $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, now())`,
            randomUUID(),
            values.tenantId,
            values.quoteId,
            values.revisionId,
            values.dealId,
            values.accountId,
            values.quoteNumber,
            values.revisionNumber,
            values.currency,
            values.netMinor,
            values.taxMinor,
            values.grossMinor,
            values.contentHash,
            values.acceptanceDecisionId,
            values.documentsJson,
            user.seller,
        ),
    );
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqfin-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQFIN ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });

    const seller = await ctxOf(T1, user.seller);
    const seller2 = await ctxOf(T1, user.seller2);
    for (const [tenantId, who] of [[T1, user.manager], [T3, user.owner3]] as const) {
        const manager = await ctxOf(tenantId, who);
        const settings = await getCrmQuoteSettings(manager);
        await updateCrmQuoteSettings(manager, {
            expectedVersion: settings.version,
            seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
        });
        const productId = (await createCrmProduct(manager, {
            productName: 'Пакет обзавеждане',
            unitLabel: 'бр.',
            unitPrice: '2000',
            taxRatePercent: '20',
        })).id;
        if (tenantId === T1) fixture.productId = productId;
        else fixture.foreignProductId = productId;
    }

    const account = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
    const pipeline = (await listCrmPipelines(seller))[0];
    const quoteStage = pipeline.stages.find((s) => s.name === 'Quote')!;
    fixture.lostStageId = pipeline.stages.find((s) => s.kind === 'LOST')!.id;
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Fit-out', amount: '4800', stageId: quoteStage.id })).deal.id;
    fixture.otherSellerDealId = (await createCrmDeal(seller2, { accountId: account.id, title: 'Second site', amount: '4800' })).deal.id;
    const hidden = await createCrmAccount(seller2, { name: 'Hidden Holdings', visibility: 'PRIVATE' });
    fixture.privateDealId = (await createCrmDeal(seller2, { accountId: hidden.id, title: 'Hidden deal', amount: '4800' })).deal.id;

    const foreign = await ctxOf(T3, user.owner3);
    const foreignAccount = await createCrmAccount(foreign, { name: 'Foreign Buyer Ltd' });
    fixture.foreignDealId = (await createCrmDeal(foreign, { accountId: foreignAccount.id, title: 'Foreign deal', amount: '4800' })).deal.id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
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
    const userIds = Object.values(user);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the offer', () => {
    it('release gate: two units at €2,000 net and 20% tax reach finance as €4,800 gross, the figure on screen and in the PDF', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await acceptedQuote(seller);

        const before = await getCrmQuote(seller, q.quoteId);
        expect(before.current).toMatchObject({ netMinor: 400_000, taxMinor: 80_000, grossMinor: 480_000, currency: 'EUR', status: 'ACCEPTED' });
        expect(before.finance).toEqual({
            intent: null,
            invoice: null,
            offer: { allowed: true, refusal: null },
            orderPolicy: 'DIRECT',
            order: null,
            orderOpen: { allowed: true, refusal: null },
        });

        const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ revisionId: q.revisionId, outcome: 'CREATED', exclusion: null });
        const intent = rows[0].intent!;
        expect(intent).toMatchObject({
            quoteId: q.quoteId,
            revisionId: q.revisionId,
            dealId: fixture.dealId,
            contractVersion: 'crm-invoice-intent/1',
            revisionNumber: 1,
            currency: 'EUR',
            netMinor: 400_000,
            taxMinor: 80_000,
            grossMinor: 480_000,
            contentHash: q.hash,
            status: 'QUEUED',
            holdReasonCode: null,
            version: 1,
            offeredByUserId: user.seller,
        });
        expect(intent.quoteReference).toMatch(/^Q-\d{4}$/);
        const acceptanceRow = await prisma.crmQuoteDecision.findFirstOrThrow({ where: { revisionId: q.revisionId, action: 'ACCEPT' }, select: { id: true } });
        expect(intent.acceptanceDecisionId).toBe(acceptanceRow.id);

        // The offer stored the Bulgarian PDF, and the intent names it by its SHA-256.
        expect(intent.documents).toHaveLength(1);
        expect(intent.documents[0].locale).toBe('BG');
        const pdf = await getCrmQuoteDocument(seller, q.revisionId, 'bg');
        expect(pdf.documentId).toBe(intent.documents[0].documentId);
        expect(sha256Hex(pdf.bytes)).toBe(intent.documents[0].sha256);
        expect(await textOf(pdf.bytes)).toContain('4 800,00 EUR');

        const after = await getCrmQuote(seller, q.quoteId);
        expect(after.finance).toMatchObject({
            intent: { id: intent.id, revisionId: q.revisionId, status: 'QUEUED', grossMinor: 480_000, currency: 'EUR' },
            offer: { allowed: false, refusal: 'ALREADY_OFFERED' },
        });

        const finance = await ctxOf(T1, user.manager);
        const detail = await getCrmInvoiceIntent(finance, intent.id);
        expect(detail.reconciliation).toEqual({
            state: 'RECONCILED',
            revisionIntegrity: 'VERIFIED',
            matchesRevision: true,
            documents: [{ ...intent.documents[0], state: 'MATCH' }],
        });
        expect(detail.revision.grossMinor).toBe(480_000);
        expect(detail.acceptance).toMatchObject({ method: 'SIGNED_DOCUMENT', reference: 'PO-2026-0042' });
        expect(detail.events.map((e) => [e.kind, e.toStatus, e.toVersion])).toEqual([['OFFERED', 'QUEUED', 1]]);
        expect(detail.can).toEqual({ hold: true, release: false, openQuote: true, recordReference: false, decideReview: false, issue: true, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false, settleErpInvoice: false });
        expect(detail.intent.buyerName).toBe(detail.revision.buyer.name);
        expect(detail.intent.buyerName).not.toBe('');

        const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: T1, action: 'CRM_INVOICE_INTENT_OFFERED', entityId: intent.id }, select: { detailsJson: true } });
        expect(audit.detailsJson).toMatchObject({ grossMinor: 480_000, contentHash: q.hash, documents: [{ locale: 'BG', sha256: intent.documents[0].sha256 }] });
    });

    it('answers the one intent to a second offer by somebody else, and to two offers at once', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await acceptedQuote(seller);

        const [a, b] = await Promise.all([
            offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId], documentLocale: 'en' }),
            offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId], documentLocale: 'en' }),
        ]);
        const outcomes = [a.rows[0].outcome, b.rows[0].outcome].sort();
        expect(outcomes).toEqual(['CREATED', 'EXISTING']);
        expect(a.rows[0].intent!.id).toBe(b.rows[0].intent!.id);
        expect(a.rows[0].intent!.documents.map((d) => d.locale)).toEqual(['EN']);

        const again = await offerCrmInvoiceIntents(manager, { revisionIds: [q.revisionId], documentLocale: 'bg' });
        expect(again.rows[0]).toMatchObject({ outcome: 'EXISTING', intent: { id: a.rows[0].intent!.id, offeredByUserId: user.seller } });
        expect(await prisma.crmInvoiceIntent.count({ where: { revisionId: q.revisionId } })).toBe(1);
        expect(await prisma.crmInvoiceIntentEvent.count({ where: { intentId: a.rows[0].intent!.id } })).toBe(1);
        expect(await prisma.crmQuoteDocument.count({ where: { revisionId: q.revisionId, locale: 'EN' } })).toBe(1);
    });

    it('offers only the accepted revision: an approved one and a replaced one are not eligible', async () => {
        const seller = await ctxOf(T1, user.seller);
        const approved = await approvedQuote(seller);

        // Revision 1 approved, then replaced by revision 2, which the customer accepts.
        const q = await approvedQuote(seller);
        const current = await getCrmQuote(seller, q.quoteId);
        const { detail } = await reviseCrmQuote(seller, q.quoteId, {
            expectedVersion: current.quote.version,
            commandId: randomUUID(),
            lines: [{ productId: fixture.productId, quantity: '3' }],
        });
        const rev2 = detail.current;
        await decide(seller, rev2.id, 'SUBMIT', rev2.contentHash);
        await decide(seller, rev2.id, 'PRESENT', rev2.contentHash);
        await decide(seller, rev2.id, 'ACCEPT', rev2.contentHash);

        const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [approved.revisionId, q.revisionId, rev2.id] });
        expect(rows.map((r) => [r.revisionId, r.outcome, r.exclusion?.code ?? null])).toEqual([
            [approved.revisionId, 'EXCLUDED', 'NOT_ACCEPTED'],
            [q.revisionId, 'EXCLUDED', 'NOT_ACCEPTED'],
            [rev2.id, 'CREATED', null],
        ]);
        expect(rows[2].intent).toMatchObject({ revisionNumber: 2, grossMinor: 720_000 });
        expect((await getCrmQuote(seller, approved.quoteId)).finance.offer).toEqual({ allowed: false, refusal: 'NOT_ACCEPTED' });
    });

    it('excludes a private account, a lost deal and somebody else’s deal, and names nothing out of sight', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const manager = await ctxOf(T1, user.manager);

        const privateQuote = await acceptedQuote(seller2, fixture.privateDealId);
        const theirs = await acceptedQuote(seller2, fixture.otherSellerDealId);

        const lostAccount = await createCrmAccount(seller, { name: 'Lost Cause Ltd' });
        const lostDealId = (await createCrmDeal(seller, { accountId: lostAccount.id, title: 'Lost later', amount: '4800' })).deal.id;
        const lostQuote = await acceptedQuote(seller, lostDealId);
        const lostDeal = await prisma.crmDeal.findUniqueOrThrow({ where: { id: lostDealId }, select: { version: true } });
        await moveCrmDeal(seller, lostDealId, { toStageId: fixture.lostStageId, expectedVersion: lostDeal.version, commandId: randomUUID(), lostReason: 'PRICE' });

        const foreign = await acceptedQuote(await ctxOf(T3, user.owner3), fixture.foreignDealId);

        const mine = await offerCrmInvoiceIntents(seller2, { revisionIds: [privateQuote.revisionId] });
        expect(mine.rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'ACCOUNT_PRIVATE' } });

        const { rows } = await offerCrmInvoiceIntents(seller, {
            revisionIds: [theirs.revisionId, lostQuote.revisionId, privateQuote.revisionId, foreign.revisionId, 'not-an-id'],
        });
        expect(rows.map((r) => [r.outcome, r.exclusion?.code ?? null])).toEqual([
            ['EXCLUDED', 'NOT_YOURS'],
            ['EXCLUDED', 'DEAL_LOST'],
            ['EXCLUDED', 'NOT_FOUND'],
            ['EXCLUDED', 'NOT_FOUND'],
            ['EXCLUDED', 'NOT_FOUND'],
        ]);
        // The refusal to work somebody else's deal is recorded as a denial.
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entityId: fixture.otherSellerDealId } })).toBeGreaterThanOrEqual(1);

        // A sales manager may hand over a team deal that is not theirs.
        const handed = await offerCrmInvoiceIntents(manager, { revisionIds: [theirs.revisionId] });
        expect(handed.rows[0]).toMatchObject({ outcome: 'CREATED', intent: { offeredByUserId: user.manager } });
        expect(await prisma.crmInvoiceIntent.count({ where: { revisionId: { in: [privateQuote.revisionId, lostQuote.revisionId, foreign.revisionId] } } })).toBe(0);
    });

    it('refuses a bad batch, a reader, and a workspace without CRM', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await approvedQuote(seller);
        await expect(offerCrmInvoiceIntents(seller, { revisionIds: [] })).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_INTENT_BATCH' } });
        await expect(offerCrmInvoiceIntents(seller, { revisionIds: Array.from({ length: 21 }, () => randomUUID()) }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_INTENT_BATCH', max: 20 } });
        await expect(offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId, q.revisionId] }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_INTENT_BATCH_DUPLICATE' } });
        await expect(offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId], documentLocale: 'de' }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_DOCUMENT_LOCALE' } });
        await expect(offerCrmInvoiceIntents(await ctxOf(T1, user.reader), { revisionIds: [q.revisionId] })).rejects.toMatchObject({ status: 403 });
        await expect(offerCrmInvoiceIntents(await ctxOf(T2, user.owner2), { revisionIds: [q.revisionId] })).rejects.toMatchObject({ status: 404 });
    });
});

describe('the queue', () => {
    it('is read by a finance reviewer, a person, newest first, by status and currency, a page at a time', async () => {
        const seller = await ctxOf(T1, user.seller);
        const owner = await ctxOf(T1, user.owner);
        const first = await offered(seller, (await acceptedQuote(seller)).revisionId);
        const second = await offered(seller, (await acceptedQuote(seller)).revisionId);

        const page1 = await listCrmInvoiceIntents(owner, { status: 'QUEUED', currency: 'eur', limit: 1 });
        expect(page1.items.map((i) => i.id)).toEqual([second.id]);
        expect(page1.nextCursor).not.toBeNull();
        const page2 = await listCrmInvoiceIntents(owner, { status: 'QUEUED', currency: 'EUR', limit: 1, cursor: page1.nextCursor });
        expect(page2.items.map((i) => i.id)).toEqual([first.id]);
        expect((await listCrmInvoiceIntents(owner, { currency: 'USD' })).items).toEqual([]);

        await expect(listCrmInvoiceIntents(owner, { status: 'ISSUED' })).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_INTENT_STATUS' } });
        await expect(listCrmInvoiceIntents(owner, { cursor: 'nope' })).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CURSOR_INVALID' } });

        await expect(listCrmInvoiceIntents(seller)).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FINANCE_REVIEW_REQUIRED' } });
        await expect(listCrmInvoiceIntents(await ctxOf(T1, user.reader))).rejects.toMatchObject({ status: 403 });
        const manager = await ctxOf(T1, user.manager);
        await expect(listCrmInvoiceIntents({ ...manager, apiKeyId: 'key-1' })).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FINANCE_NEEDS_A_PERSON' } });
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', userId: user.seller, entity: 'CrmInvoiceIntent' } })).toBeGreaterThanOrEqual(1);

        expect((await listCrmInvoiceIntents(await ctxOf(T3, user.owner3))).items.map((i) => i.id)).not.toContain(first.id);
        await expect(listCrmInvoiceIntents(await ctxOf(T2, user.owner2))).rejects.toMatchObject({ status: 404 });
    });

    it('shows an entry to whoever sees its deal, and to finance even after its account is made private', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const reader = await ctxOf(T1, user.reader);
        const manager = await ctxOf(T1, user.manager);
        const account = await createCrmAccount(seller, { name: 'Later Private Ltd' });
        const dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Goes private', amount: '4800' })).deal.id;
        const intent = await offered(seller, (await acceptedQuote(seller, dealId)).revisionId);

        expect((await getCrmInvoiceIntent(seller2, intent.id)).can).toEqual({ hold: false, release: false, openQuote: true, recordReference: false, decideReview: false, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false, settleErpInvoice: false });
        expect((await getCrmInvoiceIntent(reader, intent.id)).can).toEqual({ hold: false, release: false, openQuote: true, recordReference: false, decideReview: false, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false, settleErpInvoice: false });
        expect((await getCrmInvoiceIntent(seller, intent.id)).can).toEqual({ hold: true, release: false, openQuote: true, recordReference: false, decideReview: false, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false, settleErpInvoice: false });
        expect((await getCrmInvoiceIntent(manager, intent.id)).can.openQuote).toBe(true);

        await updateCrmAccount(seller, account.id, { version: account.version, visibility: 'PRIVATE' });
        await expect(getCrmInvoiceIntent(seller2, intent.id)).rejects.toMatchObject({ status: 404 });
        await expect(getCrmInvoiceIntent(reader, intent.id)).rejects.toMatchObject({ status: 404 });
        const kept = await getCrmInvoiceIntent(manager, intent.id);
        expect(kept.intent.id).toBe(intent.id);
        expect(kept.reconciliation.state).toBe('RECONCILED');
        // Finance keeps the entry, but the quote page and its PDF are the
        // account owner's now: the finance page offers no link to either.
        expect(kept.can.openQuote).toBe(false);
        expect((await getCrmInvoiceIntent(seller, intent.id)).can.openQuote).toBe(true);
        expect((await listCrmInvoiceIntents(manager, { limit: 100 })).items.map((i) => i.id)).toContain(intent.id);

        await expect(getCrmInvoiceIntent(await ctxOf(T3, user.owner3), intent.id)).rejects.toMatchObject({ status: 404 });
        await expect(getCrmInvoiceIntent(await ctxOf(T2, user.owner2), intent.id)).rejects.toMatchObject({ status: 404 });
        await expect(getCrmInvoiceIntent(manager, 'not-an-id')).rejects.toMatchObject({ status: 404 });
    });

    it('reads NEEDS REVIEW when a stored document no longer agrees with the handoff', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const intent = await offered(seller, (await acceptedQuote(seller)).revisionId);
        const doc = await prisma.crmQuoteDocument.findUniqueOrThrow({ where: { id: intent.documents[0].documentId }, select: { fileRecordId: true } });
        const file = await prisma.fileRecord.findUniqueOrThrow({ where: { id: doc.fileRecordId }, select: { sha256: true } });
        await prisma.fileRecord.update({ where: { id: doc.fileRecordId }, data: { sha256: 'f'.repeat(64) } });
        try {
            const detail = await getCrmInvoiceIntent(manager, intent.id);
            expect(detail.reconciliation).toMatchObject({ state: 'NEEDS_REVIEW', matchesRevision: true, documents: [{ state: 'ALTERED' }] });
        } finally {
            await prisma.fileRecord.update({ where: { id: doc.fileRecordId }, data: { sha256: file.sha256 } });
        }
    });
});

describe('hold and release', () => {
    it('a seller holds an entry for review, finance releases it, each step names its version and replays under its command', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const intent = await offered(seller, (await acceptedQuote(seller)).revisionId);
        const commandId = `hold-${randomUUID()}`;

        const held = await holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'PRICE_ERROR', note: 'The discount was agreed at 10%.', expectedVersion: 1, commandId });
        expect(held.replayed).toBe(false);
        expect(held.intent).toMatchObject({ status: 'HELD', holdReasonCode: 'PRICE_ERROR', version: 2 });
        expect(held.event).toMatchObject({ kind: 'HELD', fromStatus: 'QUEUED', toStatus: 'HELD', toVersion: 2, reasonCode: 'PRICE_ERROR', note: 'The discount was agreed at 10%.' });

        const replay = await holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'PRICE_ERROR', note: 'The discount was agreed at 10%.', expectedVersion: 1, commandId });
        expect(replay).toMatchObject({ replayed: true, event: { id: held.event.id }, intent: { version: 2 } });
        await expect(holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'TAX_ERROR', expectedVersion: 1, commandId }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_INTENT_COMMAND_REUSED' } });
        await expect(holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'TAX_ERROR', expectedVersion: 1, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION', latest: { version: 2, status: 'HELD' } } });
        await expect(holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'TAX_ERROR', expectedVersion: 2, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_INTENT_STATE', status: 'HELD' } });

        await expect(releaseCrmInvoiceIntent(seller, intent.id, { expectedVersion: 2, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FINANCE_REVIEW_REQUIRED' } });
        expect((await getCrmInvoiceIntent(manager, intent.id)).can).toEqual({ hold: false, release: true, openQuote: true, recordReference: false, decideReview: false, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false, settleErpInvoice: false });
        const released = await releaseCrmInvoiceIntent(manager, intent.id, { note: 'Checked with the customer: the price stands.', expectedVersion: 2, commandId: randomUUID() });
        expect(released.intent).toMatchObject({ status: 'QUEUED', holdReasonCode: null, version: 3 });

        const detail = await getCrmInvoiceIntent(seller, intent.id);
        expect(detail.events.map((e) => [e.kind, e.toVersion, e.actorUserId])).toEqual([
            ['OFFERED', 1, user.seller],
            ['HELD', 2, user.seller],
            ['RELEASED', 3, user.manager],
        ]);

        // The note is encrypted at rest and stays out of the audit trail.
        const raw = await prisma.$queryRawUnsafe<{ intentNote: string }[]>(
            `SELECT "intentNote" FROM "CrmInvoiceIntentEvent" WHERE "id" = $1`,
            held.event.id,
        );
        expect(raw[0].intentNote).toMatch(/^v[12]:/);
        const rows = await prisma.auditLog.findMany({
            where: { tenantId: T1, entityId: { in: [intent.id, held.event.id, released.event.id] } },
            select: { action: true, details: true, detailsJson: true, diffJson: true, metadataJson: true },
        });
        expect(rows.map((r) => r.action).filter((a) => a.startsWith('CRM_INVOICE_INTENT_')).sort())
            .toEqual(['CRM_INVOICE_INTENT_HELD', 'CRM_INVOICE_INTENT_OFFERED', 'CRM_INVOICE_INTENT_RELEASED']);
        expect(JSON.stringify(rows)).not.toContain('discount was agreed');
        expect(JSON.stringify(rows)).not.toContain('price stands');
    });

    it('needs a closed reason (a note for OTHER), and the deal’s own seller or finance', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const reader = await ctxOf(T1, user.reader);
        const owner = await ctxOf(T1, user.owner);
        const intent = await offered(seller, (await acceptedQuote(seller)).revisionId);

        await expect(holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'OTHER', expectedVersion: 1, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_INTENT_HOLD_NOTE_REQUIRED' } });
        await expect(holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'WRONG', expectedVersion: 1, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_INTENT_HOLD_REASON' } });
        await expect(holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: 'short' }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_COMMAND_ID_INVALID' } });
        await expect(holdCrmInvoiceIntent(seller2, intent.id, { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_DEAL_NOT_YOURS' } });
        await expect(holdCrmInvoiceIntent(reader, intent.id, { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 403 });
        await expect(holdCrmInvoiceIntent(await ctxOf(T3, user.owner3), intent.id, { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 404 });

        const held = await holdCrmInvoiceIntent(owner, intent.id, { reasonCode: 'OTHER', note: 'Customer asked for a split invoice.', expectedVersion: 1, commandId: randomUUID() });
        expect(held.intent).toMatchObject({ status: 'HELD', holdReasonCode: 'OTHER' });
    });

    it('lets one of two holds at the same version win', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const intent = await offered(seller, (await acceptedQuote(seller)).revisionId);
        const results = await Promise.allSettled([
            holdCrmInvoiceIntent(seller, intent.id, { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: randomUUID() }),
            holdCrmInvoiceIntent(manager, intent.id, { reasonCode: 'TAX_ERROR', expectedVersion: 1, commandId: randomUUID() }),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const loser = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect(loser.reason).toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        expect(await prisma.crmInvoiceIntentEvent.count({ where: { intentId: intent.id } })).toBe(2);
    });
});

describe('the database', () => {
    it('refuses an intent that is not its accepted revision’s', async () => {
        const seller = await ctxOf(T1, user.seller);
        const approved = await approvedQuote(seller);
        await expect(insertIntent(await intentValues(approved.revisionId))).rejects.toThrow(/CRM_INVOICE_INTENT_NOT_ACCEPTED/);

        const accepted = await acceptedQuote(seller);
        const values = await intentValues(accepted.revisionId);
        await expect(insertIntent({ ...values, netMinor: values.netMinor - 1, grossMinor: values.grossMinor - 1 })).rejects.toThrow(/CRM_INVOICE_INTENT_REVISION/);
        await expect(insertIntent({ ...values, dealId: fixture.otherSellerDealId })).rejects.toThrow(/CRM_INVOICE_INTENT_QUOTE/);
        const otherDecision = await prisma.crmQuoteDecision.findFirstOrThrow({ where: { revisionId: accepted.revisionId, action: 'SUBMIT' }, select: { id: true } });
        await expect(insertIntent({ ...values, acceptanceDecisionId: otherDecision.id })).rejects.toThrow(/CRM_INVOICE_INTENT_ACCEPTANCE/);
        const foreignDoc = await getCrmQuoteDocument(seller, approved.revisionId, 'en');
        await expect(insertIntent({ ...values, documentsJson: JSON.stringify([{ documentId: foreignDoc.documentId, locale: 'EN', sha256: sha256Hex(foreignDoc.bytes) }]) }))
            .rejects.toThrow(/CRM_INVOICE_INTENT_DOCUMENT/);

        // The real offer is admitted, and a second intent for the revision is refused.
        await offered(seller, accepted.revisionId);
        await expect(insertIntent(values)).rejects.toThrow();
    });

    it('freezes the terms, moves one step at a time, keeps the history in step, and is never deleted', async () => {
        const seller = await ctxOf(T1, user.seller);
        const intent = await offered(seller, (await acceptedQuote(seller)).revisionId);

        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmInvoiceIntent" SET "contentHash" = $2 WHERE "id" = $1`, intent.id, 'a'.repeat(64))))
            .rejects.toThrow(/CRM_INVOICE_INTENT_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceIntent" SET "status" = 'HELD', "holdReasonCode" = 'PRICE_ERROR' WHERE "id" = $1`, intent.id,
        ))).rejects.toThrow(/CRM_INVOICE_INTENT_STEP/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmInvoiceIntentEvent" ("id", "tenantId", "intentId", "kind", "fromStatus", "toStatus", "toVersion", "reasonCode", "actorUserId", "commandId", "commandFingerprint")
             VALUES ($1, $2, $3, 'HELD', 'QUEUED', 'HELD', 2, 'PRICE_ERROR', $4, $5, $6)`,
            randomUUID(), T1, intent.id, user.seller, randomUUID(), 'b'.repeat(64),
        ))).rejects.toThrow(/CRM_INVOICE_INTENT_EVENT_STEP/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmInvoiceIntentEvent" SET "toVersion" = 9 WHERE "intentId" = $1`, intent.id)))
            .rejects.toThrow(/CRM_INVOICE_INTENT_EVENT_WRITTEN_ONCE/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceIntent" WHERE "id" = $1`, intent.id))).rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceIntentEvent" WHERE "intentId" = $1`, intent.id))).rejects.toThrow(/permission denied/);

        // Another workspace's context reads none of it.
        const seen = await asAppUser(T3, (tx) => tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "CrmInvoiceIntent" WHERE "id" = $1`, intent.id));
        expect(Number(seen[0].n)).toBe(0);
        const noModule = await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
            await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, T1);
            await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', '', true)`);
            return tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "CrmInvoiceIntent" WHERE "id" = $1`, intent.id);
        });
        expect(Number(noModule[0].n)).toBe(0);
    });
});
