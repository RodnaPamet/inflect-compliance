/**
 * P07.1 — CRM: THE HANDOFF TO EXTERNAL BOOKS (Inflect Business), against the
 * real database with row-level security live and the local storage provider.
 *
 * The rules this part carries: two accepted quotes worth €7,900 and €12,600
 * become exactly two instructions totalling €20,500 and a third, pending
 * quote never reaches the handoff; the same command again, a second command
 * and two finance reviewers at once make no further instruction; an entry
 * held, handed off, linked, in review, no longer reconciled or out of sight
 * is listed with its reason and left out, and one that no longer reconciles
 * stays visible and blocked; the handoff fixes each instruction's issuer for
 * good and is written once; its CSV carries what the customer accepted and is
 * refused when an accepted revision no longer checks out; finance attaches the
 * invoice an entry became by hand, folded so the same number is the same
 * reference, and a different number, or one another entry names, never
 * replaces anything but waits for a decision; the database refuses a handoff
 * that skips its batch, a changed issuer, a reference on an entry not handed
 * off and a rewritten reference; and a workspace without CRM, or another
 * workspace, sees and changes nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { sha256Of } from '@/app-layer/usecases/crm/invoice-intents';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import {
    getCrmInvoiceIntent,
    holdCrmInvoiceIntent,
    offerCrmInvoiceIntents,
    releaseCrmInvoiceIntent,
    type CrmInvoiceIntentView,
} from '@/app-layer/usecases/crm/invoice-intents';
import {
    CRM_INVOICE_HANDOFF_CSV_HEADER,
    commitCrmInvoiceHandoff,
    downloadCrmInvoiceHandoff,
    getCrmInvoiceHandoff,
    listCrmInvoiceHandoffs,
    previewCrmInvoiceHandoff,
} from '@/app-layer/usecases/crm/invoice-handoffs';
import { decideCrmInvoiceReview, recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqhof-a-${SUITE}`;
const ORG_B = `cqhof-b-${SUITE}`;
const ORG_C = `cqhof-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqhof-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqhof-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqhof-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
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
    /** €6,583.33 net at 20%: €7,900.00 gross. */
    kitchenId: '',
    /** €10,500 net at 20%: €12,600 gross. */
    officeId: '',
    /** The same kitchen in the other workspace's price list. */
    foreignKitchenId: '',
    dealId: '',
    foreignDealId: '',
};

const command = () => `cmd-${randomUUID()}`;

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
                    signatoryName: 'Maria Customerova',
                    reference: 'PO-2026-0042',
                },
            }
            : {}),
    });
}

/** A quote approved by its own submission, not yet accepted: pending the customer. */
async function approvedQuote(ctx: RequestContext, productId = fixture.kitchenId, dealId = fixture.dealId) {
    const { detail } = await createCrmQuote(ctx, { dealId, lines: [{ productId, quantity: '1' }] });
    const q = { quoteId: detail.quote.id, revisionId: detail.current.id, hash: detail.current.contentHash };
    const { revision } = await decide(ctx, q.revisionId, 'SUBMIT', q.hash);
    expect(revision.status).toBe('APPROVED');
    return q;
}

/** A quote the customer accepted, presented in person first. */
async function acceptedQuote(ctx: RequestContext, productId = fixture.kitchenId, dealId = fixture.dealId) {
    const q = await approvedQuote(ctx, productId, dealId);
    await decide(ctx, q.revisionId, 'PRESENT', q.hash);
    const { revision } = await decide(ctx, q.revisionId, 'ACCEPT', q.hash);
    expect(revision.status).toBe('ACCEPTED');
    return q;
}

/** A queued finance entry for a fresh accepted quote. */
async function queued(seller: RequestContext, productId = fixture.kitchenId, dealId = fixture.dealId): Promise<CrmInvoiceIntentView> {
    const q = await acceptedQuote(seller, productId, dealId);
    const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId] });
    expect(rows[0].outcome).toBe('CREATED');
    return rows[0].intent!;
}

/** Fresh entries handed off together in one handoff. */
async function handedOff(seller: RequestContext, finance: RequestContext, n: number): Promise<CrmInvoiceIntentView[]> {
    const intents: CrmInvoiceIntentView[] = [];
    for (let i = 0; i < n; i++) intents.push(await queued(seller));
    const { rows } = await previewAndCommitHandoff(finance, { intentIds: intents.map((i) => i.id), commandId: command() });
    expect(rows.every((r) => r.outcome === 'INCLUDED')).toBe(true);
    return Promise.all(intents.map(async (i) => (await getCrmInvoiceIntent(finance, i.id)).intent));
}

const reference = (externalIssuer: string, externalReference: string, expectedVersion: number, extra: Record<string, unknown> = {}) => ({
    externalIssuer,
    externalReference,
    sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
    expectedVersion,
    commandId: command(),
    ...extra,
});

/** Make a stored offer PDF disagree with its finance entry, for the length of `fn`. */
async function withAlteredDocument<T>(intent: CrmInvoiceIntentView, fn: () => Promise<T>): Promise<T> {
    const doc = await prisma.crmQuoteDocument.findUniqueOrThrow({ where: { id: intent.documents[0].documentId }, select: { fileRecordId: true } });
    const file = await prisma.fileRecord.findUniqueOrThrow({ where: { id: doc.fileRecordId }, select: { sha256: true } });
    await prisma.fileRecord.update({ where: { id: doc.fileRecordId }, data: { sha256: 'f'.repeat(64) } });
    try {
        return await fn();
    } finally {
        await prisma.fileRecord.update({ where: { id: doc.fileRecordId }, data: { sha256: file.sha256 } });
    }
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
        const email = `cqhof-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQHOF ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });

    for (const [tenantId, who] of [[T1, user.manager], [T3, user.owner3]] as const) {
        const manager = await ctxOf(tenantId, who);
        const settings = await getCrmQuoteSettings(manager);
        await updateCrmQuoteSettings(manager, {
            expectedVersion: settings.version,
            seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
        });
        const kitchen = (await createCrmProduct(manager, {
            productName: 'Кухня по поръчка',
            unitLabel: 'бр.',
            unitPrice: '6583.33',
            taxRatePercent: '20',
        })).id;
        if (tenantId === T1) {
            fixture.kitchenId = kitchen;
            fixture.officeId = (await createCrmProduct(manager, {
                productName: 'Офис обзавеждане',
                unitLabel: 'бр.',
                unitPrice: '10500',
                taxRatePercent: '20',
            })).id;
        } else {
            fixture.foreignKitchenId = kitchen;
        }
    }

    const seller = await ctxOf(T1, user.seller);
    const account = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Fit-out', amount: '20500' })).deal.id;
    const foreign = await ctxOf(T3, user.owner3);
    const foreignAccount = await createCrmAccount(foreign, { name: 'Foreign Buyer Ltd' });
    fixture.foreignDealId = (await createCrmDeal(foreign, { accountId: foreignAccount.id, title: 'Foreign deal', amount: '7900' })).deal.id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceLink.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffRow.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffBatch.deleteMany(inTenants);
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


/** Reads the export's CSV: every cell quoted, `""` inside a quoted cell, rows on `\n`. */
function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
            else if (ch === '"') quoted = false;
            else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(cell); cell = ''; }
        else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else if (ch !== '\r') cell += ch;
    }
    row.push(cell);
    rows.push(row);
    return rows;
}

describe('the handoff', () => {
    it('release gate: €7,900 and €12,600 accepted make exactly two instructions totalling €20,500; a pending quote is excluded and replays add nothing', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const kitchen = await acceptedQuote(seller, fixture.kitchenId);
        const office = await acceptedQuote(seller, fixture.officeId);
        const pending = await approvedQuote(seller, fixture.kitchenId);

        const offer = await offerCrmInvoiceIntents(seller, {
            revisionIds: [kitchen.revisionId, office.revisionId, pending.revisionId],
            orderReferences: { [kitchen.revisionId]: '  ORD-77\t12  ' },
        });
        expect(offer.rows.map((r) => r.outcome)).toEqual(['CREATED', 'CREATED', 'EXCLUDED']);
        expect(offer.rows[2].exclusion?.code).toBe('NOT_ACCEPTED');
        const [first, second] = offer.rows.map((r) => r.intent!);
        expect(first.grossMinor).toBe(790000);
        expect(second.grossMinor).toBe(1260000);
        expect(first.orderReference).toBe('ORD-77 12');
        expect(first.issuer).toBeNull();

        const preview = await previewCrmInvoiceHandoff(finance, { intentIds: [first.id, second.id] });
        expect(preview.instructionCount).toBe(2);
        expect(preview.totals).toEqual([{ currency: 'EUR', count: 2, netMinor: 1708333, taxMinor: 341667, grossMinor: 2050000 }]);
        expect(preview.rows.map((r) => r.outcome)).toEqual(['INCLUDED', 'INCLUDED']);
        // A preview writes nothing.
        expect(await prisma.crmInvoiceHandoffRow.count({ where: { intentId: { in: [first.id, second.id] } } })).toBe(0);

        const commandId = command();
        const made = await commitCrmInvoiceHandoff(finance, { intentIds: [first.id, second.id], commandId, expectedContentHash: preview.contentHash });
        expect(made.replayed).toBe(false);
        expect(made.batch).toMatchObject({ issuer: 'MANUAL', contractVersion: 'crm-invoice-handoff/1', instructionCount: 2 });
        expect(made.batch.reference).toMatch(/^H-\d{4}$/);
        expect(made.batch.totals).toEqual(preview.totals);
        expect(made.batch.contentHash).toBe(preview.contentHash);
        // The hash finance confirmed covers every column of every row, so none can leave it unseen.
        const written = await prisma.crmInvoiceHandoffRow.findMany({
            where: { batchId: made.batch.id },
            orderBy: { position: 'asc' },
            select: {
                position: true, requestedId: true, intentId: true, outcome: true, exclusionCode: true, quoteNumber: true, revisionNumber: true,
                currency: true, netMinor: true, taxMinor: true, grossMinor: true, contentHash: true, orderReference: true,
            },
        });
        expect(sha256Of({ contractVersion: 'crm-invoice-handoff/1', issuer: 'MANUAL', rows: written })).toBe(made.batch.contentHash);
        expect(made.rows.map((r) => [r.outcome, r.grossMinor, r.orderReference])).toEqual([
            ['INCLUDED', 790000, 'ORD-77 12'],
            ['INCLUDED', 1260000, null],
        ]);
        for (const id of [first.id, second.id]) {
            const { intent, events, handoff, can } = await getCrmInvoiceIntent(finance, id);
            expect(intent).toMatchObject({ status: 'HANDED_OFF', issuer: 'MANUAL', version: 2 });
            expect(intent.issuerLockedAt).not.toBeNull();
            expect(events.map((e) => e.kind)).toEqual(['OFFERED', 'HANDED_OFF']);
            expect(events[1].batchId).toBe(made.batch.id);
            expect(handoff).toMatchObject({ batchId: made.batch.id, batchReference: made.batch.reference });
            expect(can).toMatchObject({ hold: false, recordReference: true, decideReview: false });
        }

        // The same command again answers the same handoff: the body the
        // screen sends again after a lost answer names the preview it was
        // confirmed against, which the queue no longer matches, and the
        // replay is answered before the preview is compared.
        const replay = await commitCrmInvoiceHandoff(finance, { intentIds: [first.id, second.id], commandId, expectedContentHash: preview.contentHash });
        expect(replay.replayed).toBe(true);
        expect(replay.batch.id).toBe(made.batch.id);
        const now = await previewCrmInvoiceHandoff(finance, { intentIds: [first.id, second.id] });
        expect(now.contentHash).not.toBe(preview.contentHash);
        expect((await commitCrmInvoiceHandoff(finance, { intentIds: [first.id, second.id], commandId, expectedContentHash: now.contentHash })).batch.id)
            .toBe(made.batch.id);
        // Another command over the same entries hands off nothing more.
        await expect(previewAndCommitHandoff(finance, { intentIds: [first.id, second.id], commandId: command() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_HANDOFF_EMPTY' } });
        // The command id is the first handoff's, for other entries or another person.
        await expect(previewAndCommitHandoff(finance, { intentIds: [first.id], commandId }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_HANDOFF_COMMAND_REUSED' } });
        await expect(previewAndCommitHandoff(await ctxOf(T1, user.owner), { intentIds: [first.id, second.id], commandId }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_HANDOFF_COMMAND_REUSED' } });

        expect(await prisma.crmInvoiceHandoffRow.count({ where: { intentId: { in: [first.id, second.id] }, outcome: 'INCLUDED' } })).toBe(2);
        expect(await prisma.crmInvoiceIntent.count({ where: { revisionId: pending.revisionId } })).toBe(0);
    });

    it('a handoff confirms the preview finance saw: an entry held after it refuses the commit, writes nothing, and the queue as it is now is shown', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const kitchen = await queued(seller, fixture.kitchenId);
        const office = await queued(seller, fixture.officeId);
        expect([kitchen.grossMinor, office.grossMinor]).toEqual([790000, 1260000]);
        const ids = [kitchen.id, office.id];

        const seen = await previewCrmInvoiceHandoff(finance, { intentIds: ids });
        expect(seen.totals).toEqual([expect.objectContaining({ currency: 'EUR', count: 2, grossMinor: 2050000 })]);
        // A seller holds the €12,600 entry before finance confirms.
        await holdCrmInvoiceIntent(seller, office.id, { reasonCode: 'PRICE_ERROR', expectedVersion: office.version, commandId: command() });

        const batchesBefore = await prisma.crmInvoiceHandoffBatch.count({ where: { tenantId: T1 } });
        const commandId = command();
        const refusal = await commitCrmInvoiceHandoff(finance, { intentIds: ids, commandId, expectedContentHash: seen.contentHash }).then(
            () => null,
            (err: unknown) => err as { status: number; details: { reason: string; preview: Awaited<ReturnType<typeof previewCrmInvoiceHandoff>> } },
        );
        expect(refusal).toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_HANDOFF_PREVIEW_CHANGED' } });
        const now = refusal!.details.preview;
        expect(now.contentHash).not.toBe(seen.contentHash);
        expect(now.instructionCount).toBe(1);
        expect(now.totals).toEqual([expect.objectContaining({ currency: 'EUR', count: 1, grossMinor: 790000 })]);
        expect(now.rows.map((r) => [r.requestedId, r.outcome, r.exclusion?.code ?? null])).toEqual([
            [kitchen.id, 'INCLUDED', null],
            [office.id, 'EXCLUDED', 'HELD'],
        ]);
        // The refused commit is the preview route's answer, to the byte.
        expect(now).toEqual(await previewCrmInvoiceHandoff(finance, { intentIds: ids }));
        // Nothing was written: no batch, no row, and both entries keep their status.
        expect(await prisma.crmInvoiceHandoffBatch.count({ where: { tenantId: T1 } })).toBe(batchesBefore);
        expect(await prisma.crmInvoiceHandoffBatch.count({ where: { tenantId: T1, commandId } })).toBe(0);
        expect(await prisma.crmInvoiceHandoffRow.count({ where: { intentId: { in: ids } } })).toBe(0);
        expect((await getCrmInvoiceIntent(finance, kitchen.id)).intent).toMatchObject({ status: 'QUEUED', issuer: null });
        expect((await getCrmInvoiceIntent(finance, office.id)).intent).toMatchObject({ status: 'HELD', issuer: null });

        // Confirming what is shown now hands off the €7,900 entry alone, under
        // the same command, which the refusal did not spend.
        const made = await commitCrmInvoiceHandoff(finance, { intentIds: ids, commandId, expectedContentHash: now.contentHash });
        expect(made.replayed).toBe(false);
        expect(made.batch).toMatchObject({ instructionCount: 1, contentHash: now.contentHash });
        expect(made.batch.totals).toEqual(now.totals);
        expect(made.rows.map((r) => [r.intentId, r.outcome, r.exclusionCode])).toEqual([
            [kitchen.id, 'INCLUDED', null],
            [office.id, 'EXCLUDED', 'HELD'],
        ]);
        expect((await getCrmInvoiceIntent(finance, office.id)).intent).toMatchObject({ status: 'HELD', issuer: null });
    });

    it('an entry released after the preview never joins the handoff silently', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const ready = await queued(seller);
        const held = await queued(seller);
        const hold = await holdCrmInvoiceIntent(seller, held.id, { reasonCode: 'PRICE_ERROR', expectedVersion: held.version, commandId: command() });
        const ids = [ready.id, held.id];

        const seen = await previewCrmInvoiceHandoff(finance, { intentIds: ids });
        expect(seen.instructionCount).toBe(1);
        // Released while the person looks at the preview that leaves it out.
        await releaseCrmInvoiceIntent(finance, held.id, { expectedVersion: hold.intent.version, commandId: command() });

        await expect(commitCrmInvoiceHandoff(finance, { intentIds: ids, commandId: command(), expectedContentHash: seen.contentHash })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_HANDOFF_PREVIEW_CHANGED', preview: { instructionCount: 2 } },
        });
        expect(await prisma.crmInvoiceHandoffRow.count({ where: { intentId: { in: ids } } })).toBe(0);
        // A commit that names no preview, or not a SHA-256, is refused before anything is read.
        for (const expectedContentHash of [undefined, '', 'A'.repeat(64), seen.contentHash.slice(1)]) {
            await expect(commitCrmInvoiceHandoff(finance, { intentIds: ids, commandId: command(), expectedContentHash } as never)).rejects.toMatchObject({
                status: 400,
                details: { reason: 'CRM_INVOICE_HANDOFF_PREVIEW_REQUIRED' },
            });
        }
        expect(await prisma.crmInvoiceHandoffRow.count({ where: { intentId: { in: ids } } })).toBe(0);
        expect((await previewAndCommitHandoff(finance, { intentIds: ids, commandId: command() })).batch.instructionCount).toBe(2);
    });

    it('lists every entry it leaves out with its reason; one that no longer reconciles stays visible and blocked', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const [handed, linked, reviewing] = await handedOff(seller, finance, 3);
        const l = await recordCrmInvoiceReference(finance, linked.id, reference('Microinvest', `INV-${SUITE}-L`, linked.version));
        expect(l.outcome).toBe('LINKED');
        const r1 = await recordCrmInvoiceReference(finance, reviewing.id, reference('Microinvest', `INV-${SUITE}-R1`, reviewing.version));
        const r2 = await recordCrmInvoiceReference(finance, reviewing.id, reference('Microinvest', `INV-${SUITE}-R2`, r1.intent.version));
        expect(r2.outcome).toBe('IN_REVIEW');
        const ready = await queued(seller);
        const held = await queued(seller);
        await holdCrmInvoiceIntent(seller, held.id, { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: command() });
        const drifted = await queued(seller);
        const foreign = await queued(await ctxOf(T3, user.owner3), fixture.foreignKitchenId, fixture.foreignDealId);
        const missing = randomUUID();

        const ids = [ready.id, held.id, handed.id, linked.id, reviewing.id, drifted.id, missing, foreign.id];
        await withAlteredDocument(drifted, async () => {
            const preview = await previewCrmInvoiceHandoff(finance, { intentIds: ids });
            expect(preview.rows.map((r) => [r.position, r.requestedId, r.outcome, r.exclusion?.code ?? null])).toEqual([
                [1, ready.id, 'INCLUDED', null],
                [2, held.id, 'EXCLUDED', 'HELD'],
                [3, handed.id, 'EXCLUDED', 'HANDED_OFF'],
                [4, linked.id, 'EXCLUDED', 'LINKED'],
                [5, reviewing.id, 'EXCLUDED', 'IN_REVIEW'],
                [6, drifted.id, 'EXCLUDED', 'NEEDS_REVIEW'],
                [7, missing, 'EXCLUDED', 'NOT_FOUND'],
                // Another workspace's entry is not named: not found, like any other id.
                [8, foreign.id, 'EXCLUDED', 'NOT_FOUND'],
            ]);
            expect(preview.rows[7].intent).toBeNull();
            expect(preview.instructionCount).toBe(1);

            // The entry that no longer reconciles is blocked on its own too.
            await expect(previewAndCommitHandoff(finance, { intentIds: [drifted.id], commandId: command() }))
                .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_HANDOFF_EMPTY', rows: [{ exclusion: 'NEEDS_REVIEW' }] } });

            const made = await commitCrmInvoiceHandoff(finance, { intentIds: ids, commandId: command(), expectedContentHash: preview.contentHash });
            expect(made.batch.instructionCount).toBe(1);
            expect(made.batch.contentHash).toBe(preview.contentHash);
            expect(made.rows.map((r) => [r.outcome, r.exclusionCode, r.intentId])).toEqual([
                ['INCLUDED', null, ready.id],
                ['EXCLUDED', 'HELD', held.id],
                ['EXCLUDED', 'HANDED_OFF', handed.id],
                ['EXCLUDED', 'LINKED', linked.id],
                ['EXCLUDED', 'IN_REVIEW', reviewing.id],
                ['EXCLUDED', 'NEEDS_REVIEW', drifted.id],
                ['EXCLUDED', 'NOT_FOUND', null],
                ['EXCLUDED', 'NOT_FOUND', null],
            ]);
        });
        expect((await getCrmInvoiceIntent(finance, drifted.id)).intent.status).toBe('QUEUED');
        expect((await getCrmInvoiceIntent(await ctxOf(T3, user.owner3), foreign.id)).intent.status).toBe('QUEUED');
        // Repaired, it is handed off like any other.
        expect((await previewAndCommitHandoff(finance, { intentIds: [drifted.id], commandId: command() })).batch.instructionCount).toBe(1);
    });

    it('two finance reviewers at once make one instruction per entry', async () => {
        const seller = await ctxOf(T1, user.seller);
        const a = await queued(seller);
        const b = await queued(seller);
        // Both looked at the queue before either confirmed.
        const manager = await ctxOf(T1, user.manager);
        const owner = await ctxOf(T1, user.owner);
        const seenByManager = await previewCrmInvoiceHandoff(manager, { intentIds: [a.id, b.id] });
        const seenByOwner = await previewCrmInvoiceHandoff(owner, { intentIds: [b.id, a.id] });
        const [one, two] = await Promise.allSettled([
            commitCrmInvoiceHandoff(manager, { intentIds: [a.id, b.id], commandId: command(), expectedContentHash: seenByManager.contentHash }),
            commitCrmInvoiceHandoff(owner, { intentIds: [b.id, a.id], commandId: command(), expectedContentHash: seenByOwner.contentHash }),
        ]);
        const fulfilled = [one, two].filter((r) => r.status === 'fulfilled');
        const rejected = [one, two].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        // The second finds its preview out of date and is shown the queue as it is.
        expect(rejected[0].reason).toMatchObject({
            status: 409,
            details: { reason: 'CRM_INVOICE_HANDOFF_PREVIEW_CHANGED', preview: { instructionCount: 0 } },
        });
        expect(await prisma.crmInvoiceHandoffRow.count({ where: { intentId: { in: [a.id, b.id] }, outcome: 'INCLUDED' } })).toBe(2);
    });

    it('the same command sent again while the first is still running answers its handoff', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const { id } = await queued(seller);
        const { contentHash } = await previewCrmInvoiceHandoff(finance, { intentIds: [id] });
        const body = { intentIds: [id], commandId: command(), expectedContentHash: contentHash };
        const answers = await Promise.all([commitCrmInvoiceHandoff(finance, body), commitCrmInvoiceHandoff(finance, body)]);
        expect(answers.map((a) => a.replayed).sort()).toEqual([false, true]);
        expect(answers[0].batch.id).toBe(answers[1].batch.id);
        expect(await prisma.crmInvoiceHandoffRow.count({ where: { intentId: id, outcome: 'INCLUDED' } })).toBe(1);
    });

    it('numbers handoffs per workspace, lists them newest first, and reads each as written', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const a = await previewAndCommitHandoff(finance, { intentIds: [(await queued(seller)).id], commandId: command() });
        const b = await previewAndCommitHandoff(finance, { intentIds: [(await queued(seller)).id], commandId: command() });
        expect(b.batch.batchNumber).toBe(a.batch.batchNumber + 1);

        const page1 = await listCrmInvoiceHandoffs(finance, { limit: 1 });
        expect(page1.items.map((i) => i.id)).toEqual([b.batch.id]);
        expect(page1.nextCursor).not.toBeNull();
        const page2 = await listCrmInvoiceHandoffs(finance, { limit: 1, cursor: page1.nextCursor });
        expect(page2.items.map((i) => i.id)).toEqual([a.batch.id]);
        await expect(listCrmInvoiceHandoffs(finance, { cursor: 'nonsense' })).rejects.toMatchObject({ status: 400 });

        const detail = await getCrmInvoiceHandoff(finance, a.batch.id);
        expect(detail).toEqual({ batch: a.batch, rows: a.rows });
        await expect(getCrmInvoiceHandoff(finance, randomUUID())).rejects.toMatchObject({ status: 404 });
        await expect(getCrmInvoiceHandoff(finance, 'not an id')).rejects.toMatchObject({ status: 404 });
    });

    it('downloads what the customer accepted, one row per line, and refuses a revision that no longer checks out', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const q = await acceptedQuote(seller, fixture.kitchenId);
        const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [q.revisionId], orderReferences: { [q.revisionId]: '=HYPERLINK("x")' } });
        const intent = rows[0].intent!;
        const made = await previewAndCommitHandoff(finance, { intentIds: [intent.id], commandId: command() });

        // The customer accepted at 00:30 on New Year's Day in Bulgaria, still 31 December in UTC.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.crmQuoteDecision.updateMany({ where: { revisionId: q.revisionId, action: 'ACCEPT' }, data: { customerAcceptedAt: new Date('2026-12-31T22:30:00Z') } });
        });

        const file = await downloadCrmInvoiceHandoff(finance, made.batch.id, { locale: 'en' });
        expect(file.filename).toBe(`invoice-handoff-${made.batch.reference}.csv`);
        expect(file.instructions).toBe(1);
        const [header, ...lines] = parseCsv(file.csv);
        expect(header).toEqual([...CRM_INVOICE_HANDOFF_CSV_HEADER]);
        expect(lines).toHaveLength(1);
        const cell = (name: string) => lines[0][CRM_INVOICE_HANDOFF_CSV_HEADER.indexOf(name as never)];
        expect([cell('handoff'), cell('instruction'), cell('quote'), cell('revision'), cell('line')])
            .toEqual([made.batch.reference, '1', made.rows[0].quoteReference, '1', '1']);
        expect([cell('line_net'), cell('line_tax'), cell('line_gross')]).toEqual(['6583.33', '1316.67', '7900.00']);
        expect([cell('instruction_net'), cell('instruction_tax'), cell('instruction_gross')]).toEqual(['6583.33', '1316.67', '7900.00']);
        expect(cell('content_hash')).toBe(intent.contentHash);
        expect(cell('customer_reference')).toBe('PO-2026-0042');
        expect(cell('accepted_on')).toBe('2027-01-01');
        // A formula in a cell is neutralised: the cell starts with an apostrophe.
        expect(cell('order_reference')).toBe(`'=HYPERLINK("x")`);
        // The Bulgarian file carries a byte-order mark for spreadsheet programs.
        expect((await downloadCrmInvoiceHandoff(finance, made.batch.id, { locale: 'bg' })).csv.charCodeAt(0)).toBe(0xfeff);

        const stored = await prisma.crmQuoteRevision.findUniqueOrThrow({ where: { id: q.revisionId }, select: { contentHash: true } });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "CrmQuoteRevision" SET "contentHash" = $1 WHERE "id" = $2`, 'e'.repeat(64), q.revisionId);
        });
        try {
            await expect(downloadCrmInvoiceHandoff(finance, made.batch.id, { locale: 'en' }))
                .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_HANDOFF_ALTERED', position: 1, intentId: intent.id } });
        } finally {
            await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(`UPDATE "CrmQuoteRevision" SET "contentHash" = $1 WHERE "id" = $2`, stored.contentHash, q.revisionId);
            });
        }
        expect((await downloadCrmInvoiceHandoff(finance, made.batch.id, { locale: 'en' })).instructions).toBe(1);
    });
});

describe('the invoice reference', () => {
    it('attaches the invoice a handed-off entry became; the same number again, folded, changes nothing', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const [intent] = await handedOff(seller, finance, 1);
        const first = reference('Microinvest Склад Pro', `0000${SUITE}-1234`, intent.version, { note: 'Issued in the books on Friday' });
        const linked = await recordCrmInvoiceReference(finance, intent.id, first);
        expect(linked).toMatchObject({ outcome: 'LINKED', replayed: false, intent: { status: 'LINKED', version: intent.version + 1 } });
        expect(linked.link).toMatchObject({ state: 'EFFECTIVE', externalIssuer: 'Microinvest Склад Pro', reviewReasonCode: null, note: 'Issued in the books on Friday' });
        expect(linked.event).toMatchObject({ kind: 'LINKED', fromStatus: 'HANDED_OFF', toStatus: 'LINKED', linkId: linked.link.id });

        // The same command again replays; another body under it is refused.
        expect(await recordCrmInvoiceReference(finance, intent.id, first)).toMatchObject({ outcome: 'LINKED', replayed: true, link: { id: linked.link.id } });
        await expect(recordCrmInvoiceReference(finance, intent.id, { ...first, externalReference: 'OTHER-1' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_INTENT_COMMAND_REUSED' } });

        // Case, spacing and separators fold: the same invoice.
        const same = await recordCrmInvoiceReference(finance, intent.id, reference('  microinvest склад PRO ', `0000${SUITE}/1234`, linked.intent.version));
        expect(same).toMatchObject({ outcome: 'UNCHANGED', event: null, link: { id: linked.link.id }, intent: { version: linked.intent.version } });

        // Stale, invalid and future values are refused.
        await expect(recordCrmInvoiceReference(finance, intent.id, reference('Microinvest', 'X-1', intent.version)))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        await expect(recordCrmInvoiceReference(finance, intent.id, reference('—', 'X-1', linked.intent.version)))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_ISSUER_INVALID' } });
        await expect(recordCrmInvoiceReference(finance, intent.id, reference('Microinvest', ' / ', linked.intent.version)))
            .rejects.toMatchObject({ status: 400 });
        await expect(recordCrmInvoiceReference(finance, intent.id, reference('Microinvest', 'X-1', linked.intent.version, { sourceTimestamp: 'yesterday' })))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_SOURCE_TIME' } });
        await expect(recordCrmInvoiceReference(finance, intent.id, reference('Microinvest', 'X-1', linked.intent.version, {
            sourceTimestamp: new Date(Date.now() + 3_600_000).toISOString(),
        }))).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_SOURCE_TIME_FUTURE' } });

        const detail = await getCrmInvoiceIntent(finance, intent.id);
        expect(detail.links.map((x) => x.id)).toEqual([linked.link.id]);
        expect(detail.can).toMatchObject({ recordReference: true, decideReview: false });
    });

    it('names an invoice only for an entry already handed off, and only for finance, a person', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const waiting = await queued(seller);
        await expect(recordCrmInvoiceReference(finance, waiting.id, reference('Microinvest', 'Q-1', 1)))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_INTENT_STATE', status: 'QUEUED' } });
        expect((await getCrmInvoiceIntent(finance, waiting.id)).can.recordReference).toBe(false);
        const [intent] = await handedOff(seller, finance, 1);
        await expect(recordCrmInvoiceReference(seller, intent.id, reference('Microinvest', 'Q-2', intent.version)))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FINANCE_REVIEW_REQUIRED' } });
        await expect(recordCrmInvoiceReference({ ...finance, apiKeyId: 'key-1' }, intent.id, reference('Microinvest', 'Q-2', intent.version)))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FINANCE_NEEDS_A_PERSON' } });
        await expect(recordCrmInvoiceReference(finance, randomUUID(), reference('Microinvest', 'Q-2', 1))).rejects.toMatchObject({ status: 404 });
    });

    it('a different number waits in review; confirming it supersedes the earlier one, dismissing it keeps the earlier one', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const [intent] = await handedOff(seller, finance, 1);
        const linked = await recordCrmInvoiceReference(finance, intent.id, reference('Microinvest', `D-${SUITE}-100`, intent.version));
        const differs = await recordCrmInvoiceReference(finance, intent.id, reference('Microinvest', `D-${SUITE}-101`, linked.intent.version));
        expect(differs).toMatchObject({
            outcome: 'IN_REVIEW',
            intent: { status: 'IN_REVIEW' },
            link: { state: 'IN_REVIEW', reviewReasonCode: 'REFERENCE_DIFFERS', conflictingIntentId: null },
            event: { kind: 'REVIEW_OPENED', reasonCode: 'REFERENCE_DIFFERS' },
        });
        // The earlier reference still stands while the new one waits.
        expect((await getCrmInvoiceIntent(finance, intent.id)).links.find((x) => x.id === linked.link.id)?.state).toBe('EFFECTIVE');
        expect((await getCrmInvoiceIntent(finance, intent.id)).can).toMatchObject({ recordReference: false, decideReview: true });
        // Nothing else is recorded while one waits.
        await expect(recordCrmInvoiceReference(finance, intent.id, reference('Microinvest', `D-${SUITE}-102`, differs.intent.version)))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_INTENT_STATE' } });

        const decision = (over: Record<string, unknown>) => ({
            linkId: differs.link.id,
            decision: 'CONFIRM' as const,
            reasonCode: 'PRIOR_REFERENCE_WRONG',
            expectedVersion: differs.intent.version,
            commandId: command(),
            ...over,
        });
        await expect(decideCrmInvoiceReview(finance, intent.id, decision({ reasonCode: 'DISTINCT_INVOICES' })))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_REVIEW_REASON' } });
        await expect(decideCrmInvoiceReview(finance, intent.id, decision({ reasonCode: 'OTHER' })))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_INVOICE_REVIEW_NOTE_REQUIRED' } });
        await expect(decideCrmInvoiceReview(finance, intent.id, decision({ expectedVersion: 1 })))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        await expect(decideCrmInvoiceReview(finance, intent.id, decision({ linkId: linked.link.id })))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_LINK_STATE', state: 'EFFECTIVE' } });

        const confirm = decision({});
        const confirmed = await decideCrmInvoiceReview(finance, intent.id, confirm);
        expect(confirmed).toMatchObject({
            replayed: false,
            intent: { status: 'LINKED' },
            link: { id: differs.link.id, state: 'EFFECTIVE' },
            superseded: { id: linked.link.id, state: 'SUPERSEDED', settleReasonCode: 'PRIOR_REFERENCE_WRONG', supersededByLinkId: differs.link.id },
            event: { kind: 'REVIEW_RESOLVED', fromStatus: 'IN_REVIEW', toStatus: 'LINKED', reasonCode: 'PRIOR_REFERENCE_WRONG' },
        });
        expect(await decideCrmInvoiceReview(finance, intent.id, confirm)).toMatchObject({ replayed: true, event: { id: confirmed.event.id } });

        // The next different number is dismissed: the confirmed one stands.
        const again = await recordCrmInvoiceReference(finance, intent.id, reference('Microinvest', `D-${SUITE}-103`, confirmed.intent.version));
        const dismissed = await decideCrmInvoiceReview(finance, intent.id, {
            linkId: again.link.id,
            decision: 'DISMISS',
            reasonCode: 'ENTERED_IN_ERROR',
            expectedVersion: again.intent.version,
            commandId: command(),
        });
        expect(dismissed).toMatchObject({ intent: { status: 'LINKED' }, link: { state: 'DISMISSED', settleReasonCode: 'ENTERED_IN_ERROR' }, superseded: null });
        const { links, events } = await getCrmInvoiceIntent(finance, intent.id);
        expect(links.filter((x) => x.state === 'EFFECTIVE').map((x) => x.id)).toEqual([differs.link.id]);
        expect(events.map((e) => e.kind)).toEqual(['OFFERED', 'HANDED_OFF', 'LINKED', 'REVIEW_OPENED', 'REVIEW_RESOLVED', 'REVIEW_OPENED', 'REVIEW_RESOLVED']);
    });

    it('a number another entry already names waits in review; the same issuer’s cannot be confirmed, another issuer’s can', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const [holder, other] = await handedOff(seller, finance, 2);
        const number = `S-${SUITE}-500`;
        const held = await recordCrmInvoiceReference(finance, holder.id, reference('Microinvest', number, holder.version));
        expect(held.outcome).toBe('LINKED');

        const clash = await recordCrmInvoiceReference(finance, other.id, reference('MICROINVEST', number, other.version));
        expect(clash).toMatchObject({
            outcome: 'IN_REVIEW',
            intent: { status: 'IN_REVIEW' },
            link: { reviewReasonCode: 'REFERENCE_ON_ANOTHER_INTENT', conflictingIntentId: holder.id },
        });
        await expect(decideCrmInvoiceReview(finance, other.id, {
            linkId: clash.link.id, decision: 'CONFIRM', reasonCode: 'DISTINCT_INVOICES', expectedVersion: clash.intent.version, commandId: command(),
        })).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_INVOICE_REFERENCE_TAKEN', conflictingIntentId: holder.id } });
        const dismissed = await decideCrmInvoiceReview(finance, other.id, {
            linkId: clash.link.id, decision: 'DISMISS', reasonCode: 'DUPLICATE', expectedVersion: clash.intent.version, commandId: command(),
        });
        // With no reference left, the entry goes back to handed off.
        expect(dismissed).toMatchObject({ intent: { status: 'HANDED_OFF' }, link: { state: 'DISMISSED' } });

        // The same number from another issuer still waits, and is confirmed as a distinct invoice.
        const elsewhere = await recordCrmInvoiceReference(finance, other.id, reference('Other Books', number, dismissed.intent.version));
        expect(elsewhere.link.reviewReasonCode).toBe('REFERENCE_ON_ANOTHER_INTENT');
        const confirmed = await decideCrmInvoiceReview(finance, other.id, {
            linkId: elsewhere.link.id, decision: 'CONFIRM', reasonCode: 'DISTINCT_INVOICES', expectedVersion: elsewhere.intent.version, commandId: command(),
        });
        expect(confirmed).toMatchObject({ intent: { status: 'LINKED' }, link: { state: 'EFFECTIVE' }, superseded: null });
        expect((await getCrmInvoiceIntent(finance, holder.id)).intent.status).toBe('LINKED');
    });

    it('two entries given the same number at once: one links, the other waits in review', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const [a, b] = await handedOff(seller, finance, 2);
        const number = `C-${SUITE}-900`;
        const results = await Promise.all([
            recordCrmInvoiceReference(finance, a.id, reference('Microinvest', number, a.version)),
            recordCrmInvoiceReference(await ctxOf(T1, user.owner), b.id, reference('Microinvest', number, b.version)),
        ]);
        expect(results.map((r) => r.outcome).sort()).toEqual(['IN_REVIEW', 'LINKED']);
        expect(await prisma.crmInvoiceLink.count({ where: { tenantId: T1, externalReferenceKey: number.toUpperCase().replace(/-/g, ''), state: 'EFFECTIVE' } })).toBe(1);
    });
});

describe('the database', () => {
    it('refuses a handoff that names no batch, a changed issuer, a reference on an entry not handed off and a rewritten handoff or reference', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const waiting = await queued(seller);
        const [handed] = await handedOff(seller, finance, 1);
        const linked = await recordCrmInvoiceReference(finance, handed.id, reference('Microinvest', `DB-${SUITE}-1`, handed.version));
        const batchId = (await prisma.crmInvoiceHandoffRow.findFirstOrThrow({ where: { intentId: handed.id, outcome: 'INCLUDED' } })).batchId;

        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceIntent" SET "status" = 'HANDED_OFF', "issuer" = 'MANUAL', "issuerLockedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`,
            waiting.id,
        ))).rejects.toThrow(/CRM_INVOICE_INTENT_HANDOFF/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceIntent" SET "issuerLockedAt" = now() - interval '1 day' WHERE "id" = $1`,
            handed.id,
        ))).rejects.toThrow(/CRM_INVOICE_INTENT_ISSUER_LOCKED/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceIntent" SET "status" = 'QUEUED', "issuer" = NULL, "issuerLockedAt" = NULL, "version" = "version" + 1 WHERE "id" = $1`,
            handed.id,
        ))).rejects.toThrow(/CRM_INVOICE_INTENT_ISSUER_LOCKED/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceIntent" SET "orderReference" = 'changed' WHERE "id" = $1`,
            handed.id,
        ))).rejects.toThrow(/CRM_INVOICE_INTENT_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmInvoiceLink" ("id", "tenantId", "intentId", "linkSource", "externalIssuer", "externalIssuerKey",
                "externalReference", "externalReferenceKey", "sourceTimestamp", "state", "recordedByUserId", "commandId", "commandFingerprint")
             VALUES ($1, $2, $3, 'MANUAL', 'Microinvest', 'microinvest', 'DB-2', 'DB2', now(), 'EFFECTIVE', $4, $5, $6)`,
            randomUUID(), T1, waiting.id, user.manager, command(), 'a'.repeat(64),
        ))).rejects.toThrow(/CRM_INVOICE_LINK_INTENT/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceLink" SET "externalReference" = 'DB-3', "externalReferenceKey" = 'DB3' WHERE "id" = $1`,
            linked.link.id,
        ))).rejects.toThrow(/CRM_INVOICE_LINK_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmInvoiceLink" SET "state" = 'DISMISSED', "settledAt" = now(), "settledByUserId" = $2, "settleReasonCode" = 'DUPLICATE' WHERE "id" = $1`,
            linked.link.id, user.manager,
        ))).rejects.toThrow(/CRM_INVOICE_LINK_STEP/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceLink" WHERE "id" = $1`, linked.link.id)))
            .rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmInvoiceHandoffBatch" WHERE "id" = $1`, batchId)))
            .rejects.toThrow(/permission denied/);
        // The owning role is refused a change to a handoff too.
        await expect(prisma.$executeRawUnsafe(`UPDATE "CrmInvoiceHandoffBatch" SET "instructionCount" = 2 WHERE "id" = $1`, batchId))
            .rejects.toThrow(/CRM_INVOICE_HANDOFF_WRITTEN_ONCE/);
        await expect(prisma.$executeRawUnsafe(`UPDATE "CrmInvoiceHandoffRow" SET "orderReference" = 'x' WHERE "batchId" = $1`, batchId))
            .rejects.toThrow(/CRM_INVOICE_HANDOFF_WRITTEN_ONCE/);
        // An entry already handed off is never included again.
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmInvoiceHandoffRow" ("id", "tenantId", "batchId", "position", "requestedId", "intentId", "outcome",
                "quoteNumber", "revisionNumber", "currency", "netMinor", "taxMinor", "grossMinor", "contentHash")
             VALUES ($1, $2, $3, 99, $4, $4, 'INCLUDED', $5, $6, $7, $8, $9, $10, $11)`,
            randomUUID(), T1, batchId, handed.id, handed.quoteNumber, handed.revisionNumber, handed.currency,
            handed.netMinor, handed.taxMinor, handed.grossMinor, handed.contentHash,
        ))).rejects.toThrow(/CRM_INVOICE_HANDOFF_ROW|permission denied|duplicate key/);
    });
});

describe('isolation', () => {
    it('another workspace, a workspace without CRM, a seller, a reader and a key see and change nothing of the handoff', async () => {
        const seller = await ctxOf(T1, user.seller);
        const finance = await ctxOf(T1, user.manager);
        const [intent] = await handedOff(seller, finance, 1);
        const batchId = (await prisma.crmInvoiceHandoffRow.findFirstOrThrow({ where: { intentId: intent.id, outcome: 'INCLUDED' } })).batchId;
        const foreign = await ctxOf(T3, user.owner3);

        expect((await listCrmInvoiceHandoffs(foreign, { limit: 100 })).items.map((i) => i.id)).not.toContain(batchId);
        await expect(getCrmInvoiceHandoff(foreign, batchId)).rejects.toMatchObject({ status: 404 });
        await expect(downloadCrmInvoiceHandoff(foreign, batchId, { locale: 'en' })).rejects.toMatchObject({ status: 404 });
        expect((await previewCrmInvoiceHandoff(foreign, { intentIds: [intent.id] })).rows[0]).toMatchObject({ outcome: 'EXCLUDED', intent: null, exclusion: { code: 'NOT_FOUND' } });
        await expect(recordCrmInvoiceReference(foreign, intent.id, reference('Microinvest', 'ISO-1', intent.version))).rejects.toMatchObject({ status: 404 });

        const noCrm = await ctxOf(T2, user.owner2);
        for (const attempt of [
            () => listCrmInvoiceHandoffs(noCrm),
            () => getCrmInvoiceHandoff(noCrm, batchId),
            () => previewCrmInvoiceHandoff(noCrm, { intentIds: [intent.id] }),
            () => commitCrmInvoiceHandoff(noCrm, { intentIds: [intent.id], commandId: command(), expectedContentHash: '0'.repeat(64) }),
            () => recordCrmInvoiceReference(noCrm, intent.id, reference('Microinvest', 'ISO-2', intent.version)),
        ]) {
            await expect(attempt()).rejects.toMatchObject({ status: 404 });
        }

        for (const who of [seller, await ctxOf(T1, user.reader), { ...finance, apiKeyId: 'key-1' }]) {
            await expect(listCrmInvoiceHandoffs(who)).rejects.toMatchObject({ status: 403 });
            await expect(previewCrmInvoiceHandoff(who, { intentIds: [intent.id] })).rejects.toMatchObject({ status: 403 });
            await expect(downloadCrmInvoiceHandoff(who, batchId, { locale: 'en' })).rejects.toMatchObject({ status: 403 });
        }
        expect(await prisma.crmInvoiceHandoffBatch.count({ where: { tenantId: { in: [T2, T3] } } })).toBe(0);
        expect(await prisma.crmInvoiceLink.count({ where: { tenantId: { in: [T2, T3] } } })).toBe(0);
    });
});
