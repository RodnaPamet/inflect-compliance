/**
 * `scripts/erp-on.ts` with its real reads and writes: on a hosted deployment the
 * grant and the plan open ERP in the workspace the release flag names, leave its
 * sibling closed, and a second run writes nothing.
 */
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { ACTIVATION_EVENT_ID, WORKSPACE_SLUG, productionDeps, runErpOn } from '../../scripts/erp-on';

let mockMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({
    ...jest.requireActual('@/lib/billing/billing-mode'),
    getBillingMode: () => mockMode,
}));

const prisma = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const NAMED = `erp-on-a-${SUITE}`;
const SIBLING = `erp-on-b-${SUITE}`;
const saved = process.env.MODULE_PREVIEW_ERP_TENANTS;
let orgId = '';

beforeAll(async () => {
    process.env.MODULE_PREVIEW_ERP_TENANTS = NAMED;
    orgId = (await prisma.organization.create({ data: { name: 'erp-on', slug: `erp-on-${SUITE}` } })).id;
    for (const slug of [NAMED, SIBLING]) await prisma.tenant.create({ data: { id: slug, name: slug, slug, organizationId: orgId } });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = saved;
    await deleteAuditRowsForTenants(prisma, [NAMED, SIBLING]);
    await prisma.tenant.deleteMany({ where: { id: { in: [NAMED, SIBLING] } } });
    await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.$disconnect();
});

/** The command, its one fixed workspace standing for `slug`. */
async function run(slug: string, argv: string[]) {
    const real = await productionDeps();
    const lines: string[] = [];
    const code = await runErpOn(argv, {
        ...real,
        read: (asked) => real.read(asked === WORKSPACE_SLUG ? slug : asked),
        print: (l) => lines.push(l),
    });
    return { code, out: lines.join('\n') };
}
const events = () => prisma.moduleBillingEvent.findMany({ where: { organizationId: orgId }, select: { provider: true, providerEventId: true, outcome: true } });

it('reports, opens ERP in the named workspace alone, and a second run changes nothing', async () => {
    const report = await run(NAMED, []);
    expect(report.code).toBe(0);
    expect(report.out).toContain('billing SAAS, ERP granted no, ERP plan NONE (NO_SUBSCRIPTION)');
    expect(report.out).toContain('ERP open no');
    expect(await events()).toEqual([]);

    const done = await run(NAMED, ['--confirm']);
    expect(done.out).toContain('done: ERP is on for the workspace');
    expect(done.code).toBe(0);
    expect(await events()).toEqual([{ provider: 'OPERATOR', providerEventId: ACTIVATION_EVENT_ID, outcome: 'APPLIED' }]);
    expect((await (await productionDeps()).read(SIBLING))?.open).toBe(false);

    const again = await run(NAMED, ['--confirm']);
    expect(again.code).toBe(0);
    expect(again.out).toContain('ERP is on already');
    expect(await events()).toHaveLength(1);
});

it('refuses a workspace that switched ERP off for itself, and one that does not exist', async () => {
    await prisma.tenantModuleOptOut.create({ data: { tenantId: NAMED, module: 'ERP' } });
    const off = await run(NAMED, ['--confirm']);
    expect([off.code, off.out.includes('switched ERP off for itself')]).toEqual([1, true]);
    expect((await run(`missing-${SUITE}`, ['--confirm'])).code).toBe(1);
});
