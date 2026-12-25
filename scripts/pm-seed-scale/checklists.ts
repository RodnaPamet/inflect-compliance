/**
 * The PM scale seed's checklists and records (Islestone module A33b;
 * Islestone's `scripts/seed-scale/checklists.ts`, its owner decision 528, same
 * licensor, its volumes): two checklists of the workspace's second project,
 * the one the plan checks read, and
 *
 *   - one record per fifty items of the shape on a checklist of 30 checks in
 *     three sections, the first with a sign-off: half Completed, one in ten run
 *     against an item, every check answered (a twentieth Failed, a twentieth
 *     Not applicable), one result in ten with a remark; the Started half leaves
 *     its last section unanswered;
 *   - one Started record of a checklist of 300 checks by the heavy member,
 *     every check answered: a record's read at its largest.
 *
 * Written once a workspace, in the order the triggers admit: records Started,
 * results, sign-offs named then signed, and last the Completed half's status.
 * Remarks are encrypted by the client under the workspace's own key. The hashes
 * are seeded text, not the canonical ones. A result's files are
 * `attachments.ts`'s `ensureEvidence` (A32d), after these; the large checklist's
 * newer version joins with the first check that reads a move.
 */
import { createHash } from 'node:crypto';

import type { Prisma } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { stream, type Rng } from './random';
import { projectPrefix } from './shapes';

const DAY = 86_400_000;
const CHUNK = 2_000;

export const CHECKLIST_SEED = {
    /** The names the plan checks find them by. */
    smallName: 'Handover inspection',
    largeName: 'Full site inspection',
    itemsPerRecord: 50,
    completed: 0.5,
    againstItem: 0.1,
    failed: 0.05,
    notApplicable: 0.05,
    remark: 0.1,
} as const;

/** How many records of the 30-check checklist a workspace of `items` items holds. */
export function seededRecordCount(items: number): number {
    return Math.max(4, Math.round(items / CHECKLIST_SEED.itemsPerRecord));
}

const hex = (text: string) => createHash('sha256').update(text).digest('hex');

interface VersionShape {
    checklistId: string;
    versionId: string;
    sections: Array<{ id: string; signOffRequired: boolean; checkIds: string[] }>;
}

/** One checklist of the project with its first version, its rows written in one transaction (an empty version is refused at commit). */
async function writeChecklist(tenantId: string, projectId: string, ownerId: string, rng: Rng, name: string, sectionCount: number, signOffFirst: boolean): Promise<VersionShape> {
    const checklistId = rng.id();
    const versionId = rng.id();
    const sections = Array.from({ length: sectionCount }, (_, s) => ({ id: rng.id(), signOffRequired: signOffFirst && s === 0, checkIds: Array.from({ length: 10 }, () => rng.id()) }));
    await prisma.$transaction([
        prisma.checklist.create({ data: { id: checklistId, tenantId, projectId, name, createdByUserId: ownerId } }),
        prisma.checklistVersion.create({ data: { id: versionId, tenantId, checklistId, number: 1, name, contentHash: hex(versionId), createdByUserId: ownerId } }),
        prisma.checklistSection.createMany({
            data: sections.map((s, i) => ({ id: s.id, tenantId, versionId, sectionKey: `s${i + 1}`, position: i, title: `Section ${i + 1}`, signOffRequired: s.signOffRequired, contentHash: hex(s.id) })),
        }),
        prisma.checklistCheck.createMany({
            data: sections.flatMap((s, i) =>
                s.checkIds.map((id, c) => ({ id, tenantId, versionId, sectionId: s.id, checkKey: `c${i * 10 + c + 1}`, position: i * 10 + c, title: `Check ${i + 1}.${c + 1}`, guidanceText: c === 0 ? 'Look, then record what you found.' : null })),
            ),
        }),
    ]);
    return { checklistId, versionId, sections };
}

/** Every checklist and record of one workspace; written once, when it holds none. */
export async function ensureChecklists(tenantId: string, slug: string, writerIds: readonly string[]): Promise<void> {
    if ((await prisma.checklist.count({ where: { tenantId } })) > 0) return;
    const rng = stream(slug, 'checklists');
    const now = Date.now();
    const project = await prisma.project.findFirstOrThrow({ where: { tenantId, keyPrefix: projectPrefix(1) }, select: { id: true } });
    const items = await prisma.workItem.findMany({ where: { tenantId, projectId: project.id, deletedAt: null }, orderBy: { id: 'asc' }, select: { id: true }, take: 500 });
    const count = seededRecordCount(await prisma.workItem.count({ where: { tenantId } }));
    const heavy = writerIds[0]!;

    const records: Prisma.ChecklistRecordCreateManyInput[] = [];
    const results: Prisma.CheckResultCreateManyInput[] = [];
    const signOffs: Prisma.ChecklistSignOffCreateManyInput[] = [];
    const completions: Array<{ id: string; by: string; at: Date }> = [];

    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        const small = await writeChecklist(tenantId, project.id, heavy, rng, CHECKLIST_SEED.smallName, 3, true);
        const large = await writeChecklist(tenantId, project.id, heavy, rng, CHECKLIST_SEED.largeName, 30, false);
        const answer = (recordId: string, versionId: string, checkIds: readonly string[], by: string, at: Date) => {
            for (const checkId of checkIds) {
                const roll = rng.next();
                const value = roll < CHECKLIST_SEED.failed ? 'FAILED' : roll < CHECKLIST_SEED.failed + CHECKLIST_SEED.notApplicable ? 'NOT_APPLICABLE' : 'PASSED';
                results.push({ id: rng.id(), tenantId, recordId, versionId, checkId, value, remark: rng.chance(CHECKLIST_SEED.remark) ? 'Seen and recorded on site.' : null, recordedByUserId: by, recordedAt: at });
            }
        };
        for (let n = 0; n < count; n++) {
            const id = rng.id();
            const by = rng.pick(writerIds);
            const startedAt = new Date(now - rng.int(2, 300) * DAY);
            const completed = n < count * CHECKLIST_SEED.completed;
            records.push({
                id,
                tenantId,
                projectId: project.id,
                checklistId: small.checklistId,
                versionId: small.versionId,
                workItemId: rng.chance(CHECKLIST_SEED.againstItem) || n === 0 ? rng.pick(items).id : null,
                name: `Inspection ${n + 1}`,
                startedByUserId: by,
                startedAt,
            });
            for (const section of completed ? small.sections : small.sections.slice(0, -1)) answer(id, small.versionId, section.checkIds, by, startedAt);
            signOffs.push({ id: rng.id(), tenantId, recordId: id, versionId: small.versionId, sectionId: small.sections[0]!.id, signerUserId: rng.pick(writerIds), createdAt: startedAt });
            if (completed) completions.push({ id, by, at: new Date(startedAt.getTime() + DAY) });
        }
        const largeId = rng.id();
        const largeAt = new Date(now - 3 * DAY);
        records.push({ id: largeId, tenantId, projectId: project.id, checklistId: large.checklistId, versionId: large.versionId, name: 'Full inspection', startedByUserId: heavy, startedAt: largeAt });
        for (const section of large.sections) answer(largeId, large.versionId, section.checkIds, heavy, largeAt);

        // A section with a sign-off keeps the sections after it closed until it is signed, so the first sections'
        // results are written first, then the sign-offs, then the rest.
        const first = new Set(small.sections[0]!.checkIds);
        const before = results.filter((r) => first.has(r.checkId) || r.recordId === largeId);
        const after = results.filter((r) => !first.has(r.checkId) && r.recordId !== largeId);
        await prisma.checklistRecord.createMany({ data: records });
        for (let at = 0; at < before.length; at += CHUNK) {
            // guardrail-allow: n+1 — a bulk insert in chunks, once.
            await prisma.checkResult.createMany({ data: before.slice(at, at + CHUNK) });
        }
        // A sign-off is made unsigned and signed by its named signer: the trigger's one way.
        await prisma.checklistSignOff.createMany({ data: signOffs });
        await prisma.$executeRaw`
            UPDATE "pm"."ChecklistSignOff"
               SET "signedByUserId" = "signerUserId", "signedAt" = "createdAt" + interval '6 hours', "resultsHash" = encode(sha256(convert_to("id", 'UTF8')), 'hex')
             WHERE "tenantId" = ${tenantId}`;
        for (let at = 0; at < after.length; at += CHUNK) {
            // guardrail-allow: n+1 — a bulk insert in chunks, once.
            await prisma.checkResult.createMany({ data: after.slice(at, at + CHUNK) });
        }
        await prisma.$executeRaw`
            UPDATE "pm"."ChecklistRecord" w
               SET "status" = 'COMPLETED', "completedByUserId" = c."by", "completedAt" = c."at", "contentHash" = encode(sha256(convert_to(w."id", 'UTF8')), 'hex'), "version" = 2
              FROM unnest(${completions.map((c) => c.id)}::text[], ${completions.map((c) => c.by)}::text[], ${completions.map((c) => c.at)}::timestamp[]) AS c("id", "by", "at")
             WHERE w."tenantId" = ${tenantId} AND w."id" = c."id"`;
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."ChecklistRecord"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."CheckResult"');
}

/** The records the plan checks read: the 300-check one, its small sibling's checklist, and the first run against an item. */
export async function seededRecords(tenantId: string): Promise<{ checklistId: string; recordId: string; recordItemId: string } | null> {
    const [small, large, against] = await Promise.all([
        prisma.checklist.findFirst({ where: { tenantId, name: CHECKLIST_SEED.smallName }, select: { id: true } }),
        prisma.checklistRecord.findFirst({ where: { tenantId, name: 'Full inspection' }, select: { id: true } }),
        prisma.checklistRecord.findFirst({ where: { tenantId, workItemId: { not: null } }, orderBy: { id: 'asc' }, select: { workItemId: true } }),
    ]);
    return small && large && against?.workItemId ? { checklistId: small.id, recordId: large.id, recordItemId: against.workItemId } : null;
}

/** What the checklist rows promise, as problems (none when they hold). */
export async function verifyChecklists(tenantId: string, slug: string): Promise<string[]> {
    const problems: string[] = [];
    const seeded = await seededRecords(tenantId);
    if (!seeded) return [`${slug} has no seeded checklist records (run the seed again)`];
    const items = await prisma.workItem.count({ where: { tenantId } });
    const [records, completed, large, bare] = await Promise.all([
        prisma.checklistRecord.count({ where: { tenantId } }),
        prisma.checklistRecord.count({ where: { tenantId, status: 'COMPLETED' } }),
        prisma.checkResult.count({ where: { tenantId, recordId: seeded.recordId } }),
        prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "pm"."CheckResult" WHERE "tenantId" = ${tenantId} AND "remark" IS NOT NULL AND "remark" NOT LIKE 'v2:%'`,
    ]);
    if (records !== seededRecordCount(items) + 1) problems.push(`${slug} has ${records} checklist records for ${items} items`);
    if (completed < Math.floor(records * 0.4)) problems.push(`${slug} has ${completed} completed checklist records of ${records}`);
    if (large !== 300) problems.push(`${slug}'s largest record holds ${large} results, not 300`);
    if (Number(bare[0]?.n ?? 0) > 0) problems.push(`${slug} has remarks not under the workspace's own key`);
    return problems;
}
