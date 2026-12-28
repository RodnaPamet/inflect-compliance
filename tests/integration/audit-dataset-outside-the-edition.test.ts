/**
 * Inflect Compliance has nothing of imported client data (Infleqt Audit 6H): not
 * one function its routes and pages call answers there, and nothing works or
 * rings a bell by itself. Held over everything those files import, so a new
 * route is asked too.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { Role, type PrismaClient } from '@prisma/client';

const queue: string[] = [];
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async (name: string) => void queue.push(name)) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);

import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { repoRelativeFiles } from '../helpers/repo-files';
import { sweepDatasets } from '@/app-layer/services/audit-dataset-sweep';
import * as summaries from '@/app-layer/usecases/audit-dataset-summaries';
import * as imports from '@/app-layer/usecases/audit-dataset-import';
import * as datasets from '@/app-layer/usecases/audit-datasets';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const RUN = `dc${randomUUID().slice(0, 8)}`;
const [COMPANYS, ALONE] = [`${RUN}-a`, `${RUN}-b`];
const MODULES: Record<string, object> = { '@/app-layer/usecases/audit-datasets': datasets, '@/app-layer/usecases/audit-dataset-import': imports, '@/app-layer/usecases/audit-dataset-summaries': summaries };

/** What the routes and pages of client data call, by reading their imports. */
function called(): [string, (ctx: RequestContext, ...rest: unknown[]) => Promise<unknown>][] {
    const files = repoRelativeFiles().filter((file) => /^src\/app\/(api\/)?t\/\[tenantSlug\]\/.*audits\/datasets\//.test(file) && /\.tsx?$/.test(file));
    expect(files.filter((file) => file.endsWith('route.ts')).length).toBeGreaterThan(8);
    const found = new Map<string, never>();
    for (const file of files) {
        for (const [, names, from] of readFileSync(file, 'utf8').matchAll(/^import \{([^}]*)\} from '(@\/app-layer\/(?:usecases|services|repositories|jobs)\/[^']+)';/gm)) {
            for (const name of names!.split(',').map((n) => n.trim()).filter((n) => n && !n.startsWith('type '))) {
                expect([file, from, Object.keys(MODULES).includes(from!)]).toEqual([file, from, true]);
                found.set(name, (MODULES[from!] as Record<string, never>)[name]!);
            }
        }
    }
    return [...found];
}

beforeAll(async () => {
    await prisma.organization.create({ data: { id: RUN, name: RUN, slug: RUN, productEdition: 'COMPLIANCE' } });
    for (const id of [COMPANYS, ALONE]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: id === ALONE ? null : RUN } });
});
afterAll(async () => {
    await deleteAuditRowsForTenants(prisma, [COMPANYS, ALONE]);
    await prisma.tenant.deleteMany({ where: { id: { in: [COMPANYS, ALONE] } } });
    await prisma.organization.delete({ where: { id: RUN } });
    await prisma.$disconnect();
});

it('refuses everything its routes and pages call, for an owner', async () => {
    const functions = called();
    expect(functions.map(([name]) => name).sort()).toEqual(expect.arrayContaining(['cancelAuditDataset', 'getDatasetAccess', 'previewImport', 'startImport', 'summariseAuditDatasetAgain']));
    for (const tenantId of [COMPANYS, ALONE]) {
        const ctx = makeRequestContext(Role.OWNER, { tenantId, tenantSlug: tenantId, userId: 'owner' });
        for (const [name, call] of functions) {
            const reason = await call(ctx, 'any', {}).then(() => 'answered', (err: { details?: { reason?: string } }) => err.details?.reason ?? String(err));
            expect([tenantId, name, reason]).toEqual([tenantId, name, 'NOT_IN_EDITION']);
        }
    }
});

it('has no work, no row and no bell of it by itself', async () => {
    for (const tenantId of [COMPANYS, ALONE]) {
        expect(await sweepDatasets({ tenantId })).toEqual({ askedAgain: 0, cleared: 0, notCleared: 0 });
        expect(await prisma.auditDataset.count({ where: { tenantId } })).toBe(0);
        expect(await prisma.notification.count({ where: { tenantId } })).toBe(0);
    }
    expect(queue).toEqual([]);
});
