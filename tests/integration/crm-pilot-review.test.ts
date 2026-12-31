/**
 * P13.H — CRM PILOT: HARDENING REVIEW (Inflect Business), against the real
 * database with row-level security live, the synthetic accounting book, the
 * simulated marketing sink and the test object store. No provider is
 * contacted and nothing leaves the process.
 *
 * The regression the phase names, "Restore causes duplicate outreach":
 * yesterday's database comes back while the providers remember a newer
 * history. The lost timeline handed off one finance entry by hand, issued
 * another through the book, stopped an address at the marketing sink and
 * erased a contact; and the restored environment has lost one stored offer's
 * object. The review attempts to disprove the release gate:
 *
 *   - Dispatch stays off (no event published, no handoff, no issue) until
 *     deletion, suppression and provider records reconcile.
 *   - A missing object fails the drill.
 *   - The restore time and the stored objects' checksums are recorded.
 *   - The first attempt, a retry and the recovery are compared, and the
 *     entry the lost timeline handed off is never handed off again.
 *   - A book invoice the restored database does not know keeps CRM held,
 *     however the connection is switched.
 *   - Another workspace, and a workspace without CRM, see none of it.
 *
 * Each defect it found is fixed in the same change and has its own case:
 * F1 the drill recorded no checksum, F2 switching a book's writes off hid a
 * lost invoice from the check, F3 a manifest could not name a hand-off of the
 * lost timeline, so the restored entry was handed off twice.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { afterTheStoreChanged } from '../helpers/changed-store';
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
import { getStorageProvider } from '@/lib/storage';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { holdCrmInvoiceIntent, offerCrmInvoiceIntents, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { checkCrmAccountingConnection, createCrmAccountingConnection, updateCrmAccountingConnection } from '@/app-layer/usecases/crm/accounting-connections';
import { setCrmAccountingLink } from '@/app-layer/usecases/crm/accounting-links';
import { issueCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-issue';
import { recordCrmSuppression } from '@/app-layer/usecases/crm/marketing-suppressions';
import { pushOwedOptOuts } from '@/app-layer/usecases/crm/marketing-optout-push';
import { recordCrmConsentWithdrawal } from '@/app-layer/usecases/crm/consent';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import { placeCrmRestoreHold, readCrmRestoreHold } from '@/app-layer/usecases/crm/restore-hold';
import { releaseCrmRestoreHold, runCrmRestoreChecks } from '@/app-layer/usecases/crm/restore-checks';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { parseCrmRestoreManifest, type CrmRestoreCheck } from '@/lib/crm/restore-hold';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cpilot-a-${SUITE}`;
const ORG_C = `cpilot-c-${SUITE}`;
const ORG_L = `cpilot-l-${SUITE}`;
/** CRM alone: EXPLICIT policy, CRM granted. The drill's workspace. */
const T1 = `cpilot-t1-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cpilot-t3-${SUITE}`;
/** A legacy workspace: CRM flagged but not granted. */
const T4 = `cpilot-t4-${SUITE}`;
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

/** Publish one workspace's outbox into a list, as the worker's queue would. */
async function publishOutbox(tenantId: string) {
    const out: Array<{ jobName: string; payload: ModuleEventJobPayload }> = [];
    await dispatchModuleOutbox(
        { tenantId },
        {
            isConsumer: async (jobName: string) => executorRegistry.has(jobName),
            publish: async (jobName: string, payload: ModuleEventJobPayload) => {
                out.push({ jobName, payload });
            },
        },
    );
    return out;
}

// ─── Yesterday's backup, and its restore, for CRM's tables ──────────────────

/**
 * Tables whose rows written after the backup a restore takes away. The
 * providers' own tables (the synthetic book, the sink) and the object store
 * are not restored: they remember the lost timeline.
 */
const RESTORED_TABLES = [
    'CrmInvoiceHandoffRow',
    'CrmInvoiceHandoffBatch',
    'CrmInvoiceLink',
    'CrmInvoiceAttempt',
    'CrmInvoiceIntentEvent',
    'CrmSuppression',
    'CrmConsentEvent',
    'ModuleOutboxEvent',
    'CrmTimelineEvent',
] as const;

async function backup(tenantId: string) {
    const ids: Record<string, string[]> = {};
    for (const table of RESTORED_TABLES) {
        ids[table] = (await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "${table}" WHERE "tenantId" = $1`, tenantId)).map((r) => r.id);
    }
    const intents = await prisma.crmInvoiceIntent.findMany({
        where: { tenantId },
        select: { id: true, status: true, version: true, issuer: true, issuerLockedAt: true, issuerConnectionId: true, holdReasonCode: true },
    });
    const state = await prisma.crmMarketingDispatchState.findFirst({ where: { tenantId } });
    return { ids, intents, state, at: new Date() };
}

/** Put CRM's rows back as they stood at the backup, as restoring the database would; the triggers do not run. */
async function restore(tenantId: string, b: Awaited<ReturnType<typeof backup>>): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of RESTORED_TABLES) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1 AND NOT ("id" = ANY($2::text[]))`, tenantId, b.ids[table]);
        }
        for (const i of b.intents) {
            const { id, ...data } = i;
            await tx.crmInvoiceIntent.updateMany({ where: { id }, data });
        }
        // CRM's read of the sink goes back with the database; the sink does not.
        if (b.state) {
            await tx.crmMarketingDispatchState.updateMany({
                where: { tenantId },
                data: { feedCursor: b.state.feedCursor, lastSyncedAt: b.state.lastSyncedAt, holdCode: b.state.holdCode, heldAt: b.state.heldAt, version: b.state.version },
            });
        } else {
            await tx.crmMarketingDispatchState.deleteMany({ where: { tenantId } });
        }
    });
}

const byKind = (checks: readonly CrmRestoreCheck[] | null | undefined) => Object.fromEntries((checks ?? []).map((c) => [c.kind, c]));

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
        const email = `cpilot-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CPILOT ${k}` } })).id;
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
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Restore drill', amount: '1200' })).deal.id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.moduleDispatchHold.deleteMany(inTenants);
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

describe('Restore causes duplicate outreach', () => {
    it('keeps dispatch off until deletions, suppressions and provider records reconcile; a missing object fails the drill; times and checksums are recorded', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);

        // ── Yesterday: a contact, a queued finance entry with its stored offer.
        const erased = await createCrmPerson(seller, { fullName: 'Дора Синтетична', email: customer('dora'), accountId: fixture.accountId });
        await createCrmPerson(seller, { fullName: 'Борис Синтетичен', email: customer('boris'), accountId: fixture.accountId });
        const handed = await queued();
        const document = await prisma.crmQuoteDocument.findFirstOrThrow({
            where: { tenantId: T1, revisionId: handed.revisionId },
            select: { id: true, sha256: true, fileRecord: { select: { pathKey: true } } },
        });
        const yesterday = await backup(T1);
        const objectBytes = await new Promise<Buffer>((resolve, reject) => {
            const chunks: Buffer[] = [];
            getStorageProvider()
                .readStream(document.fileRecord.pathKey)
                .on('data', (c: Buffer) => chunks.push(c))
                .on('end', () => resolve(Buffer.concat(chunks)))
                .on('error', reject);
        });

        // ── The lost timeline: the entry handed off by hand, an address
        // stopped and told to the sink, and the offer's object lost from the
        // store. A contact was erased too: the restore brings it back, and
        // its id is in the incident record (the manifest below).
        const handoff = await previewAndCommitHandoff(manager, { intentIds: [handed.id], commandId: command() });
        expect(handoff.batch.instructionCount).toBe(1);
        await recordCrmSuppression(manager, { channel: 'EMAIL', address: customer('boris'), code: 'REQUESTED' });
        expect((await pushOwedOptOuts(manager)).pushed).toBeGreaterThanOrEqual(1);
        await getStorageProvider().delete(document.fileRecord.pathKey);

        // ── The restore: yesterday's rows come back; the sink and the store do not.
        await restore(T1, yesterday);
        expect(await prisma.crmInvoiceIntent.findUniqueOrThrow({ where: { id: handed.id } })).toMatchObject({ status: 'QUEUED' });
        expect(await prisma.crmSuppression.count({ where: { tenantId: T1 } })).toBe(0);

        const manifest = {
            contract: 'crm-restore-manifest/1',
            deleted: { people: [erased.id] },
            suppressed: [{ channel: 'EMAIL', contactHash: crmEmailHash(customer('boris')) }],
            handedOff: [handed.id],
        };
        const restoreStarted = Date.now();
        const placed = await placeCrmRestoreHold({ tenantSlug: T1, restoredFromAt: yesterday.at, manifest });
        expect(placed.manifest).toMatchObject({ deletedPeople: 1, suppressed: 1, handedOff: 1 });

        // ── First attempt: nothing leaves.
        await recordCrmConsentWithdrawal(manager, { channel: 'EMAIL', value: customer('erin'), purposeKey: '*', code: 'UNSUBSCRIBED' });
        expect(await publishOutbox(T1)).toEqual([]);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: T1, publishedAt: null, heldBackAt: null } })).toBeGreaterThan(0);
        await expect(previewAndCommitHandoff(manager, { intentIds: [handed.id], commandId: command() })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'MODULE_DISPATCH_HELD' },
        });
        const first = byKind((await runCrmRestoreChecks(manager)).hold?.lastChecks);
        expect(first.DELETIONS).toMatchObject({ passed: false, codes: ['DELETED_RECORD_PRESENT'], ids: [erased.id] });
        // The sink's newer history is read back before the suppression is judged.
        expect(first.SUPPRESSIONS).toMatchObject({ passed: true, counts: { missing: 0 } });
        expect(first.SUPPRESSIONS.counts.replayedStops).toBeGreaterThanOrEqual(1);
        expect(first.PROVIDER_RECORDS).toMatchObject({ passed: false, codes: ['HANDED_OFF_ENTRY_QUEUED'], ids: [handed.id] });
        expect(first.OBJECTS).toMatchObject({ passed: false, codes: ['OBJECT_MISSING'], ids: [document.id] });
        const held = await readCrmRestoreHold(manager);
        await expect(releaseCrmRestoreHold(manager, { expectedVersion: held.hold!.version })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_RESTORE_CHECKS_FAILED' },
        });

        // ── Retry: the same answer, and still nothing leaves.
        const again = await readCrmRestoreHold(manager);
        await expect(releaseCrmRestoreHold(manager, { expectedVersion: again.hold!.version })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_RESTORE_CHECKS_FAILED' },
        });
        const retried = byKind((await readCrmRestoreHold(manager)).hold?.lastChecks);
        expect(Object.values(retried).map((c) => [c.kind, c.codes])).toEqual(Object.values(first).map((c) => [c.kind, c.codes]));
        expect(await publishOutbox(T1)).toEqual([]);

        // ── Recovery: the erasure is applied again, finance holds the entry
        // the lost timeline handed off, and the object is put back from the
        // off-site copy.
        await prisma.crmAccountPerson.deleteMany({ where: { tenantId: T1, personId: erased.id } });
        await prisma.crmPerson.deleteMany({ where: { tenantId: T1, id: erased.id } });
        await holdCrmInvoiceIntent(manager, handed.id, { reasonCode: 'DUPLICATE', expectedVersion: handed.version, commandId: command() });
        await getStorageProvider().write(document.fileRecord.pathKey, objectBytes);

        const before = await readCrmRestoreHold(manager);
        // The stored offer is found where its record says it is, whatever store is configured now.
        const released = await afterTheStoreChanged(() => releaseCrmRestoreHold(manager, { expectedVersion: before.hold!.version }));
        expect(released).toMatchObject({ held: false });
        const recoveredMs = Date.now() - restoreStarted;

        // Times and checksums are on the record: the restore point, the hold,
        // the release, and a digest of every object checked, which equals the
        // one computed from the stored checksums.
        const row = await prisma.moduleDispatchHold.findUniqueOrThrow({ where: { id: placed.holdId } });
        expect(row.restoredFromAt.toISOString()).toBe(yesterday.at.toISOString());
        expect(row.releasedAt!.getTime()).toBeGreaterThanOrEqual(row.heldAt.getTime());
        expect(row.releasedAt!.getTime() - row.heldAt.getTime()).toBeLessThanOrEqual(recoveredMs + 1_000);
        const objects = byKind(row.lastChecksJson as unknown as CrmRestoreCheck[]).OBJECTS;
        expect(objects).toMatchObject({ passed: true, counts: { checked: 1, missing: 0, altered: 0 } });
        expect(objects.digest).toMatch(/^[0-9a-f]{64}$/);
        const { createHash } = await import('crypto');
        expect(objects.digest).toBe(createHash('sha256').update(`${document.id}:${document.sha256}\n`).digest('hex'));

        // The events kept back go out once, and the entry is not handed off twice.
        const out = await publishOutbox(T1);
        expect(out.length).toBeGreaterThan(0);
        expect(await publishOutbox(T1)).toEqual([]);
        await expect(previewAndCommitHandoff(manager, { intentIds: [handed.id], commandId: command() })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_HANDOFF_EMPTY' },
        });
        expect(await prisma.crmInvoiceHandoffRow.count({ where: { tenantId: T1, intentId: handed.id } })).toBe(0);
    });

    it('F3: a manifest naming a hand-off of the lost timeline holds CRM while that entry is still queued', async () => {
        expect(parseCrmRestoreManifest({ contract: 'crm-restore-manifest/1', handedOff: ['ent_1', 'ent_1'] }).handedOff).toEqual(['ent_1']);
        expect(() => parseCrmRestoreManifest({ contract: 'crm-restore-manifest/1', handedOff: ['not an id'] })).toThrow(/HANDED_OFF/);
    });
});

describe('a book invoice the restored database does not know', () => {
    it('F2: keeps CRM held however the connection is switched, and issues nothing', async () => {
        const manager = await ctxOf(T3, user.owner3);
        // T3 has its own drill: an entry issued through the book in the lost timeline.
        const seller = manager;
        const account = await createCrmAccount(seller, { name: 'Друг Синтетичен ООД' });
        const settings = await getCrmQuoteSettings(manager);
        await updateCrmQuoteSettings(manager, {
            expectedVersion: settings.version,
            seller: { legalName: 'Друг Продавач ЕООД', address: 'ул. Примерна 2, Пловдив', vatNumber: 'BG000000001' },
        });
        const productId = (await createCrmProduct(manager, { productName: 'Маси', unitLabel: 'бр.', unitPrice: '500', taxRatePercent: '20' })).id;
        const dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Lost invoice', amount: '600' })).deal.id;
        const { detail } = await createCrmQuote(seller, { dealId, lines: [{ productId, quantity: '1' }] });
        for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) await decide(seller, detail.current.id, action, detail.current.contentHash);
        const intent = (await offerCrmInvoiceIntents(seller, { revisionIds: [detail.current.id] })).rows[0].intent!;
        const created = await createCrmAccountingConnection(manager, { provider: 'FIXTURE', connectionLabel: `Book ${SUITE} T3` });
        const checked = await checkCrmAccountingConnection(manager, created.id, { expectedVersion: created.version });
        const on = await updateCrmAccountingConnection(manager, created.id, { expectedVersion: checked.version, writesEnabled: true });
        await setCrmAccountingLink(manager, created.id, {
            kind: 'CUSTOMER',
            localId: account.id,
            externalId: String(fixtureCompany(created.id).customers[0].id),
            expectedLinkId: null,
            commandId: command(),
        });
        const yesterday = await backup(T3);
        const issued = await issueCrmInvoiceIntent(manager, intent.id, { connectionId: created.id, expectedVersion: intent.version, commandId: command() });
        expect(issued.attempt.state).toBe('ACCEPTED');
        await restore(T3, yesterday);
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: T3 } })).toBe(0);
        expect(await prisma.crmAccountingFixtureInvoice.count({ where: { tenantId: T3, connectionId: created.id } })).toBe(1);

        await placeCrmRestoreHold({ tenantSlug: T3, restoredFromAt: yesterday.at, manifest: { contract: 'crm-restore-manifest/1' } });
        const first = byKind((await runCrmRestoreChecks(manager)).hold?.lastChecks);
        expect(first.PROVIDER_RECORDS).toMatchObject({ passed: false, codes: ['BOOK_TAG_UNRECORDED'], ids: [created.id] });

        // Switching the book's writes off must not hide the invoice it holds.
        await updateCrmAccountingConnection(manager, created.id, { expectedVersion: on.version, writesEnabled: false });
        const after = byKind((await runCrmRestoreChecks(manager)).hold?.lastChecks);
        expect(after.PROVIDER_RECORDS).toMatchObject({ passed: false, codes: ['BOOK_TAG_UNRECORDED'], ids: [created.id] });
        const hold = await readCrmRestoreHold(manager);
        await expect(releaseCrmRestoreHold(manager, { expectedVersion: hold.hold!.version })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_RESTORE_CHECKS_FAILED' },
        });
        // Nothing issues a second invoice while held.
        await expect(
            issueCrmInvoiceIntent(manager, intent.id, { connectionId: created.id, expectedVersion: intent.version, commandId: command() }),
        ).rejects.toMatchObject({ status: 409 });
        expect(await prisma.crmAccountingFixtureInvoice.count({ where: { tenantId: T3, connectionId: created.id } })).toBe(1);
        // The drill workspace's hold is not this one's.
        expect((await readCrmRestoreHold(await ctxOf(T1, user.manager))).held).toBe(false);
    });

    it('a workspace without CRM reaches no restore hold', async () => {
        await expect(readCrmRestoreHold(await ctxOf(T4, user.owner4))).rejects.toMatchObject({ status: 404 });
    });
});
