/**
 * What a person types is found AS THEY TYPED IT, against the real database
 * (#6918): `%`, `_` and `\` are text, not "anything" and "any letter".
 *
 * One pair per list: the record asked for, and the one its pattern would also
 * have matched. The lint rule `local/like-text-is-escaped` holds the rest.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { listAssets } from '@/app-layer/usecases/asset';
import { listControls } from '@/app-layer/usecases/control/queries';
import { listEmployees } from '@/app-layer/usecases/personnel';
import { listRisks } from '@/app-layer/usecases/risk';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import { listVendors } from '@/app-layer/usecases/vendor';

const prisma: PrismaClient = prismaTestClient();
const tenantId = `lit-${randomUUID()}`;
const userId = `lit-${randomUUID()}`;
const ctx = makeRequestContext('ADMIN', { tenantId, userId, tenantSlug: tenantId });
const sorted = (names: string[]) => [...names].sort();

beforeAll(async () => {
    const email = `${userId}@example.test`;
    await prisma.tenant.create({ data: { id: tenantId, name: 'Literal', slug: tenantId } });
    await prisma.user.create({ data: { id: userId, email, emailHash: hashForLookup(email) } });
    await prisma.tenantMembership.create({ data: { tenantId, userId, role: 'ADMIN', status: 'ACTIVE' } });
    for (const name of ['Backup 100% done', 'Backup 1000 done', 'srv_a', 'srvXa', 'share\\hr', 'share-hr']) {
        await prisma.asset.create({ data: { tenantId, name, type: 'SYSTEM' } });
        await prisma.control.create({ data: { tenantId, name } });
        await prisma.risk.create({ data: { tenantId, title: name } });
        await prisma.vendor.create({ data: { tenantId, name } });
    }
    for (const name of ['john_doe', 'johnXdoe']) {
        await prisma.employee.create({ data: { tenantId, fullName: name, workEmail: `${name}@example.test` } });
    }
});

afterAll(async () => {
    const where = { tenantId };
    for (const table of [prisma.asset, prisma.control, prisma.risk, prisma.vendor, prisma.employee] as { deleteMany(a: object): Promise<unknown> }[]) {
        await table.deleteMany({ where });
    }
    await deleteAuditRowsForTenants(prisma, [tenantId]);
    await prisma.tenantMembership.deleteMany({ where });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
});

describe.each([
    ['assets', async (q: string) => (await listAssets(ctx, { q })).map((r) => r.name)],
    ['controls', async (q: string) => (await listControls(ctx, { q })).map((r) => r.name)],
    ['risks', async (q: string) => (await listRisks(ctx, { q })).map((r) => r.title)],
    ['suppliers', async (q: string) => (await listVendors(ctx, { q })).map((r) => r.name)],
])('the list of %s', (_what, search) => {
    it.each([
        ['100%', ['Backup 100% done']],
        ['srv_a', ['srv_a']],
        // A text that ends in a backslash was an invalid pattern.
        ['share\\', ['share\\hr']],
        // And an ordinary text finds what it always did, whatever its case.
        ['BACKUP', ['Backup 100% done', 'Backup 1000 done']],
    ])('finds %s as it is written', async (q, names) => {
        expect(sorted(await search(q))).toEqual(sorted(names));
    });
});

it('an address with an underscore is one person’s', async () => {
    const found = await listEmployees(ctx, { search: 'john_doe@' });
    expect(found.employees.map((e) => e.fullName)).toEqual(['john_doe']);
});

it('the main search reads the same way', async () => {
    const titles = (await getUnifiedSearch(ctx, 'srv_a')).hits.map((h) => h.title);
    expect(new Set(titles)).toEqual(new Set(['srv_a']));
});
