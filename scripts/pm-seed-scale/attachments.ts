/**
 * The scale seed's attachments (Islestone module A31b; the pages' A32a;
 * Islestone's `scripts/seed-scale/attachments.ts`, sub-phases 4.4b and 4.4c,
 * same licensor, its ratios), so the reads of an item's files, of a page of comments' and of a
 * list's paperclip counts, and the nightly purge, meet real volume:
 *
 *   - one live item in ten holds one to three files of its own, one live
 *     comment on an item in twenty one or two; one live page in ten one to
 *     three, one live page comment in twenty one; a twentieth are removed,
 *     inside the purge's window;
 *   - each names a CLEAN `StoredFile` of its own, with the key its row derives,
 *     a hash, a detected type and its name, which the client encrypts under the
 *     workspace's own key;
 *   - the workspace's `TenantFileUsage` counts the bytes.
 *
 * No object is written to any store: a download of a seeded file fails, and the
 * reads measured never open the bytes. Written once a workspace; its draws come
 * from streams of its own, the pages' from others than the items', whose files
 * are therefore the ones they were before pages had any.
 */
import { createHash } from 'node:crypto';

import type { Prisma } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { storedFileKey } from '@/lib/pm/files/keys';
import { prisma } from '@/lib/prisma';

import { stream, type Rng } from './random';

const DAY = 86_400_000;
const CHUNK = 1_000;

export const ATTACHMENT_RATIOS = {
    /** Share of live items with files of their own, one to three each. */
    items: 0.1,
    /** Share of live comments with files: one or two each on an item, one on a page. */
    comments: 0.05,
    /** Share of live pages with files of their own, one to three each (A32a). */
    pages: 0.1,
    /** Share of attachments removed. */
    removed: 0.05,
} as const;

/** The words the file names are made of. */
const NAME_WORDS = ['отчет', 'договор', 'фактура', 'протокол', 'спецификация', 'оферта', 'report', 'invoice', 'contract', 'minutes', 'design', 'budget'] as const;
const TYPES = [
    { ext: 'pdf', contentType: 'application/pdf' },
    { ext: 'png', contentType: 'image/png' },
    { ext: 'jpg', contentType: 'image/jpeg' },
    { ext: 'docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    { ext: 'xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
] as const;

/** A plausible file name and its type (`Отчет_report 412.pdf`). */
function fileOf(rng: Rng): { fileName: string; contentType: string } {
    const type = rng.pick(TYPES);
    const first = rng.pick(NAME_WORDS);
    const second = rng.chance(0.5) ? `_${rng.pick(NAME_WORDS)}` : '';
    return { fileName: `${first.charAt(0).toUpperCase()}${first.slice(1)}${second} ${rng.int(1, 999)}.${type.ext}`, contentType: type.contentType };
}

interface Parent {
    workItemId: string | null;
    pageId: string | null;
    commentId: string | null;
    createdAt: Date;
}

async function parentsOf(tenantId: string, rng: Rng): Promise<Parent[]> {
    const items = await prisma.$queryRaw<Array<{ id: string; createdAt: Date }>>`
        SELECT "id", "createdAt" FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL ORDER BY "id"`;
    const comments = await prisma.$queryRaw<Array<{ id: string; workItemId: string; createdAt: Date }>>`
        SELECT c."id", c."workItemId", c."createdAt" FROM "pm"."PmComment" c
          JOIN "pm"."WorkItem" w ON w."id" = c."workItemId" AND w."tenantId" = c."tenantId"
         WHERE c."tenantId" = ${tenantId} AND c."workItemId" IS NOT NULL AND c."deletedAt" IS NULL AND w."deletedAt" IS NULL
         ORDER BY c."id"`;
    const parents: Parent[] = [];
    for (const item of items) {
        const n = rng.chance(ATTACHMENT_RATIOS.items) ? rng.int(1, 3) : 0;
        for (let k = 0; k < n; k++) parents.push({ workItemId: item.id, pageId: null, commentId: null, createdAt: item.createdAt });
    }
    for (const comment of comments) {
        const n = rng.chance(ATTACHMENT_RATIOS.comments) ? rng.int(1, 2) : 0;
        for (let k = 0; k < n; k++) parents.push({ workItemId: comment.workItemId, pageId: null, commentId: comment.id, createdAt: comment.createdAt });
    }
    return parents;
}

/** A32a: the pages' and their comments'. */
async function pageParentsOf(tenantId: string, rng: Rng): Promise<Parent[]> {
    const pages = await prisma.$queryRaw<Array<{ id: string; createdAt: Date }>>`
        SELECT "id", "createdAt" FROM "pm"."Page" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL ORDER BY "id"`;
    const comments = await prisma.$queryRaw<Array<{ id: string; pageId: string; createdAt: Date }>>`
        SELECT c."id", c."pageId", c."createdAt" FROM "pm"."PmComment" c
          JOIN "pm"."Page" g ON g."id" = c."pageId" AND g."tenantId" = c."tenantId"
         WHERE c."tenantId" = ${tenantId} AND c."pageId" IS NOT NULL AND c."deletedAt" IS NULL AND g."deletedAt" IS NULL
         ORDER BY c."id"`;
    const parents: Parent[] = [];
    for (const page of pages) {
        const n = rng.chance(ATTACHMENT_RATIOS.pages) ? rng.int(1, 3) : 0;
        for (let k = 0; k < n; k++) parents.push({ workItemId: null, pageId: page.id, commentId: null, createdAt: page.createdAt });
    }
    for (const comment of comments) {
        if (rng.chance(ATTACHMENT_RATIOS.comments)) parents.push({ workItemId: null, pageId: comment.pageId, commentId: comment.id, createdAt: comment.createdAt });
    }
    return parents;
}

/** Every attachment of one workspace; written once, when it holds none. */
export async function ensureAttachments(tenantId: string, slug: string, writerIds: readonly string[]): Promise<void> {
    if ((await prisma.attachment.count({ where: { tenantId } })) > 0) return;
    const items = { rng: stream(slug, 'attachments'), idRng: stream(slug, 'attachment-ids') };
    const pages = { rng: stream(slug, 'page-attachments'), idRng: stream(slug, 'page-attachment-ids') };
    const now = Date.now();
    const files: Prisma.StoredFileCreateManyInput[] = [];
    const attachments: Prisma.AttachmentCreateManyInput[] = [];
    let bytes = BigInt(0);
    for (const parent of [...(await parentsOf(tenantId, items.rng)), ...(await pageParentsOf(tenantId, pages.rng))]) {
        const { rng, idRng } = parent.pageId === null ? items : pages;
        const storedFileId = idRng.id();
        const createdAt = new Date(Math.min(now - DAY, parent.createdAt.getTime() + rng.int(0, 20) * DAY));
        const uploader = rng.pick(writerIds);
        const byteCount = BigInt(rng.int(2_000, 4_000_000));
        bytes += byteCount;
        files.push({
            id: storedFileId,
            tenantId,
            storageKey: storedFileKey({ tenantId, storedFileId, createdAt }, 'pm-files'),
            provider: 'LOCAL',
            ...fileOf(rng),
            byteCount,
            sha256: createHash('sha256').update(`${slug}:${storedFileId}`).digest('hex'),
            check: 'CLEAN',
            checkEngine: 'seed',
            checkedAt: createdAt,
            uploadedByUserId: uploader,
            createdAt,
        });
        attachments.push({
            id: idRng.id(),
            tenantId,
            storedFileId,
            parent: parent.commentId !== null ? 'COMMENT' : parent.pageId !== null ? 'PAGE' : 'WORK_ITEM',
            workItemId: parent.workItemId,
            pageId: parent.pageId,
            commentId: parent.commentId,
            createdByUserId: uploader,
            createdAt,
            ...(rng.chance(ATTACHMENT_RATIOS.removed) ? { deletedAt: new Date(now - rng.int(1, 20) * DAY), deletionId: idRng.id() } : {}),
        });
    }
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        for (let at = 0; at < files.length; at += CHUNK) {
            // guardrail-allow: n+1 — a bulk insert in chunks, once.
            await prisma.storedFile.createMany({ data: files.slice(at, at + CHUNK) });
            await prisma.attachment.createMany({ data: attachments.slice(at, at + CHUNK) });
        }
        await prisma.tenantFileUsage.upsert({ where: { tenantId }, create: { tenantId, byteCount: bytes }, update: { byteCount: bytes } });
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."StoredFile"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Attachment"');
}

/** The item the plan checks read: the one with the most live files, its comments' counted, that has files of its own. */
export async function mostAttachedItem(tenantId: string): Promise<{ id: string; files: number } | null> {
    const [row] = await prisma.$queryRaw<Array<{ id: string; n: bigint }>>`
        SELECT "workItemId" AS id, count(*) AS n FROM "pm"."Attachment" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL AND "workItemId" IS NOT NULL
         GROUP BY 1 HAVING bool_or("parent" = 'WORK_ITEM') ORDER BY 2 DESC, 1 LIMIT 1`;
    return row ? { id: row.id, files: Number(row.n) } : null;
}

/** The page the plan checks read (A32a): the one with the most live files, its comments' counted, that has files of its own. */
export async function mostAttachedPage(tenantId: string): Promise<{ id: string; files: number } | null> {
    const [row] = await prisma.$queryRaw<Array<{ id: string; n: bigint }>>`
        SELECT "pageId" AS id, count(*) AS n FROM "pm"."Attachment" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL AND "pageId" IS NOT NULL
         GROUP BY 1 HAVING bool_or("parent" = 'PAGE') ORDER BY 2 DESC, 1 LIMIT 1`;
    return row ? { id: row.id, files: Number(row.n) } : null;
}

/** What the attachment rows promise, as problems (none when they hold). */
export async function verifyAttachments(tenantId: string, slug: string): Promise<string[]> {
    const [row] = await prisma.$queryRaw<Array<{ items: bigint; own: bigint; said: bigint; pages: bigint; bytes: bigint; counted: bigint | null }>>`
        SELECT (SELECT count(*) FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL) AS items,
               (SELECT count(DISTINCT "workItemId") FROM "pm"."Attachment" WHERE "tenantId" = ${tenantId} AND "parent" = 'WORK_ITEM') AS own,
               (SELECT count(*) FROM "pm"."Attachment" WHERE "tenantId" = ${tenantId} AND "parent" = 'COMMENT') AS said,
               (SELECT count(DISTINCT "pageId") FROM "pm"."Attachment" WHERE "tenantId" = ${tenantId} AND "parent" = 'PAGE') AS pages,
               (SELECT COALESCE(sum("byteCount"), 0)::bigint FROM "pm"."StoredFile" WHERE "tenantId" = ${tenantId}) AS bytes,
               (SELECT "byteCount" FROM "pm"."TenantFileUsage" WHERE "tenantId" = ${tenantId}) AS counted`;
    const problems: string[] = [];
    // Half the ratio: a small shape's draws may miss it by some.
    if (Number(row!.own) < (Number(row!.items) * ATTACHMENT_RATIOS.items) / 2) problems.push(`${slug} has files on ${row!.own} items of ${row!.items}`);
    if (Number(row!.said) === 0) problems.push(`${slug} has no comment's file`);
    if (Number(row!.pages) === 0) problems.push(`${slug} has no page with files (its files were seeded before A32a: seed a new database)`);
    if (row!.bytes !== row!.counted) problems.push(`${slug} counts ${row!.counted} stored bytes, its files hold ${row!.bytes}`);
    return problems;
}
