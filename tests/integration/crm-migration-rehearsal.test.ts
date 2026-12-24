/**
 * P13.1b — CRM CUTOVER, RETENTION AND DELETION REHEARSAL (Inflect Business),
 * with synthetic data against the real database.
 *
 * One workspace's CRM is read through the migration API (`inflect-crm-migration/1`),
 * turned into CSV files (`crmCutoverFiles`) and imported into another
 * workspace through CRM's own import, never around it. Then:
 *
 *   • the cutover reconciles: every team record arrived under its source id,
 *     nothing unexpected arrived, and every link the CSV can carry is there;
 *     what it cannot carry (a second account link, a private record) is named;
 *   • a re-run of the same files creates nothing (each row matches its alias);
 *   • a record dropped from the import is a named gap, never a pass;
 *   • the deletion rehearsal reverses both imports: the target holds no CRM
 *     record again, while the import journal and the audit trail (the
 *     retained evidence) stay.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount, linkCrmPersonToAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { getCrmImport, mapCrmImport, stageCrmImport } from '@/app-layer/usecases/crm/imports';
import { commitCrmImport, reverseCrmImport } from '@/app-layer/usecases/crm/import-commit';
import { readCrmMigrationPage, readCrmMigrationSummary } from '@/app-layer/usecases/crm/migration';
import { crmCutoverFiles, reconcileCrmCutover, type CrmCutoverFiles } from '@/lib/crm/migration-cutover';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `crmr-o-${SUITE}`;
const SOURCE = `crmr-src-${SUITE}`;
const TARGET = `crmr-dst-${SUITE}`;
const TENANTS = [SOURCE, TARGET];
const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
let orgId = '';
const user: Record<'srcOwner' | 'seller' | 'dstOwner', string> = { srcOwner: '', seller: '', dstOwner: '' };
const id: Record<string, string> = {};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(), userId, tenantId: t.tenant.id, tenantSlug: t.tenant.slug, role: t.role,
        membershipRole: t.membership.role, permissions: t.permissions, appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

async function exported(ctx: RequestContext, kind: 'accounts' | 'people' | 'account-people') {
    const rows: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i += 1) {
        const page = await readCrmMigrationPage(ctx, kind, cursor, 3);
        rows.push(...page.rows);
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
    }
    return rows;
}

const encoder = new TextEncoder();

async function imported(ctx: RequestContext, key: string, kind: 'ACCOUNTS' | 'PEOPLE', csv: string) {
    const staged = await stageCrmImport(ctx, { importKey: key, kind, sourceCode: `cutover-${SUITE}`, bytes: encoder.encode(csv) });
    const header = csv.split('\n')[0].split(',').map((c) => c.replace(/"/g, ''));
    const mapping = Object.fromEntries(header.map((h, i) => [h, i]));
    const mapped = await mapCrmImport(ctx, staged.batch.id, { expectedVersion: staged.batch.version, mapping });
    let last = await commitCrmImport(ctx, mapped.batch.id);
    let created = last.created;
    let matched = last.matched;
    for (let i = 0; i < 10 && last.remaining > 0; i += 1) {
        last = await commitCrmImport(ctx, mapped.batch.id);
        created += last.created;
        matched += last.matched;
    }
    return { batchId: mapped.batch.id, created, matched };
}

/** The target's records, named by the SOURCE ids their aliases carry. */
async function targetState() {
    const aliases = await prisma.crmImportAlias.findMany({
        where: { tenantId: TARGET, sourceCode: `cutover-${SUITE}`, rowKey: { startsWith: 'ext:' } },
        select: { kind: true, rowKey: true, accountId: true, personId: true },
    });
    const accounts = new Map<string, string>();
    const people = new Map<string, string>();
    for (const a of aliases) {
        const sourceId = a.rowKey.slice(4);
        if (a.kind === 'ACCOUNTS' && a.accountId) accounts.set(sourceId, a.accountId);
        if (a.kind === 'PEOPLE' && a.personId) people.set(sourceId, a.personId);
    }
    const back = (map: Map<string, string>) => new Map([...map].map(([s, t]) => [t, s]));
    const accountSource = back(accounts);
    const personSource = back(people);
    const links = (await prisma.crmAccountPerson.findMany({ where: { tenantId: TARGET }, select: { accountId: true, personId: true } }))
        .map((l) => ({ accountId: accountSource.get(l.accountId) ?? `?${l.accountId}`, personId: personSource.get(l.personId) ?? `?${l.personId}` }));
    return { accounts, people, links };
}

let files: CrmCutoverFiles;
let source: { accounts: Record<string, unknown>[]; people: Record<string, unknown>[]; 'account-people': Record<string, unknown>[] };
const batch: Record<string, string> = {};

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'CRM' } });
    for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `crmr-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CRM ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: SOURCE, userId: user.srcOwner, role: Role.OWNER },
            { tenantId: SOURCE, userId: user.seller, role: Role.EDITOR },
            { tenantId: TARGET, userId: user.dstOwner, role: Role.OWNER },
        ],
    });
    const seller = await ctxOf(SOURCE, user.seller);
    id.alpha = (await createCrmAccount(seller, {
        name: 'Алфа Синтетик ООД', identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '200000017' }],
    })).id;
    id.beta = (await createCrmAccount(seller, { name: 'Beta Synthetic Ltd' })).id;
    id.formula = (await createCrmAccount(seller, { name: 'Gamma = Synthetic' })).id;
    id.private = (await createCrmAccount(seller, { name: 'Private Synthetic', visibility: 'PRIVATE' })).id;
    id.ana = (await createCrmPerson(seller, { fullName: 'Ана Синтетична', email: 'ana@example.test', accountId: id.alpha })).id;
    await linkCrmPersonToAccount(seller, id.beta, { personId: id.ana });
    id.bob = (await createCrmPerson(seller, { fullName: 'Bob Synthetic', accountId: id.beta })).id;
    id.loner = (await createCrmPerson(seller, { fullName: 'Lone Synthetic' })).id;

    const srcOwner = await ctxOf(SOURCE, user.srcOwner);
    source = {
        accounts: await exported(srcOwner, 'accounts'),
        people: await exported(srcOwner, 'people'),
        'account-people': await exported(srcOwner, 'account-people'),
    };
    files = crmCutoverFiles(source);
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmImportJournalEntry.deleteMany(inTenants);
    await prisma.crmImportAlias.deleteMany(inTenants);
    await prisma.crmImportRow.deleteMany(inTenants);
    await prisma.crmImportBatch.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

const reconciliation = async () =>
    reconcileCrmCutover({
        files,
        sourceAccounts: source.accounts.map((a) => a.id as string),
        sourcePeople: source.people.map((p) => p.id as string),
        sourceLinks: source['account-people'].map((l) => ({ personId: l.personId as string, accountId: l.accountId as string })),
        targetAliases: await targetState(),
        targetLinks: (await targetState()).links,
    });

describe('cutover', () => {
    it('names what the CSV import cannot carry before anything moves', () => {
        // The private account is its owner's; the owner exporting never saw it.
        expect(source.accounts.map((a) => a.id)).not.toContain(id.private);
        expect(files.accounts.rows).toBe(3);
        expect(files.people.rows).toBe(3);
        expect(files.unmigratedLinks).toEqual([{ personId: id.ana, accountId: [id.alpha, id.beta].sort()[1] }]);
        // A name that reads as a formula is neutralised in the file.
        expect(files.accounts.csv).toContain('"Gamma = Synthetic"');
    });

    it('is incomplete before the import, by name', async () => {
        const r = await reconciliation();
        expect(r.complete).toBe(false);
        expect(r.missing.accounts).toHaveLength(3);
    });

    it('imports through CRM’s own import and reconciles every record and link', async () => {
        const dst = await ctxOf(TARGET, user.dstOwner);
        const a = await imported(dst, `cut-acc-${SUITE}`, 'ACCOUNTS', files.accounts.csv);
        const p = await imported(dst, `cut-ppl-${SUITE}`, 'PEOPLE', files.people.csv);
        batch.accounts = a.batchId;
        batch.people = p.batchId;
        expect([a.created, p.created]).toEqual([3, 3]);
        const r = await reconciliation();
        expect(r).toEqual({ missing: { accounts: [], people: [] }, unexpected: { accounts: [], people: [] }, missingLinks: [], complete: true });
        const summary = await readCrmMigrationSummary(dst);
        expect(summary.counts).toMatchObject({ accounts: 3, people: 3, 'account-people': 2 });
        const alpha = (await targetState()).accounts.get(id.alpha)!;
        expect(await prisma.crmIdentifier.count({ where: { tenantId: TARGET, accountId: alpha, value: '200000017' } })).toBe(1);
    });

    it('creates nothing when the same files are imported again', async () => {
        const dst = await ctxOf(TARGET, user.dstOwner);
        const a = await imported(dst, `cut-acc2-${SUITE}`, 'ACCOUNTS', files.accounts.csv);
        const p = await imported(dst, `cut-ppl2-${SUITE}`, 'PEOPLE', files.people.csv);
        expect([a.created, p.created]).toEqual([0, 0]);
        expect([a.matched, p.matched]).toEqual([3, 3]);
        batch.accounts2 = a.batchId;
        batch.people2 = p.batchId;
        expect(await prisma.crmAccount.count({ where: { tenantId: TARGET } })).toBe(3);
    });

    it('names a record that did not arrive', async () => {
        const state = await targetState();
        const lost = new Map(state.people);
        lost.delete(id.bob);
        const r = reconcileCrmCutover({
            files,
            sourceAccounts: source.accounts.map((x) => x.id as string),
            sourcePeople: source.people.map((x) => x.id as string),
            sourceLinks: source['account-people'].map((l) => ({ personId: l.personId as string, accountId: l.accountId as string })),
            targetAliases: { accounts: state.accounts, people: lost },
            targetLinks: state.links.filter((l) => l.personId !== id.bob),
        });
        expect(r.complete).toBe(false);
        expect(r.missing.people).toEqual([id.bob]);
        expect(r.missingLinks).toEqual([{ personId: id.bob, accountId: id.beta }]);
    });
});

describe('deletion and retention', () => {
    it('reverses the cutover: no CRM record remains, the journal and the audit trail do', async () => {
        const dst = await ctxOf(TARGET, user.dstOwner);
        for (const key of ['people2', 'accounts2', 'people', 'accounts']) {
            const now = await getCrmImport(dst, batch[key]);
            const reversed = await reverseCrmImport(dst, batch[key], { expectedVersion: now.version });
            expect(reversed.batch.status).toBe('REVERSED');
            expect(reversed.counts.pending).toBe(0);
        }
        expect(await prisma.crmAccount.count({ where: { tenantId: TARGET } })).toBe(0);
        expect(await prisma.crmPerson.count({ where: { tenantId: TARGET } })).toBe(0);
        expect(await prisma.crmAccountPerson.count({ where: { tenantId: TARGET } })).toBe(0);
        expect((await reconciliation()).complete).toBe(false);
        // Retained: what was done and undone, by whom and when.
        expect(await prisma.crmImportJournalEntry.count({ where: { tenantId: TARGET } })).toBeGreaterThan(0);
        expect(await prisma.auditLog.count({ where: { tenantId: TARGET, action: 'CRM_IMPORT_COMMITTED' } })).toBeGreaterThan(0);
        // The source is untouched by any of it.
        expect(await prisma.crmAccount.count({ where: { tenantId: SOURCE } })).toBe(4);
    });
});
