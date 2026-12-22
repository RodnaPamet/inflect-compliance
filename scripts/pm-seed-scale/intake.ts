/**
 * The PM scale seed's intake (Islestone module A41a), so a project's queue, the
 * wake of snoozed requests and the purge of decided ones read real volume: each
 * project takes requests through a form of its own, and one request came in for
 * every ten items, over the same year. About one in seven still waits (a fifth
 * of those snoozed), most became the item they are drawn from, the rest were
 * declined or merged into one. Decided ones older than the purge keeps are left
 * out, as the nightly job would have. No notice and no audit entry.
 */
import { Prisma } from '@prisma/client';

import { INTAKE_PURGE_DAYS } from '@/app-layer/domain/pm/intake';
import { runWithAuditContext } from '@/lib/audit-context';
import { EMPTY_DEFINITION } from '@/lib/pm/intake/form-definition';
import { prisma } from '@/lib/prisma';
import { encryptWithKey } from '@/lib/security/encryption';
import { getTenantDek } from '@/lib/security/tenant-key-manager';

import { draw, idFrom } from './draws';
import { stream } from './random';

const ONE_REQUEST_PER = 10;

/** The forms and requests of a workspace, written once, when it holds none. */
export async function ensureIntake(tenantId: string, slug: string, writerIds: readonly string[]): Promise<void> {
    if (await prisma.intakeForm.findFirst({ where: { tenantId }, select: { id: true } })) return;
    const rng = stream(slug, 'intake');
    const owner = writerIds[0]!;
    const projects = await prisma.project.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true }, take: 100 });
    const text = encryptWithKey(await getTenantDek(tenantId), 'What is asked for, why, and by when: as long as most requests are, which is a few sentences and not more.');
    const item = Prisma.sql`w."id"`;
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await prisma.projectIntake.createMany({ data: projects.map((p) => ({ id: rng.id(), tenantId, projectId: p.id })) });
        await prisma.intakeForm.createMany({
            data: projects.map((p) => ({ id: rng.id(), tenantId, projectId: p.id, name: 'Requests', publicId: `seed-${rng.id()}`, publishedAt: new Date(), definitionJson: EMPTY_DEFINITION as unknown as Prisma.InputJsonObject, createdByUserId: owner })),
        });
        await prisma.$executeRaw`
            WITH drawn AS (
                SELECT w."id", w."projectId", w."title", w."createdAt", ${draw(item, 41, 1000)} AS d, ${draw(item, 42, 30)} AS "days",
                       (${[...writerIds]}::text[])[1 + ${draw(item, 43, writerIds.length)}] AS "userId"
                  FROM "pm"."WorkItem" w
                 WHERE w."tenantId" = ${tenantId} AND w."deletedAt" IS NULL AND w."number" % ${ONE_REQUEST_PER} = 0
            ), told AS (
                SELECT *, (CASE WHEN d < 120 THEN 'PENDING' WHEN d < 150 THEN 'SNOOZED' WHEN d < 700 THEN 'ACCEPTED' WHEN d < 920 THEN 'DECLINED' ELSE 'MERGED' END)::"pm"."IntakeRequestStatus" AS "status" FROM drawn
            )
            INSERT INTO "pm"."IntakeRequest" ("id", "tenantId", "projectId", "channel", "formId", "formDefinitionVersion", "status", "title", "requestBody", "requesterUserId",
                   "snoozedUntil", "snoozedByUserId", "decidedAt", "decidedByUserId", "declineReason", "workItemId", "mergedIntoWorkItemId", "createdAt", "updatedAt")
            SELECT ${idFrom(Prisma.sql`t."id"`, ':request')}, ${tenantId}, t."projectId", 'INTERNAL_FORM', f."id", 1, t."status", left(t."title", 200), ${text}, t."userId",
                   CASE WHEN t."status" = 'SNOOZED' THEN current_date + 1 + t."days" END, CASE WHEN t."status" = 'SNOOZED' THEN ${owner} END,
                   CASE WHEN t."status" IN ('ACCEPTED', 'DECLINED', 'MERGED') THEN least(t."createdAt" + interval '1 day', now()) END, CASE WHEN t."status" IN ('ACCEPTED', 'DECLINED', 'MERGED') THEN ${owner} END,
                   (CASE WHEN t."status" = 'DECLINED' THEN 'NOT_PLANNED' END)::"pm"."IntakeDeclineReason",
                   CASE WHEN t."status" = 'ACCEPTED' THEN t."id" END, CASE WHEN t."status" = 'MERGED' THEN t."id" END, t."createdAt", t."createdAt"
              FROM told t JOIN "pm"."IntakeForm" f ON f."projectId" = t."projectId" AND f."tenantId" = ${tenantId}
             WHERE t."status" IN ('PENDING', 'SNOOZED') OR t."createdAt" > now() - make_interval(days => ${INTAKE_PURGE_DAYS} - 2)`;
    });
    for (const table of ['ProjectIntake', 'IntakeForm', 'IntakeRequest']) {
        // guardrail-allow: n+1 — three tables, once.
        await prisma.$executeRawUnsafe(`VACUUM (ANALYZE, PARALLEL 0) "pm"."${table}"`);
    }
}

/** What the intake promises, as problems (none when it holds). */
export async function verifyIntake(tenantId: string, slug: string, items: number, projects: number): Promise<string[]> {
    const problems: string[] = [];
    const forms = await prisma.intakeForm.count({ where: { tenantId } });
    if (forms !== projects) problems.push(`${slug} has ${forms} request forms, one a project expected (${projects})`);
    const waiting = await prisma.intakeRequest.count({ where: { tenantId, status: { in: ['PENDING', 'SNOOZED'] } } });
    const decided = await prisma.intakeRequest.count({ where: { tenantId, status: { in: ['ACCEPTED', 'DECLINED', 'MERGED'] } } });
    const drawn = items / ONE_REQUEST_PER;
    if (waiting < drawn * 0.05 || waiting > drawn * 0.3 || decided === 0) problems.push(`${slug} has ${waiting} waiting and ${decided} decided requests, about ${Math.round(drawn * 0.15)} waiting expected`);
    return problems;
}
