/**
 * Who reaches the evidence-gap panel, asked of the REAL request context, and
 * what an open page gets once something behind it has changed.
 *
 * The panel's own suite hands its route a context it made. This one mocks the
 * session only, so `getTenantCtx` resolves the membership, the workspace's
 * modules and the API key itself, from the database, for every request.
 *
 *   - A deactivated or removed member, and a member of another organization's
 *     workspace, are refused with nothing in the answer. A person who is an
 *     admin in one organization and a reader in another is each, per workspace.
 *   - ACCESS TAKEN AWAY BETWEEN DISPLAY AND DRILL-DOWN: the panel's route, the
 *     control and the evidence its rows link to are refused, not served.
 *   - A MAPPING CHANGED BETWEEN TWO READS relabels or removes its row.
 *   - THE ROLLBACK: on, off and on again gives the answer, nothing, and the same
 *     answer, each change audited, with no coverage figure moved.
 *   - THE MODULES a workspace holds, or no longer holds, change nothing here;
 *     an organization limited to its modules has no framework page at all.
 *   - AN API KEY needs `admin:read`; no agent tool, search or export carries it.
 */
import { NextRequest } from 'next/server';
import type { GrantedModule, PrismaClient } from '@prisma/client';

const authMock = jest.fn();
let sessionId: string | null = null;
jest.mock('@/auth', () => ({ __esModule: true, auth: () => authMock(), authOptions: {}, signOut: jest.fn() }));
jest.mock('@/lib/security/session-tracker', () => ({
    ...jest.requireActual('@/lib/security/session-tracker'),
    currentSessionIdOf: async () => sessionId,
    currentSessionIdFromCookies: async () => sessionId,
}));

import { DB_AVAILABLE } from './db-helper';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { readFileSync } from 'fs';
import path from 'path';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { computeCoverage } from '@/app-layer/usecases/framework';
import { updateTenantSecurityConfig } from '@/app-layer/usecases/tenant-security-settings';
import * as gapsRoute from '@/app/api/t/[tenantSlug]/frameworks/[frameworkKey]/evidence-gaps/route';
import * as controlRoute from '@/app/api/t/[tenantSlug]/controls/[controlId]/page-data/route';
import * as evidenceRoute from '@/app/api/t/[tenantSlug]/evidence/[id]/route';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const prisma: PrismaClient = prismaTestClient();
const PREFIX = 'egacc';
const fx = evidenceGapFixtures(prisma, PREFIX);
const FW = 'EGACC-FW';
const SRC = 'EGACC-SRC';
const HOME = 'egacc-home'; // the first organization's workspace
const AWAY = 'egacc-away'; // the second organization's
const PROFILES = { none: 'egacc-none', crm: 'egacc-crm', erp: 'egacc-erp', both: 'egacc-both', withdrawn: 'egacc-withdrawn', explicit: 'egacc-explicit' } as const;
type Profile = keyof typeof PROFILES;
const MODULES: Record<Profile, GrantedModule[]> = {
    none: [], crm: ['CRM'], erp: ['ERP'], both: ['CRM', 'ERP'], withdrawn: ['CRM'], explicit: ['CRM'],
};
const DAY = 86_400_000;

const orgIds: string[] = [];
const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
let person = ''; // admin at HOME, reader at AWAY
let lapsingControl = '';
let lapsingEvidence = '';

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const call = (handler: unknown, url: string, params: Record<string, string>, bearer?: string) =>
    (handler as Handler)(
        new NextRequest(`http://localhost${url}`, bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}),
        { params: Promise.resolve(params) },
    );
const gaps = (tenant: string, bearer?: string, key = FW) =>
    call(gapsRoute.GET, `/api/t/${tenant}/frameworks/${key}/evidence-gaps`, { tenantSlug: tenant, frameworkKey: key }, bearer);

/** A live session of `userId`, whose claim names every workspace it is asked about. */
async function signIn(userId: string, tenantId: string): Promise<void> {
    sessionId = `${PREFIX}-${userId}-${tenantId}`;
    await prisma.userSession.upsert({
        where: { sessionId },
        update: {},
        create: { sessionId, userId, tenantId, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    authMock.mockResolvedValue({
        user: {
            id: userId, tenantId, role: 'ADMIN', mfaPending: false, mfaPendingTenantIds: [], signInMethod: 'oauth',
            memberships: [{ slug: tenantId, role: 'ADMIN', tenantId }], membershipsTruncated: false,
        },
    });
}

async function expectRefused(res: Response): Promise<void> {
    expect([403, 404]).toContain(res.status);
    const text = await res.text();
    expect(text).not.toContain('lapses');
    expect(text).not.toContain('Control ');
    expect(text).not.toContain('requirements');
}

async function organization(slug: string, modulePolicy: 'LEGACY' | 'EXPLICIT' = 'LEGACY'): Promise<string> {
    const { id } = await prisma.organization.create({ data: { name: slug, slug, modulePolicy } });
    orgIds.push(id);
    return id;
}

/** One control on FW losing its evidence in ten days, and one reaching R.2 through a mapping. */
async function seedGaps(tenantId: string) {
    const linked = await fx.control(tenantId, 'LINKED', [fx.requirements[`${FW}:R.1`]]);
    const mapped = await fx.control(tenantId, 'MAPPED', [fx.requirements[`${SRC}:S.1`]]);
    const retentionUntil = new Date(Date.now() + 10 * DAY);
    const evidence = await fx.evidence(tenantId, 'lapses soon', [linked, mapped], { retentionUntil });
    return { linked, evidence };
}

describeFn('who reaches the evidence-gap panel', () => {
    beforeAll(async () => {
        const target = await fx.framework(FW, ['R.1', 'R.2']);
        const source = await fx.framework(SRC, ['S.1']);
        await fx.mappings(source, target, [['s1-r2', 'S.1', 'R.2', 'EQUAL']]);

        await fx.tenant(HOME, { roles: ['OWNER', 'ADMIN'], organizationId: await organization('egacc-org-home'), panel: true });
        await fx.tenant(AWAY, { roles: ['OWNER'], organizationId: await organization('egacc-org-away'), panel: true });
        ({ linked: lapsingControl, evidence: lapsingEvidence } = await seedGaps(HOME));
        await seedGaps(AWAY);
        person = fx.users[`${HOME}:ADMIN`];

        const profiles = Object.keys(PROFILES) as Profile[];
        const holding = (module: GrantedModule) =>
            profiles
                .filter((p) => MODULES[p].includes(module))
                .map((p) => PROFILES[p])
                .join(',');
        process.env.MODULE_PREVIEW_CRM_TENANTS = holding('CRM');
        process.env.MODULE_PREVIEW_ERP_TENANTS = holding('ERP');
        for (const profile of profiles) {
            const organizationId = await organization(`egacc-org-${profile}`, profile === 'explicit' ? 'EXPLICIT' : 'LEGACY');
            for (const held of MODULES[profile]) {
                const grant = await prisma.organizationModuleGrant.create({ data: { organizationId, module: held } });
                if (profile === 'withdrawn') {
                    await prisma.organizationModuleGrant.update({
                        where: { id: grant.id },
                        data: { revokedAt: new Date(grant.grantedAt.getTime() + 1) },
                    });
                }
            }
            await fx.tenant(PROFILES[profile], { organizationId, panel: true });
            await seedGaps(PROFILES[profile]);
        }
    });

    beforeEach(async () => {
        await prisma.tenantMembership.deleteMany({ where: { tenantId: AWAY, userId: person } });
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: HOME, userId: person } },
            data: { status: 'ACTIVE', role: 'ADMIN' },
        });
        await signIn(person, HOME);
    });

    afterAll(async () => {
        for (const [name, value] of [['CRM', saved.crm], ['ERP', saved.erp]] as const) {
            if (value === undefined) delete process.env[`MODULE_PREVIEW_${name}_TENANTS`];
            else process.env[`MODULE_PREVIEW_${name}_TENANTS`] = value;
        }
        await prisma.userSession.deleteMany({ where: { sessionId: { startsWith: `${PREFIX}-` } } });
        await prisma.tenant.updateMany({ where: { organizationId: { in: orgIds } }, data: { organizationId: null } });
        await fx.cleanup();
        await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
        await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: { in: orgIds } } });
        await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
        await prisma.$disconnect();
    });

    it('answers an admin, and refuses the same person in another organization’s workspace', async () => {
        const home = await gaps(HOME);
        expect(home.status).toBe(200);
        expect(await home.json()).toMatchObject({ status: 'GAPS' });

        await signIn(person, AWAY);
        await expectRefused(await gaps(AWAY));
    });

    it('a person in two organizations is an admin in one and a reader in the other', async () => {
        await prisma.tenantMembership.create({ data: { tenantId: AWAY, userId: person, role: 'READER', status: 'ACTIVE' } });
        expect((await gaps(HOME)).status).toBe(200);

        await signIn(person, AWAY);
        const denials = () => prisma.auditLog.count({ where: { tenantId: AWAY, action: 'AUTHZ_DENIED' } });
        const before = await denials();
        const away = await gaps(AWAY);
        expect(away.status).toBe(403);
        await expectRefused(away);
        expect(await denials()).toBe(before + 1);
    });

    it.each(['DEACTIVATED', 'REMOVED'] as const)('refuses a member who is %s', async (status) => {
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: HOME, userId: person } },
            data: { status },
        });
        await expectRefused(await gaps(HOME));
    });

    it('access taken away while the panel is open: nothing it links to is served either', async () => {
        const shown = await (await gaps(HOME)).json();
        expect(shown.controls[0].evidence[0].evidenceId).toBe(lapsingEvidence);
        const drillDowns = () => [
            call(controlRoute.GET, `/api/t/${HOME}/controls/${lapsingControl}/page-data`, { tenantSlug: HOME, controlId: lapsingControl }),
            call(evidenceRoute.GET, `/api/t/${HOME}/evidence/${lapsingEvidence}`, { tenantSlug: HOME, id: lapsingEvidence }),
        ];
        for (const res of await Promise.all(drillDowns())) expect(res.status).toBe(200);

        // Made a reader: the panel is refused; the records are still a reader's to open.
        const membership = { where: { tenantId_userId: { tenantId: HOME, userId: person } } };
        await prisma.tenantMembership.update({ ...membership, data: { role: 'READER' } });
        await expectRefused(await gaps(HOME));
        for (const res of await Promise.all(drillDowns())) expect(res.status).toBe(200);

        // Deactivated: all three are refused.
        await prisma.tenantMembership.update({ ...membership, data: { status: 'DEACTIVATED' } });
        await expectRefused(await gaps(HOME));
        for (const res of await Promise.all(drillDowns())) await expectRefused(res);
    });

    it('a mapping changed while the panel is open relabels its row, and a retired one removes it', async () => {
        const id = `${PREFIX}-s1-r2`;
        const mapped = async () => {
            const { requirements } = await (await gaps(HOME)).json();
            return requirements
                .filter((r: { via: string }) => r.via === 'INHERITED')
                .map((r: { code: string; witness: { mapping: { id: string; strength: string } } }) => [r.code, r.witness.mapping]);
        };
        expect(await mapped()).toEqual([['R.2', { id, strength: 'EQUAL' }]]);
        await prisma.requirementMapping.update({ where: { id }, data: { strength: 'RELATED' } });
        expect(await mapped()).toEqual([['R.2', { id, strength: 'RELATED' }]]);
        await prisma.requirementMapping.update({ where: { id }, data: { validTo: new Date(Date.now() - 1000) } });
        expect(await mapped()).toEqual([]);
        await prisma.requirementMapping.update({ where: { id }, data: { validTo: null, strength: 'EQUAL' } });
    });

    it('rolled back and restored: on, off and on again, each change audited and no coverage figure moved', async () => {
        const ctx = fx.ctx(HOME, 'ADMIN');
        const answer = async () => {
            const body = await (await gaps(HOME)).json();
            const { now: _now, horizon: _horizon, ...rest } = body;
            return rest;
        };
        const changes = async () =>
            (
                await prisma.auditLog.findMany({
                    where: { tenantId: HOME, action: 'EVIDENCE_GAP_PANEL_SWITCH_CHANGED' },
                    orderBy: { createdAt: 'asc' },
                })
            ).map((row) => (row.detailsJson as { after: { evidenceGapPanelEnabled: boolean } }).after.evidenceGapPanelEnabled);
        const coverage = await computeCoverage(ctx, FW);

        const enabled = await answer();
        expect(enabled).toMatchObject({ enabled: true, status: 'GAPS' });
        await updateTenantSecurityConfig(ctx, { evidenceGapPanelEnabled: false });
        expect(await answer()).toEqual({ enabled: false });
        expect(await computeCoverage(ctx, FW)).toEqual(coverage);
        await updateTenantSecurityConfig(ctx, { evidenceGapPanelEnabled: true });
        expect(await answer()).toEqual(enabled);
        expect(await computeCoverage(ctx, FW)).toEqual(coverage);
        expect(await changes()).toEqual([false, true]);
    });

    it.each(['none', 'crm', 'erp', 'both', 'withdrawn'] as const)(
        'the modules a workspace holds change nothing: %s',
        async (profile) => {
            const tenant = PROFILES[profile];
            await signIn(fx.users[`${tenant}:OWNER`], tenant);
            const res = await gaps(tenant);
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.status).toBe('GAPS');
            expect(body.requirements.map((r: { code: string }) => r.code)).toEqual(['R.1', 'R.2']);
        },
    );

    it('an organization limited to its modules has no evidence-gap answer', async () => {
        await signIn(fx.users[`${PROFILES.explicit}:OWNER`], PROFILES.explicit);
        await expectRefused(await gaps(PROFILES.explicit));
    });

    it('an API key is answered with admin:read, and refused without it', async () => {
        authMock.mockResolvedValue(null);
        sessionId = null;
        const key = async (scopes: string[]) => {
            const { plaintext, keyHash, keyPrefix } = generateApiKey();
            await prisma.tenantApiKey.create({
                data: { tenantId: HOME, name: scopes.join(), keyPrefix, keyHash, scopes, createdById: fx.users[`${HOME}:OWNER`] },
            });
            return plaintext;
        };
        await expectRefused(await gaps(HOME, await key(['frameworks:read', 'evidence:read', 'controls:read'])));
        const res = await gaps(HOME, await key(['admin:read', 'frameworks:read', 'evidence:read']));
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ status: 'GAPS' });
        // And never in another workspace.
        await expectRefused(await gaps(AWAY, await key(['*'])));
    });
});

it('only the panel’s route asks for the panel’s answer: no agent tool, search or export does', () => {
    const callers = repoRelativeFiles()
        .filter((f) => /^src\/.*\.tsx?$/.test(f))
        .filter((f) => /\b(?:getFrameworkEvidenceGaps|projectEvidenceGaps)\(/.test(readFileSync(path.join(REPO_ROOT, f), 'utf8')));
    expect(callers.sort()).toEqual([
        'src/app-layer/services/evidence-gap-projection.ts',
        'src/app-layer/usecases/framework/evidence-gaps.ts',
        'src/app/api/t/[tenantSlug]/frameworks/[frameworkKey]/evidence-gaps/route.ts',
    ]);
});
