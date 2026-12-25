/**
 * P13 follow-up — RECORDING A LOST BOOK INVOICE'S ATTEMPT AGAIN (Inflect
 * Business), against the real database with row-level security live and the
 * synthetic accounting book. No provider is contacted.
 *
 * Yesterday's database comes back while the book remembers invoices the lost
 * timeline issued. Until this act nothing in the product could clear
 * `BOOK_TAG_UNRECORDED`, so CRM stayed held for good. Held here:
 *
 *   - Finance names the invoice and its entry; CRM reads the book and records
 *     the attempt, the effective link and the LINKED entry in one transaction,
 *     while CRM is held, and the hold can then be released.
 *   - The candidates are proposed by figures and nothing links by itself.
 *   - A second click replays; two concurrent recoveries leave one attempt.
 *   - Other figures, a recorded tag, a held entry, a key, a seller and another
 *     workspace are refused, and nothing is written.
 *   - The database refuses the marker without a hold, unsettled, or on an
 *     attempt CRM sent.
 */
import { randomUUID } from 'crypto';
import { Prisma, PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import type { FixtureFaults } from '@/lib/crm/accounting/fixture';

const mockFaults: { current: FixtureFaults } = { current: {} };

/** The synthetic company answers, with the faults a case asks for; a real provider stays unreachable. */
jest.mock('@/lib/crm/accounting/resolve', () => {
    const { nulaAdapter, unreachableTransport } = jest.requireActual('@/lib/crm/accounting/nula');
    const { fixtureTransport } = jest.requireActual('@/lib/crm/accounting/fixture');
    return {
        accountingAdapterFor: (connection: { id: string; provider: string }, options: { book?: unknown } = {}) =>
            nulaAdapter(
                connection.provider === 'FIXTURE'
                    ? fixtureTransport(connection.id, { book: options.book, faults: mockFaults.current })
                    : unreachableTransport,
            ),
    };
});

import { fixtureCompany } from '@/lib/crm/accounting/fixture';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, holdCrmInvoiceIntent, offerCrmInvoiceIntents, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { checkCrmAccountingConnection, createCrmAccountingConnection, updateCrmAccountingConnection } from '@/app-layer/usecases/crm/accounting-connections';
import { setCrmAccountingLink } from '@/app-layer/usecases/crm/accounting-links';
import { issueCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-issue';
import { listCrmLostBookInvoices, recoverCrmLostBookInvoice, type RecoverCrmLostBookInvoiceInput } from '@/app-layer/usecases/crm/invoice-recovery';
import { placeCrmRestoreHold, readCrmRestoreHold } from '@/app-layer/usecases/crm/restore-hold';
import { releaseCrmRestoreHold, runCrmRestoreChecks } from '@/app-layer/usecases/crm/restore-checks';
import type { CrmRestoreCheck } from '@/lib/crm/restore-hold';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `crecov-a-${SUITE}`;
const ORG_C = `crecov-c-${SUITE}`;
/** CRM alone: the drill's workspace. */
const T1 = `crecov-t1-${SUITE}`;
/** Another organization's workspace, holding CRM and held after its own restore. */
const T3 = `crecov-t3-${SUITE}`;
const TENANTS = [T1, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'owner3', string> = { owner: '', manager: '', seller: '', owner3: '' };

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

const command = () => `cmd-${randomUUID()}`;
const fixture = { productId: '', dealId: '', connectionId: '', heldFrom: new Date(0) };
/**
 * The drill's entries: `a` and `b` share their figures, `c` and `h` theirs. A
 * first attempt on `c` was refused before the backup, so it is restored
 * ISSUING; `h` is held; `r` was issued before the backup.
 */
const entry: Record<'a' | 'b' | 'c' | 'h' | 'r', string> = { a: '', b: '', c: '', h: '', r: '' };
/** What the book holds for each issued entry. */
const book: Record<'a' | 'b' | 'c' | 'r', { invoiceId: string; tag: string }> = {
    a: { invoiceId: '', tag: '' },
    b: { invoiceId: '', tag: '' },
    c: { invoiceId: '', tag: '' },
    r: { invoiceId: '', tag: '' },
};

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

/** A queued finance entry for a fresh accepted quote of `quantity` pieces at 1200.00 gross each. */
async function queued(quantity: number): Promise<CrmInvoiceIntentView> {
    const seller = await ctxOf(T1, user.seller);
    const { detail } = await createCrmQuote(seller, { dealId: fixture.dealId, lines: [{ productId: fixture.productId, quantity: String(quantity) }] });
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) await decide(seller, detail.current.id, action, detail.current.contentHash);
    const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [detail.current.id] });
    expect(rows[0].outcome).toBe('CREATED');
    return rows[0].intent!;
}

async function issueInBook(key: 'a' | 'b' | 'c' | 'r'): Promise<void> {
    const manager = await ctxOf(T1, user.manager);
    const { version } = await prisma.crmInvoiceIntent.findUniqueOrThrow({ where: { id: entry[key] }, select: { version: true } });
    const done = await issueCrmInvoiceIntent(manager, entry[key], { connectionId: fixture.connectionId, expectedVersion: version, commandId: command() });
    expect(done.attempt.state).toBe('ACCEPTED');
    book[key] = { invoiceId: done.attempt.providerInvoiceId!, tag: done.attempt.attemptReference };
}

/** Run as the application's own role with the workspace bound, as every request runs. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

/** A recovery of one book invoice on one entry, at the entry's version now. */
async function recovery(entryId: string, over: Partial<RecoverCrmLostBookInvoiceInput>): Promise<RecoverCrmLostBookInvoiceInput> {
    const { version } = await prisma.crmInvoiceIntent.findUniqueOrThrow({ where: { id: entryId }, select: { version: true } });
    return { connectionId: fixture.connectionId, intentId: entryId, expectedVersion: version, commandId: command(), ...over };
}

const written = async () => ({
    attempts: await prisma.crmInvoiceAttempt.count({ where: { tenantId: T1 } }),
    links: await prisma.crmInvoiceLink.count({ where: { tenantId: T1 } }),
    moved: await prisma.crmInvoiceIntent.count({ where: { tenantId: T1, status: { in: ['ISSUING', 'LINKED'] } } }),
});

const refusal = (reason: string, status = 409) => ({ status, details: { reason } });

const providerRecords = async (ctx: RequestContext) =>
    (await runCrmRestoreChecks(ctx)).hold!.lastChecks!.find((c: CrmRestoreCheck) => c.kind === 'PROVIDER_RECORDS')!;

// ─── Yesterday's backup, and its restore, for CRM's tables ──────────────────

/**
 * Tables whose rows written after the backup a restore takes away. The
 * synthetic book is not restored: it remembers the lost timeline.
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
    return { ids, intents, at: new Date() };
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
    });
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `crecov-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CRECOV ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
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
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Lost invoices', amount: '1200' })).deal.id;

    const created = await createCrmAccountingConnection(manager, { provider: 'FIXTURE', connectionLabel: `Book ${SUITE}` });
    const checked = await checkCrmAccountingConnection(manager, created.id, { expectedVersion: created.version });
    await updateCrmAccountingConnection(manager, created.id, { expectedVersion: checked.version, writesEnabled: true });
    fixture.connectionId = created.id;
    await setCrmAccountingLink(manager, created.id, {
        kind: 'CUSTOMER',
        localId: account.id,
        externalId: String(fixtureCompany(created.id).customers[0].id),
        expectedLinkId: null,
        commandId: command(),
    });

    entry.a = (await queued(1)).id;
    entry.b = (await queued(1)).id;
    entry.c = (await queued(2)).id;
    const h = await queued(2);
    entry.h = h.id;
    await holdCrmInvoiceIntent(manager, h.id, { reasonCode: 'DUPLICATE', expectedVersion: h.version, commandId: command() });
    entry.r = (await queued(3)).id;
    await issueInBook('r');
    mockFaults.current = { status: { createInvoice: 422 } };
    const c = await prisma.crmInvoiceIntent.findUniqueOrThrow({ where: { id: entry.c }, select: { version: true } });
    const refusedFirst = await issueCrmInvoiceIntent(manager, entry.c, { connectionId: fixture.connectionId, expectedVersion: c.version, commandId: command() });
    expect(refusedFirst).toMatchObject({ attempt: { state: 'REFUSED' }, intent: { status: 'ISSUING' } });
    mockFaults.current = {};

    // The lost timeline issues three invoices; the restore forgets their
    // attempts and the book does not.
    const yesterday = await backup(T1);
    await issueInBook('a');
    await issueInBook('b');
    await issueInBook('c');
    await restore(T1, yesterday);
    fixture.heldFrom = yesterday.at;
});

beforeEach(() => {
    mockFaults.current = {};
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

describe('a lost book invoice, before CRM is held', () => {
    it('is neither searched for nor recorded', async () => {
        const manager = await ctxOf(T1, user.manager);
        expect(await listCrmLostBookInvoices(manager)).toEqual({ held: false, invoices: [], truncated: false, unreadBooks: [] });
        await expect(recoverCrmLostBookInvoice(manager, await recovery(entry.a, { externalReference: book.a.invoiceId }))).rejects.toMatchObject(
            refusal('CRM_RESTORE_NOT_HELD'),
        );
        // Nor by any writer: the marker stands in for a connection with its
        // writes on only while CRM is held.
        await expect(
            asAppUser(T1, (tx) =>
                tx.$executeRawUnsafe(
                    `INSERT INTO "CrmInvoiceAttempt" ("id", "tenantId", "intentId", "connectionId", "attemptNumber", "contractVersion", "requestHash", "attemptReference", "startedByUserId", "commandId", "commandFingerprint", "recoveredFromBookAt")
                     VALUES ($1, $2, $3, $4, 1, 'crm-invoice-issue/1', repeat('a', 64), $5, $6, $7, repeat('a', 64), now())`,
                    `att-${randomUUID()}`, T1, entry.a, fixture.connectionId, book.a.tag, user.manager, command(),
                ),
            ),
        ).rejects.toThrow(/CRM_INVOICE_ATTEMPT_RECOVERY/);
    });
});

describe('a lost book invoice, while CRM is held after the restore', () => {
    beforeAll(async () => {
        const manager = await ctxOf(T1, user.manager);
        const manifest = { contract: 'crm-restore-manifest/1' };
        await placeCrmRestoreHold({ tenantSlug: T1, restoredFromAt: fixture.heldFrom, manifest });
        await placeCrmRestoreHold({ tenantSlug: T3, restoredFromAt: fixture.heldFrom, manifest });
        // As an operator would: the book's writes go off during the hold.
        const { version } = await prisma.crmAccountingConnection.findUniqueOrThrow({ where: { id: fixture.connectionId } });
        await updateCrmAccountingConnection(manager, fixture.connectionId, { expectedVersion: version, writesEnabled: false });
    });

    it('is shown with the entries its figures match, and nothing is linked by showing it', async () => {
        const manager = await ctxOf(T1, user.manager);
        const before = await written();
        expect(await providerRecords(manager)).toMatchObject({ passed: false, codes: ['BOOK_TAG_UNRECORDED'], ids: [fixture.connectionId] });
        const list = await listCrmLostBookInvoices(manager);
        expect(list).toMatchObject({ held: true, truncated: false, unreadBooks: [] });
        expect(list.invoices.map((i) => i.attemptReference).sort()).toEqual([book.a.tag, book.b.tag, book.c.tag].sort());
        const ofA = list.invoices.find((i) => i.externalId === book.a.invoiceId)!;
        expect(ofA).toMatchObject({ connectionId: fixture.connectionId, currency: 'EUR', grossMinor: 120_000 });
        expect(ofA.candidates.map((c) => c.intentId).sort()).toEqual([entry.a, entry.b].sort());
        expect(ofA.candidates.every((c) => c.blocked === null && c.sameCustomer && c.status === 'QUEUED')).toBe(true);
        const ofC = list.invoices.find((i) => i.externalId === book.c.invoiceId)!;
        expect(Object.fromEntries(ofC.candidates.map((c) => [c.intentId, c.blocked]))).toEqual({ [entry.c]: null, [entry.h]: 'HELD' });
        expect(await written()).toEqual(before);
    });

    it('is finance’s, a person’s and this workspace’s alone', async () => {
        const manager = await ctxOf(T1, user.manager);
        const before = await written();
        const input = await recovery(entry.a, { externalReference: book.a.invoiceId });
        const key: RequestContext = { ...manager, apiKeyId: 'key-1' };
        await expect(recoverCrmLostBookInvoice(key, input)).rejects.toMatchObject(refusal('CRM_FINANCE_NEEDS_A_PERSON', 403));
        await expect(listCrmLostBookInvoices(key)).rejects.toMatchObject(refusal('CRM_FINANCE_NEEDS_A_PERSON', 403));
        const seller = await ctxOf(T1, user.seller);
        await expect(recoverCrmLostBookInvoice(seller, input)).rejects.toMatchObject(refusal('CRM_FINANCE_REVIEW_REQUIRED', 403));
        await expect(listCrmLostBookInvoices(seller)).rejects.toMatchObject({ status: 403 });
        // Another workspace, held after a restore of its own, sees none of it.
        const other = await ctxOf(T3, user.owner3);
        expect(await listCrmLostBookInvoices(other)).toEqual({ held: true, invoices: [], truncated: false, unreadBooks: [] });
        await expect(recoverCrmLostBookInvoice(other, input)).rejects.toMatchObject({ status: 404 });
        expect(await written()).toEqual(before);
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: T3 } })).toBe(0);
    });

    it('is refused on an entry with other figures, a held entry, a stale version, and when the invoice is not a lost one', async () => {
        const manager = await ctxOf(T1, user.manager);
        const before = await written();
        const refused = async (entryId: string, over: Partial<RecoverCrmLostBookInvoiceInput>, reason: string, status = 409) =>
            expect(recoverCrmLostBookInvoice(manager, await recovery(entryId, over))).rejects.toMatchObject(refusal(reason, status));
        await refused(entry.c, { externalReference: book.a.invoiceId }, 'CRM_INVOICE_RECOVERY_FIGURES');
        await refused(entry.a, { attemptReference: book.c.tag }, 'CRM_INVOICE_RECOVERY_FIGURES');
        await refused(entry.h, { externalReference: book.c.invoiceId }, 'CRM_INVOICE_INTENT_STATE');
        // `r` was issued before the backup, so its attempt was restored with it.
        const q = await queued(3);
        await refused(q.id, { externalReference: book.r.invoiceId }, 'CRM_INVOICE_RECOVERY_TAG_RECORDED');
        await refused(q.id, { attemptReference: book.r.tag }, 'CRM_INVOICE_RECOVERY_TAG_RECORDED');
        await refused(entry.r, { externalReference: book.r.invoiceId }, 'CRM_INVOICE_INTENT_STATE');
        await refused(entry.a, { externalReference: '999999999' }, 'CRM_INVOICE_RECOVERY_NOT_IN_BOOK');
        await refused(entry.a, { attemptReference: `inflect:${'f'.repeat(24)}` }, 'CRM_INVOICE_RECOVERY_NOT_IN_BOOK');
        await refused(entry.a, { externalReference: book.a.invoiceId, expectedVersion: 99 }, 'CRM_STALE_VERSION');
        await refused(entry.a, { externalReference: book.a.invoiceId, attemptReference: book.a.tag }, 'CRM_INVOICE_RECOVERY_REFERENCE', 400);
        await refused(entry.a, {}, 'CRM_INVOICE_RECOVERY_REFERENCE', 400);
        expect(await written()).toEqual(before);
    });

    it('is not recorded from a book that cannot be read, and the list says which book that is', async () => {
        const manager = await ctxOf(T1, user.manager);
        const before = await written();
        mockFaults.current = { status: { invoices: 503 } };
        await expect(recoverCrmLostBookInvoice(manager, await recovery(entry.a, { externalReference: book.a.invoiceId }))).rejects.toMatchObject(
            refusal('CRM_INVOICE_RECOVERY_BOOK_UNREADABLE'),
        );
        expect(await listCrmLostBookInvoices(manager)).toMatchObject({
            held: true,
            invoices: [],
            unreadBooks: [{ connectionId: fixture.connectionId, reason: 'BOOK_UNREADABLE' }],
        });
        expect(await written()).toEqual(before);
    });

    it('is not recorded while another invoice in the book carries the same tag', async () => {
        const manager = await ctxOf(T1, user.manager);
        const before = await written();
        const { id: _id, ...original } = await prisma.crmAccountingFixtureInvoice.findFirstOrThrow({
            where: { tenantId: T1, connectionId: fixture.connectionId, bookInvoiceId: book.a.invoiceId },
        });
        const twin = await prisma.crmAccountingFixtureInvoice.create({
            data: {
                ...original,
                tagsJson: original.tagsJson as Prisma.InputJsonValue,
                bookInvoiceId: '990001',
                bookNumber: original.bookNumber + 1000,
            },
        });
        try {
            for (const named of [{ externalReference: book.a.invoiceId }, { attemptReference: book.a.tag }]) {
                await expect(recoverCrmLostBookInvoice(manager, await recovery(entry.a, named))).rejects.toMatchObject(
                    refusal('CRM_INVOICE_RECOVERY_TAG_REPEATED'),
                );
            }
        } finally {
            await prisma.crmAccountingFixtureInvoice.delete({ where: { id: twin.id } });
        }
        expect(await written()).toEqual(before);
    });

    it('cannot be left half recorded, nor marked on an attempt CRM sent, by any writer', async () => {
        const insert = (tx: Parameters<Parameters<typeof asAppUser>[1]>[0], id: string) =>
            tx.$executeRawUnsafe(
                `INSERT INTO "CrmInvoiceAttempt" ("id", "tenantId", "intentId", "connectionId", "attemptNumber", "contractVersion", "requestHash", "attemptReference", "startedByUserId", "commandId", "commandFingerprint", "recoveredFromBookAt")
                 VALUES ($1, $2, $3, $4, 1, 'crm-invoice-issue/1', repeat('a', 64), $5, $6, $7, repeat('a', 64), now())`,
                id, T1, entry.a, fixture.connectionId, book.a.tag, user.manager, command(),
            );
        await expect(asAppUser(T1, (tx) => insert(tx, `att-${randomUUID()}`))).rejects.toThrow(/CRM_INVOICE_ATTEMPT_RECOVERY/);
        // It settles as nothing but the invoice the book holds.
        const id = `att-${randomUUID()}`;
        await expect(
            asAppUser(T1, async (tx) => {
                await insert(tx, id);
                await tx.$executeRawUnsafe(
                    `UPDATE "CrmInvoiceAttempt" SET "state" = 'UNKNOWN', "outcomeCode" = 'NO_ANSWER', "answeredAt" = now(), "version" = 2 WHERE "id" = $1`,
                    id,
                );
            }),
        ).rejects.toThrow(/CrmInvoiceAttempt_shape/);
        // An attempt CRM sent is never marked afterwards.
        const sent = await prisma.crmInvoiceAttempt.findFirstOrThrow({ where: { tenantId: T1, intentId: entry.r } });
        await expect(
            asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmInvoiceAttempt" SET "recoveredFromBookAt" = now() WHERE "id" = $1`, sent.id)),
        ).rejects.toThrow(/CRM_INVOICE_ATTEMPT_FROZEN/);
    });

    it('recorded by two people at once on two entries leaves one attempt', async () => {
        const manager = await ctxOf(T1, user.manager);
        const owner = await ctxOf(T1, user.owner);
        const before = await written();
        const settled = await Promise.allSettled([
            recoverCrmLostBookInvoice(manager, await recovery(entry.a, { externalReference: book.a.invoiceId })),
            recoverCrmLostBookInvoice(owner, await recovery(entry.b, { attemptReference: book.a.tag })),
        ]);
        const won = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
        const lost = settled.flatMap((s) => (s.status === 'rejected' ? [s.reason] : []));
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0]).toMatchObject(refusal('CRM_INVOICE_RECOVERY_TAG_RECORDED'));
        expect(await prisma.crmInvoiceAttempt.count({ where: { tenantId: T1, attemptReference: book.a.tag } })).toBe(1);
        expect(await written()).toEqual({ attempts: before.attempts + 1, links: before.links + 1, moved: before.moved + 1 });
        // Whichever entry took it, the other is still queued for the next case.
        if (won[0].intent.id === entry.b) [entry.a, entry.b] = [entry.b, entry.a];
        expect(await prisma.crmInvoiceIntent.findUniqueOrThrow({ where: { id: entry.b } })).toMatchObject({ status: 'QUEUED', issuer: null });
    });

    it('is recorded once however often it is sent, clears the hold, and still answers after the release', async () => {
        const manager = await ctxOf(T1, user.manager);
        const before = await written();
        const input = await recovery(entry.b, { externalReference: book.b.invoiceId });
        // A double click.
        const [one, two] = await Promise.all([recoverCrmLostBookInvoice(manager, input), recoverCrmLostBookInvoice(manager, input)]);
        expect([one.replayed, two.replayed].sort()).toEqual([false, true]);
        expect(one.attempt.id).toBe(two.attempt.id);
        expect(await written()).toEqual({ attempts: before.attempts + 1, links: before.links + 1, moved: before.moved + 1 });

        expect(one.intent.status).toBe('LINKED');
        expect(one.attempt).toMatchObject({
            state: 'ACCEPTED',
            outcomeCode: 'RECOVERED_FROM_BOOK',
            attemptReference: book.b.tag,
            providerInvoiceId: book.b.invoiceId,
        });
        expect(one.attempt.recoveredFromBookAt).not.toBeNull();
        const link = await prisma.crmInvoiceLink.findFirstOrThrow({ where: { tenantId: T1, intentId: entry.b } });
        expect(link).toMatchObject({ state: 'EFFECTIVE', linkSource: 'PROVIDER', connectionId: fixture.connectionId, providerInvoiceId: book.b.invoiceId, attemptId: one.attempt.id });
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'CRM_INVOICE_ATTEMPT_RECOVERED', entityId: entry.b, userId: user.manager } })).toBe(1);
        const events = (await getCrmInvoiceIntent(manager, entry.b)).events;
        expect(events.map((e) => e.toStatus)).toEqual(expect.arrayContaining(['ISSUING', 'LINKED']));

        await expect(recoverCrmLostBookInvoice(manager, { ...input, intentId: entry.c })).rejects.toMatchObject(
            refusal('CRM_INVOICE_ATTEMPT_COMMAND_REUSED'),
        );
        await expect(recoverCrmLostBookInvoice(manager, { ...input, externalReference: book.c.invoiceId })).rejects.toMatchObject(
            refusal('CRM_INVOICE_ATTEMPT_COMMAND_REUSED'),
        );

        // One invoice left: CRM stays held until it too is recorded.
        expect(await providerRecords(manager)).toMatchObject({ passed: false, codes: ['BOOK_TAG_UNRECORDED'] });
        const third = await recoverCrmLostBookInvoice(manager, await recovery(entry.c, { attemptReference: book.c.tag }));
        expect(third).toMatchObject({ replayed: false, attempt: { attemptNumber: 2, state: 'ACCEPTED' }, intent: { status: 'LINKED' } });
        expect(await providerRecords(manager)).toMatchObject({ passed: true, codes: [] });
        expect((await listCrmLostBookInvoices(manager)).invoices).toEqual([]);
        const hold = await readCrmRestoreHold(manager);
        expect(await releaseCrmRestoreHold(manager, { expectedVersion: hold.hold!.version })).toMatchObject({ held: false });

        expect(await recoverCrmLostBookInvoice(manager, input)).toMatchObject({ replayed: true, attempt: { id: one.attempt.id } });
        // The customer is not billed again: the entry is linked, and the book holds one invoice for it.
        await expect(
            issueCrmInvoiceIntent(manager, entry.b, { connectionId: fixture.connectionId, expectedVersion: one.intent.version, commandId: command() }),
        ).rejects.toMatchObject({ status: 409 });
        expect(await prisma.crmAccountingFixtureInvoice.count({ where: { tenantId: T1, connectionId: fixture.connectionId } })).toBe(4);
    });
});
