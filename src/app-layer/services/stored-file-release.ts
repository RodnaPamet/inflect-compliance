/**
 * Deleting a stored file, in two steps, and only when nothing holds it.
 *
 * One `FileRecord` can back many records: `FileRepository.findBySha256` reuses
 * a stored record for identical bytes, and vendor documents, controls, test
 * runs, evidence requests, external assessments and module documents all point
 * at one. So no code deletes a file's bytes because ONE of them went away. It
 * asks here:
 *
 *   1. `claimUnheldFiles`, inside the transaction that removes the record. It
 *      locks each file, asks who still holds it, and marks the ones nobody
 *      holds `DELETED`. Attaching a file (`FileRepository.holdForAttach`, or a
 *      foreign key's own check) takes a lock this one waits for, and refuses a
 *      `DELETED` file, so a file is never attached and deleted at once.
 *   2. `releaseClaimedFiles`, after the commit. It deletes the bytes, records
 *      that in the audit trail and stamps `deletedAt`. A transaction that rolls
 *      back has therefore deleted nothing, and a delete that fails leaves the
 *      record as it was claimed: `DELETED` with no `deletedAt`, which the daily
 *      `finishFileReleases` finds and tries again.
 *
 * ## Who holds a file
 *
 * Every foreign key onto `FileRecord` is read from the live catalogue, so a new
 * child table holds its file from the migration that creates it, whichever
 * module owns it. The references that carry no foreign key are listed in
 * `PLAIN_FILE_REFERENCES`; `tests/guards/stored-file-references.test.ts` fails
 * when the schema gains one that is not. A soft-deleted holder still holds: it
 * can be restored.
 *
 * ## The versions a file replaced
 *
 * Replacing an evidence file keeps the old one, and only the new file's
 * `previousFileRecordId` names it. So a file is claimed together with the
 * versions behind it: each goes once every file that replaced it has gone, and
 * a version something else holds keeps itself and what it replaced.
 *
 * @module app-layer/services/stored-file-release
 */
import type { PrismaTx } from '@/lib/db-context';
import { withTenantDb } from '@/lib/db-context';
import { prisma } from '@/lib/prisma';
import { appendAuditEntry } from '@/lib/audit/audit-writer';
import { getProviderByName } from '@/lib/storage/index';
import type { StorageProviderType } from '@/lib/storage/types';
import { logger } from '@/lib/observability/logger';
import { deleteKnowledgeOfPurgedRow } from './knowledge-purge';

/** Reads holders. Must not be under row security: a holder the person cannot see still holds. */
type HolderReader = Pick<PrismaTx, '$queryRawUnsafe'>;

interface FileReference {
    readonly table: string;
    readonly column: string;
    /** What the column holds: the record's id, its storage key, or either. */
    readonly names: 'id' | 'key' | 'either';
    readonly where?: string;
}

/** References to a file that no foreign key declares. Every table carries `id` and `tenantId`. */
export const PLAIN_FILE_REFERENCES: readonly FileReference[] = [
    { table: 'ControlEvidenceLink', column: 'fileId', names: 'id' },
    { table: 'ControlTestEvidenceLink', column: 'fileId', names: 'id' },
    { table: 'TrustCenterDocument', column: 'fileRecordId', names: 'id' },
    { table: 'VendorDocument', column: 'fileId', names: 'id' },
    // The original of a supplier document received into an ERP book.
    { table: 'ErpSupplierBill', column: 'fileRecordId', names: 'id' },
    // A FILE evidence row's `content` is its file's storage key.
    { table: 'Evidence', column: 'content', names: 'key' },
    { table: 'AuditPackItem', column: 'entityId', names: 'either', where: `"entityType" = 'FILE'` },
    { table: 'TaskLink', column: 'entityId', names: 'either', where: `"entityType" = 'FILE'` },
    // Free text that may be a file's id.
    { table: 'TreatmentMilestone', column: 'evidence', names: 'either' },
];

export interface ClaimedFile {
    readonly id: string;
    readonly tenantId: string;
    readonly pathKey: string;
    readonly storageProvider: string;
}

export interface FileClaim {
    /** Marked `DELETED`; the caller releases them once its transaction commits. */
    readonly claimed: ClaimedFile[];
    /** Left alone: something else still holds them. */
    readonly held: number;
}

export interface FileReleaseOutcome {
    /** Bytes gone. */
    deleted: number;
    /** Kept, because another record holds the file. */
    held: number;
    /** The provider refused. Bytes remain, and the daily job tries again. */
    failed: number;
}

export interface ClaimInput {
    readonly tenantId: string;
    readonly fileRecordIds: ReadonlyArray<string | null | undefined>;
    /**
     * Rows the caller has deleted in `tx`, by table. The holder read runs on
     * another connection by default, which still sees them.
     */
    readonly removing?: Readonly<Record<string, readonly string[]>>;
    /** The caller's own transaction when it already runs outside row security. */
    readonly reader?: HolderReader;
    /** Leave a quarantined file alone: its record keeps the verdict on those bytes. */
    readonly storedOnly?: boolean;
    /** Claim only files this person uploaded. */
    readonly uploadedByUserId?: string;
    readonly deletedByUserId?: string | null;
}

interface LockedFile extends ClaimedFile {
    readonly status: string;
    readonly uploadedByUserId: string | null;
    readonly previousFileRecordId: string | null;
}

/**
 * Older versions one claim follows. Real chains are single digits; this keeps
 * the claim inside its transaction's few seconds and ends a chain that loops.
 * Versions past it go when the daily purge removes the record that names them.
 */
const MAX_OLDER_VERSIONS = 100;

interface ForeignKeyHolder {
    readonly schema: string;
    readonly table: string;
    readonly column: string;
    readonly tenantScoped: boolean;
}

/** Columns whose foreign key names a `FileRecord` by id. */
async function foreignKeyHolders(reader: HolderReader): Promise<ForeignKeyHolder[]> {
    return reader.$queryRawUnsafe<ForeignKeyHolder[]>(`
        SELECT n.nspname AS "schema", c.relname AS "table", child.attname AS "column",
               EXISTS (SELECT 1 FROM pg_attribute t
                        WHERE t.attrelid = c.oid AND t.attname = 'tenantId' AND NOT t.attisdropped) AS "tenantScoped"
          FROM pg_constraint con
          JOIN pg_class c ON c.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          CROSS JOIN LATERAL unnest(con.conkey, con.confkey) AS pair(child_no, parent_no)
          JOIN pg_attribute child ON child.attrelid = con.conrelid AND child.attnum = pair.child_no
          JOIN pg_attribute parent ON parent.attrelid = con.confrelid AND parent.attnum = pair.parent_no
         WHERE con.contype = 'f' AND con.confrelid = '"public"."FileRecord"'::regclass
           AND parent.attname = 'id'`);
}

/** Which of these files something still holds. Ask with the files locked. */
export async function heldFileIds(
    files: readonly ClaimedFile[],
    tenantId: string,
    removing: Readonly<Record<string, readonly string[]>> = {},
    reader: HolderReader = prisma,
): Promise<Set<string>> {
    if (files.length === 0) return new Set();
    const ids = files.map((f) => f.id);
    const keys = files.map((f) => f.pathKey);
    const values: unknown[] = [tenantId, ids, keys];
    const without = (table: string): string => {
        const rows = removing[table];
        if (!rows?.length) return '';
        values.push([...rows]);
        return ` AND NOT ("id" = ANY($${values.length}::text[]))`;
    };

    const parts: string[] = [];
    for (const fk of await foreignKeyHolders(reader)) {
        // An older version keeps its bytes while the version that replaced it is live.
        const live = fk.schema === 'public' && fk.table === 'FileRecord'
            ? ` AND "status" <> 'DELETED' AND "deletedAt" IS NULL`
            : '';
        parts.push(
            `SELECT "${fk.column}"::text AS ref FROM "${fk.schema}"."${fk.table}" WHERE "${fk.column}" = ANY($2::text[])`
            + (fk.tenantScoped ? ' AND "tenantId" = $1' : '') + live
            + (fk.schema === 'public' ? without(fk.table) : ''),
        );
    }
    for (const ref of PLAIN_FILE_REFERENCES) {
        const match = {
            id: `"${ref.column}" = ANY($2::text[])`,
            key: `"${ref.column}" = ANY($3::text[])`,
            either: `("${ref.column}" = ANY($2::text[]) OR "${ref.column}" = ANY($3::text[]))`,
        }[ref.names];
        parts.push(
            `SELECT "${ref.column}"::text AS ref FROM "public"."${ref.table}" WHERE "tenantId" = $1 AND ${match}`
            + (ref.where ? ` AND ${ref.where}` : '') + without(ref.table),
        );
    }

    const rows = await reader.$queryRawUnsafe<Array<{ ref: string }>>(parts.join('\nUNION\n'), ...values);
    const refs = new Set(rows.map((r) => r.ref));
    return new Set(files.filter((f) => refs.has(f.id) || refs.has(f.pathKey)).map((f) => f.id));
}

/** These files and the versions behind them. */
async function withOlderVersions(tx: PrismaTx, tenantId: string, ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `WITH RECURSIVE "chain" AS (
            SELECT "id", "previousFileRecordId", 0 AS "depth" FROM "FileRecord"
             WHERE "tenantId" = $1 AND "id" = ANY($2::text[])
            UNION
            SELECT f."id", f."previousFileRecordId", c."depth" + 1 FROM "chain" c
              JOIN "FileRecord" f ON f."tenantId" = $1 AND f."id" = c."previousFileRecordId"
             WHERE c."depth" < ${MAX_OLDER_VERSIONS}
         )
         SELECT DISTINCT "id" FROM "chain"`,
        tenantId,
        [...ids],
    );
    return rows.map((row) => row.id);
}

/** Lock these files, in id order so two callers cannot deadlock on them. */
export async function lockFiles(tx: PrismaTx, tenantId: string, ids: readonly string[]): Promise<LockedFile[]> {
    if (ids.length === 0) return [];
    return tx.$queryRawUnsafe<LockedFile[]>(
        `SELECT "id", "tenantId", "pathKey", "storageProvider", "status"::text AS "status", "uploadedByUserId", "previousFileRecordId" FROM "FileRecord"
          WHERE "tenantId" = $1 AND "id" = ANY($2::text[]) ORDER BY "id" FOR UPDATE`,
        tenantId,
        [...ids],
    );
}

/**
 * Mark the files nothing holds `DELETED`, with the versions they replaced, and
 * drop what was derived from them. See the module note.
 */
export async function claimUnheldFiles(tx: PrismaTx, input: ClaimInput): Promise<FileClaim> {
    const asked = [...new Set(input.fileRecordIds.filter((id): id is string => !!id))];
    const live = (await lockFiles(tx, input.tenantId, await withOlderVersions(tx, input.tenantId, asked)))
        .filter((f) => f.status !== 'DELETED');
    const files = live.filter((f) =>
        (!input.storedOnly || f.status === 'STORED')
        && (!input.uploadedByUserId || f.uploadedByUserId === input.uploadedByUserId));
    // What holds each file from outside these: they are decided together, below.
    const outside = await heldFileIds(files, input.tenantId, {
        ...input.removing,
        FileRecord: [...(input.removing?.FileRecord ?? []), ...live.map((f) => f.id)],
    }, input.reader);

    // A file that stays keeps every version behind it.
    const previous = new Map(live.map((f) => [f.id, f.previousFileRecordId]));
    const held = new Set<string>();
    for (const file of live) {
        if (files.includes(file) && !outside.has(file.id)) continue;
        for (let id: string | null | undefined = file.id; id && !held.has(id); id = previous.get(id)) held.add(id);
    }
    const claimed = files.filter((f) => !held.has(f.id));
    if (claimed.length > 0) {
        for (const file of claimed) {
            await deleteKnowledgeOfPurgedRow(tx, 'FileRecord', input.tenantId, file.id);
        }
        await tx.fileRecord.updateMany({
            where: { id: { in: claimed.map((f) => f.id) }, tenantId: input.tenantId },
            data: { status: 'DELETED', deletedByUserId: input.deletedByUserId ?? null },
        });
    }
    return { claimed, held: files.length - claimed.length };
}

/**
 * The provider said this object does not exist. Read from the error's code, not
 * its text: a host that could not be resolved (`ENOTFOUND`) and a missing
 * bucket also say "not found", and leave the bytes where they are.
 */
function isAlreadyAbsent(error: Error): boolean {
    return error.name === 'NoSuchKey' || (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Delete one file's bytes from the provider that wrote them. False when they may still be there. */
export async function deleteFileBytes(file: ClaimedFile): Promise<boolean> {
    try {
        await getProviderByName((file.storageProvider || 'local') as StorageProviderType).delete(file.pathKey);
        return true;
    } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        // Already absent is the state asked for.
        if (isAlreadyAbsent(error)) return true;
        logger.error('stored file delete failed; the bytes may remain and will be tried again', {
            component: 'stored-file-release',
            tenantId: file.tenantId,
            fileRecordId: file.id,
            provider: file.storageProvider,
            err: error,
        });
        return false;
    }
}

/**
 * Delete the bytes of claimed files, after the claim has committed. Never
 * throws: the record a person removed is already gone, and what fails here
 * stays claimed for the daily job.
 */
export async function releaseClaimedFiles(claim: FileClaim): Promise<FileReleaseOutcome> {
    const outcome: FileReleaseOutcome = { deleted: 0, held: claim.held, failed: 0 };
    for (const file of claim.claimed) {
        const gone = await deleteFileBytes(file);
        try {
            if (gone) {
                await appendAuditEntry({
                    tenantId: file.tenantId,
                    userId: null,
                    actorType: 'SYSTEM',
                    entity: 'FileRecord',
                    entityId: file.id,
                    action: 'DATA_PURGED',
                    detailsJson: {
                        category: 'data_lifecycle',
                        operation: 'purged',
                        model: 'FileRecord',
                        reason: 'stored_file_released',
                    },
                });
            }
            // `updatedAt` moves on a failure too, so the retry takes the others first.
            await withTenantDb(file.tenantId, (db) => db.fileRecord.updateMany({
                where: { id: file.id, tenantId: file.tenantId, status: 'DELETED' },
                data: gone ? { deletedAt: new Date() } : { updatedAt: new Date() },
            }));
            if (gone) outcome.deleted += 1;
            else outcome.failed += 1;
        } catch (err) {
            outcome.failed += 1;
            logger.error('a deleted stored file could not be recorded and will be tried again', {
                component: 'stored-file-release',
                tenantId: file.tenantId,
                fileRecordId: file.id,
                err: err instanceof Error ? err : new Error(String(err)),
            });
        }
    }
    return outcome;
}
