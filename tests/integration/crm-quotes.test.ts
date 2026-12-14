/**
 * P06.1 — CRM QUOTES: PRICE A REVISION (Inflect Business), against the real
 * database with row-level security live.
 *
 * The release gate this part carries: TWO UNITS OF €2,000 AT 20% VAT ARE
 * €4,000 NET, €800 VAT AND €4,800 GROSS, and the same offer stated with
 * tax-inclusive prices is the same €4,800. Around it: a revision is frozen
 * when written (the database refuses a changed total, a changed line, a late
 * line and a second live revision), repricing supersedes the live revision,
 * an accepted quote takes no new revision, commands replay and refuse reuse,
 * a stale version reloads, a product edit never moves a revision, a private
 * account's quotes are its owner's alone, a reader reads and writes nothing,
 * a closed deal takes no quote, quote numbers do not collide, and a
 * workspace without CRM answers not found.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { addCrmIdentifier, createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { createCrmDeal, getCrmDeal } from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { createCrmProduct, listCrmProducts, updateCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import {
    createCrmQuote,
    getCrmQuote,
    getCrmQuoteRevision,
    listCrmQuotes,
    reviseCrmQuote,
    type CrmQuoteLineInput,
} from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqt-a-${SUITE}`;
const ORG_B = `cqt-b-${SUITE}`;
const ORG_C = `cqt-c-${SUITE}`;
/** The small company: CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqt-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqt-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqt-t3-${SUITE}`;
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
    accountId: '',
    personId: '',
    otherPersonId: '',
    dealId: '',
    privateDealId: '',
    productId: '',
    usdProductId: '',
};

async function sellerSetUp(): Promise<void> {
    const manager = await ctxOf(T1, user.manager);
    const settings = await getCrmQuoteSettings(manager);
    if (!settings.sellerComplete) {
        await updateCrmQuoteSettings(manager, {
            expectedVersion: settings.version,
            seller: { legalName: 'Synthetic Seller Ltd', address: '1 Example Street, Sofia', vatNumber: 'BG000000000' },
        });
    }
}

const twoPackages = (): CrmQuoteLineInput[] => [{ productId: fixture.productId, quantity: '2' }];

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
        const email = `cqt-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQT ${k}` } })).id;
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
    const account = await createCrmAccount(seller, { name: 'Brightwater Supply' });
    fixture.accountId = account.id;
    await addCrmIdentifier(seller, account.id, { kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '123456789' });
    fixture.personId = (await createCrmPerson(seller, { fullName: 'Elena Petrova', accountId: account.id })).id;
    fixture.otherPersonId = (await createCrmPerson(seller, { fullName: 'Ivan Nobody' })).id;
    const pipeline = (await listCrmPipelines(seller))[0];
    const quoteStage = pipeline.stages.find((s) => s.name === 'Quote')!;
    fixture.dealId = (await createCrmDeal(seller, {
        accountId: account.id,
        title: 'Brightwater fit-out',
        amount: '4800',
        stageId: quoteStage.id,
    })).deal.id;

    const seller2 = await ctxOf(T1, user.seller2);
    const hidden = await createCrmAccount(seller2, { name: 'Hidden Holdings', visibility: 'PRIVATE' });
    fixture.privateDealId = (await createCrmDeal(seller2, { accountId: hidden.id, title: 'Hidden deal', amount: '100' })).deal.id;

    const manager = await ctxOf(T1, user.manager);
    fixture.productId = (await createCrmProduct(manager, {
        productName: 'Fit-out package',
        unitLabel: 'pc',
        unitPrice: '2000',
        taxRatePercent: '20',
    })).id;
    fixture.usdProductId = (await createCrmProduct(manager, {
        productName: 'Imported fixture',
        unitLabel: 'pc',
        unitPrice: '50',
        currency: 'USD',
        taxRatePercent: '20',
    })).id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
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
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the €4,800 gate', () => {
    it('refuses a quote until the seller is named', async () => {
        const seller = await ctxOf(T1, user.seller);
        await expect(createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_SELLER_MISSING' } });
        expect(await prisma.crmQuote.count({ where: { tenantId: T1 } })).toBe(0);
        // Naming the seller is the sales manager's.
        const settings = await getCrmQuoteSettings(seller);
        await expect(updateCrmQuoteSettings(seller, { expectedVersion: settings.version, seller: { legalName: 'Mine' } }))
            .rejects.toMatchObject({ status: 403 });
        await sellerSetUp();
    });

    it('prices two units of €2,000 at 20% as €4,000 net, €800 VAT and €4,800 gross, and reads it back verified', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const { detail, replayed } = await createCrmQuote(seller, {
            dealId: fixture.dealId,
            lines: twoPackages(),
            contactPersonId: fixture.personId,
            billingAddress: 'Brightwater Supply, 2 Harbour Road, Varna',
        });
        expect(replayed).toBe(false);
        const rev = detail.current;
        expect(rev).toMatchObject({
            revisionNumber: 1,
            status: 'DRAFT',
            effectiveStatus: 'DRAFT',
            currency: 'EUR',
            priceBasis: 'NET',
            roundingRule: 'HALF_UP_PER_LINE/1',
            templateVersion: 'crm-quote/1',
            net: '4000.00',
            tax: '800.00',
            gross: '4800.00',
            netMinor: 400000,
            taxMinor: 80000,
            grossMinor: 480000,
            maxDiscountBp: 0,
            customLineCount: 0,
            integrity: 'VERIFIED',
        });
        expect(rev.contentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(rev.lines).toEqual([
            expect.objectContaining({
                position: 1,
                productId: fixture.productId,
                lineLabel: 'Fit-out package',
                unitLabel: 'pc',
                quantity: '2',
                unitPrice: '2000',
                listUnitPrice: '2000',
                taxRatePercent: '20',
                net: '4000.00',
                tax: '800.00',
                gross: '4800.00',
            }),
        ]);
        expect(rev.taxBreakdown).toEqual([expect.objectContaining({ taxRateBp: 2000, net: '4000.00', tax: '800.00', gross: '4800.00' })]);
        expect(rev.buyer).toEqual({
            accountId: fixture.accountId,
            name: 'Brightwater Supply',
            identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '123456789', verified: false }],
            contactPersonId: fixture.personId,
            contactName: 'Elena Petrova',
            billingAddress: 'Brightwater Supply, 2 Harbour Road, Varna',
        });
        expect(rev.seller).toMatchObject({ legalName: 'Synthetic Seller Ltd', vatNumber: 'BG000000000' });
        expect(detail.quote).toMatchObject({ reference: expect.stringMatching(/^Q-\d{4}$/), latestRevision: 1, version: 1, canWork: true });

        // Read again: the same figures and digest, re-checked from the rows.
        const again = await getCrmQuote(seller, detail.quote.id);
        expect(again.current.contentHash).toBe(rev.contentHash);
        expect(again.current.integrity).toBe('VERIFIED');
        expect((await getCrmQuoteRevision(seller, rev.id)).gross).toBe('4800.00');

        // The same offer stated with tax-inclusive prices is the same €4,800.
        const gross = await reviseCrmQuote(seller, detail.quote.id, {
            expectedVersion: 1,
            commandId: randomUUID(),
            priceBasis: 'GROSS',
            lines: [{ lineLabel: 'Fit-out package', unitLabel: 'pc', quantity: '2', unitPrice: '2400', taxRatePercent: '20' }],
        });
        expect(gross.detail.current).toMatchObject({
            revisionNumber: 2,
            priceBasis: 'GROSS',
            net: '4000.00',
            tax: '800.00',
            gross: '4800.00',
            customLineCount: 1,
            integrity: 'VERIFIED',
        });
        // The contact and billing address carry over unless the revision names others.
        expect(gross.detail.current.buyer.contactName).toBe('Elena Petrova');

        const timeline = await prisma.crmTimelineEvent.findMany({
            where: { tenantId: T1, accountId: fixture.accountId, kind: { in: ['QUOTE_CREATED', 'QUOTE_REVISED'] } },
            select: { kind: true },
        });
        expect(timeline.map((t) => t.kind).sort()).toEqual(['QUOTE_CREATED', 'QUOTE_REVISED']);
    });
});

describe('revisions', () => {
    it('supersedes the live revision, replays a command, and refuses a reused id and a stale version', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const { detail } = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() });
        const quoteId = detail.quote.id;
        const command = randomUUID();
        const lines: CrmQuoteLineInput[] = [{ productId: fixture.productId, quantity: '2', discountPercent: '5' }];
        const second = await reviseCrmQuote(seller, quoteId, { expectedVersion: 1, commandId: command, lines });
        expect(second.replayed).toBe(false);
        expect(second.detail.quote).toMatchObject({ version: 2, latestRevision: 2 });
        expect(second.detail.revisions.map((r) => [r.revisionNumber, r.status])).toEqual([
            [2, 'DRAFT'],
            [1, 'SUPERSEDED'],
        ]);
        expect(second.detail.current).toMatchObject({ gross: '4560.00', maxDiscountBp: 500 });

        // The same command again: the first result, and no third revision.
        const replay = await reviseCrmQuote(seller, quoteId, { expectedVersion: 1, commandId: command, lines });
        expect(replay.replayed).toBe(true);
        expect(replay.detail.current.id).toBe(second.detail.current.id);
        expect(await prisma.crmQuoteRevision.count({ where: { tenantId: T1, quoteId } })).toBe(2);

        // The id with anything changed, or from somebody else, is refused.
        await expect(reviseCrmQuote(seller, quoteId, { expectedVersion: 1, commandId: command, lines: twoPackages() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_COMMAND_REUSED' } });
        const manager = await ctxOf(T1, user.manager);
        await expect(reviseCrmQuote(manager, quoteId, { expectedVersion: 1, commandId: command, lines }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_COMMAND_REUSED' } });

        // A version already moved is stale.
        await expect(reviseCrmQuote(seller, quoteId, { expectedVersion: 1, commandId: randomUUID(), lines }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION', currentVersion: 2 } });
    });

    it('lets one of two concurrent revisions win; the other reloads', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const { detail } = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() });
        const results = await Promise.allSettled([
            reviseCrmQuote(seller, detail.quote.id, { expectedVersion: 1, commandId: randomUUID(), lines: twoPackages() }),
            reviseCrmQuote(seller, detail.quote.id, { expectedVersion: 1, commandId: randomUUID(), lines: twoPackages() }),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect(refused.reason).toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        const live = await prisma.crmQuoteRevision.count({
            where: { tenantId: T1, quoteId: detail.quote.id, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PRESENTED'] } },
        });
        expect(live).toBe(1);
    });

    it('replays an opening key with the same input and refuses it otherwise', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const key = `quote-open-${SUITE}`;
        const first = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages(), createKey: key });
        const again = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages(), createKey: key });
        expect(again.replayed).toBe(true);
        expect(again.detail.quote.id).toBe(first.detail.quote.id);
        await expect(createCrmQuote(seller, { dealId: fixture.dealId, lines: [{ productId: fixture.productId, quantity: '3' }], createKey: key }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_KEY_REUSED' } });
        const manager = await ctxOf(T1, user.manager);
        await expect(createCrmQuote(manager, { dealId: fixture.dealId, lines: twoPackages(), createKey: key }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_KEY_REUSED' } });
        expect(await prisma.crmQuote.count({ where: { tenantId: T1, createKey: key } })).toBe(1);
    });

    it('numbers concurrent quotes apart', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const made = await Promise.all([0, 1, 2].map(() => createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() })));
        const numbers = made.map((m) => m.detail.quote.quoteNumber).sort((a, b) => a - b);
        expect(new Set(numbers).size).toBe(3);
        expect(numbers[2] - numbers[0]).toBe(2);
    });
});

describe('what a revision says is frozen', () => {
    it('refuses a changed total, a changed line, a late line and a second live revision', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const { detail } = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() });
        const revId = detail.current.id;
        await expect(prisma.crmQuoteRevision.update({ where: { id: revId }, data: { grossMinor: 1, netMinor: 1, taxMinor: 0 } }))
            .rejects.toThrow(/CRM_QUOTE_REVISION_FROZEN/);
        await expect(prisma.crmQuoteLine.updateMany({ where: { revisionId: revId }, data: { unitPrice: '1' } }))
            .rejects.toThrow(/CRM_QUOTE_LINE_FROZEN/);
        await expect(prisma.crmQuoteLine.create({
            data: {
                tenantId: T1,
                revisionId: revId,
                position: 2,
                lineLabel: 'Extra',
                unitLabel: 'pc',
                quantity: '1',
                unitPrice: '1',
                discountBp: 0,
                taxRateBp: 0,
                netMinor: 100,
                taxMinor: 0,
                grossMinor: 100,
            },
        })).rejects.toThrow(/CRM_QUOTE_LINE_FROZEN/);
        const stored = await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: revId } });
        await expect(prisma.crmQuoteRevision.create({
            data: {
                ...stored,
                id: undefined,
                revisionNumber: 9,
                commandId: `forged-${randomUUID()}`,
                buyerJson: stored.buyerJson as object,
                sellerJson: stored.sellerJson as object,
                taxBreakdownJson: stored.taxBreakdownJson as object,
            },
        })).rejects.toThrow(/CrmQuoteRevision_one_live_per_quote|Unique constraint/);
    });

    it('reads a revision whose stored digest disagrees as a mismatch', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const { detail } = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "CrmQuoteLine" SET "unitPrice" = '1999' WHERE "revisionId" = $1`, detail.current.id);
        });
        expect((await getCrmQuote(seller, detail.quote.id)).current.integrity).toBe('MISMATCH');
    });

    it('keeps an accepted quote final: no new revision, no way back', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const { detail } = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() });
        const revId = detail.current.id;
        // P06.2: a revision moves only by a recorded decision.
        await expect(prisma.crmQuoteRevision.update({ where: { id: revId }, data: { status: 'APPROVED' } }))
            .rejects.toThrow(/CRM_QUOTE_DECISION_REQUIRED/);
        const expectedHash = detail.current.contentHash;
        for (const action of ['SUBMIT', 'PRESENT'] as const) {
            await decideCrmQuoteRevision(seller, revId, { action, expectedHash, commandId: randomUUID() });
        }
        await decideCrmQuoteRevision(seller, revId, {
            action: 'ACCEPT',
            expectedHash,
            commandId: randomUUID(),
            acceptance: { method: 'EMAIL', customerAcceptedAt: new Date().toISOString() },
        });
        await expect(prisma.crmQuoteRevision.update({ where: { id: revId }, data: { status: 'DRAFT' } }))
            .rejects.toThrow(/CRM_QUOTE_REVISION_TRANSITION/);
        await expect(reviseCrmQuote(seller, detail.quote.id, { expectedVersion: 1, commandId: randomUUID(), lines: twoPackages() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_ACCEPTED' } });
        const stored = await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: revId } });
        await expect(prisma.crmQuoteRevision.create({
            data: {
                ...stored,
                id: undefined,
                status: 'DRAFT',
                revisionNumber: 2,
                commandId: `forged-${randomUUID()}`,
                buyerJson: stored.buyerJson as object,
                sellerJson: stored.sellerJson as object,
                taxBreakdownJson: stored.taxBreakdownJson as object,
            },
        })).rejects.toThrow(/CRM_QUOTE_ACCEPTED/);
    });

    it('never moves a revision when its product changes', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const product = await createCrmProduct(manager, { productName: 'Survey', unitLabel: 'h', unitPrice: '80', taxRatePercent: '20' });
        const { detail } = await createCrmQuote(seller, { dealId: fixture.dealId, lines: [{ productId: product.id, quantity: '10' }] });
        expect(detail.current.gross).toBe('960.00');
        await updateCrmProduct(manager, product.id, { expectedVersion: product.version, unitPrice: '95', productName: 'Site survey' });
        const after = await getCrmQuote(seller, detail.quote.id);
        expect(after.current).toMatchObject({ gross: '960.00', integrity: 'VERIFIED', contentHash: detail.current.contentHash });
        expect(after.current.lines[0]).toMatchObject({ lineLabel: 'Survey', unitPrice: '80' });
        // Retired, it leaves the picker and takes no new line.
        await updateCrmProduct(manager, product.id, { expectedVersion: product.version + 1, active: false });
        expect((await listCrmProducts(seller, {})).products.map((p) => p.id)).not.toContain(product.id);
        await expect(createCrmQuote(seller, { dealId: fixture.dealId, lines: [{ productId: product.id, quantity: '1' }] }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_PRODUCT_UNAVAILABLE', line: 1 } });
    });
});

describe('what a seller may send', () => {
    it('refuses a product in another currency, an incomplete line, a zero quantity, a past date and a stranger as contact', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const deal = fixture.dealId;
        await expect(createCrmQuote(seller, { dealId: deal, lines: [{ productId: fixture.usdProductId, quantity: '1' }] }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_PRODUCT_UNAVAILABLE', line: 1 } });
        await expect(createCrmQuote(seller, { dealId: deal, lines: [{ lineLabel: 'Labour', quantity: '1', unitPrice: '10' }] }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_CUSTOM_LINE_INCOMPLETE', line: 1 } });
        await expect(createCrmQuote(seller, { dealId: deal, lines: [...twoPackages(), { productId: fixture.productId, quantity: '0' }] }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_QUANTITY_ZERO', line: 2 } });
        await expect(createCrmQuote(seller, { dealId: deal, lines: [] }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_NO_LINES' } });
        await expect(createCrmQuote(seller, { dealId: deal, lines: twoPackages(), validUntil: '2020-01-01' }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_VALID_UNTIL_INVALID' } });
        await expect(createCrmQuote(seller, { dealId: deal, lines: twoPackages(), contactPersonId: fixture.otherPersonId }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_CONTACT_INVALID' } });
        await expect(createCrmQuote(seller, { dealId: deal, lines: [{ productId: fixture.productId, quantity: '1', discountPercent: '101' }] }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_PERCENT_INVALID' } });
    });

    it('takes no quote on a closed deal', async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const pipeline = (await listCrmPipelines(seller))[0];
        const { deal } = await createCrmDeal(seller, { accountId: fixture.accountId, title: 'Closed one', amount: '10' });
        await moveCrmDeal(seller, deal.id, {
            toStageId: pipeline.stages.find((s) => s.kind === 'WON')!.id,
            expectedVersion: (await getCrmDeal(seller, deal.id)).deal.version,
            commandId: randomUUID(),
        });
        await expect(createCrmQuote(seller, { dealId: deal.id, lines: twoPackages() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_DEAL_CLOSED' } });
    });
});

describe('who sees and writes a quote', () => {
    it("keeps a private account's quotes its owner's, lets a reader read only, and the deal's rule decide who writes", async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const reader = await ctxOf(T1, user.reader);
        const manager = await ctxOf(T1, user.manager);
        const owner = await ctxOf(T1, user.owner);

        const hidden = await createCrmQuote(seller2, { dealId: fixture.privateDealId, lines: twoPackages() });
        for (const ctx of [seller, manager, owner]) {
            await expect(getCrmQuote(ctx, hidden.detail.quote.id)).rejects.toMatchObject({ status: 404 });
            await expect(getCrmQuoteRevision(ctx, hidden.detail.current.id)).rejects.toMatchObject({ status: 404 });
            expect((await listCrmQuotes(ctx, {})).quotes.map((q) => q.id)).not.toContain(hidden.detail.quote.id);
            await expect(createCrmQuote(ctx, { dealId: fixture.privateDealId, lines: twoPackages() })).rejects.toMatchObject({ status: 404 });
        }

        const mine = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() });
        // A reader reads it and writes nothing.
        expect((await getCrmQuote(reader, mine.detail.quote.id)).quote.canWork).toBe(false);
        await expect(createCrmQuote(reader, { dealId: fixture.dealId, lines: twoPackages() })).rejects.toMatchObject({ status: 403 });
        // Another seller sees the team deal's quote but may not reprice it; a sales manager may.
        expect((await getCrmQuote(seller2, mine.detail.quote.id)).quote.canWork).toBe(false);
        await expect(reviseCrmQuote(seller2, mine.detail.quote.id, { expectedVersion: 1, commandId: randomUUID(), lines: twoPackages() }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_DEAL_NOT_YOURS' } });
        const byManager = await reviseCrmQuote(manager, mine.detail.quote.id, { expectedVersion: 1, commandId: randomUUID(), lines: twoPackages() });
        expect(byManager.detail.quote.latestRevision).toBe(2);
        // Products: everyone reads them, only a sales manager adds one.
        await expect(createCrmProduct(seller, { productName: 'Mine', unitLabel: 'pc', unitPrice: '1', taxRatePercent: '0' }))
            .rejects.toMatchObject({ status: 403 });
        expect((await listCrmProducts(reader, {})).products.length).toBeGreaterThan(0);
    });
});

describe('a workspace without CRM', () => {
    it('answers not found for every quote, product and setting', async () => {
        const owner2 = await ctxOf(T2, user.owner2);
        await expect(listCrmQuotes(owner2, {})).rejects.toMatchObject({ status: 404 });
        await expect(createCrmQuote(owner2, { dealId: fixture.dealId, lines: twoPackages() })).rejects.toMatchObject({ status: 404 });
        await expect(listCrmProducts(owner2, {})).rejects.toMatchObject({ status: 404 });
        await expect(getCrmQuoteSettings(owner2)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmQuoteSettings.count({ where: { tenantId: T2 } })).toBe(0);
    });
});

describe('another workspace holding CRM', () => {
    it("reads, reprices and borrows none of the first workspace's quotes, products or settings", async () => {
        await sellerSetUp();
        const seller = await ctxOf(T1, user.seller);
        const mine = await createCrmQuote(seller, { dealId: fixture.dealId, lines: twoPackages() });
        const owner3 = await ctxOf(T3, user.owner3);
        await expect(getCrmQuote(owner3, mine.detail.quote.id)).rejects.toMatchObject({ status: 404 });
        await expect(getCrmQuoteRevision(owner3, mine.detail.current.id)).rejects.toMatchObject({ status: 404 });
        await expect(reviseCrmQuote(owner3, mine.detail.quote.id, { expectedVersion: 1, commandId: randomUUID(), lines: twoPackages() }))
            .rejects.toMatchObject({ status: 404 });
        await expect(createCrmQuote(owner3, { dealId: fixture.dealId, lines: twoPackages() })).rejects.toMatchObject({ status: 404 });
        expect((await listCrmQuotes(owner3, {})).quotes).toEqual([]);
        expect((await listCrmProducts(owner3, {})).products).toEqual([]);
        expect((await getCrmQuoteSettings(owner3)).seller.legalName).toBe('');
        await expect(updateCrmProduct(owner3, fixture.productId, { expectedVersion: 1, unitPrice: '1' })).rejects.toMatchObject({ status: 404 });

        // Its own quote starts its own numbering and cannot start from the first workspace's product.
        const settings = await getCrmQuoteSettings(owner3);
        await updateCrmQuoteSettings(owner3, { expectedVersion: settings.version, seller: { legalName: 'Other Seller Ltd' } });
        const account = await createCrmAccount(owner3, { name: 'Brightwater Supply' });
        const { deal } = await createCrmDeal(owner3, { accountId: account.id, title: 'Theirs', amount: '10' });
        await expect(createCrmQuote(owner3, { dealId: deal.id, lines: [{ productId: fixture.productId, quantity: '1' }] }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_PRODUCT_UNAVAILABLE' } });
        const theirs = await createCrmQuote(owner3, {
            dealId: deal.id,
            lines: [{ lineLabel: 'Consulting', unitLabel: 'h', quantity: '1', unitPrice: '10' }],
        });
        expect(theirs.detail.quote).toMatchObject({ quoteNumber: 1, reference: 'Q-0001' });
        expect(theirs.detail.current.seller.legalName).toBe('Other Seller Ltd');
        expect((await listCrmQuotes(seller, {})).quotes.map((q) => q.id)).not.toContain(theirs.detail.quote.id);
    });
});
