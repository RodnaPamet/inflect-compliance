/**
 * The importer framework's tables (Islestone modules A39a and A39d; Islestone's
 * `ImportRepository.ts`, sub-phases 5.5a and 5.5b, same licensor). The only
 * module with queries against `WorkImport`, `ImportStagedEntity`,
 * `ImportedEntity`, `ImportPersonMatch`, `ImportSource` and `ImportedChange`. Every query names the workspace; row-level security
 * scopes it again. The encrypted columns go through the field-encryption
 * extension (manifest), the bookkeeping rows past the audit extension
 * (Islestone's decision 742).
 */
import type { ImportEntityKind, ImportEntityOutcome, ImportPersonMatchBasis, ImportSourceKind, Prisma, WorkImportStatus } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

export const workImportSelect = {
    id: true,
    sourceKind: true,
    status: true,
    sourceWorkspaceId: true,
    scopeEncrypted: true,
    mappingEncrypted: true,
    csvFileId: true,
    importSourceId: true,
    dryRunCountsJson: true,
    outcomeCountsJson: true,
    cursorJson: true,
    stagedCount: true,
    failureCode: true,
    startedByUserId: true,
    actingUserId: true,
    stoppedByUserId: true,
    checkedAt: true,
    importStartedAt: true,
    progressedAt: true,
    completedAt: true,
    undoneAt: true,
    undoneByUserId: true,
    deletionId: true,
    stagedPurgedAt: true,
    previousImportId: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} as const satisfies Prisma.WorkImportSelect;

export type WorkImportRow = Prisma.WorkImportGetPayload<{ select: typeof workImportSelect }>;

export interface StagedInsert {
    ordinal: number;
    entityKind: ImportEntityKind;
    sourceEntityId: string;
    payloadEncrypted: string;
    contentHash: string;
    /** A code the row is staged with (an attachment over the size limit, known before its bytes are asked for). */
    outcomeCode?: string | null;
}

export interface ImportedEntityRow {
    id: string;
    entityKind: ImportEntityKind;
    sourceEntityId: string;
    sourceKey: string | null;
    recordId: string;
    firstImportId: string;
    lastImportId: string;
    importedVersion: number | null;
    contentHash: string;
    undoneAt: Date | null;
}

const importedEntitySelect = {
    id: true,
    entityKind: true,
    sourceEntityId: true,
    sourceKey: true,
    recordId: true,
    firstImportId: true,
    lastImportId: true,
    importedVersion: true,
    contentHash: true,
    undoneAt: true,
} as const satisfies Prisma.ImportedEntitySelect;

export interface SourceIdentity {
    sourceKind: ImportSourceKind;
    sourceWorkspaceId: string;
}

export class WorkImportRepository {
    static async create(
        db: PrismaTx,
        ctx: RequestContext,
        data: {
            sourceKind: ImportSourceKind;
            sourceWorkspaceId: string;
            scopeEncrypted: string;
            mappingEncrypted: string | null;
            csvFileId: string | null;
            importSourceId?: string | null;
            previousImportId: string | null;
        },
    ): Promise<WorkImportRow> {
        return db.workImport.create({
            data: { tenantId: ctx.tenantId, startedByUserId: ctx.userId, actingUserId: ctx.userId, ...data },
            select: workImportSelect,
        });
    }

    static async get(db: PrismaTx, ctx: Ctx, id: string): Promise<WorkImportRow | null> {
        return db.workImport.findFirst({ where: { id, tenantId: ctx.tenantId }, select: workImportSelect });
    }

    /** The import's row `FOR UPDATE`, then read: every act and every chunk takes it first. */
    static async lock(db: PrismaTx, ctx: Ctx, id: string): Promise<WorkImportRow | null> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM pm."WorkImport" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        if (rows.length === 0) return null;
        return WorkImportRepository.get(db, ctx, id);
    }

    /** The workspace's imports, newest first. */
    static async list(db: PrismaTx, ctx: Ctx, take: number): Promise<WorkImportRow[]> {
        return db.workImport.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            select: workImportSelect,
        });
    }

    /** The newest earlier import of a source, completed or undone (an import again's previous import). */
    static async latestOfSource(db: PrismaTx, ctx: Ctx, source: SourceIdentity, notId: string): Promise<WorkImportRow | null> {
        return db.workImport.findFirst({
            where: { tenantId: ctx.tenantId, sourceKind: source.sourceKind, sourceWorkspaceId: source.sourceWorkspaceId, id: { not: notId }, status: { in: ['COMPLETED', 'UNDONE'] } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: workImportSelect,
        });
    }

    /** The undone imports of a source, newest first: whose projects a new import of it may take a key prefix back from (f4). */
    static async undoneOfSource(db: PrismaTx, ctx: Ctx, source: SourceIdentity, take: number) {
        return db.workImport.findMany({
            where: { tenantId: ctx.tenantId, sourceKind: source.sourceKind, sourceWorkspaceId: source.sourceWorkspaceId, status: 'UNDONE' },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            select: { id: true, sourceKind: true, scopeEncrypted: true, cursorJson: true },
        });
    }

    /**
     * A person's act or the chain's step: one conditional write naming the
     * statuses it starts from (and, for an act, the version it read). A
     * person's act bumps the version; the chain's steps do not, so a Stop is
     * not refused because a chunk moved the cursor.
     */
    static async claim(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        from: readonly WorkImportStatus[],
        data: Prisma.WorkImportUpdateManyMutationInput,
        opts: { version?: number; bump?: boolean } = {},
    ): Promise<boolean> {
        const result = await db.workImport.updateMany({
            where: { id, tenantId: ctx.tenantId, status: { in: [...from] }, ...(opts.version !== undefined ? { version: opts.version } : {}) },
            data: { ...data, ...(opts.bump ? { version: { increment: 1 } } : {}) },
        });
        return result.count === 1;
    }

    /** The workspace's imports in a chain's status whose cursor has not moved since `before` (the watchdog). */
    static async stuck(db: PrismaTx, ctx: Ctx, before: Date) {
        return db.workImport.findMany({
            where: { tenantId: ctx.tenantId, status: { in: ['CHECKING', 'IMPORTING', 'UNDOING'] }, OR: [{ progressedAt: null }, { progressedAt: { lt: before } }] },
            orderBy: { id: 'asc' },
            // `WorkImport_one_in_progress` allows one.
            take: 5,
            select: { id: true, status: true, cursorJson: true },
        });
    }

    /**
     * The workspace's imports whose staged copy is due for its purge (decision
     * 731): completed or undone before `endedBefore`, cancelled, or never
     * started and untouched since then.
     */
    static async stagedDue(db: PrismaTx, ctx: Ctx, endedBefore: Date, take: number): Promise<Array<{ id: string }>> {
        return db.workImport.findMany({
            where: {
                tenantId: ctx.tenantId,
                stagedPurgedAt: null,
                OR: [
                    { status: 'CANCELLED' },
                    { status: 'COMPLETED', completedAt: { lt: endedBefore } },
                    { status: 'UNDONE', undoneAt: { lt: endedBefore } },
                    { status: { in: ['MAPPING', 'CHECKED', 'FAILED'] }, importStartedAt: null, updatedAt: { lt: endedBefore } },
                ],
            },
            orderBy: { id: 'asc' },
            take,
            select: { id: true },
        });
    }

    /** The files on the staging volume the workspace's imports still name (its purge deletes them). */
    static async waitingFileIds(db: PrismaTx, ctx: Ctx, take: number): Promise<string[]> {
        const rows = await db.workImport.findMany({ where: { tenantId: ctx.tenantId, csvFileId: { not: null } }, take, select: { csvFileId: true } });
        return rows.flatMap((r) => (r.csvFileId ? [r.csvFileId] : []));
    }
}

export class ImportStagedRepository {
    static async insertMany(db: PrismaTx, ctx: Ctx, workImportId: string, rows: readonly StagedInsert[]): Promise<number> {
        if (rows.length === 0) return 0;
        const result = await db.importStagedEntity.createMany({
            data: rows.map((r) => ({ tenantId: ctx.tenantId, workImportId, ...r })),
        });
        return result.count;
    }

    /** The staged rows from `fromOrdinal`, in the write order (the import's and the plan's walk). */
    static async page(db: PrismaTx, ctx: Ctx, workImportId: string, fromOrdinal: number, take: number) {
        return db.importStagedEntity.findMany({
            where: { tenantId: ctx.tenantId, workImportId, ordinal: { gte: fromOrdinal } },
            orderBy: { ordinal: 'asc' },
            take,
            select: { id: true, ordinal: true, entityKind: true, sourceEntityId: true, parentSourceEntityId: true, payloadEncrypted: true, contentHash: true, outcome: true, outcomeCode: true },
        });
    }

    /**
     * The staged rows of one outcome, or the planned refusals (`outcome` NULL
     * with one of `refusalCodes`), for the import's page.
     */
    static async byOutcome(
        db: PrismaTx,
        ctx: Ctx,
        workImportId: string,
        outcome: ImportEntityOutcome | 'PLANNED_REFUSED',
        afterOrdinal: number,
        take: number,
        refusalCodes: readonly string[] = [],
    ) {
        return db.importStagedEntity.findMany({
            where: {
                tenantId: ctx.tenantId,
                workImportId,
                ...(outcome === 'PLANNED_REFUSED' ? { outcome: null, outcomeCode: { in: [...refusalCodes] } } : { outcome }),
                ordinal: { gt: afterOrdinal },
            },
            orderBy: { ordinal: 'asc' },
            take,
            select: { ordinal: true, entityKind: true, sourceEntityId: true, payloadEncrypted: true, outcome: true, outcomeCode: true },
        });
    }

    /** Write the outcomes (or, from the dry run, a planned refusal's code alone) of a batch of staged rows. */
    static async setOutcomes(
        db: PrismaTx,
        ctx: Ctx,
        workImportId: string,
        rows: ReadonlyArray<{ ordinal: number; outcome: ImportEntityOutcome | null; code: string | null }>,
    ): Promise<void> {
        if (rows.length === 0) return;
        const ordinals = rows.map((r) => r.ordinal);
        const outcomes = rows.map((r) => r.outcome);
        const codes = rows.map((r) => r.code);
        await db.$executeRaw`
            UPDATE pm."ImportStagedEntity" AS s
               SET "outcome" = v."outcome"::pm."ImportEntityOutcome", "outcomeCode" = v."code"
              FROM unnest(${ordinals}::int[], ${outcomes}::text[], ${codes}::text[]) AS v("ordinal", "outcome", "code")
             WHERE s."tenantId" = ${ctx.tenantId} AND s."workImportId" = ${workImportId} AND s."ordinal" = v."ordinal"`;
    }

    /**
     * The write order, identities and parents a plan gives the staged rows in
     * two statements, so no row ever collides with another's old ordinal or
     * identity under the unique keys: first every row aside, then in place.
     */
    static async reorder(db: PrismaTx, ctx: Ctx, workImportId: string, rows: ReadonlyArray<{ id: string; ordinal: number; sourceEntityId: string; parentSourceEntityId: string | null }>): Promise<void> {
        if (rows.length === 0) return;
        await db.$executeRaw`
            UPDATE pm."ImportStagedEntity"
               SET "ordinal" = "ordinal" + 2000000, "sourceEntityId" = 'tmp:' || "id"
             WHERE "tenantId" = ${ctx.tenantId} AND "workImportId" = ${workImportId}`;
        const ids = rows.map((r) => r.id);
        const ordinals = rows.map((r) => r.ordinal);
        const sourceIds = rows.map((r) => r.sourceEntityId);
        const parentIds = rows.map((r) => r.parentSourceEntityId);
        await db.$executeRaw`
            UPDATE pm."ImportStagedEntity" AS s
               SET "ordinal" = v."ordinal", "sourceEntityId" = v."sourceEntityId", "parentSourceEntityId" = v."parentSourceEntityId"
              FROM unnest(${ids}::text[], ${ordinals}::int[], ${sourceIds}::text[], ${parentIds}::text[]) AS v("id", "ordinal", "sourceEntityId", "parentSourceEntityId")
             WHERE s."tenantId" = ${ctx.tenantId} AND s."workImportId" = ${workImportId} AND s."id" = v."id"`;
    }

    /** Clear every outcome (a dry run or "map again" plans afresh). */
    static async clearOutcomes(db: PrismaTx, ctx: Ctx, workImportId: string): Promise<void> {
        await db.importStagedEntity.updateMany({ where: { tenantId: ctx.tenantId, workImportId }, data: { outcome: null, outcomeCode: null } });
    }

    /** The staged copy deleted (a cancel at once, an ended import after 30 days; decision 731). */
    static async deleteFor(db: PrismaTx, ctx: Ctx, workImportId: string): Promise<number> {
        const result = await db.importStagedEntity.deleteMany({ where: { tenantId: ctx.tenantId, workImportId } });
        return result.count;
    }

    /** The staged rows of these kinds (a Jira check's relations and attachments, planned again by every dry run, A39d). */
    static async deleteKinds(db: PrismaTx, ctx: Ctx, workImportId: string, kinds: readonly ImportEntityKind[]): Promise<number> {
        const result = await db.importStagedEntity.deleteMany({ where: { tenantId: ctx.tenantId, workImportId, entityKind: { in: [...kinds] } } });
        return result.count;
    }

    /** How many rows of the import are staged (a resumed Jira staging continues from it, A39d). */
    static async count(db: PrismaTx, ctx: Ctx, workImportId: string): Promise<number> {
        return db.importStagedEntity.count({ where: { tenantId: ctx.tenantId, workImportId } });
    }
}

export class ImportedEntityRepository {
    /** The records of these source things, by their unique key (a batch of at most a chunk's). */
    static async findMany(db: PrismaTx, ctx: Ctx, source: SourceIdentity, kind: ImportEntityKind, sourceEntityIds: readonly string[]): Promise<ImportedEntityRow[]> {
        if (sourceEntityIds.length === 0) return [];
        return db.importedEntity.findMany({
            where: {
                tenantId: ctx.tenantId,
                sourceKind: source.sourceKind,
                sourceWorkspaceId: source.sourceWorkspaceId,
                entityKind: kind,
                sourceEntityId: { in: [...new Set(sourceEntityIds)] },
            },
            take: sourceEntityIds.length,
            select: importedEntitySelect,
        });
    }

    static async createMany(
        db: PrismaTx,
        ctx: Ctx,
        source: SourceIdentity,
        importId: string,
        rows: ReadonlyArray<{ entityKind: ImportEntityKind; sourceEntityId: string; sourceKey?: string | null; recordId: string; importedVersion?: number | null; contentHash: string }>,
    ): Promise<void> {
        if (rows.length === 0) return;
        // No skipDuplicates: the unique key is the guarantee that a source thing is written once.
        await db.importedEntity.createMany({
            data: rows.map((r) => ({
                tenantId: ctx.tenantId,
                sourceKind: source.sourceKind,
                sourceWorkspaceId: source.sourceWorkspaceId,
                entityKind: r.entityKind,
                sourceEntityId: r.sourceEntityId,
                sourceKey: r.sourceKey ?? null,
                recordId: r.recordId,
                firstImportId: importId,
                lastImportId: importId,
                importedVersion: r.importedVersion ?? null,
                contentHash: r.contentHash,
            })),
        });
    }

    /** A later import touched it: its version and hash after the write, the row it now is, the undo mark cleared. */
    static async touched(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        importId: string,
        data: { importedVersion?: number | null; contentHash?: string; recordId?: string; sourceKey?: string | null },
    ): Promise<void> {
        await db.importedEntity.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { lastImportId: importId, undoneAt: null, ...data } });
    }

    /** What an undo took, made again by this import (f4): the record is this import's own from now on, so its undo takes it back. */
    static async madeAnew(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        importId: string,
        data: { recordId: string; sourceKey?: string | null; importedVersion?: number | null; contentHash: string },
    ): Promise<void> {
        await db.importedEntity.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { firstImportId: importId, lastImportId: importId, undoneAt: null, ...data } });
    }

    /**
     * The items this import has written (or met) so far, by the names a
     * parent cell may give: their identity or their source key (the CSV's
     * parent column). Only this import's rows: a parent from an earlier
     * import is never reached by name.
     */
    static async itemsOfImportByName(
        db: PrismaTx,
        ctx: Ctx,
        source: SourceIdentity,
        importId: string,
        names: { sourceEntityIds: readonly string[]; sourceKeys: readonly string[] },
    ): Promise<ImportedEntityRow[]> {
        const ids = [...new Set(names.sourceEntityIds)];
        const keys = [...new Set(names.sourceKeys)];
        if (ids.length === 0 && keys.length === 0) return [];
        return db.importedEntity.findMany({
            where: {
                tenantId: ctx.tenantId,
                sourceKind: source.sourceKind,
                sourceWorkspaceId: source.sourceWorkspaceId,
                entityKind: 'WORK_ITEM',
                lastImportId: importId,
                OR: [...(ids.length > 0 ? [{ sourceEntityId: { in: ids } }] : []), ...(keys.length > 0 ? [{ sourceKey: { in: keys } }] : [])],
            },
            orderBy: { createdAt: 'asc' },
            take: (ids.length + keys.length) * 2,
            select: importedEntitySelect,
        });
    }

    /** What one import first wrote of a kind, after `afterId` in id order (the undo's walk). */
    static async firstWrittenBy(db: PrismaTx, ctx: Ctx, importId: string, kind: ImportEntityKind, afterId: string | null, take: number): Promise<ImportedEntityRow[]> {
        return db.importedEntity.findMany({
            where: { tenantId: ctx.tenantId, firstImportId: importId, entityKind: kind, undoneAt: null, ...(afterId ? { id: { gt: afterId } } : {}) },
            orderBy: { id: 'asc' },
            take,
            select: importedEntitySelect,
        });
    }

    static async markUndone(db: PrismaTx, ctx: Ctx, ids: readonly string[], at: Date): Promise<void> {
        if (ids.length === 0) return;
        await db.importedEntity.updateMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } }, data: { undoneAt: at } });
    }

    /**
     * The work item a source key names, for the palette's exact key lookup
     * (decision 840): `ABC-12` pasted from Jira finds the item it became. The
     * key as typed or in upper case; never an undone record; the most recently
     * imported when several sources hold the key. Read on
     * `ImportedEntity_tenantId_sourceKey_idx` (text columns only, as decision
     * 803's indexes), the kind and the undo a filter on the rows it finds;
     * visibility and deletion are the title read's.
     */
    static async itemIdBySourceKey(db: PrismaTx, ctx: Ctx, key: string): Promise<string | null> {
        const keys = [...new Set([key, key.toUpperCase()])];
        const row = await db.importedEntity.findFirst({
            where: { tenantId: ctx.tenantId, sourceKey: { in: keys }, entityKind: 'WORK_ITEM', undoneAt: null },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            select: { recordId: true },
        });
        return row?.recordId ?? null;
    }

    /** Whether a row of this workspace was made by an import. */
    static async isImported(db: PrismaTx, ctx: Ctx, entityKind: ImportEntityKind, recordId: string): Promise<boolean> {
        return (await db.importedEntity.findFirst({ where: { tenantId: ctx.tenantId, recordId, entityKind }, select: { id: true } })) !== null;
    }

    /**
     * Whether an import names this item: as what it made, or in the history it brought (#6904). The two part when an
     * undone item is restored after another import made it anew: the record is then the new one's, the history stays.
     * One statement for the item's detail, which every open item reads; each half is one probe of an index.
     */
    static async namesItem(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<boolean> {
        const [row] = await db.$queryRaw<Array<{ named: boolean }>>`
            SELECT EXISTS (SELECT 1 FROM "pm"."ImportedEntity" e
                            WHERE e."tenantId" = ${ctx.tenantId} AND e."recordId" = ${workItemId} AND e."entityKind" = 'WORK_ITEM')
                OR EXISTS (SELECT 1 FROM "pm"."ImportedChange" c
                            WHERE c."tenantId" = ${ctx.tenantId} AND c."workItemId" = ${workItemId}) AS "named"`;
        return row!.named;
    }

    /** The source an item came from and its key there (its "Imported from Jira" line, A39d). */
    static async sourceOfItem(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<{ sourceKind: ImportSourceKind; sourceKey: string | null } | null> {
        return db.importedEntity.findFirst({
            where: { tenantId: ctx.tenantId, recordId: workItemId, entityKind: 'WORK_ITEM' },
            orderBy: { createdAt: 'asc' },
            select: { sourceKind: true, sourceKey: true },
        });
    }
}

export class ImportPersonMatchRepository {
    static async list(db: PrismaTx, ctx: Ctx, workImportId: string, take: number) {
        return db.importPersonMatch.findMany({
            where: { tenantId: ctx.tenantId, workImportId },
            orderBy: [{ sourceUserId: 'asc' }],
            take,
            select: { id: true, sourceUserId: true, displayNameEncrypted: true, basis: true, matchedUserId: true, decidedByUserId: true },
        });
    }

    /** The people a dry run found, replacing the earlier list; a decision already taken for a person is kept. */
    static async replace(
        db: PrismaTx,
        ctx: Ctx,
        workImportId: string,
        rows: ReadonlyArray<{ sourceUserId: string; displayNameEncrypted: string; basis: ImportPersonMatchBasis; matchedUserId: string | null; decidedByUserId: string | null }>,
    ): Promise<void> {
        await db.importPersonMatch.deleteMany({ where: { tenantId: ctx.tenantId, workImportId } });
        if (rows.length === 0) return;
        await db.importPersonMatch.createMany({ data: rows.map((r) => ({ tenantId: ctx.tenantId, workImportId, ...r })) });
    }

    static async decide(db: PrismaTx, ctx: RequestContext, workImportId: string, sourceUserId: string, matchedUserId: string | null, basis: ImportPersonMatchBasis): Promise<boolean> {
        const result = await db.importPersonMatch.updateMany({
            where: { tenantId: ctx.tenantId, workImportId, sourceUserId },
            data: { matchedUserId, basis, decidedByUserId: ctx.userId },
        });
        return result.count === 1;
    }
}

export interface ImportedChangeInsert {
    workItemId: string;
    workImportId: string;
    occurredAt: Date;
    ordinal: number;
    changeEncrypted: string;
}

/** The changes a source recorded on an item before its import: data on the item, never its transitions (decision 730; A39d). */
export class ImportedChangeRepository {
    static async createMany(db: PrismaTx, ctx: Ctx, rows: readonly ImportedChangeInsert[]): Promise<number> {
        if (rows.length === 0) return 0;
        const result = await db.importedChange.createMany({ data: rows.map((r) => ({ tenantId: ctx.tenantId, ...r })) });
        return result.count;
    }

    /** An item's imported changes in the order they happened, after a cursor. */
    static async forItem(db: PrismaTx, ctx: Ctx, workItemId: string, after: { occurredAt: Date; id: string } | null, take: number) {
        return db.importedChange.findMany({
            where: {
                tenantId: ctx.tenantId,
                workItemId,
                ...(after ? { OR: [{ occurredAt: { gt: after.occurredAt } }, { occurredAt: after.occurredAt, id: { gt: after.id } }] } : {}),
            },
            orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true, occurredAt: true, ordinal: true, changeEncrypted: true, workImportId: true },
        });
    }
}

const importSourceSelect = {
    id: true,
    kind: true,
    sourceHost: true,
    sourceWorkspaceId: true,
    label: true,
    credentialHint: true,
    connectedByUserId: true,
    lastUsedAt: true,
    refusedAt: true,
    removedAt: true,
    createdAt: true,
} as const satisfies Prisma.ImportSourceSelect;

export type ImportSourceRow = Prisma.ImportSourceGetPayload<{ select: typeof importSourceSelect }>;

/** A person's credential, as the connection writes it (the encrypted column goes through the manifest). */
interface CredentialWrite {
    sourceHost: string;
    label: string;
    credentialEncrypted: string;
    credentialHint: string;
    connectedByUserId: string;
}

/** Whose sources, and where; without `makers`, everybody's. */
interface ConnectedBy {
    readonly tenantIds: string[];
    readonly makers?: { in: string[] } | { notIn: string[] };
}
const connectedWhere = ({ tenantIds, makers }: ConnectedBy) => ({ tenantId: { in: tenantIds }, connectedByUserId: makers ?? { not: null }, removedAt: null });

/** The connected sources (decision 722; A39d). A removed one keeps its row, with no credential. */
export class ImportSourceRepository {
    /** The workspace's live sources, newest first. */
    static async listLive(db: PrismaTx, ctx: Ctx, take: number): Promise<ImportSourceRow[]> {
        return db.importSource.findMany({ where: { tenantId: ctx.tenantId, removedAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take, select: importSourceSelect });
    }

    static async get(db: PrismaTx, ctx: Ctx, id: string): Promise<ImportSourceRow | null> {
        return db.importSource.findFirst({ where: { tenantId: ctx.tenantId, id }, select: importSourceSelect });
    }

    /** The live source of this kind and workspace in the source, if one is connected. */
    static async liveOf(db: PrismaTx, ctx: Ctx, kind: ImportSourceKind, sourceWorkspaceId: string): Promise<ImportSourceRow | null> {
        return db.importSource.findFirst({ where: { tenantId: ctx.tenantId, kind, sourceWorkspaceId, removedAt: null }, select: importSourceSelect });
    }

    /** A source's row locked for a write (connect again, remove, the expiry). */
    static async lock(db: PrismaTx, ctx: Ctx, id: string): Promise<void> {
        await db.$queryRaw`SELECT "id" FROM pm."ImportSource" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id} FOR UPDATE`;
    }

    /** The credential itself: read only to make a request, never answered. */
    static async credentialOf(db: PrismaTx, ctx: Ctx, id: string): Promise<{ credentialEncrypted: string | null; sourceHost: string; sourceWorkspaceId: string; removedAt: Date | null } | null> {
        return db.importSource.findFirst({ where: { tenantId: ctx.tenantId, id }, select: { credentialEncrypted: true, sourceHost: true, sourceWorkspaceId: true, removedAt: true } });
    }

    static async create(db: PrismaTx, ctx: Ctx, data: CredentialWrite & { kind: ImportSourceKind; sourceWorkspaceId: string }): Promise<ImportSourceRow> {
        return db.importSource.create({ data: { tenantId: ctx.tenantId, ...data }, select: importSourceSelect });
    }

    /** A new credential for a connected source (connecting the same site again): the refusal mark cleared. */
    static async replaceCredential(db: PrismaTx, ctx: Ctx, id: string, data: CredentialWrite): Promise<boolean> {
        const r = await db.importSource.updateMany({ where: { tenantId: ctx.tenantId, id, removedAt: null }, data: { ...data, refusedAt: null } });
        return r.count === 1;
    }

    /** Remove a source: its credential destroyed at once, its row kept for the imports that name it (decision 722). */
    static async remove(db: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<boolean> {
        const r = await db.importSource.updateMany({
            where: { tenantId: ctx.tenantId, id, removedAt: null },
            data: { credentialEncrypted: null, credentialHint: null, connectedByUserId: null, removedAt: at },
        });
        return r.count === 1;
    }

    static async touch(db: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<void> {
        await db.importSource.updateMany({ where: { tenantId: ctx.tenantId, id, removedAt: null }, data: { lastUsedAt: at } });
    }

    static async markRefused(db: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<void> {
        await db.importSource.updateMany({ where: { tenantId: ctx.tenantId, id, removedAt: null, refusedAt: null }, data: { refusedAt: at } });
    }

    /** The workspace's live sources unused since `before`: their last use, else their connection (decision 722). */
    static async unused(db: PrismaTx, ctx: Ctx, before: Date, take: number): Promise<Array<{ id: string }>> {
        return db.importSource.findMany({
            where: { tenantId: ctx.tenantId, removedAt: null, OR: [{ lastUsedAt: { lt: before } }, { lastUsedAt: null, createdAt: { lt: before } }] },
            orderBy: { id: 'asc' },
            take,
            select: { id: true },
        });
    }

    /** Whether an import of the source is checking, importing or undoing (the expiry leaves such a source). */
    static async inUse(db: PrismaTx, ctx: Ctx, id: string): Promise<boolean> {
        const hit = await db.workImport.findFirst({ where: { tenantId: ctx.tenantId, importSourceId: id, status: { in: ['CHECKING', 'IMPORTING', 'UNDOING'] } }, select: { id: true } });
        return hit !== null;
    }

    /** The first of the live sources these people connected, or everybody, in these workspaces: for the end of their memberships. */
    static async connectedBy(db: PrismaTx, of: ConnectedBy, take: number): Promise<Array<{ id: string; tenantId: string; connectedByUserId: string | null; createdAt: Date; lastUsedAt: Date | null }>> {
        return db.importSource.findMany({
            where: connectedWhere(of),
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true, tenantId: true, connectedByUserId: true, createdAt: true, lastUsedAt: true },
        });
    }

    /** How many each of them has. */
    static async countConnectedBy(db: PrismaTx, of: ConnectedBy): Promise<Array<{ tenantId: string; userId: string; count: number }>> {
        const rows = await db.importSource.groupBy({ by: ['tenantId', 'connectedByUserId'], where: connectedWhere(of), _count: true });
        return rows.flatMap((r) => (r.connectedByUserId ? [{ tenantId: r.tenantId, userId: r.connectedByUserId, count: r._count }] : []));
    }

    /** Destroy the credentials of the sources a person connected, in the transaction that ends their membership (decision 722). Returns which. */
    static async removeConnectedBy(db: PrismaTx, ctx: Ctx, userId: string, at: Date): Promise<string[]> {
        const removed = await db.importSource.updateManyAndReturn({
            where: { tenantId: ctx.tenantId, connectedByUserId: userId, removedAt: null },
            data: { credentialEncrypted: null, credentialHint: null, connectedByUserId: null, removedAt: at },
            select: { id: true },
        });
        return removed.map((r) => r.id);
    }
}

/** Set the transaction's import, which the transition trigger copies onto an insert row (decision 730). */
export async function markTransactionImport(db: PrismaTx, importId: string): Promise<void> {
    await db.$executeRaw`SELECT set_config('app.import_id', ${importId}, true)`;
}
