/**
 * P06.2 — CRM QUOTES: CONTROL APPROVAL (Inflect Business), against the real
 * database with row-level security live.
 *
 * The rules this part carries: within the workspace's limits a submission is
 * itself the approval; a discount ABOVE the limit (never at it) or a line of
 * its own needs a commercial approval, which neither the revision's author
 * nor the deal's owner may give and no key may give; an approval binds to one
 * content hash, so a one-cent repricing is a new revision with no approval
 * and the old one can no longer be presented or accepted; an acceptance names
 * how and when the customer accepted, within the offer and not in the future;
 * a revision past its last valid day is stamped expired by the first decision
 * that meets it; an acceptance and a repricing never both win; commands
 * replay and refuse reuse; the database refuses what a usecase could forget
 * (a decision on another hash, a status move with no decision, an author's
 * approval, a changed decision); presenting and accepting can be paused; and
 * a workspace without CRM, or another workspace, answers not found.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { createCrmProduct, listCrmProducts, updateCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import {
    createCrmQuote,
    getCrmQuote,
    getCrmQuoteRevision,
    reviseCrmQuote,
    type CrmQuoteLineInput,
} from '@/app-layer/usecases/crm/quotes';
import { contentInputOf, quoteRevisionSelect, type QuoteRevisionRow } from '@/app-layer/usecases/crm/quote-views';
import { revisionContentHash } from '@/lib/crm/quote-content';
import { decideCrmQuoteRevision, type DecideCrmQuoteRevisionInput } from '@/app-layer/usecases/crm/quote-decisions';

const mockBrake = { active: true };
jest.mock('@/lib/crm/quote-brake', () => ({
    get CRM_QUOTE_PRESENTATION_ACTIVE() {
        return mockBrake.active;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqd-a-${SUITE}`;
const ORG_B = `cqd-b-${SUITE}`;
const ORG_C = `cqd-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqd-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqd-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqd-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'manager2' | 'seller' | 'seller2' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    manager2: '',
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
    /** Owned and quoted by the seller. */
    dealId: '',
    /** Owned by the second manager. */
    managerDealId: '',
    /** The second seller's, at a PRIVATE account. */
    privateDealId: '',
    productId: '',
};

/** Two packages at €2,000 list, optionally discounted. */
const packages = (discountPercent?: string, unitPrice?: string): CrmQuoteLineInput[] => [
    { productId: fixture.productId, quantity: '2', ...(discountPercent ? { discountPercent } : {}), ...(unitPrice ? { unitPrice } : {}) },
];
const customLine = (): CrmQuoteLineInput[] => [{ lineLabel: 'Site survey', unitLabel: 'h', quantity: '4', unitPrice: '90', taxRatePercent: '20' }];

async function newQuote(ctx: RequestContext, lines: CrmQuoteLineInput[], dealId = fixture.dealId) {
    const { detail } = await createCrmQuote(ctx, { dealId, lines });
    return { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash, version: detail.quote.version };
}

function decide(ctx: RequestContext, revisionId: string, input: Omit<DecideCrmQuoteRevisionInput, 'commandId'> & { commandId?: string }) {
    return decideCrmQuoteRevision(ctx, revisionId, { commandId: randomUUID(), ...input });
}

const acceptance = (at: Date = new Date()) => ({
    method: 'SIGNED_DOCUMENT' as const,
    customerAcceptedAt: at.toISOString(),
    signatoryName: 'Maria Customerova',
    reference: 'PO-2026-0042',
});

/** Move a revision's last valid day into the past, keeping its content hash true. */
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

async function hashOf(revisionId: string): Promise<string> {
    return (await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: revisionId }, select: { contentHash: true } })).contentHash;
}

async function setApproval(approvalDiscountPercent: string, approvalForCustomLines: boolean): Promise<void> {
    const manager = await ctxOf(T1, user.manager);
    const settings = await getCrmQuoteSettings(manager);
    await updateCrmQuoteSettings(manager, { expectedVersion: settings.version, approvalDiscountPercent, approvalForCustomLines });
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
        const email = `cqd-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQD ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.manager2, role: Role.ADMIN },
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
        seller: { legalName: 'Synthetic Seller Ltd', address: '1 Example Street, Sofia', vatNumber: 'BG000000000' },
    });
    fixture.productId = (await createCrmProduct(manager, {
        productName: 'Fit-out package',
        unitLabel: 'pc',
        unitPrice: '2000',
        taxRatePercent: '20',
    })).id;

    const seller = await ctxOf(T1, user.seller);
    const account = await createCrmAccount(seller, { name: 'Brightwater Supply' });
    const pipeline = (await listCrmPipelines(seller))[0];
    const quoteStage = pipeline.stages.find((s) => s.name === 'Quote')!;
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Brightwater fit-out', amount: '4800', stageId: quoteStage.id })).deal.id;

    const manager2 = await ctxOf(T1, user.manager2);
    fixture.managerDealId = (await createCrmDeal(manager2, { accountId: account.id, title: 'Brightwater second site', amount: '4800' })).deal.id;

    const seller2 = await ctxOf(T1, user.seller2);
    const hidden = await createCrmAccount(seller2, { name: 'Hidden Holdings', visibility: 'PRIVATE' });
    fixture.privateDealId = (await createCrmDeal(seller2, { accountId: hidden.id, title: 'Hidden deal', amount: '100' })).deal.id;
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

describe('submission and approval', () => {
    it('approves a submission within the limits by itself, recording the policy it read', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages());
        const before = await getCrmQuoteRevision(seller, q.revisionId);
        expect(before.decision.approval).toMatchObject({ required: false, reasons: [], approvalDiscountBp: 1000, approvalForCustomLines: true });
        expect(before.decision.canDecide).toMatchObject({ SUBMIT: true, APPROVE: false, PRESENT: false, ACCEPT: false });
        // A draft is neither presented nor linked to (P06.3c's affordances).
        expect(before.decision.canRecord).toEqual({ presentation: false, link: false });

        const { revision, decision, panel, replayed } = await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        expect(replayed).toBe(false);
        expect(revision.status).toBe('APPROVED');
        expect(decision).toMatchObject({
            decisionNumber: 1,
            action: 'SUBMIT',
            fromStatus: 'DRAFT',
            toStatus: 'APPROVED',
            contentHash: q.hash,
            policy: { required: false, reasons: [], maxDiscountBp: 0, approvalDiscountBp: 1000, customLineCount: 0, approvalForCustomLines: true },
        });
        expect(panel.canDecide).toMatchObject({ SUBMIT: false, PRESENT: true });
        expect(panel.canRecord).toEqual({ presentation: true, link: true });
        // Every decision moves the quote's version, so a repricing from a stale page reloads.
        expect((await getCrmQuote(seller, q.quoteId)).quote.version).toBe(q.version + 1);
        await expect(reviseCrmQuote(seller, q.quoteId, { expectedVersion: q.version, commandId: randomUUID(), lines: packages() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
    });

    it('needs no approval for a discount exactly at the limit, and one for a basis point above it', async () => {
        const seller = await ctxOf(T1, user.seller);
        const at = await newQuote(seller, packages('10'));
        expect((await decide(seller, at.revisionId, { action: 'SUBMIT', expectedHash: at.hash })).revision.status).toBe('APPROVED');

        const above = await newQuote(seller, packages('10.01'));
        const res = await decide(seller, above.revisionId, { action: 'SUBMIT', expectedHash: above.hash });
        expect(res.revision.status).toBe('PENDING_APPROVAL');
        expect(res.decision.policy).toMatchObject({ required: true, reasons: ['DISCOUNT_ABOVE_LIMIT'], maxDiscountBp: 1001 });
    });

    it('counts a lowered price as a discount, measured against the product\'s list price', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages(undefined, '1700'));
        const res = await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        expect(res.revision.status).toBe('PENDING_APPROVAL');
        expect(res.decision.policy).toMatchObject({ reasons: ['DISCOUNT_ABOVE_LIMIT'], maxDiscountBp: 1500 });
    });

    it('needs an approval for a line of its own only while the workspace asks it, and follows a changed limit', async () => {
        const seller = await ctxOf(T1, user.seller);
        const custom = await newQuote(seller, customLine());
        expect((await decide(seller, custom.revisionId, { action: 'SUBMIT', expectedHash: custom.hash })).decision.policy)
            .toMatchObject({ required: true, reasons: ['CUSTOM_LINES'] });

        await setApproval('5', false);
        try {
            const custom2 = await newQuote(seller, customLine());
            expect((await decide(seller, custom2.revisionId, { action: 'SUBMIT', expectedHash: custom2.hash })).revision.status).toBe('APPROVED');
            const six = await newQuote(seller, packages('6'));
            const res = await decide(seller, six.revisionId, { action: 'SUBMIT', expectedHash: six.hash });
            expect(res.decision.policy).toMatchObject({ required: true, approvalDiscountBp: 500, approvalForCustomLines: false });
        } finally {
            await setApproval('10', true);
        }
    });

    it('takes a person to change what needs an approval; a key keeps the other settings', async () => {
        const manager = await ctxOf(T1, user.manager);
        const key = { ...manager, apiKeyId: 'key-1' };
        const before = await getCrmQuoteSettings(manager);
        const denied = () =>
            prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entity: 'CrmQuoteSettings' } });
        const deniedBefore = await denied();
        for (const change of [{ approvalDiscountPercent: '100' }, { approvalForCustomLines: false }, { approvalForCustomLines: false, defaultValidityDays: 20 }]) {
            await expect(updateCrmQuoteSettings(key, { expectedVersion: before.version, ...change })).rejects.toMatchObject({
                status: 403,
                details: { reason: 'CRM_QUOTE_LIMITS_NEED_A_PERSON' },
            });
        }
        expect(await denied()).toBe(deniedBefore + 3);
        expect(await getCrmQuoteSettings(manager)).toEqual(before);

        const after = await updateCrmQuoteSettings(key, { expectedVersion: before.version, defaultValidityDays: before.defaultValidityDays });
        expect(after.version).toBe(before.version + 1);
    });

    it('takes a person to set the price a discount is measured against; a key keeps the other product fields', async () => {
        const manager = await ctxOf(T1, user.manager);
        const key = { ...manager, apiKeyId: 'key-1' };
        const product = async () => (await listCrmProducts(manager, { includeRetired: true })).products.find((p) => p.id === fixture.productId)!;
        const catalogue = () => prisma.crmProduct.count({ where: { tenantId: T1 } });
        const denied = () =>
            prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entity: 'CrmProduct' } });
        const [before, deniedBefore, sizeBefore] = [await product(), await denied(), await catalogue()];
        const refusal = { status: 403, details: { reason: 'CRM_PRODUCT_PRICE_NEEDS_A_PERSON' } };

        for (const change of [{ unitPrice: '200' }, { currency: 'USD' }, { unitPrice: '200', unitLabel: 'set' }]) {
            await expect(updateCrmProduct(key, before.id, { expectedVersion: before.version, ...change })).rejects.toMatchObject(refusal);
        }
        await expect(createCrmProduct(key, { productName: 'Key package', unitLabel: 'pc', unitPrice: '200', taxRatePercent: '20' }))
            .rejects.toMatchObject(refusal);
        expect(await denied()).toBe(deniedBefore + 4);
        expect(await catalogue()).toBe(sizeBefore);
        expect(await product()).toEqual(before);

        // The price a person set still decides the approval, and the key's other work goes on.
        const seller = await ctxOf(T1, user.seller);
        const low = await newQuote(seller, packages(undefined, '200'));
        expect((await decide(seller, low.revisionId, { action: 'SUBMIT', expectedHash: low.hash })).revision.status).toBe('PENDING_APPROVAL');
        const kept = await updateCrmProduct(key, before.id, { expectedVersion: before.version, unitLabel: before.unitLabel, active: true });
        expect(kept).toMatchObject({ version: before.version + 1, unitPrice: before.unitPrice, currency: before.currency });
    });

    it('lets a manager approve, and never the seller, a key, the author or the deal\'s owner', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages('20'));
        await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });

        await expect(decide(seller, q.revisionId, { action: 'APPROVE', expectedHash: q.hash }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_QUOTES_APPROVE_REQUIRED' } });
        const manager = await ctxOf(T1, user.manager);
        await expect(decide({ ...manager, apiKeyId: 'key-1' }, q.revisionId, { action: 'APPROVE', expectedHash: q.hash }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_QUOTE_DECISION_NEEDS_A_PERSON' } });
        expect((await getCrmQuoteRevision(manager, q.revisionId)).decision.canDecide).toMatchObject({ APPROVE: true, RETURN: true });
        const approved = await decide(manager, q.revisionId, { action: 'APPROVE', expectedHash: q.hash, note: 'Volume order, agreed.' });
        expect(approved.revision.status).toBe('APPROVED');
        expect(approved.decision).toMatchObject({ action: 'APPROVE', note: 'Volume order, agreed.' });

        // A manager's own quote, on another manager's deal.
        const own = await newQuote(manager, packages('20'), fixture.managerDealId);
        await decide(manager, own.revisionId, { action: 'SUBMIT', expectedHash: own.hash });
        expect((await getCrmQuoteRevision(manager, own.revisionId)).decision.canDecide.APPROVE).toBe(false);
        await expect(decide(manager, own.revisionId, { action: 'APPROVE', expectedHash: own.hash }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_QUOTE_SELF_APPROVAL' } });
        const manager2 = await ctxOf(T1, user.manager2);
        await expect(decide(manager2, own.revisionId, { action: 'APPROVE', expectedHash: own.hash }))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_QUOTE_SELF_APPROVAL' } });
        const owner = await ctxOf(T1, user.owner);
        expect((await decide(owner, own.revisionId, { action: 'APPROVE', expectedHash: own.hash })).revision.status).toBe('APPROVED');

        const denials = await prisma.auditLog.count({
            where: { tenantId: T1, action: 'AUTHZ_DENIED', entity: 'CrmQuoteRevision', entityId: own.revisionId },
        });
        expect(denials).toBe(2);
    });

    it('returns a revision to its seller with a reason, and the seller submits it again', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await newQuote(seller, packages('25'));
        await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        await expect(decide(manager, q.revisionId, { action: 'RETURN', expectedHash: q.hash }))
            .rejects.toMatchObject({ status: 400 });
        await expect(decide(manager, q.revisionId, { action: 'RETURN', expectedHash: q.hash, reasonCode: 'TOO_GENEROUS' }))
            .rejects.toMatchObject({ status: 400 });
        await expect(decide(manager, q.revisionId, { action: 'APPROVE', expectedHash: q.hash, reasonCode: 'PRICING_ERROR' }))
            .rejects.toMatchObject({ status: 400 });
        const returned = await decide(manager, q.revisionId, {
            action: 'RETURN',
            expectedHash: q.hash,
            reasonCode: 'DISCOUNT_TOO_HIGH',
            note: 'Keep it to 15%.',
        });
        expect(returned.revision.status).toBe('DRAFT');
        expect(returned.decision).toMatchObject({ action: 'RETURN', reasonCode: 'DISCOUNT_TOO_HIGH', fromStatus: 'PENDING_APPROVAL', toStatus: 'DRAFT' });
        const again = await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        expect(again.revision.status).toBe('PENDING_APPROVAL');
        expect(again.panel.decisions.map((d) => d.action)).toEqual(['SUBMIT', 'RETURN', 'SUBMIT']);
    });

    it('refuses a submission that needs approval at a private account, and admits one within the limits', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        const big = await newQuote(seller2, packages('20'), fixture.privateDealId);
        await expect(decide(seller2, big.revisionId, { action: 'SUBMIT', expectedHash: big.hash }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_APPROVAL_NEEDS_TEAM_ACCOUNT' } });
        expect((await getCrmQuoteRevision(seller2, big.revisionId)).decision.canDecide.SUBMIT).toBe(false);
        const plain = await newQuote(seller2, packages(), fixture.privateDealId);
        expect((await decide(seller2, plain.revisionId, { action: 'SUBMIT', expectedHash: plain.hash })).revision.status).toBe('APPROVED');
        // The private record is its owner's alone, an approver included.
        const manager = await ctxOf(T1, user.manager);
        await expect(decide(manager, big.revisionId, { action: 'APPROVE', expectedHash: big.hash }))
            .rejects.toMatchObject({ status: 404 });
    });

    it('lets a reader decide nothing', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages());
        const reader = await ctxOf(T1, user.reader);
        await expect(decide(reader, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash })).rejects.toMatchObject({ status: 403 });
        expect(await prisma.crmQuoteDecision.count({ where: { revisionId: q.revisionId } })).toBe(0);
    });
});

describe('an approval binds to one content hash', () => {
    it('refuses a decision on a hash the caller did not read', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages());
        await expect(decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: 'b'.repeat(64) }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_HASH_CHANGED', contentHash: q.hash } });
    });

    it('needs a fresh approval after a one-cent repricing, and never presents or accepts the old revision', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await newQuote(seller, packages('15'));
        await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        await decide(manager, q.revisionId, { action: 'APPROVE', expectedHash: q.hash });

        const current = await getCrmQuote(seller, q.quoteId);
        const { detail } = await reviseCrmQuote(seller, q.quoteId, {
            expectedVersion: current.quote.version,
            commandId: randomUUID(),
            lines: packages('15', '1999.99'),
        });
        const rev2 = detail.current;
        expect(rev2.contentHash).not.toBe(q.hash);
        expect(rev2.status).toBe('DRAFT');
        expect((await getCrmQuoteRevision(seller, q.revisionId)).status).toBe('SUPERSEDED');

        await expect(decide(seller, q.revisionId, { action: 'PRESENT', expectedHash: q.hash }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_NOT_CURRENT' } });
        await expect(decide(seller, rev2.id, { action: 'PRESENT', expectedHash: rev2.contentHash }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_STATE', status: 'DRAFT', needs: 'APPROVED' } });
        const res = await decide(seller, rev2.id, { action: 'SUBMIT', expectedHash: rev2.contentHash });
        expect(res.revision.status).toBe('PENDING_APPROVAL');
    });
});

describe('presentation and acceptance', () => {
    async function presented(seller: RequestContext) {
        const q = await newQuote(seller, packages());
        await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        await decide(seller, q.revisionId, { action: 'PRESENT', expectedHash: q.hash });
        return q;
    }

    it('records how and when the customer accepted, keeps the words encrypted, and leaves the deal where it is', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await presented(seller);
        const at = new Date(Date.now() - 60_000);
        const res = await decide(seller, q.revisionId, { action: 'ACCEPT', expectedHash: q.hash, acceptance: acceptance(at), note: 'Signed copy received.' });
        expect(res.revision.status).toBe('ACCEPTED');
        expect(res.decision.acceptance).toEqual({
            method: 'SIGNED_DOCUMENT',
            customerAcceptedAt: at,
            signatoryName: 'Maria Customerova',
            reference: 'PO-2026-0042',
        });
        expect(res.panel.canDecide).toEqual({ SUBMIT: false, APPROVE: false, RETURN: false, PRESENT: false, ACCEPT: false, DECLINE: false });
        // An accepted revision is presented no more, and a customer link to it may still be made.
        expect(res.panel.canRecord).toEqual({ presentation: false, link: true });

        const [raw] = await prisma.$queryRawUnsafe<{ decisionNote: string; signatoryName: string; acceptanceReference: string }[]>(
            `SELECT "decisionNote", "signatoryName", "acceptanceReference" FROM "CrmQuoteDecision" WHERE "id" = $1`,
            res.decision.id,
        );
        const sealed = expect.stringMatching(/^v[12]:/);
        expect(raw).toEqual({ decisionNote: sealed, signatoryName: sealed, acceptanceReference: sealed });
        const [{ leaked }] = await prisma.$queryRawUnsafe<{ leaked: bigint }[]>(
            `SELECT count(*) AS leaked FROM "AuditLog" WHERE "tenantId" = $1 AND (
                coalesce("details", '') || coalesce("detailsJson"::text, '') || coalesce("diffJson"::text, '') || coalesce("metadataJson"::text, '')
            ) ~ '(Customerova|Signed copy|PO-2026-0042)'`,
            T1,
        );
        expect(Number(leaked)).toBe(0);
        const accepted = await prisma.auditLog.findFirst({ where: { tenantId: T1, action: 'CRM_QUOTE_ACCEPTED', entityId: q.revisionId } });
        expect(accepted?.detailsJson).toMatchObject({ acceptanceMethod: 'SIGNED_DOCUMENT', contentHash: q.hash });
        expect(await prisma.crmTimelineEvent.count({ where: { tenantId: T1, kind: 'QUOTE_ACCEPTED' } })).toBeGreaterThanOrEqual(1);
        const deal = await prisma.crmDeal.findUniqueOrThrow({ where: { id: fixture.dealId }, select: { stage: { select: { name: true } } } });
        expect(deal.stage.name).toBe('Quote');
    });

    it('refuses an acceptance without its record, ahead of now or before the revision', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await presented(seller);
        await expect(decide(seller, q.revisionId, { action: 'ACCEPT', expectedHash: q.hash }))
            .rejects.toMatchObject({ status: 400 });
        await expect(decide(seller, q.revisionId, {
            action: 'ACCEPT',
            expectedHash: q.hash,
            acceptance: { method: 'EMAIL', customerAcceptedAt: '14/12/2026' },
        })).rejects.toMatchObject({ status: 400 });
        await expect(decide(seller, q.revisionId, { action: 'ACCEPT', expectedHash: q.hash, acceptance: acceptance(new Date(Date.now() + 3_600_000)) }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_ACCEPTANCE_TIME', problem: 'IN_FUTURE' } });
        await expect(decide(seller, q.revisionId, { action: 'ACCEPT', expectedHash: q.hash, acceptance: acceptance(new Date('2020-01-01T00:00:00Z')) }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_QUOTE_ACCEPTANCE_TIME', problem: 'BEFORE_REVISION' } });
        await expect(decide(seller, q.revisionId, { action: 'DECLINE', expectedHash: q.hash, acceptance: acceptance() }))
            .rejects.toMatchObject({ status: 400 });
        expect((await getCrmQuoteRevision(seller, q.revisionId)).status).toBe('PRESENTED');
    });

    it('records a decline with the customer\'s reason', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await presented(seller);
        await expect(decide(seller, q.revisionId, { action: 'DECLINE', expectedHash: q.hash }))
            .rejects.toMatchObject({ status: 400 });
        const res = await decide(seller, q.revisionId, { action: 'DECLINE', expectedHash: q.hash, reasonCode: 'COMPETITOR' });
        expect(res.decision).toMatchObject({ action: 'DECLINE', toStatus: 'DECLINED', reasonCode: 'COMPETITOR' });
    });

    it('never lets an acceptance and a repricing of the same quote both win', async () => {
        const seller = await ctxOf(T1, user.seller);
        for (let round = 0; round < 3; round += 1) {
            const q = await presented(seller);
            const version = (await getCrmQuote(seller, q.quoteId)).quote.version;
            const [accept, revise] = await Promise.allSettled([
                decide(seller, q.revisionId, { action: 'ACCEPT', expectedHash: q.hash, acceptance: acceptance() }),
                reviseCrmQuote(seller, q.quoteId, { expectedVersion: version, commandId: randomUUID(), lines: packages('5') }),
            ]);
            expect([accept.status, revise.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
            const loser = (accept.status === 'rejected' ? accept : revise) as PromiseRejectedResult;
            expect(loser.reason).toMatchObject({ status: 409 });
            const rows = await prisma.crmQuoteRevision.findMany({ where: { quoteId: q.quoteId }, select: { revisionNumber: true, status: true }, orderBy: { revisionNumber: 'asc' } });
            if (accept.status === 'fulfilled') expect(rows).toEqual([{ revisionNumber: 1, status: 'ACCEPTED' }]);
            else expect(rows).toEqual([{ revisionNumber: 1, status: 'SUPERSEDED' }, { revisionNumber: 2, status: 'DRAFT' }]);
        }
    });

    it('can pause presenting and accepting, and nothing else', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages());
        mockBrake.active = false;
        try {
            const paused = (await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash })).panel;
            expect(paused.canDecide.PRESENT).toBe(false);
            expect(paused.canRecord).toEqual({ presentation: false, link: false });
            await expect(decide(seller, q.revisionId, { action: 'PRESENT', expectedHash: q.hash }))
                .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_PRESENTATION_PAUSED' } });
        } finally {
            mockBrake.active = true;
        }
        expect((await decide(seller, q.revisionId, { action: 'PRESENT', expectedHash: q.hash })).revision.status).toBe('PRESENTED');
    });
});

describe('expiry', () => {
    it('stamps a revision past its last valid day expired and refuses the decision that met it', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages());
        await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        await expireRevision(q.revisionId, '2026-01-31');
        const hash = await hashOf(q.revisionId);
        expect((await getCrmQuoteRevision(seller, q.revisionId))).toMatchObject({ status: 'APPROVED', effectiveStatus: 'EXPIRED', integrity: 'VERIFIED' });

        await expect(decide(seller, q.revisionId, { action: 'PRESENT', expectedHash: hash }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_EXPIRED' } });
        const stored = await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: q.revisionId }, select: { status: true } });
        expect(stored.status).toBe('EXPIRED');
        const decisions = await prisma.crmQuoteDecision.findMany({ where: { revisionId: q.revisionId }, orderBy: { decisionNumber: 'asc' } });
        expect(decisions.map((d) => [d.action, d.toStatus, d.actorUserId])).toEqual([
            ['SUBMIT', 'APPROVED', user.seller],
            ['EXPIRE', 'EXPIRED', user.seller],
        ]);
        await expect(decide(seller, q.revisionId, { action: 'PRESENT', expectedHash: hash }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_EXPIRED' } });
        // A new revision is the way on.
        const version = (await getCrmQuote(seller, q.quoteId)).quote.version;
        const { detail } = await reviseCrmQuote(seller, q.quoteId, { expectedVersion: version, commandId: randomUUID(), lines: packages() });
        expect(detail.current.status).toBe('DRAFT');
    });

    it('expires a revision waiting for approval rather than approving it', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const q = await newQuote(seller, packages('30'));
        await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        await expireRevision(q.revisionId, '2026-02-01');
        await expect(decide(manager, q.revisionId, { action: 'APPROVE', expectedHash: await hashOf(q.revisionId) }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_EXPIRED' } });
        expect((await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: q.revisionId } })).status).toBe('EXPIRED');
    });
});

describe('commands', () => {
    it('replays the same command and refuses the id for anything else', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages());
        const commandId = randomUUID();
        const first = await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash, commandId, note: 'Ready.' });
        const again = await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash, commandId, note: 'Ready.' });
        expect(again.replayed).toBe(true);
        expect(again.decision.id).toBe(first.decision.id);
        expect(await prisma.crmQuoteDecision.count({ where: { revisionId: q.revisionId } })).toBe(1);

        await expect(decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash, commandId, note: 'Changed.' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_COMMAND_REUSED' } });
        await expect(decide(seller, q.revisionId, { action: 'PRESENT', expectedHash: q.hash, commandId }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_COMMAND_REUSED' } });
        const manager = await ctxOf(T1, user.manager);
        await expect(decide(manager, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash, commandId, note: 'Ready.' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_QUOTE_COMMAND_REUSED' } });
        await expect(decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash, commandId: 'short' }))
            .rejects.toMatchObject({ status: 400 });
    });

    it('applies two identical concurrent commands once', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages());
        const commandId = randomUUID();
        const results = await Promise.all([1, 2].map(() => decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash, commandId })));
        expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
        expect(await prisma.crmQuoteDecision.count({ where: { revisionId: q.revisionId } })).toBe(1);
    });
});

describe('the database holds the rules', () => {
    async function base() {
        const seller = await ctxOf(T1, user.seller);
        return newQuote(seller, packages('20'));
    }
    const row = (q: { quoteId: string; revisionId: string; hash: string }, over: Record<string, unknown>) => ({
        tenantId: T1,
        quoteId: q.quoteId,
        revisionId: q.revisionId,
        decisionNumber: 1,
        action: 'SUBMIT' as const,
        fromStatus: 'DRAFT' as const,
        toStatus: 'PENDING_APPROVAL' as const,
        contentHash: q.hash,
        policyJson: { required: true },
        actorUserId: user.seller,
        commandId: `raw-${randomUUID()}`,
        commandFingerprint: 'raw',
        ...over,
    });

    it('refuses a decision on another hash, out of order or from the wrong status', async () => {
        const q = await base();
        await expect(prisma.crmQuoteDecision.create({ data: row(q, { contentHash: 'c'.repeat(64) }) })).rejects.toThrow(/CRM_QUOTE_DECISION_HASH/);
        await expect(prisma.crmQuoteDecision.create({ data: row(q, { decisionNumber: 2 }) })).rejects.toThrow(/CRM_QUOTE_DECISION_ORDER/);
        await expect(prisma.crmQuoteDecision.create({
            data: row(q, { action: 'PRESENT', fromStatus: 'APPROVED', toStatus: 'PRESENTED', policyJson: undefined }),
        })).rejects.toThrow(/CRM_QUOTE_DECISION_STATE/);
    });

    it('refuses a status move with no decision naming it', async () => {
        const q = await base();
        await expect(prisma.crmQuoteRevision.update({ where: { id: q.revisionId }, data: { status: 'APPROVED' } }))
            .rejects.toThrow(/CRM_QUOTE_DECISION_REQUIRED/);
        // A decision naming PENDING_APPROVAL does not admit APPROVED.
        await prisma.crmQuoteDecision.create({ data: row(q, {}) });
        await expect(prisma.crmQuoteRevision.update({ where: { id: q.revisionId }, data: { status: 'APPROVED' } }))
            .rejects.toThrow(/CRM_QUOTE_DECISION_REQUIRED/);
        await prisma.crmQuoteRevision.update({ where: { id: q.revisionId }, data: { status: 'PENDING_APPROVAL' } });
    });

    it('refuses an approval by the author or the deal\'s owner, and a changed decision', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await base();
        const submitted = await decide(seller, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash });
        const approve = row(q, { decisionNumber: 2, action: 'APPROVE', fromStatus: 'PENDING_APPROVAL', toStatus: 'APPROVED', policyJson: undefined });
        await expect(prisma.crmQuoteDecision.create({ data: approve })).rejects.toThrow(/CRM_QUOTE_SELF_APPROVAL/);
        await expect(prisma.crmQuoteDecision.create({ data: { ...approve, actorUserId: null } })).rejects.toThrow(/CrmQuoteDecision_shape|check constraint/i);
        await expect(prisma.crmQuoteDecision.update({ where: { id: submitted.decision.id }, data: { reasonCode: 'OTHER' } }))
            .rejects.toThrow(/CRM_QUOTE_DECISION_WRITTEN_ONCE/);
    });
});

describe('where CRM is not held', () => {
    it('answers not found in a workspace without CRM and in another workspace', async () => {
        const seller = await ctxOf(T1, user.seller);
        const q = await newQuote(seller, packages());
        const owner2 = await ctxOf(T2, user.owner2);
        await expect(decide(owner2, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash })).rejects.toMatchObject({ status: 404 });
        const owner3 = await ctxOf(T3, user.owner3);
        await expect(decide(owner3, q.revisionId, { action: 'SUBMIT', expectedHash: q.hash })).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmQuoteDecision.count({ where: { revisionId: q.revisionId } })).toBe(0);
    });
});
