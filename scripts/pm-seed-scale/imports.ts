/**
 * The scale seed's imports (Islestone module A39a; after Islestone's
 * `scripts/seed-scale/imports.ts`, sub-phase 5.5a, same licensor), so an
 * import's reads meet a workspace that has imported before: four completed CSV
 * imports a workspace, each of its own file, and each the record of up to a
 * thousand items of one project (the second and the last three) and of a
 * quarter of those items' comments, about 6,000 records at 10k. The newest, the
 * second project's, keeps its staged copy, which the client encrypts under the
 * workspace's own key; the others' are purged. The items and the comments
 * themselves are the seed's: only their record says an import brought them. The
 * newest one's items carry a source's history too (A39d): two changes each, and
 * the first item two hundred.
 * Written once a workspace.
 */
import { createHash } from 'node:crypto';

import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { projectPrefix } from './shapes';

const CHUNK = 500;
/** What a source recorded of an imported item, and of the item the plan checks read. */
const CHANGES = 2;
const CHANGES_OF_FIRST = 200;
const DAY_MS = 86_400_000;
/** The items one import records: ten of the write's chunks. */
export const IMPORTED_ITEMS = 1_000;
/** A source key's prefix, one no seeded project has. */
export const IMPORTED_KEY_PREFIX = 'IMPSRC';
/** One comment in this many of an imported item's is recorded (Islestone's quarter). */
const COMMENT_EVERY = 4;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

type Source = { sourceKind: 'CSV'; sourceWorkspaceId: string };

/** The projects a workspace's imports wrote, the newest import's first: the second, then the last three. */
export function importedProjects(projectCount: number): number[] {
    return [...new Set([1, projectCount - 1, projectCount - 2, projectCount - 3])].filter((p) => p >= 1 && p < projectCount);
}

/** The completed imports of one workspace; written once, when it holds none. */
export async function ensureImports(tenantId: string, slug: string, projectCount: number, starterId: string): Promise<void> {
    if ((await prisma.workImport.count({ where: { tenantId } })) > 0) return;
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        for (const [i, p] of importedProjects(projectCount).entries()) {
            // guardrail-allow: n+1 — four imports a workspace, once.
            await writeImport(tenantId, slug, { project: projectPrefix(p), keyPrefix: `${IMPORTED_KEY_PREFIX}${i === 0 ? '' : i}`, daysAgo: i === 0 ? 1 : 30 * (i + 1), staged: i === 0, starterId });
        }
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."ImportedEntity"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."ImportStagedEntity"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."ImportedChange"');
}

interface SeededImport {
    project: string;
    keyPrefix: string;
    daysAgo: number;
    staged: boolean;
    starterId: string;
}

async function writeImport(tenantId: string, slug: string, seeded: SeededImport): Promise<void> {
    const items = await prisma.workItem.findMany({
        where: { tenantId, deletedAt: null, project: { keyPrefix: seeded.project } },
        orderBy: { number: 'asc' },
        take: IMPORTED_ITEMS,
        select: { id: true, number: true, version: true },
    });
    const comments = await prisma.pmComment.findMany({ where: { tenantId, deletedAt: null, workItemId: { in: items.map((item) => item.id) } }, orderBy: { id: 'asc' }, select: { id: true, workItemId: true } });
    const recorded = comments.filter((_, i) => i % COMMENT_EVERY === 0);
    const source: Source = { sourceKind: 'CSV', sourceWorkspaceId: sha256(`${slug}:import:${seeded.project}`) };
    const at = new Date(Date.now() - seeded.daysAgo * DAY_MS);
    const numberOf = new Map(items.map((item) => [item.id, item.number]));
    const nameOf = (n: number) => `key:${seeded.keyPrefix}-${n}`;
    const { id } = await prisma.workImport.create({
        data: {
            tenantId,
            ...source,
            status: 'COMPLETED',
            scopeEncrypted: '{"kind":"csv"}',
            outcomeCountsJson: { counts: { WORK_ITEM: { CREATED: items.length }, COMMENT: { CREATED: recorded.length } }, refused: {}, peopleGone: 0 },
            stagedCount: items.length,
            stagedPurgedAt: seeded.staged ? null : at,
            startedByUserId: seeded.starterId,
            actingUserId: seeded.starterId,
            importStartedAt: at,
            completedAt: at,
        },
        select: { id: true },
    });
    const base = { tenantId, ...source, firstImportId: id, lastImportId: id };
    const records = [
        ...items.map((item) => ({ ...base, entityKind: 'WORK_ITEM' as const, sourceEntityId: nameOf(item.number), sourceKey: `${seeded.keyPrefix}-${item.number}`, recordId: item.id, importedVersion: item.version, contentHash: sha256(`${slug}:${item.id}`) })),
        ...recorded.map((comment) => ({ ...base, entityKind: 'COMMENT' as const, sourceEntityId: `${nameOf(numberOf.get(comment.workItemId!)!)}#${sha256(comment.id).slice(0, 32)}`, recordId: comment.id, contentHash: sha256(`${slug}:${comment.id}`) })),
    ];
    for (let from = 0; from < records.length; from += CHUNK) {
        // guardrail-allow: n+1 — a bulk insert in chunks, once.
        await prisma.importedEntity.createMany({ data: records.slice(from, from + CHUNK) });
    }
    const changes = seeded.staged ? items.flatMap((item, i) => Array.from({ length: i === 0 ? CHANGES_OF_FIRST : CHANGES }, (_, n) => ({ workItemId: item.id, n }))) : [];
    for (let from = 0; from < changes.length; from += CHUNK) {
        // guardrail-allow: n+1 — a bulk insert in chunks, once.
        await prisma.importedChange.createMany({
            data: changes.slice(from, from + CHUNK).map(({ workItemId, n }) => ({
                tenantId,
                workItemId,
                workImportId: id,
                occurredAt: new Date(at.getTime() - (CHANGES_OF_FIRST - n) * 3_600_000),
                ordinal: n,
                changeEncrypted: JSON.stringify({ who: 'Ana Ash', field: 'status', from: 'To Do', to: 'In Progress' }),
            })),
        });
    }
    for (let from = 0; seeded.staged && from < items.length; from += CHUNK) {
        // guardrail-allow: n+1 — a bulk insert in chunks, once.
        await prisma.importStagedEntity.createMany({
            data: items.slice(from, from + CHUNK).map((item, i) => ({
                tenantId,
                workImportId: id,
                ordinal: from + i,
                entityKind: 'WORK_ITEM' as const,
                sourceEntityId: nameOf(item.number),
                contentHash: sha256(`${slug}:${item.id}`),
                outcome: 'CREATED' as const,
                payloadEncrypted: JSON.stringify({ line: from + i + 2, cells: [`${seeded.keyPrefix}-${item.number}`, `Imported ${item.number}`] }),
            })),
        });
    }
}

/** The newest import, which the plan checks read, and its first hundred items' names in the source. */
export async function seededImport(tenantId: string): Promise<{ importId: string; sourceWorkspaceId: string; sourceEntityIds: string[]; sourceKey: string; changedItemId: string } | null> {
    const row = await prisma.workImport.findFirst({ where: { tenantId, status: 'COMPLETED' }, orderBy: { completedAt: 'desc' }, select: { id: true, sourceWorkspaceId: true } });
    if (!row) return null;
    const entities = await prisma.importedEntity.findMany({ where: { tenantId, firstImportId: row.id, entityKind: 'WORK_ITEM' }, orderBy: { id: 'asc' }, take: 100, select: { sourceEntityId: true, sourceKey: true } });
    const [changed] = await prisma.importedChange.groupBy({ by: ['workItemId'], where: { tenantId, workImportId: row.id }, _count: { _all: true }, orderBy: { _count: { workItemId: 'desc' } }, take: 1 });
    return { importId: row.id, sourceWorkspaceId: row.sourceWorkspaceId, sourceEntityIds: entities.map((e) => e.sourceEntityId), sourceKey: entities[0]!.sourceKey!, changedItemId: changed!.workItemId };
}

/** What the imports' rows promise, as problems (none when they hold). */
export async function verifyImports(tenantId: string, slug: string, projectCount: number): Promise<string[]> {
    const problems: string[] = [];
    const [imports, staged, seeded] = await Promise.all([prisma.workImport.count({ where: { tenantId } }), prisma.importStagedEntity.count({ where: { tenantId } }), seededImport(tenantId)]);
    if (imports !== importedProjects(projectCount).length) problems.push(`${slug} holds ${imports} imports, not ${importedProjects(projectCount).length}`);
    const newest = seeded ? await prisma.importedEntity.count({ where: { tenantId, firstImportId: seeded.importId, entityKind: 'WORK_ITEM' } }) : 0;
    if (newest === 0 || newest !== staged) problems.push(`${slug}'s newest import holds ${newest} imported items and ${staged} staged rows`);
    const changes = await prisma.importedChange.count({ where: { tenantId } });
    if (changes !== CHANGES_OF_FIRST + CHANGES * (newest - 1)) problems.push(`${slug}'s newest import holds ${changes} imported changes for ${newest} items`);
    return problems;
}
