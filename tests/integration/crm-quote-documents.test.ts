/**
 * P06.3a — CRM QUOTES: MAKE IT PORTABLE (Inflect Business), against the real
 * database with row-level security live and the local storage provider.
 *
 * The rules this part carries: two units at €2,000 net and 20% tax print
 * €4,800 gross in both languages; a revision never approved prints as a
 * draft and is not stored; an approved revision's document is stored once
 * per language (two first readers store one) and served from storage
 * afterwards, unchanged by a later product, settings or template change; a
 * customer link opens only the stored offer, only while it is live, its
 * workspace holds CRM, its creator may still read the revision and the
 * revision still stands; the token is shown once and kept only as a hash;
 * the presentation log's first entry is the PRESENT decision; presenting can
 * be paused while stored offers and live links stay readable; the database
 * refuses a changed document, a changed link term, a double count and a
 * presentation on another hash; and a workspace without CRM, or another
 * workspace, answers not found.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { afterTheStoreChanged } from '../helpers/changed-store';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { readPdf } from '../helpers/read-pdf';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { createCrmProduct, updateCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote, getCrmQuote, reviseCrmQuote, type CrmQuoteLineInput } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import {
    createCrmQuoteDocumentLink,
    getCrmQuoteDocument,
    listCrmQuoteDocumentLinks,
    revokeCrmQuoteDocumentLink,
    sha256Hex,
} from '@/app-layer/usecases/crm/quote-documents';
import { previewMembersLeaving } from '@/app-layer/usecases/leaver-access-views';
import { deactivateTenantMember } from '@/app-layer/usecases/tenant-admin';
import { openCrmQuoteDocumentLink } from '@/app-layer/usecases/crm/quote-document-public';
import { listCrmQuotePresentations, logCrmQuotePresentation } from '@/app-layer/usecases/crm/quote-presentations';

const mockBrake = { active: true };
jest.mock('@/lib/crm/quote-brake', () => ({
    get CRM_QUOTE_PRESENTATION_ACTIVE() {
        return mockBrake.active;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqdoc-a-${SUITE}`;
const ORG_B = `cqdoc-b-${SUITE}`;
const ORG_C = `cqdoc-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqdoc-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqdoc-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqdoc-t3-${SUITE}`;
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

const fixture = { dealId: '', productId: '' };

/** Two packages at €2,000 list, 20% VAT. */
const packages = (): CrmQuoteLineInput[] => [{ productId: fixture.productId, quantity: '2' }];

async function newQuote(ctx: RequestContext) {
    const { detail } = await createCrmQuote(ctx, { dealId: fixture.dealId, lines: packages() });
    return { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash, version: detail.quote.version };
}

/** A quote approved by its own submission (within the workspace's limits). */
async function approvedQuote(ctx: RequestContext) {
    const q = await newQuote(ctx);
    const { revision } = await decideCrmQuoteRevision(ctx, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash, commandId: randomUUID() });
    expect(revision.status).toBe('APPROVED');
    return q;
}

async function textOf(bytes: Buffer): Promise<string> {
    const parsed = await readPdf(bytes, { max: 10 });
    return parsed.text.replace(/[\s ]+/g, ' ');
}

const entry = (hash: string, extra: Record<string, unknown> = {}) => ({
    commandId: randomUUID(),
    expectedHash: hash,
    channel: 'IN_PERSON',
    presentedAt: new Date().toISOString(),
    ...extra,
});

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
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
        const email = `cqdoc-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQDOC ${k}` } })).id;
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

    const manager = await ctxOf(T1, user.manager);
    const settings = await getCrmQuoteSettings(manager);
    await updateCrmQuoteSettings(manager, {
        expectedVersion: settings.version,
        seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
    });
    fixture.productId = (await createCrmProduct(manager, {
        productName: 'Пакет обзавеждане',
        unitLabel: 'бр.',
        unitPrice: '2000',
        taxRatePercent: '20',
    })).id;

    const seller = await ctxOf(T1, user.seller);
    const account = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
    const pipeline = (await listCrmPipelines(seller))[0];
    const quoteStage = pipeline.stages.find((s) => s.name === 'Quote')!;
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Fit-out', amount: '4800', stageId: quoteStage.id })).deal.id;
});

afterEach(() => {
    mockBrake.active = true;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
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

describe('the document', () => {
    it('prints a revision never approved as a draft, and stores nothing', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller);
        const file = await getCrmQuoteDocument(seller, q.revisionId, 'en');
        expect(file).toMatchObject({ draft: true, documentId: null, contentHash: q.hash });
        expect(file.fileName).toMatch(/^Q-\d{4}-r1-en-draft\.pdf$/);
        const text = await textOf(file.bytes);
        expect(text).toContain('DRAFT OFFER');
        expect(text).toContain('4,800.00 EUR');
        expect(await prisma.crmQuoteDocument.count({ where: { revisionId: q.revisionId } })).toBe(0);
    });

    it('release gate: two units at €2,000 net and 20% tax print €4,800 gross in English and Bulgarian, stored once each', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await approvedQuote(seller);

        const [first, second] = await Promise.all([
            getCrmQuoteDocument(seller, q.revisionId, 'en'),
            getCrmQuoteDocument(seller, q.revisionId, 'en'),
        ]);
        expect(first.draft).toBe(false);
        expect(first.documentId).toBe(second.documentId);
        expect(Buffer.compare(first.bytes, second.bytes)).toBe(0);
        const en = await textOf(first.bytes);
        expect(en).toContain('OFFER');
        expect(en).not.toContain('DRAFT');
        expect(en).toContain('4,000.00 EUR');
        expect(en).toContain('800.00 EUR');
        expect(en).toContain('4,800.00 EUR');
        expect(en).toContain(q.hash);
        expect(en).toContain('This document is not an invoice.');

        const bg = await getCrmQuoteDocument(seller, q.revisionId, 'bg');
        const bgText = await textOf(bg.bytes);
        expect(bgText).toContain('ОФЕРТА');
        expect(bgText).toContain('4 800,00 EUR');
        expect(bgText).toContain('Пример Трейд ООД');
        expect(bgText).toContain('Този документ не е фактура.');

        const docs = await prisma.crmQuoteDocument.findMany({
            where: { revisionId: q.revisionId },
            select: { locale: true, sha256: true, contentHash: true, fileRecord: { select: { sha256: true, domain: true, mimeType: true } } },
            orderBy: { locale: 'asc' },
        });
        expect(docs.map((d) => d.locale)).toEqual(['BG', 'EN']);
        expect(docs[1].sha256).toBe(sha256Hex(first.bytes));
        expect(docs[1].fileRecord).toEqual({ sha256: docs[1].sha256, domain: 'reports', mimeType: 'application/pdf' });
        expect(docs.every((d) => d.contentHash === q.hash)).toBe(true);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'CRM_QUOTE_DOCUMENT_STORED', entityId: { in: [first.documentId!, bg.documentId!] } } })).toBe(2);
    });

    it('serves the stored offer unchanged after the product, the seller and the price list change', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await approvedQuote(seller);
        const before = await getCrmQuoteDocument(seller, q.revisionId, 'en');

        const product = await prisma.crmProduct.findUniqueOrThrow({ where: { id: fixture.productId }, select: { version: true } });
        await updateCrmProduct(manager, fixture.productId, { expectedVersion: product.version, unitPrice: '2500', productName: 'Renamed package' });
        const settings = await getCrmQuoteSettings(manager);
        await updateCrmQuoteSettings(manager, { expectedVersion: settings.version, seller: { legalName: 'Another Seller Ltd', address: '2 Other Street', vatNumber: 'BG111111111' } });
        try {
            const after = await getCrmQuoteDocument(seller, q.revisionId, 'en');
            expect(Buffer.compare(before.bytes, after.bytes)).toBe(0);
            expect(after.documentId).toBe(before.documentId);
            const text = await textOf(after.bytes);
            expect(text).toContain('Синтетичен Продавач ЕООД');
            expect(text).not.toContain('Another Seller Ltd');
        } finally {
            const p = await prisma.crmProduct.findUniqueOrThrow({ where: { id: fixture.productId }, select: { version: true } });
            await updateCrmProduct(manager, fixture.productId, { expectedVersion: p.version, unitPrice: '2000', productName: 'Пакет обзавеждане' });
            const s = await getCrmQuoteSettings(manager);
            await updateCrmQuoteSettings(manager, { expectedVersion: s.version, seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' } });
        }
    });

    it('refuses to serve stored bytes that no longer match their hash', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await approvedQuote(seller);
        const file = await getCrmQuoteDocument(seller, q.revisionId, 'en');
        const doc = await prisma.crmQuoteDocument.findUniqueOrThrow({ where: { id: file.documentId! }, select: { fileRecord: { select: { pathKey: true } } } });
        const { getStorageProvider } = await import('@/lib/storage');
        const { Readable } = await import('node:stream');
        // Read from the store its record names, also once another one is configured.
        await expect(afterTheStoreChanged(() => getCrmQuoteDocument(seller, q.revisionId, 'en'))).resolves.toMatchObject({ documentId: file.documentId });
        await getStorageProvider().write(doc.fileRecord.pathKey, Readable.from(Buffer.from('%PDF-1.3 tampered')), { mimeType: 'application/pdf' });
        await expect(getCrmQuoteDocument(seller, q.revisionId, 'en')).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_DOCUMENT_ALTERED' } });
    });

    it('answers not found to a workspace without CRM, another workspace and a bad language', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller);
        await expect(getCrmQuoteDocument(await ctxOf(T2, user.owner2), q.revisionId, 'en')).rejects.toMatchObject({ status: 404 });
        await expect(getCrmQuoteDocument(await ctxOf(T3, user.owner3), q.revisionId, 'en')).rejects.toMatchObject({ status: 404 });
        await expect(getCrmQuoteDocument(seller, q.revisionId, 'de')).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_DOCUMENT_LOCALE' } });
    });
});

describe('customer links', () => {
    it('shows the token once, keeps only its hash, and opens the stored offer, counting each open', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await approvedQuote(seller);
        const commandId = randomUUID();
        const made = await createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'bg', expiresInDays: 7, commandId });
        expect(made.replayed).toBe(false);
        expect(made.token).toMatch(/^cql_[A-Za-z0-9_-]{43}$/);
        expect(made.link).toMatchObject({ state: 'LIVE', locale: 'bg', openCount: 0, canRevoke: true });
        expect(made.link.expiresAt.getTime() - made.link.createdAt.getTime()).toBe(7 * 24 * 3600 * 1000);
        const row = await prisma.crmQuoteDocumentLink.findUniqueOrThrow({ where: { id: made.link.id }, select: { tokenHash: true } });
        expect(row.tokenHash).toBe(sha256Hex(made.token!));
        expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: made.link.id }, select: { detailsJson: true, details: true } })))
            .not.toContain(made.token!);

        const stored = await getCrmQuoteDocument(seller, q.revisionId, 'bg');
        const opened = await openCrmQuoteDocumentLink(made.token!);
        expect(Buffer.compare(opened.bytes, stored.bytes)).toBe(0);
        expect(await textOf(opened.bytes)).toContain('4 800,00 EUR');
        await openCrmQuoteDocumentLink(made.token!);
        const [listed] = await listCrmQuoteDocumentLinks(seller, q.revisionId);
        expect(listed).toMatchObject({ id: made.link.id, openCount: 2 });
        expect(listed.lastOpenedAt).not.toBeNull();

        const replay = await createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'bg', expiresInDays: 7, commandId });
        expect(replay).toMatchObject({ replayed: true, token: null, link: { id: made.link.id } });
        await expect(createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'bg', expiresInDays: 8, commandId }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_COMMAND_REUSED' } });
    });

    it('opens nothing once revoked, expired, superseded or its creator is gone; every refusal the same 404', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await approvedQuote(seller);
        const link = () => createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'en', commandId: randomUUID() });

        await expect(openCrmQuoteDocumentLink('cql_nope')).rejects.toMatchObject({ status: 404, details: { reason: 'CRM_QUOTE_LINK_NOT_FOUND' } });
        await expect(openCrmQuoteDocumentLink(`cql_${'A'.repeat(43)}`)).rejects.toMatchObject({ status: 404, details: { reason: 'CRM_QUOTE_LINK_NOT_FOUND' } });

        // Revoked: by a team manager; the seller who did not make it cannot.
        const revoked = await link();
        const seller2 = await ctxOf(T1, user.seller2);
        await expect(revokeCrmQuoteDocumentLink(seller2, revoked.link.id)).rejects.toMatchObject({ status: 403 });
        expect((await revokeCrmQuoteDocumentLink(manager, revoked.link.id)).state).toBe('REVOKED');
        expect((await revokeCrmQuoteDocumentLink(manager, revoked.link.id)).state).toBe('REVOKED');
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'CRM_QUOTE_DOCUMENT_LINK_REVOKED', entityId: revoked.link.id } })).toBe(1);
        await expect(openCrmQuoteDocumentLink(revoked.token!)).rejects.toMatchObject({ status: 404 });

        // Expired.
        const expired = await link();
        await prisma.$executeRawUnsafe(
            `UPDATE "CrmQuoteDocumentLink" SET "createdAt" = now() - interval '3 days', "expiresAt" = now() - interval '1 second' WHERE "id" = $1`,
            expired.link.id,
        ).catch(async () => {
            await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(
                    `UPDATE "CrmQuoteDocumentLink" SET "createdAt" = now() - interval '3 days', "expiresAt" = now() - interval '1 second' WHERE "id" = $1`,
                    expired.link.id,
                );
            });
        });
        await expect(openCrmQuoteDocumentLink(expired.token!)).rejects.toMatchObject({ status: 404 });
        expect((await listCrmQuoteDocumentLinks(seller, q.revisionId)).find((l) => l.id === expired.link.id)?.state).toBe('EXPIRED');

        // Creator deactivated, then back.
        const live = await link();
        await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.seller }, data: { status: 'DEACTIVATED' } });
        try {
            await expect(openCrmQuoteDocumentLink(live.token!)).rejects.toMatchObject({ status: 404 });
        } finally {
            await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.seller }, data: { status: 'ACTIVE' } });
        }
        expect((await openCrmQuoteDocumentLink(live.token!)).bytes.length).toBeGreaterThan(0);

        // Superseded by a new revision.
        const quote = await getCrmQuote(seller, q.quoteId);
        await reviseCrmQuote(seller, q.quoteId, { expectedVersion: quote.quote.version, commandId: randomUUID(), lines: packages() });
        await expect(openCrmQuoteDocumentLink(live.token!)).rejects.toMatchObject({ status: 404 });
        await expect(link()).rejects.toMatchObject({ status: 409 });
    });

    it('ends with its maker’s membership for good, also asked by somebody who may not read CRM', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await approvedQuote(seller);
        const made = await createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'en', commandId: randomUUID() });
        const colleagues = await createCrmQuoteDocumentLink(manager, q.revisionId, { locale: 'en', commandId: randomUUID() });
        const { id: membershipId } = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: T1, userId: user.seller } });
        // An administrator whose own keys leave CRM out still ends it.
        const blind = { ...manager, heldModules: [] };
        expect((await previewMembersLeaving(blind, 'deactivate', [membershipId])).stops).toEqual([{ kind: 'QUOTE_LINK', count: expect.any(Number), items: [] }]);
        await deactivateTenantMember(blind, { membershipId });
        try {
            expect(await prisma.crmQuoteDocumentLink.findUniqueOrThrow({ where: { id: made.link.id } })).toMatchObject({ revokedByUserId: user.manager, revokedAt: expect.any(Date) });
        } finally {
            await prisma.tenantMembership.update({ where: { id: membershipId }, data: { status: 'ACTIVE', deactivatedAt: null } });
        }
        await expect(openCrmQuoteDocumentLink(made.token!)).rejects.toMatchObject({ status: 404 });
        expect((await openCrmQuoteDocumentLink(colleagues.token!)).bytes.length).toBeGreaterThan(0);
    });

    it('closes every link when the workspace stops holding CRM', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await approvedQuote(seller);
        const made = await createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'en', commandId: randomUUID() });
        await prisma.tenantModuleOptOut.create({ data: { tenantId: T1, module: 'CRM' } });
        try {
            await expect(openCrmQuoteDocumentLink(made.token!)).rejects.toMatchObject({ status: 404 });
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: T1, module: 'CRM' } });
        }
        expect((await openCrmQuoteDocumentLink(made.token!)).bytes.length).toBeGreaterThan(0);
    });

    it('is made only by a seller who may work the deal, to an approved offer, while presenting is not paused', async () => {
        const seller = await ctxOf(T1, user.seller);
        const reader = await ctxOf(T1, user.reader);
        const draft = await newQuote(seller);
        await expect(createCrmQuoteDocumentLink(seller, draft.revisionId, { locale: 'en', commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_STATE' } });
        const q = await approvedQuote(seller);
        await expect(createCrmQuoteDocumentLink(reader, q.revisionId, { locale: 'en', commandId: randomUUID() })).rejects.toMatchObject({ status: 403 });
        await expect(createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'en', expiresInDays: 31, commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_LINK_DAYS' } });
        await expect(createCrmQuoteDocumentLink(await ctxOf(T3, user.owner3), q.revisionId, { locale: 'en', commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 404 });

        const before = await createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'en', commandId: randomUUID() });
        mockBrake.active = false;
        await expect(createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'en', commandId: randomUUID() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_PRESENTATION_PAUSED' } });
        // Paused: signed-off artifacts stay readable.
        expect((await getCrmQuoteDocument(seller, q.revisionId, 'en')).draft).toBe(false);
        expect((await openCrmQuoteDocumentLink(before.token!)).bytes.length).toBeGreaterThan(0);
    });
});

describe('the presentation log', () => {
    it('makes the PRESENT decision with its first entry, and adds later entries without one', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await approvedQuote(seller);
        const link = await createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'bg', commandId: randomUUID() });

        const first = await logCrmQuotePresentation(seller, q.revisionId, entry(q.hash, {
            channel: 'LINK',
            linkId: link.link.id,
            presentedToName: 'Мария Клиентова',
            note: 'Изпратено след срещата.',
        }));
        expect(first.replayed).toBe(false);
        expect(first.revision.status).toBe('PRESENTED');
        expect(first.presentation).toMatchObject({ channel: 'LINK', linkId: link.link.id, documentId: link.link.documentId, presentedToName: 'Мария Клиентова', contentHash: q.hash });
        expect(first.presentation.decisionId).not.toBeNull();
        const decision = await prisma.crmQuoteDecision.findUniqueOrThrow({ where: { id: first.presentation.decisionId! }, select: { action: true, toStatus: true, commandId: true } });
        expect(decision).toMatchObject({ action: 'PRESENT', toStatus: 'PRESENTED' });
        expect(decision.commandId.startsWith('present/')).toBe(true);

        const secondInput = entry(q.hash, { channel: 'PHONE' });
        const second = await logCrmQuotePresentation(seller, q.revisionId, secondInput);
        expect(second.presentation.decisionId).toBeNull();
        expect((await logCrmQuotePresentation(seller, q.revisionId, secondInput)).replayed).toBe(true);
        await expect(logCrmQuotePresentation(seller, q.revisionId, { ...secondInput, channel: 'POST' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_COMMAND_REUSED' } });

        const listed = await listCrmQuotePresentations(seller, q.revisionId);
        expect(listed).toHaveLength(2);
        expect(await prisma.crmQuoteDecision.count({ where: { revisionId: q.revisionId, action: 'PRESENT' } })).toBe(1);
        // The name and the note are encrypted and in no audit row.
        const raw = await prisma.$queryRawUnsafe<Array<{ presentedToName: string }>>(
            `SELECT "presentedToName" FROM "CrmQuotePresentation" WHERE "id" = $1`,
            first.presentation.id,
        );
        expect(raw[0].presentedToName).toMatch(/^v[12]:/);
        const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: first.presentation.id }, select: { details: true, detailsJson: true } }));
        expect(audit).toContain('crm_quote_presentation_logged');
        expect(audit).not.toContain('Мария');
        expect(audit).not.toContain('срещата');
    });

    it('refuses a draft, a stale hash, a time in the future, a missing link, a reader, another workspace and a pause', async () => {
        const seller = await ctxOf(T1, user.seller);
        const draft = await newQuote(seller);
        await expect(logCrmQuotePresentation(seller, draft.revisionId, entry(draft.hash)))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_STATE' } });
        const q = await approvedQuote(seller);
        await expect(logCrmQuotePresentation(seller, q.revisionId, entry('0'.repeat(64))))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_HASH_CHANGED' } });
        await expect(logCrmQuotePresentation(seller, q.revisionId, entry(q.hash, { presentedAt: new Date(Date.now() + 3600_000).toISOString() })))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_PRESENTED_AT' } });
        await expect(logCrmQuotePresentation(seller, q.revisionId, entry(q.hash, { channel: 'LINK' })))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_PRESENTATION_LINK_REQUIRED' } });
        await expect(logCrmQuotePresentation(await ctxOf(T1, user.reader), q.revisionId, entry(q.hash))).rejects.toMatchObject({ status: 403 });
        await expect(logCrmQuotePresentation(await ctxOf(T3, user.owner3), q.revisionId, entry(q.hash))).rejects.toMatchObject({ status: 404 });
        mockBrake.active = false;
        await expect(logCrmQuotePresentation(seller, q.revisionId, entry(q.hash)))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_PRESENTATION_PAUSED' } });
        mockBrake.active = true;
        expect((await logCrmQuotePresentation(seller, q.revisionId, entry(q.hash))).revision.status).toBe('PRESENTED');
    });
});

describe('the database', () => {
    it('refuses a changed document, a changed link term, a double count and a presentation on another hash', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await approvedQuote(seller);
        const made = await createCrmQuoteDocumentLink(seller, q.revisionId, { locale: 'en', commandId: randomUUID() });
        const draft = await newQuote(seller);

        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmQuoteDocument" SET "sizeBytes" = 1 WHERE "id" = $1`, made.link.documentId)))
            .rejects.toThrow(/CRM_QUOTE_DOCUMENT/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmQuoteDocumentLink" SET "expiresAt" = "expiresAt" + interval '1 day' WHERE "id" = $1`, made.link.id)))
            .rejects.toThrow(/CRM_QUOTE_LINK_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmQuoteDocumentLink" SET "openCount" = "openCount" + 2 WHERE "id" = $1`, made.link.id)))
            .rejects.toThrow(/CRM_QUOTE_LINK_OPEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmQuoteDocumentLink" WHERE "id" = $1`, made.link.id)))
            .rejects.toThrow(/permission denied/);
        // A stored document for a revision never approved.
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmQuoteDocument" ("id","tenantId","quoteId","revisionId","locale","templateVersion","contentHash","fileRecordId","sha256","sizeBytes","renderedByUserId")
             SELECT 'doc-' || md5(random()::text), "tenantId", "quoteId", $1, 'EN', "templateVersion", "contentHash", f."fileRecordId", f."sha256", f."sizeBytes", $2
               FROM "CrmQuoteRevision", (SELECT "fileRecordId", "sha256", "sizeBytes" FROM "CrmQuoteDocument" WHERE "id" = $3) f WHERE "id" = $1`,
            draft.revisionId, user.seller, made.link.documentId,
        ))).rejects.toThrow(/CRM_QUOTE_DOCUMENT/);

        await logCrmQuotePresentation(seller, q.revisionId, entry(q.hash));
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmQuotePresentation" ("id","tenantId","quoteId","revisionId","channel","presentedAt","contentHash","recordedByUserId","commandId","commandFingerprint")
             VALUES ($1, $2, $3, $4, 'OTHER', now() AT TIME ZONE 'UTC', $5, $6, $7, 'x')`,
            `p-${randomUUID()}`, T1, q.quoteId, q.revisionId, '0'.repeat(64), user.seller, randomUUID(),
        ))).rejects.toThrow(/CRM_QUOTE_PRESENTATION/);
    });
});
