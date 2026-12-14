/**
 * P07.2 — CRM: ACCOUNTING CONNECTIONS AND LINKS (Inflect Business), against
 * the real database with row-level security live.
 *
 * The rules this part carries: only a finance reviewer, a person, connects a
 * book, and a connection holds no credential; the synthetic test company
 * passes its capability check and a real provider's check is blocked, never
 * passed; issuing turns on only for the synthetic company after a recent
 * passing check, while in use, and a check that does not pass, or disabling,
 * turns it off; the database refuses writes on a real provider, a changed
 * provider and a version that skips; a link is checked against the book
 * first (unknown ids refused, an unreachable book typed, a failing one
 * refused), names the link it replaces, never takes an id another record
 * holds, replays its command and is retired, never rewritten or deleted;
 * the book's page suggests a record only by a verified company number or a
 * name one record holds, and never one already linked; and another
 * workspace, or one without CRM, sees and changes nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import type { FixtureFaults } from '@/lib/crm/accounting/fixture';

/** The synthetic company's faults for the next reads; the real provider stays unreachable. */
const mockFaults: { current: FixtureFaults } = { current: {} };
jest.mock('@/lib/crm/accounting/resolve', () => {
    const { nulaAdapter, unreachableTransport } = jest.requireActual('@/lib/crm/accounting/nula');
    const { fixtureTransport } = jest.requireActual('@/lib/crm/accounting/fixture');
    return {
        accountingAdapterFor: (connection: { id: string; provider: string }) =>
            nulaAdapter(connection.provider === 'FIXTURE' ? fixtureTransport(connection.id, { faults: mockFaults.current }) : unreachableTransport),
    };
});

import { fixtureCompany } from '@/lib/crm/accounting/fixture';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import {
    checkCrmAccountingConnection,
    createCrmAccountingConnection,
    getCrmAccountingConnection,
    listCrmAccountingConnections,
    updateCrmAccountingConnection,
} from '@/app-layer/usecases/crm/accounting-connections';
import {
    listCrmAccountingLinks,
    listCrmAccountingProviderRecords,
    setCrmAccountingLink,
} from '@/app-layer/usecases/crm/accounting-links';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqacc-a-${SUITE}`;
const ORG_B = `cqacc-b-${SUITE}`;
const ORG_C = `cqacc-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqacc-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqacc-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqacc-t3-${SUITE}`;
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

const command = () => `cmd-${randomUUID()}`;
let label = 0;
const nextLabel = () => `Книги ${SUITE} ${++label}`;

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

/** A synthetic connection, checked, so links can be made on it. */
async function fixtureConnection(finance: RequestContext) {
    const created = await createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: nextLabel() });
    return checkCrmAccountingConnection(finance, created.id, { expectedVersion: created.version });
}

beforeEach(() => {
    mockFaults.current = {};
});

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
        const email = `cqacc-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQACC ${k}` } })).id;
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
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmAccountingCustomerLink.deleteMany(inTenants);
    await prisma.crmAccountingItemLink.deleteMany(inTenants);
    await prisma.crmAccountingConnection.deleteMany(inTenants);
    await prisma.crmProduct.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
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

describe('connecting a book', () => {
    it('is a finance reviewer’s, a person’s, and holds no credential', async () => {
        const finance = await ctxOf(T1, user.manager);
        for (const who of [await ctxOf(T1, user.seller), await ctxOf(T1, user.reader), { ...finance, apiKeyId: 'key-1' }]) {
            await expect(listCrmAccountingConnections(who)).rejects.toMatchObject({ status: 403 });
            await expect(createCrmAccountingConnection(who, { provider: 'FIXTURE', connectionLabel: nextLabel() })).rejects.toMatchObject({ status: 403 });
        }
        const detail = await createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: `  ${nextLabel()}  ` });
        expect(detail).toMatchObject({ provider: 'FIXTURE', version: 1, writesEnabled: false, capability: null, disabledAt: null, openQuestions: [] });
        expect(detail.connectionLabel).toBe(detail.connectionLabel.trim());
        expect(detail.can.enableWrites).toEqual({ allowed: false, reason: 'CRM_ACCOUNTING_CHECK_REQUIRED' });
        const columns = Object.keys((await prisma.crmAccountingConnection.findUniqueOrThrow({ where: { id: detail.id } })));
        expect(columns.filter((c) => /secret|token|key|password|credential|url/i.test(c) && c !== 'connectionLabelKey')).toEqual([]);

        await expect(createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: detail.connectionLabel.toUpperCase() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_LABEL_TAKEN' } });
        await expect(createCrmAccountingConnection(finance, { provider: 'OTHER', connectionLabel: nextLabel() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_ACCOUNTING_PROVIDER_INVALID' } });
        await expect(createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: ' \n ' }))
            .rejects.toMatchObject({ status: 400 });
        const owner = await ctxOf(T1, user.owner);
        expect((await listCrmAccountingConnections(owner)).connections.map((c) => c.id)).toContain(detail.id);
    });

    it('passes the synthetic company’s check, then admits issuing; a failed check turns it off', async () => {
        const finance = await ctxOf(T1, user.manager);
        const created = await createCrmAccountingConnection(finance, { provider: 'FIXTURE', connectionLabel: nextLabel() });
        await expect(updateCrmAccountingConnection(finance, created.id, { expectedVersion: 1, writesEnabled: true }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_CHECK_REQUIRED' } });

        const checked = await checkCrmAccountingConnection(finance, created.id, { expectedVersion: 1 });
        expect(checked.version).toBe(2);
        expect(checked.capability).toMatchObject({ outcome: 'PASSED', checkedByUserId: user.manager });
        expect(checked.capability!.results).toHaveLength(7);
        expect(checked.can.enableWrites).toEqual({ allowed: true, reason: null });
        await expect(checkCrmAccountingConnection(finance, created.id, { expectedVersion: 1 }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });

        const on = await updateCrmAccountingConnection(finance, created.id, { expectedVersion: 2, writesEnabled: true });
        expect(on).toMatchObject({ writesEnabled: true, version: 3 });
        const same = await updateCrmAccountingConnection(finance, created.id, { expectedVersion: 3, writesEnabled: true });
        expect(same.version).toBe(3);

        mockFaults.current = { text: ['invoicesByNumber'] };
        const failed = await checkCrmAccountingConnection(finance, created.id, { expectedVersion: 3 });
        expect(failed).toMatchObject({ writesEnabled: false, version: 4, capability: { outcome: 'FAILED' } });
        expect(failed.capability!.results.find((r) => r.checkId === 'INVOICE_LOOKUP')).toMatchObject({ outcome: 'FAILED', code: 'ANSWERED_IN_TEXT' });

        const audit = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: created.id }, select: { action: true } });
        expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['CRM_ACCOUNTING_CONNECTION_CREATED', 'CRM_ACCOUNTING_CONNECTION_CHECKED', 'CRM_ACCOUNTING_CONNECTION_UPDATED']));
    });

    it('blocks a real provider’s check and never turns its writes on, in the usecase or the database', async () => {
        const finance = await ctxOf(T1, user.manager);
        const created = await createCrmAccountingConnection(finance, { provider: 'NULA', connectionLabel: nextLabel() });
        expect(created.openQuestions.length).toBeGreaterThan(0);
        const checked = await checkCrmAccountingConnection(finance, created.id, { expectedVersion: 1 });
        expect(checked.capability).toMatchObject({ outcome: 'BLOCKED' });
        expect(checked.capability!.results.find((r) => r.checkId === 'INVOICE_CREATE')).toMatchObject({ outcome: 'BLOCKED', code: 'NO_AUTHORIZED_TEST_COMPANY' });
        await expect(updateCrmAccountingConnection(finance, created.id, { expectedVersion: 2, writesEnabled: true }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_PROVIDER_UNVERIFIED' } });

        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmAccountingConnection" SET "writesEnabled" = true, "capabilityOutcome" = 'PASSED', "version" = "version" + 1 WHERE "id" = $1`,
            created.id,
        ))).rejects.toThrow(/CrmAccountingConnection_shape/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmAccountingConnection" SET "provider" = 'FIXTURE', "version" = "version" + 1 WHERE "id" = $1`,
            created.id,
        ))).rejects.toThrow(/CRM_ACCOUNTING_CONNECTION_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `UPDATE "CrmAccountingConnection" SET "connectionLabel" = 'Renamed', "version" = "version" + 2 WHERE "id" = $1`,
            created.id,
        ))).rejects.toThrow(/CRM_ACCOUNTING_CONNECTION_VERSION/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmAccountingConnection" WHERE "id" = $1`, created.id)))
            .rejects.toThrow(/permission denied/);
    });

    it('disables a connection, turning writes off and keeping its links, and uses it again', async () => {
        const finance = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const conn = await fixtureConnection(finance);
        const on = await updateCrmAccountingConnection(finance, conn.id, { expectedVersion: conn.version, writesEnabled: true });
        const account = await createCrmAccount(seller, { name: `Disable ${SUITE}` });
        const customer = fixtureCompany(conn.id).customers[1];
        await setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: String(customer.id), expectedLinkId: null, commandId: command() });

        const off = await updateCrmAccountingConnection(finance, conn.id, { expectedVersion: on.version, disabled: true });
        expect(off).toMatchObject({ writesEnabled: false, linkCounts: { customers: 1, items: 0 } });
        expect(off.disabledAt).not.toBeNull();
        expect((await listCrmAccountingConnections(finance)).connections.map((c) => c.id)).not.toContain(conn.id);
        expect((await listCrmAccountingConnections(finance, { includeDisabled: true })).connections.map((c) => c.id)).toContain(conn.id);
        await expect(checkCrmAccountingConnection(finance, conn.id, { expectedVersion: off.version }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_CONNECTION_DISABLED' } });
        await expect(setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: null, expectedLinkId: null, commandId: command() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_CONNECTION_DISABLED' } });
        await expect(listCrmAccountingProviderRecords(finance, conn.id, { kind: 'CUSTOMER' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_CONNECTION_DISABLED' } });
        const unlinked = await createCrmAccount(seller, { name: `Unlinked ${SUITE}` });
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmAccountingCustomerLink" ("id", "tenantId", "connectionId", "accountId", "externalCustomerId", "linkBasis", "linkedByUserId", "commandId", "commandFingerprint")
             VALUES ($1, $2, $3, $4, $5, 'TYPED', $6, $7, repeat('a', 64))`,
            `link-${randomUUID()}`, T1, conn.id, unlinked.id, String(fixtureCompany(conn.id).customers[2].id), user.manager, command(),
        ))).rejects.toThrow(/CRM_ACCOUNTING_LINK_CONNECTION/);

        const back = await updateCrmAccountingConnection(finance, conn.id, { expectedVersion: off.version, disabled: false });
        expect(back).toMatchObject({ disabledAt: null, writesEnabled: false, linkCounts: { customers: 1, items: 0 } });
    });
});

describe('linking records to the book', () => {
    it('checks the id in the book, replays its command, replaces only the link it names, and retires', async () => {
        const finance = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const conn = await fixtureConnection(finance);
        const [first, second] = fixtureCompany(conn.id).customers;
        const account = await createCrmAccount(seller, { name: `Linked ${SUITE}` });
        const other = await createCrmAccount(seller, { name: `Other ${SUITE}` });

        const cmd = command();
        const input = { kind: 'CUSTOMER', localId: account.id, externalId: String(first.id), expectedLinkId: null, commandId: cmd };
        const linked = await setCrmAccountingLink(finance, conn.id, input);
        expect(linked).toMatchObject({ outcome: 'LINKED', replayed: false, retired: null, link: { linkBasis: 'PROVIDER_CHECKED', state: 'EFFECTIVE', localLabel: `Linked ${SUITE}` } });
        const replay = await setCrmAccountingLink(finance, conn.id, input);
        expect(replay).toMatchObject({ outcome: 'LINKED', replayed: true, link: { id: linked.link!.id } });
        await expect(setCrmAccountingLink(finance, conn.id, { ...input, externalId: String(second.id) }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_COMMAND_REUSED' } });
        await expect(setCrmAccountingLink(await ctxOf(T1, user.owner), conn.id, input))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_COMMAND_REUSED' } });

        expect(await setCrmAccountingLink(finance, conn.id, { ...input, expectedLinkId: linked.link!.id, commandId: command() }))
            .toMatchObject({ outcome: 'UNCHANGED', link: { id: linked.link!.id } });
        await expect(setCrmAccountingLink(finance, conn.id, { ...input, externalId: String(second.id), commandId: command() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_LINK_CHANGED', current: { id: linked.link!.id } } });
        await expect(setCrmAccountingLink(finance, conn.id, { ...input, localId: other.id, commandId: command() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_EXTERNAL_TAKEN', heldByLinkId: linked.link!.id } });
        await expect(setCrmAccountingLink(finance, conn.id, { ...input, localId: other.id, externalId: '1', commandId: command() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_EXTERNAL_UNKNOWN' } });
        await expect(setCrmAccountingLink(finance, conn.id, { ...input, localId: other.id, externalId: 'ABC', commandId: command() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_ACCOUNTING_EXTERNAL_ID_INVALID' } });
        mockFaults.current = { transport: { customer: 'TIMEOUT' } };
        await expect(setCrmAccountingLink(finance, conn.id, { ...input, localId: other.id, externalId: String(second.id), commandId: command() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNTING_BOOK_UNANSWERED', code: 'TIMEOUT' } });
        mockFaults.current = {};

        const replaced = await setCrmAccountingLink(finance, conn.id, { ...input, externalId: String(second.id), expectedLinkId: linked.link!.id, commandId: command() });
        expect(replaced).toMatchObject({ outcome: 'LINKED', retired: { id: linked.link!.id, state: 'RETIRED', retireReasonCode: 'REPLACED' } });
        // The first id is free again for another account.
        expect(await setCrmAccountingLink(finance, conn.id, { ...input, localId: other.id, commandId: command() })).toMatchObject({ outcome: 'LINKED' });

        const unlinkCmd = command();
        const unlinked = await setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: null, expectedLinkId: replaced.link!.id, commandId: unlinkCmd });
        expect(unlinked).toMatchObject({ outcome: 'UNLINKED', link: null, retired: { id: replaced.link!.id, retireReasonCode: 'UNLINKED' } });
        expect(await setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: null, expectedLinkId: replaced.link!.id, commandId: unlinkCmd }))
            .toMatchObject({ outcome: 'UNLINKED', replayed: true });
        expect(await setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: null, expectedLinkId: null, commandId: command() }))
            .toMatchObject({ outcome: 'UNCHANGED', link: null });

        const effective = await listCrmAccountingLinks(finance, conn.id, { kind: 'CUSTOMER' });
        expect(effective.links.map((l) => l.localId)).toEqual([other.id]);
        const history = await listCrmAccountingLinks(finance, conn.id, { kind: 'CUSTOMER', includeRetired: true, localId: account.id });
        expect(history.links.map((l) => l.state)).toEqual(['RETIRED', 'RETIRED']);
        const audit = await prisma.auditLog.findMany({ where: { tenantId: T1, action: { in: ['CRM_ACCOUNTING_LINK_SET', 'CRM_ACCOUNTING_LINK_REMOVED'] } }, select: { detailsJson: true } });
        expect(audit.length).toBeGreaterThanOrEqual(3);
        expect(JSON.stringify(audit)).not.toContain(String(first.id));
    });

    it('two finance reviewers linking at once make one link', async () => {
        const finance = await ctxOf(T1, user.manager);
        const owner = await ctxOf(T1, user.owner);
        const seller = await ctxOf(T1, user.seller);
        const conn = await fixtureConnection(finance);
        const account = await createCrmAccount(seller, { name: `Race ${SUITE}` });
        const customers = fixtureCompany(conn.id).customers;
        const results = await Promise.allSettled([
            setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: String(customers[4].id), expectedLinkId: null, commandId: command() }),
            setCrmAccountingLink(owner, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: String(customers[5].id), expectedLinkId: null, commandId: command() }),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(await prisma.crmAccountingCustomerLink.count({ where: { tenantId: T1, connectionId: conn.id, accountId: account.id, state: 'EFFECTIVE' } })).toBe(1);
    });

    it('types an id a real provider cannot be asked about, and links items too', async () => {
        const finance = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const nula = await createCrmAccountingConnection(finance, { provider: 'NULA', connectionLabel: nextLabel() });
        const account = await createCrmAccount(seller, { name: `Typed ${SUITE}` });
        expect(await setCrmAccountingLink(finance, nula.id, { kind: 'CUSTOMER', localId: account.id, externalId: '424242', expectedLinkId: null, commandId: command() }))
            .toMatchObject({ outcome: 'LINKED', link: { linkBasis: 'TYPED' } });
        const page = await listCrmAccountingProviderRecords(finance, nula.id, { kind: 'CUSTOMER' });
        expect(page).toMatchObject({ failure: 'NOT_REACHABLE', records: [] });

        const conn = await fixtureConnection(finance);
        const product = await createCrmProduct(finance, { productName: `Консултация ${SUITE}`, unitLabel: 'ч.', unitPrice: '100', taxRatePercent: '20' });
        const item = fixtureCompany(conn.id).items[0];
        expect(await setCrmAccountingLink(finance, conn.id, { kind: 'ITEM', localId: product.id, externalId: String(item.id), expectedLinkId: null, commandId: command() }))
            .toMatchObject({ outcome: 'LINKED', link: { kind: 'ITEM', linkBasis: 'PROVIDER_CHECKED', localLabel: `Консултация ${SUITE}` } });
        await expect(setCrmAccountingLink(finance, conn.id, { kind: 'ITEM', localId: product.id, externalId: 'NO-SUCH-ITEM', expectedLinkId: null, commandId: command() }))
            .rejects.toMatchObject({ status: 409 });
        await expect(setCrmAccountingLink(finance, conn.id, { kind: 'ITEM', localId: 'no-such-product', externalId: String(item.id), expectedLinkId: null, commandId: command() }))
            .rejects.toMatchObject({ status: 404, details: { reason: 'CRM_PRODUCT_NOT_FOUND' } });
    });

    it('never opens a private account finance does not see', async () => {
        const finance = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const conn = await fixtureConnection(finance);
        const mine = await createCrmAccount(seller, { name: `Private ${SUITE}`, visibility: 'PRIVATE' });
        await expect(setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: mine.id, externalId: String(fixtureCompany(conn.id).customers[6].id), expectedLinkId: null, commandId: command() }))
            .rejects.toMatchObject({ status: 404, details: { reason: 'CRM_ACCOUNT_NOT_FOUND' } });
    });

    it('lets the database retire a link once and never rewrite or delete it', async () => {
        const finance = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const conn = await fixtureConnection(finance);
        const customers = fixtureCompany(conn.id).customers;
        const account = await createCrmAccount(seller, { name: `Frozen ${SUITE}` });
        const { link } = await setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: String(customers[7].id), expectedLinkId: null, commandId: command() });
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmAccountingCustomerLink" SET "externalCustomerId" = '1' WHERE "id" = $1`, link!.id)))
            .rejects.toThrow(/CRM_ACCOUNTING_LINK_FROZEN/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmAccountingCustomerLink" WHERE "id" = $1`, link!.id)))
            .rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(
            `INSERT INTO "CrmAccountingCustomerLink" ("id", "tenantId", "connectionId", "accountId", "externalCustomerId", "linkBasis", "linkedByUserId", "commandId", "commandFingerprint")
             VALUES ($1, $2, $3, $4, $5, 'TYPED', $6, $7, repeat('a', 64))`,
            `link-${randomUUID()}`, T1, conn.id, account.id, String(customers[8].id), user.manager, command(),
        ))).rejects.toThrow(/duplicate key|unique/);
        await setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: null, expectedLinkId: link!.id, commandId: command() });
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmAccountingCustomerLink" SET "state" = 'EFFECTIVE' WHERE "id" = $1`, link!.id)))
            .rejects.toThrow(/CRM_ACCOUNTING_LINK_STEP|CrmAccountingCustomerLink_shape/);
    });
});

describe('the book’s own records', () => {
    it('suggest only by a verified company number or a name one record holds, and never one already linked', async () => {
        const finance = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const conn = await fixtureConnection(finance);
        const customers = fixtureCompany(conn.id).customers;
        // customers[1] by name, customers[2] by a verified company number, customers[3] by a name two accounts share.
        const byName = await createCrmAccount(seller, { name: customers[1].name });
        const byNumber = await createCrmAccount(seller, { name: `Numbered ${SUITE}` });
        await prisma.crmIdentifier.create({
            data: { tenantId: T1, accountId: byNumber.id, kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: customers[2].eik, verified: true, verifiedAt: new Date(), verifiedByUserId: user.manager },
        });
        await createCrmAccount(seller, { name: customers[3].name });
        await createCrmAccount(seller, { name: customers[3].name });

        const page = await listCrmAccountingProviderRecords(finance, conn.id, { kind: 'CUSTOMER', page: 1 });
        expect(page).toMatchObject({ failure: null, page: 1, nextPage: 2, lastPage: 3 });
        const of = (i: number) => page.records.find((r) => r.externalId === String(customers[i].id))!;
        expect(of(1).suggestion).toEqual({ localId: byName.id, localLabel: customers[1].name, basis: 'NAME' });
        expect(of(2).suggestion).toEqual({ localId: byNumber.id, localLabel: `Numbered ${SUITE}`, basis: 'COMPANY_NUMBER' });
        expect(of(3).suggestion).toBeNull();

        await setCrmAccountingLink(finance, conn.id, { kind: 'CUSTOMER', localId: byNumber.id, externalId: String(customers[9].id), expectedLinkId: null, commandId: command() });
        const after = await listCrmAccountingProviderRecords(finance, conn.id, { kind: 'CUSTOMER', page: 1 });
        const ofAfter = (i: number) => after.records.find((r) => r.externalId === String(customers[i].id))!;
        expect(ofAfter(2).suggestion).toBeNull();
        expect(ofAfter(9).linked).toMatchObject({ localId: byNumber.id, localLabel: `Numbered ${SUITE}` });
        expect(await prisma.crmAccountingCustomerLink.count({ where: { tenantId: T1, connectionId: conn.id } })).toBe(1);

        mockFaults.current = { status: { customers: 503 } };
        expect(await listCrmAccountingProviderRecords(finance, conn.id, { kind: 'CUSTOMER' })).toMatchObject({ failure: 'UNAVAILABLE', records: [] });
        mockFaults.current = {};
        const items = await listCrmAccountingProviderRecords(finance, conn.id, { kind: 'ITEM' });
        expect(items.records).toHaveLength(fixtureCompany(conn.id).items.length);
    });
});

describe('another workspace, or one without CRM', () => {
    it('sees and changes nothing', async () => {
        const finance = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const conn = await fixtureConnection(finance);
        const account = await createCrmAccount(seller, { name: `Isolated ${SUITE}` });
        const foreign = await ctxOf(T3, user.owner3);

        expect((await listCrmAccountingConnections(foreign, { includeDisabled: true })).connections.map((c) => c.id)).not.toContain(conn.id);
        await expect(getCrmAccountingConnection(foreign, conn.id)).rejects.toMatchObject({ status: 404 });
        await expect(checkCrmAccountingConnection(foreign, conn.id, { expectedVersion: conn.version })).rejects.toMatchObject({ status: 404 });
        await expect(updateCrmAccountingConnection(foreign, conn.id, { expectedVersion: conn.version, disabled: true })).rejects.toMatchObject({ status: 404 });
        await expect(listCrmAccountingLinks(foreign, conn.id, { kind: 'CUSTOMER' })).rejects.toMatchObject({ status: 404 });
        await expect(listCrmAccountingProviderRecords(foreign, conn.id, { kind: 'CUSTOMER' })).rejects.toMatchObject({ status: 404 });
        const own = await fixtureConnection(foreign);
        await expect(setCrmAccountingLink(foreign, own.id, { kind: 'CUSTOMER', localId: account.id, externalId: String(fixtureCompany(own.id).customers[0].id), expectedLinkId: null, commandId: command() }))
            .rejects.toMatchObject({ status: 404, details: { reason: 'CRM_ACCOUNT_NOT_FOUND' } });

        const noCrm = await ctxOf(T2, user.owner2);
        for (const attempt of [
            () => listCrmAccountingConnections(noCrm),
            () => createCrmAccountingConnection(noCrm, { provider: 'FIXTURE', connectionLabel: nextLabel() }),
            () => getCrmAccountingConnection(noCrm, conn.id),
            () => setCrmAccountingLink(noCrm, conn.id, { kind: 'CUSTOMER', localId: account.id, externalId: '1', expectedLinkId: null, commandId: command() }),
        ]) {
            await expect(attempt()).rejects.toMatchObject({ status: 404 });
        }
        expect(await prisma.crmAccountingConnection.count({ where: { tenantId: T2 } })).toBe(0);
        expect(await prisma.crmAccountingCustomerLink.count({ where: { tenantId: { in: [T2, T3] } } })).toBe(0);
    });
});
