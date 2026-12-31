/**
 * The PM module's scale seed (Islestone; module map, F3; Islestone's owner
 * decisions 168 and 830).
 *
 *   npx tsx scripts/pm-seed-scale/seed.ts --shape 10k
 *   npx tsx scripts/pm-seed-scale/seed.ts --shape 10k --verify-only
 *   npx tsx scripts/pm-seed-scale/seed.ts --shape launch --workspaces 50
 *
 * Seeds the skeleton of a shape (`./shapes.ts`) into DATABASE_URL: the
 * organization `pm-perf-org` holding PM (through the platform operator's grant
 * path, `setOrganizationModuleGrantAsPlatform`), the heavy workspace and its
 * sibling (through `createTenantWithOwner`, the production path, so each has
 * its data key), and their members, whose inflect roles map to the module
 * roles the shape spreads (decision 817's defaults, so no module role row is
 * written outside its one writer). Idempotent: a re-run creates nothing that
 * exists. Every run ends by verifying what the shape promises, and fails when
 * it does not hold; `--verify-only` only verifies.
 *
 * The app reads a seeded workspace only while `MODULE_PREVIEW_PM_TENANTS`
 * names it (U19); the perf run sets it.
 *
 * Each feature area adds its rows beside its tables (A2 the configuration and
 * the work items, `./work.ts`; A24 the pages, `./pages.ts`; A26a what they name,
 * `./references.ts`; A31b the files, `./attachments.ts`; A33b the checklists and their records, `./checklists.ts`;
 * A41a what grows by use: the reviews, the automation and webhook logs, the requests, the page
 * versions, weeks and notices, `./reviews.ts` to `./records.ts`; 6.3b the agents on items, `./delegates.ts`;
 * 6.5b2 what the knowledge index has, `./knowledge.ts`) and extends `verifyShape` with them.
 */
import { randomUUID } from 'node:crypto';

import type { Role } from '@prisma/client';

import { closeQueue } from '@/app-layer/jobs/queue';
import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';
import { disconnectRedis } from '@/lib/redis';
import { hashForLookup } from '@/lib/security/encryption';

import { ensureAttachments, ensureEvidence, verifyAttachments } from './attachments';
import { ensureAutomations, verifyAutomations } from './automations';
import { ensureChecklists, verifyChecklists } from './checklists';
import { ensureCommentEmail, verifyCommentEmail } from './comment-email';
import { ensureDelegates, verifyDelegates } from './delegates';
import { ensureImports, verifyImports } from './imports';
import { ensureIntake, verifyIntake } from './intake';
import { ensureKnowledge, verifyKnowledge } from './knowledge';
import { ensurePageComments, verifyPageComments } from './page-comments';
import { ensurePages, verifyPages } from './pages';
import { ensureRecords, verifyRecords } from './records';
import { ensurePageReferences, verifyPageReferences } from './references';
import { ensureReviews, verifyReviews } from './reviews';
import { memberEmail, moduleRoleOf, PM_PERF_ORG_SLUG, shapeOf, shapeItemCount, workspaceSlugs, type Shape } from './shapes';
import { ensureMembersSignIn } from './sign-in';
import { ensureWorkItems, verifyWork } from './work';

/** The inflect role whose default module role (decision 817) is `moduleRoleOf(i)`. */
export function inflectRoleOf(i: number): Role {
    switch (moduleRoleOf(i)) {
        case 'OWNER':
            return 'OWNER';
        case 'ADMIN':
            return 'ADMIN';
        case 'MEMBER':
            return 'EDITOR';
        case 'VIEWER':
            return 'READER';
    }
}

/** How many of a shape's members may write (the module's VIEWERs may not). */
const writerCount = (shape: Shape): number => Array.from({ length: shape.members }, (_, i) => moduleRoleOf(i)).filter((role) => role !== 'VIEWER').length;

async function ensureOrganization(): Promise<string> {
    const existing = await prisma.organization.findUnique({ where: { slug: PM_PERF_ORG_SLUG }, select: { id: true } });
    const id = existing?.id ?? (await prisma.organization.create({ data: { name: 'PM perf', slug: PM_PERF_ORG_SLUG }, select: { id: true } })).id;
    await setOrganizationModuleGrantAsPlatform({ organizationSlug: PM_PERF_ORG_SLUG, module: 'PM', granted: true, requestId: `pm-seed-${randomUUID()}` });
    return id;
}

async function ensureWorkspace(slug: string, members: number, organizationId: string): Promise<string> {
    let tenant = await prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (!tenant) {
        const created = await createTenantWithOwner({ name: slug, slug, ownerEmail: memberEmail(slug, 0), requestId: `pm-seed-${randomUUID()}` });
        tenant = { id: created.tenant.id };
    }
    const tenantId = tenant.id;
    await prisma.tenant.update({ where: { id: tenantId }, data: { organizationId } });
    // The owning client writes the members; the audit context names the
    // workspace, so the row-security tripwire knows whose rows they are.
    await runWithAuditContext({ tenantId, source: 'seed' }, () => addMembers(tenantId, slug, members));
    return tenantId;
}

async function addMembers(tenantId: string, slug: string, members: number): Promise<void> {
    for (let i = 1; i < members; i++) {
        const email = memberEmail(slug, i);
        const emailHash = hashForLookup(email);
        // guardrail-allow: n+1 — a seed writes its members one by one, once.
        const user = await prisma.user.upsert({ where: { emailHash }, update: {}, create: { email, emailHash, name: `PM perf ${i}` }, select: { id: true } });
        await prisma.tenantMembership.upsert({
            where: { tenantId_userId: { tenantId, userId: user.id } },
            update: {},
            create: { tenantId, userId: user.id, role: inflectRoleOf(i), status: 'ACTIVE' },
        });
    }
}

/** What the shape promises, as problems (none when it holds). */
export async function verifyShape(shape: Shape): Promise<string[]> {
    const problems: string[] = [];
    const org = await prisma.organization.findUnique({ where: { slug: PM_PERF_ORG_SLUG }, select: { id: true } });
    if (!org) return [`no organization ${PM_PERF_ORG_SLUG}`];
    const grant = await prisma.organizationModuleGrant.findFirst({ where: { organizationId: org.id, module: 'PM' }, select: { id: true } });
    if (!grant) problems.push(`${PM_PERF_ORG_SLUG} does not hold PM`);
    for (const slug of workspaceSlugs(shape)) {
        const tenant = await prisma.tenant.findUnique({ where: { slug }, select: { id: true, organizationId: true, encryptedDek: true } });
        if (!tenant) {
            problems.push(`no workspace ${slug}`);
            continue;
        }
        if (tenant.organizationId !== org.id) problems.push(`${slug} is not in ${PM_PERF_ORG_SLUG}`);
        if (!tenant.encryptedDek) problems.push(`${slug} has no data key`);
        const active = await prisma.tenantMembership.count({ where: { tenantId: tenant.id, status: 'ACTIVE' } });
        if (active !== shape.members) problems.push(`${slug} has ${active} active members, the shape ${shape.members}`);
        problems.push(...(await verifyWork(tenant.id, slug, shape)));
        problems.push(...(await verifyPages(tenant.id, slug)));
        problems.push(...(await verifyPageReferences(tenant.id, slug)));
        problems.push(...(await verifyPageComments(tenant.id, slug)));
        problems.push(...(await verifyAttachments(tenant.id, slug)));
        problems.push(...(await verifyChecklists(tenant.id, slug)));
        problems.push(...(await verifyImports(tenant.id, slug, shape.projects.length)));
        problems.push(...(await verifyCommentEmail(tenant.id, slug)));
        problems.push(...(await verifyReviews(tenant.id, slug)));
        problems.push(...(await verifyDelegates(tenant.id, slug)));
        problems.push(...(await verifyAutomations(tenant.id, slug, shapeItemCount(shape))));
        problems.push(...(await verifyIntake(tenant.id, slug, shapeItemCount(shape), shape.projects.length)));
        problems.push(...(await verifyRecords(tenant.id, slug, writerCount(shape))));
        problems.push(...(await verifyKnowledge(tenant.id, slug)));
    }
    return problems;
}

/** One workspace of a shape with everything in it; what exists is left as it is. */
async function seedWorkspace(slug: string, shape: Shape, organizationId: string): Promise<void> {
    const tenantId = await ensureWorkspace(slug, shape.members, organizationId);
    // A24: each workspace's pages follow its items, their numbers set by them.
    const writers = await ensureWorkItems(tenantId, slug, shape);
    await ensurePages(tenantId, slug, writers);
    await ensurePageReferences(tenantId, slug, writers);
    await ensurePageComments(tenantId, slug, writers);
    await ensureAttachments(tenantId, slug, writers);
    await ensureChecklists(tenantId, slug, writers);
    await ensureEvidence(tenantId, slug, writers);
    await ensureImports(tenantId, slug, shape.projects.length, writers[0]!);
    await ensureCommentEmail(tenantId, slug, writers);
    // A41a: what grows by use and a page or a nightly job reads.
    await ensureReviews(tenantId, writers);
    await ensureDelegates(tenantId);
    await ensureAutomations(tenantId, slug, shapeItemCount(shape), writers[0]!);
    await ensureIntake(tenantId, slug, writers);
    await ensureRecords(tenantId, writers);
    await ensureKnowledge(tenantId);
}

/** A shape of many workspaces, with as many as `--workspaces` asks for. */
function sized(shape: Shape, args: readonly string[]): Shape {
    const at = args.indexOf('--workspaces');
    if (at < 0) return shape;
    const workspaces = Number(args[at + 1]);
    if (shape.workspaces === undefined || !Number.isInteger(workspaces) || workspaces < 1) throw new Error('pm-seed-scale: --workspaces takes a whole number, and goes with the shape launch');
    return { ...shape, workspaces };
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const at = args.indexOf('--shape');
    const shape = sized(shapeOf(at >= 0 ? (args[at + 1] ?? '') : 'mini'), args);
    if (!args.includes('--verify-only')) {
        const organizationId = await ensureOrganization();
        // Many small workspaces go four at a time; two large ones one after the other, as their plans were judged.
        const slugs = workspaceSlugs(shape);
        const together = shape.workspaces === undefined ? 1 : 4;
        for (let i = 0; i < slugs.length; i += together) await Promise.all(slugs.slice(i, i + together).map((slug) => seedWorkspace(slug, shape, organizationId)));
        await ensureMembersSignIn(shape);
    }
    const problems = await verifyShape(shape);
    if (problems.length > 0) {
        console.error(`pm-seed-scale: ${shape.name} does not hold:\n  ${problems.join('\n  ')}`);
        process.exitCode = 1;
        return;
    }
    console.log(`pm-seed-scale: ${shape.name} holds (${workspaceSlugs(shape).join(', ')})`);
}

if (require.main === module) {
    main()
        .catch((err: unknown) => {
            console.error(err);
            process.exitCode = 1;
        })
        .finally(async () => {
            // As `prisma/seed.ts`: the records go through usecases that queue follow-ups
            // and publish change notices. With REDIS_URL set, as the nightly latency run
            // has it, an open connection keeps this process alive after its last line.
            await closeQueue();
            await disconnectRedis();
            await prisma.$disconnect();
        });
}
