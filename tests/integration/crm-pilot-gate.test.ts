/**
 * P13.3 — CRM PILOT EXPANSION GATE (Inflect Business), against the real
 * database with row-level security live and the synthetic book.
 *
 * CRM is piloted in a workspace holding CRM alone (ERP, GRC and Audit off)
 * and expands only after 24 hours with support and recovery evidence. The
 * gate (`readCrmPilotGate`, read by `scripts/crm-pilot-gate.ts`) passes only
 * on the facts the database can prove, and always lists what a person must
 * attest. Each fact it reads is shown to fail it once: the pilot's age, a
 * restore hold, a duplicate financial effect, a live optional channel, and a
 * workspace without CRM. Reading it changes nothing, in the pilot or in the
 * legacy workspace.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';

/** The synthetic company answers; a real provider stays unreachable. */
jest.mock('@/lib/crm/accounting/resolve', () => {
    const { nulaAdapter, unreachableTransport } = jest.requireActual('@/lib/crm/accounting/nula');
    const { fixtureTransport } = jest.requireActual('@/lib/crm/accounting/fixture');
    return {
        accountingAdapterFor: (connection: { id: string; provider: string }, options: { book?: unknown } = {}) =>
            nulaAdapter(connection.provider === 'FIXTURE' ? fixtureTransport(connection.id, { book: options.book, faults: {} }) : unreachableTransport),
    };
});

import { fixtureCompany } from '@/lib/crm/accounting/fixture';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { checkCrmAccountingConnection, createCrmAccountingConnection, updateCrmAccountingConnection } from '@/app-layer/usecases/crm/accounting-connections';
import { setCrmAccountingLink } from '@/app-layer/usecases/crm/accounting-links';
import { issueCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-issue';
import { offerCrmInvoiceIntents, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { createCrmChannelConnection, revokeCrmChannelConnection } from '@/app-layer/usecases/crm/channel-connections';
import { placeCrmRestoreHold } from '@/app-layer/usecases/crm/restore-hold';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { readCrmPilotGate } from '@/app-layer/usecases/crm/pilot-gate';
import { CRM_PILOT_ATTESTATIONS } from '@/lib/crm/pilot-gate';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cpgate-a-${SUITE}`;
const ORG_C = `cpgate-c-${SUITE}`;
const ORG_L = `cpgate-l-${SUITE}`;
/** CRM alone: EXPLICIT policy, CRM granted. The pilot workspace. */
const T1 = `cpgate-t1-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cpgate-t3-${SUITE}`;
/** A legacy workspace: CRM flagged but not granted. */
const T4 = `cpgate-t4-${SUITE}`;
const TENANTS = [T1, T3, T4];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'owner3' | 'owner4', string> = { owner: '', manager: '', seller: '', owner3: '', owner4: '' };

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

const customer = (name: string) => `${name}@client-${SUITE}.example.test`;
const command = () => `cmd-${randomUUID()}`;
const fixture = { productId: '', accountId: '', dealId: '' };

function decide(ctx: RequestContext, revisionId: string, action: 'SUBMIT' | 'PRESENT' | 'ACCEPT', hash: string) {
    return decideCrmQuoteRevision(ctx, revisionId, {
        action,
        expectedHash: hash,
        commandId: randomUUID(),
        ...(action === 'ACCEPT'
            ? {
                acceptance: {
                    method: 'SIGNED_DOCUMENT' as const,
                    customerAcceptedAt: new Date().toISOString(),
                    signatoryName: 'Синтетичен Подписал',
                    reference: 'PO-SYNTH-1',
                },
            }
            : {}),
    });
}

/** A queued finance entry for a fresh accepted quote; its offer PDF is stored. */
async function queued(): Promise<CrmInvoiceIntentView> {
    const seller = await ctxOf(T1, user.seller);
    const { detail } = await createCrmQuote(seller, { dealId: fixture.dealId, lines: [{ productId: fixture.productId, quantity: '1' }] });
    const q = { revisionId: detail.current.id, hash: detail.current.contentHash };
    await decide(seller, q.revisionId, 'SUBMIT', q.hash);
    await decide(seller, q.revisionId, 'PRESENT', q.hash);
    await decide(seller, q.revisionId, 'ACCEPT', q.hash);
    const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
    expect(rows[0].outcome).toBe('CREATED');
    return rows[0].intent!;
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    await prisma.tenant.create({ data: { id: T4, name: T4, slug: T4, organizationId: orgId[ORG_L] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cpgate-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CPGATE ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
            { tenantId: T4, userId: user.owner4, role: Role.OWNER },
        ],
    });

    const manager = await ctxOf(T1, user.manager);
    const settings = await getCrmQuoteSettings(manager);
    await updateCrmQuoteSettings(manager, {
        expectedVersion: settings.version,
        seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
    });
    fixture.productId = (await createCrmProduct(manager, { productName: 'Обзавеждане', unitLabel: 'бр.', unitPrice: '1000', taxRatePercent: '20' })).id;
    const seller = await ctxOf(T1, user.seller);
    const account = await createCrmAccount(seller, { name: 'Пример Ресторант ООД' });
    fixture.accountId = account.id;
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Pilot gate', amount: '1200' })).deal.id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.moduleDispatchHold.deleteMany(inTenants);
    await prisma.crmChannelConnection.deleteMany(inTenants);
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceLink.deleteMany(inTenants);
    await prisma.crmInvoiceAttempt.deleteMany(inTenants);
    await prisma.crmAccountingFixtureInvoice.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffRow.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffBatch.deleteMany(inTenants);
    await prisma.crmInvoiceIntent.deleteMany(inTenants);
    await prisma.crmAccountingCustomerLink.deleteMany(inTenants);
    await prisma.crmAccountingItemLink.deleteMany(inTenants);
    await prisma.crmAccountingConnection.deleteMany(inTenants);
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
    await prisma.crmMarketingSinkEvent.deleteMany(inTenants);
    await prisma.crmMarketingSinkMessage.deleteMany(inTenants);
    await prisma.crmMarketingSinkEntry.deleteMany(inTenants);
    await prisma.crmMarketingSinkAccount.deleteMany(inTenants);
    await prisma.crmMarketingDispatchState.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmSuppression.deleteMany(inTenants);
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


const HOUR = 3_600_000;

async function gateOf(tenantId: string, startedHoursAgo: number, now = new Date()) {
    const ctx = await buildTenantSystemJobContext({ tenantId, tenantSlug: tenantId, job: 'crm-pilot-gate' });
    return readCrmPilotGate(ctx, new Date(now.getTime() - startedHoursAgo * HOUR), now);
}

describe('the CRM pilot expansion gate', () => {
    it('passes on a clean pilot after 24 hours, fails on each fact it reads, and lists what a person must attest', async () => {
        const manager = await ctxOf(T1, user.manager);
        const legacyBefore = await ctxOf(T4, user.owner4);

        const clean = await gateOf(T1, 25);
        expect(clean).toMatchObject({ ready: true, codes: [], pilotHours: 25 });
        expect(clean.attestationsRequired).toEqual([...CRM_PILOT_ATTESTATIONS]);
        expect((await gateOf(T1, 23)).codes).toEqual(['PILOT_UNDER_24_HOURS']);
        expect((await gateOf(T1, -1)).codes).toEqual(['PILOT_START_INVALID']);

        // A workspace without CRM never passes, and reading it changes nothing there.
        expect((await gateOf(T4, 48)).codes).toEqual(['CRM_NOT_HELD']);
        expect((await ctxOf(T4, user.owner4)).heldModules).toEqual(legacyBefore.heldModules);

        // One entry handed off and another issued through the book: one effect each, still clean.
        const handed = await queued();
        await previewAndCommitHandoff(manager, { intentIds: [handed.id], commandId: command() });
        const issued = await queued();
        const created = await createCrmAccountingConnection(manager, { provider: 'FIXTURE', connectionLabel: `Book ${SUITE}` });
        const checked = await checkCrmAccountingConnection(manager, created.id, { expectedVersion: created.version });
        await updateCrmAccountingConnection(manager, created.id, { expectedVersion: checked.version, writesEnabled: true });
        await setCrmAccountingLink(manager, created.id, {
            kind: 'CUSTOMER',
            localId: fixture.accountId,
            externalId: String(fixtureCompany(created.id).customers[0].id),
            expectedLinkId: null,
            commandId: command(),
        });
        const result = await issueCrmInvoiceIntent(manager, issued.id, { connectionId: created.id, expectedVersion: issued.version, commandId: command() });
        expect(result.attempt.state).toBe('ACCEPTED');
        expect(await gateOf(T1, 25)).toMatchObject({ ready: true, facts: { duplicateFinancialEffects: 0 } });

        // The handed-off entry also issued through the book (written past the
        // product's guards, as only a defect could): the gate fails.
        const copy = `dup${SUITE}`;
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`CREATE TEMP TABLE "p13dup" ON COMMIT DROP AS SELECT * FROM "CrmInvoiceAttempt" WHERE "id" = $1`, result.attempt.id);
            await tx.$executeRawUnsafe(
                `UPDATE "p13dup" SET "id" = $1, "intentId" = $2, "attemptReference" = 'inflect:' || $1, "commandId" = $3`,
                copy,
                handed.id,
                `cmd-${copy}`,
            );
            await tx.$executeRawUnsafe(`INSERT INTO "CrmInvoiceAttempt" SELECT * FROM "p13dup"`);
        });
        const duplicated = await gateOf(T1, 25);
        expect(duplicated).toMatchObject({ ready: false, codes: ['DUPLICATE_FINANCIAL_EFFECT'], facts: { duplicateFinancialEffects: 1 } });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceAttempt" WHERE "id" = $1`, copy);
        });
        expect((await gateOf(T1, 25)).ready).toBe(true);

        // An optional channel connected before its own gate: the gate fails.
        const box = await createCrmChannelConnection(manager, {
            kind: 'MAILBOX',
            provider: 'SYNTHETIC',
            connectionLabel: `Pilot ${SUITE}`,
            channelAddress: `desk@sales-${SUITE}.example.test`,
        });
        expect((await gateOf(T1, 25)).codes).toEqual(['OPTIONAL_CHANNEL_LIVE']);
        await revokeCrmChannelConnection(manager, box.id, { expectedVersion: box.version });
        expect((await gateOf(T1, 25)).ready).toBe(true);

        // A restore hold open: the gate fails, whatever else holds.
        await placeCrmRestoreHold({ tenantSlug: T1, restoredFromAt: new Date(Date.now() - HOUR), manifest: { contract: 'crm-restore-manifest/1' } });
        expect((await gateOf(T1, 25)).codes).toContain('RESTORE_HOLD_OPEN');
    });
});
