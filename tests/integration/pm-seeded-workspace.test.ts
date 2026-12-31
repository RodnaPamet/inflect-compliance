/**
 * The seed's PM workspace is really open to the people the security scan and
 * the browser suite sign in as (Islestone module HM).
 *
 * The scan workflows sign in as the people below and start at the module's
 * home. If the seed stopped granting the module, or a workflow stopped naming
 * the workspace in its release flag, every page of the module would answer
 * with a redirect to the Platform's own, and a scan of those is green. The
 * workflows check it themselves at night; this asks it on every pull request.
 *
 * The flag is read FROM the workflow files and `.env.e2e.example`, never
 * written here, and the seed is the one `prisma/seed.ts` calls. Each of the
 * two halves of "holds the module" is then taken away in turn, which is what
 * shows that the question asked is the one the pages ask.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { PrismaClient } from '@prisma/client';
import * as yaml from 'js-yaml';

import { resolveMemberContext } from '@/app-layer/context-system';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { moduleClosedHome } from '@/lib/modules/closed-home';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { hashForLookup } from '@/lib/security/encryption';

import { PM_SEED_ORG_SLUG, PM_SEED_OWNER_EMAIL, PM_SEED_PROJECT_KEY, PM_SEED_READER_EMAIL, PM_SEED_WORKSPACE_SLUG, seedPmWorkspace } from '../../prisma/pm-workspace-seed';
import { PM_ORG_SLUG, PM_TENANT_SLUG } from '../../scripts/mobile-audit/routes';
import { PM_OWNER_USER } from '../../scripts/mobile-audit/users';
import { PM_E2E_WORKSPACE_SLUGS } from '../e2e/pm-workspace-names';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const ROOT = path.resolve(__dirname, '../..');
const FLAG = 'MODULE_PREVIEW_PM_TENANTS';

interface ScanUser {
    role: string;
    email: string;
    home?: string;
}
interface ScanJob {
    env: Record<string, string>;
    strategy: { matrix: { user: ScanUser[] } };
}

/** The one job of a scan workflow that signs people in; the nightly has a second, which builds the application for it. */
function scanJob(file: string): ScanJob {
    const workflow = yaml.load(fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8')) as { jobs: Record<string, Partial<ScanJob>> };
    const [job, ...rest] = Object.values(workflow.jobs).filter((j): j is ScanJob => j.strategy?.matrix.user !== undefined);
    if (!job || rest.length > 0) throw new Error(`${file} should hold one job that signs people in`);
    return job;
}

function e2eFlag(): string {
    const line = fs.readFileSync(path.join(ROOT, '.env.e2e.example'), 'utf8').split('\n').find((l) => l.startsWith(`${FLAG}=`));
    return line?.slice(FLAG.length + 1) ?? '';
}

const scans = ['dast.yml', 'dast-full.yml'].map((file) => ({ file, job: scanJob(file) }));
/** Every person a scan signs in as to scan the module. */
const scanners = scans.flatMap(({ file, job }) => job.strategy.matrix.user.filter((u) => u.home?.endsWith('/pm')).map((u) => ({ file, flag: job.env[FLAG], ...u })));

describeFn("the seed's PM workspace", () => {
    const prisma: PrismaClient = prismaTestClient();
    const savedFlag = process.env[FLAG];
    let tenantId = '';
    /** A database that `prisma/seed.ts` filled already keeps its workspace. */
    let alreadySeeded = false;

    const userId = async (email: string) => (await prisma.user.findUniqueOrThrow({ where: { emailHash: hashForLookup(email) }, select: { id: true } })).id;
    /** Where the module's own layout would send this person: `null` lets them in. */
    const refusalFor = async (email: string) => modulePageRefusalTarget('PM', PM_SEED_WORKSPACE_SLUG, await userId(email));

    beforeAll(async () => {
        process.env[FLAG] = scans[0]!.job.env[FLAG];
        alreadySeeded = (await prisma.tenant.count({ where: { slug: PM_SEED_WORKSPACE_SLUG } })) > 0;
        tenantId = (await seedPmWorkspace(prisma, 'not-a-password-hash')).tenantId;
    }, 60_000);

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env[FLAG];
        else process.env[FLAG] = savedFlag;
        if (alreadySeeded) {
            await prisma.$disconnect();
            return;
        }
        const org = await prisma.organization.findUnique({ where: { slug: PM_SEED_ORG_SLUG }, select: { id: true } });
        const people = await prisma.user.findMany({ where: { emailHash: { in: [PM_SEED_OWNER_EMAIL, PM_SEED_READER_EMAIL].map((e) => hashForLookup(e)) } }, select: { id: true } });
        const ids = people.map((p) => p.id);
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.workItem.updateMany({ where: { tenantId }, data: { assigneeId: null, waitingOnUserId: null } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenantOnboarding.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        if (org) {
            await deleteOrgAuditRowsForOrganizations(prisma, [org.id]);
            await prisma.organization.deleteMany({ where: { id: org.id } });
        }
        await deleteAuditRowsForUsers(prisma, ids);
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
        await prisma.$disconnect();
    }, 60_000);

    it('is what both scans start in: each names the workspace in its flag, its people and its first page', () => {
        expect(scanners.map((s) => [s.file, s.role, s.email, s.home, s.flag])).toEqual([
            ['dast.yml', 'pm-owner', PM_SEED_OWNER_EMAIL, `/t/${PM_SEED_WORKSPACE_SLUG}/pm`, PM_SEED_WORKSPACE_SLUG],
            ['dast.yml', 'pm-reader', PM_SEED_READER_EMAIL, `/t/${PM_SEED_WORKSPACE_SLUG}/pm`, PM_SEED_WORKSPACE_SLUG],
            ['dast-full.yml', 'pm-owner', PM_SEED_OWNER_EMAIL, `/t/${PM_SEED_WORKSPACE_SLUG}/pm`, PM_SEED_WORKSPACE_SLUG],
        ]);
    });

    it('opens to every person a scan signs in as', async () => {
        const refused = [];
        for (const s of scanners) refused.push(await refusalFor(s.email));
        expect(refused).toEqual(scanners.map(() => null));
    });

    it('gives the owner the module whole and the reader its reading keys', async () => {
        const context = async (email: string) => {
            const ctx = await resolveMemberContext({ tenantId, userId: await userId(email), job: 'pm-seeded-workspace' });
            if (!ctx) throw new Error(`${email} is no member`);
            return [ctx.heldModules, holdsPmKey(ctx, 'pm_work_items', 'view'), holdsPmKey(ctx, 'pm_work_items', 'edit'), holdsPmKey(ctx, 'pm_admin', 'manage')];
        };
        expect(await context(PM_SEED_OWNER_EMAIL)).toEqual([['PM'], true, true, true]);
        expect(await context(PM_SEED_READER_EMAIL)).toEqual([['PM'], true, false, false]);
    });

    it('holds one record of each kind that has a page of its own', async () => {
        const where = { tenantId };
        expect({
            projects: (await prisma.project.findMany({ where, select: { keyPrefix: true } })).map((p) => p.keyPrefix),
            workItems: await prisma.workItem.count({ where }),
            comments: await prisma.pmComment.count({ where }),
            cycles: await prisma.cycle.count({ where }),
            milestones: await prisma.milestone.count({ where }),
            goals: await prisma.goal.count({ where }),
            initiatives: await prisma.initiative.count({ where }),
            pages: await prisma.page.count({ where }),
            checklists: await prisma.checklist.count({ where }),
            dashboards: await prisma.dashboard.count({ where }),
        }).toEqual({ projects: [PM_SEED_PROJECT_KEY], workItems: 5, comments: 1, cycles: 1, milestones: 1, goals: 1, initiatives: 1, pages: 3, checklists: 1, dashboards: 1 });
    });

    it('is made once: a second run changes nothing', async () => {
        expect(await seedPmWorkspace(prisma, 'not-a-password-hash')).toEqual({ tenantId, records: 'kept' });
    });

    it('is named for the browser suite too, with the workspaces its tests make', () => {
        expect(e2eFlag().split(',')).toEqual([PM_SEED_WORKSPACE_SLUG, ...PM_E2E_WORKSPACE_SLUGS]);
    });

    it('is where the nightly phone audit measures the module, with the two pages behind a switch open', () => {
        const workflow = yaml.load(fs.readFileSync(path.join(ROOT, '.github/workflows/mobile-audit.yml'), 'utf8')) as { jobs: { audit: { env: Record<string, string> } } };
        const env = workflow.jobs.audit.env;
        expect({ flag: env[FLAG], forms: env.PM_INTAKE_PUBLIC_FORMS, imports: env.PM_IMPORTS }).toEqual({ flag: PM_SEED_WORKSPACE_SLUG, forms: '1', imports: '1' });
        expect({ workspace: PM_TENANT_SLUG, organization: PM_ORG_SLUG, email: PM_OWNER_USER.email }).toEqual({ workspace: PM_SEED_WORKSPACE_SLUG, organization: PM_SEED_ORG_SLUG, email: PM_SEED_OWNER_EMAIL });
    });

    it('is closed to all of them when the flag stops naming it', async () => {
        process.env[FLAG] = 'some-other-workspace';
        try {
            expect(await refusalFor(PM_SEED_OWNER_EMAIL)).toBe(moduleClosedHome(PM_SEED_WORKSPACE_SLUG));
            // The seed says so instead of failing on the module's gate.
            expect((await seedPmWorkspace(prisma, 'not-a-password-hash')).records).toBe('flag-off');
        } finally {
            process.env[FLAG] = scans[0]!.job.env[FLAG];
        }
    });

    it('is closed to all of them when the organization loses the grant, and the seed grants it again', async () => {
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: PM_SEED_ORG_SLUG, module: 'PM', granted: false });
        expect(await refusalFor(PM_SEED_OWNER_EMAIL)).toBe(moduleClosedHome(PM_SEED_WORKSPACE_SLUG));
        expect(await refusalFor(PM_SEED_READER_EMAIL)).toBe(moduleClosedHome(PM_SEED_WORKSPACE_SLUG));
        await seedPmWorkspace(prisma, 'not-a-password-hash');
        expect(await refusalFor(PM_SEED_OWNER_EMAIL)).toBeNull();
    });
});
