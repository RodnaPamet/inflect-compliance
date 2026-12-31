/**
 * A search finds the text as it was typed, on a real Postgres (#6918): `%`, `_` and `\` stand
 * for themselves in the lists and in the palette. The guard of the same name holds every
 * place to it; `scanner-asset-link.test.ts` has the case of an equality.
 */
import { randomUUID } from 'crypto';

import { listAssets } from '@/app-layer/usecases/asset';
import { listEmployees } from '@/app-layer/usecases/personnel';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import type { RequestContext } from '@/app-layer/types';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';

const prisma = prismaTestClient();
const NAMES = ['Disk 100% full', 'Disk 1000 files', 'Host web_1', 'Host web-1', 'Path C:\\temp', 'Path C:temp'];
let ctx: RequestContext;

beforeAll(async () => {
    const mark = randomUUID().slice(0, 8);
    const tenant = await createTenantWithDek({ name: mark, slug: `literal-${mark}` });
    ctx = makeRequestContext('ADMIN', { tenantId: tenant.id, tenantSlug: tenant.slug, userId: 'nobody' });
    await prisma.asset.createMany({ data: NAMES.map((name) => ({ tenantId: tenant.id, name, type: 'APPLICATION' as const })) });
    await prisma.employee.createMany({ data: NAMES.map((fullName, i) => ({ tenantId: tenant.id, fullName, workEmail: `p${i}-${mark}@example.com` })) });
});
afterAll(async () => {
    const tenantId = ctx.tenantId;
    await prisma.employee.deleteMany({ where: { tenantId } });
    await prisma.asset.deleteMany({ where: { tenantId } });
    await deleteAuditRowsForTenants(prisma, tenantId);
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
});

describe.each([
    ['%', '100%', ['Disk 100% full']],
    ['_', 'WEB_1', ['Host web_1']],
    ['a backslash', 'C:\\t', ['Path C:\\temp']],
    // As a pattern, a text that ends in one is no pattern at all.
    ['a backslash at the end', 'C:\\', ['Path C:\\temp']],
])('%s', (_sign, typed, found) => {
    it('in a list', async () => {
        expect((await listAssets(ctx, { q: typed })).map((a) => a.name)).toEqual(found);
        expect((await listEmployees(ctx, { search: typed })).employees.map((e) => e.fullName)).toEqual(found);
    });

    it('in the palette', async () => {
        const { hits } = await getUnifiedSearch(ctx, typed);
        expect(hits.filter((h) => h.type === 'asset').map((h) => h.title)).toEqual(found);
    });
});
