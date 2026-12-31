/**
 * The notes vault: `KnowledgeVault` and `KnowledgeNote`, and the ONLY writer of
 * both (`tests/guards/notes-vault-single-write-seam.test.ts`).
 *
 * Every method runs inside `runInTenantContext`, so RLS holds the tenant, and
 * names `tenantId` as well. The caller has checked, cleaned and digested every
 * note before it comes here.
 *
 * `vaultFolders`, `vaultNotePath` and `vaultNoteText` are encrypted, so none of
 * them appears in a `where` or an `orderBy`: a note is found by its digests.
 *
 * A note's search chunks name it without a foreign key. Every delete here
 * removes them in the same transaction, AFTER the notes: the second statement
 * then also sees chunks that another transaction committed while the first one
 * waited for its rows.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '../types';
import { deleteKnowledgeOfMissingNotes } from '../services/knowledge-purge';

/** The most notes one page of `pageUnindexed` returns. */
export const UNINDEXED_PAGE_MAX = 100;

const VAULT_SELECT = {
    id: true,
    vaultFolders: true,
    currentImportId: true,
    expectedNotes: true,
    refusedNotes: true,
    receivedNotes: true,
    importStartedAt: true,
    importFinishedAt: true,
    importedByUserId: true,
} as const satisfies Prisma.KnowledgeVaultSelect;

export type NotesVaultRow = Omit<Prisma.KnowledgeVaultGetPayload<{ select: typeof VAULT_SELECT }>, 'vaultFolders'> & {
    readonly vaultFolders: string[];
};

/** One accepted note, already cleaned, screened and digested. */
export interface NoteUpsert {
    readonly path: string;
    readonly text: string;
    readonly pathDigest: string;
    readonly contentDigest: string;
    readonly bytes: number;
    readonly passagesLeftOut: number;
}

/** What a stored note is matched and counted on. Never its path or text. */
export interface StoredNoteKey {
    readonly id: string;
    readonly pathDigest: string;
    readonly contentDigest: string;
    readonly importId: string;
    readonly noteBytes: number;
    readonly passagesLeftOut: number;
}

/** Notes, their bytes, and the passages left out of them. */
export interface NotesTotal {
    readonly notes: number;
    readonly bytes: number;
    readonly passagesLeftOut: number;
}

function toVault(row: Prisma.KnowledgeVaultGetPayload<{ select: typeof VAULT_SELECT }>): NotesVaultRow {
    return { ...row, vaultFolders: JSON.parse(row.vaultFolders) as string[] };
}

export class NotesVaultRepository {
    /**
     * Serialise the writers of the workspace's vault until this transaction
     * ends. Taken before any read, so a second writer reads what the first
     * committed.
     */
    static async lockVault(db: PrismaTx, ctx: RequestContext): Promise<void> {
        await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, `notes-vault:${ctx.tenantId}`);
    }

    /** The workspace's vault, or null when it has none. */
    static async findVault(db: PrismaTx, ctx: RequestContext): Promise<NotesVaultRow | null> {
        const row = await db.knowledgeVault.findUnique({ where: { tenantId: ctx.tenantId }, select: VAULT_SELECT });
        return row ? toVault(row) : null;
    }

    /**
     * Begin an import: create the vault or take over the one there is, with the
     * chosen folders and both counters at zero. A running import is replaced,
     * and its later batches no longer match `currentImportId`.
     */
    static async startImport(
        db: PrismaTx,
        ctx: RequestContext,
        input: {
            readonly importId: string;
            readonly folders: readonly string[];
            readonly expectedNotes: number;
            readonly importedByUserId: string | null;
            readonly at: Date;
        },
    ): Promise<NotesVaultRow> {
        const data = {
            vaultFolders: JSON.stringify([...new Set(input.folders)].sort()),
            currentImportId: input.importId,
            expectedNotes: input.expectedNotes,
            refusedNotes: 0,
            receivedNotes: 0,
            importStartedAt: input.at,
            importedByUserId: input.importedByUserId,
        };
        const row = await db.knowledgeVault.upsert({
            where: { tenantId: ctx.tenantId },
            create: { tenantId: ctx.tenantId, ...data },
            update: data,
            select: VAULT_SELECT,
        });
        return toVault(row);
    }

    /** Add one batch to the running import's counters. False when `importId` is not the running one. */
    static async countBatch(
        db: PrismaTx,
        ctx: RequestContext,
        importId: string,
        batch: { readonly received: number; readonly refused: number },
    ): Promise<boolean> {
        const { count } = await db.knowledgeVault.updateMany({
            where: { tenantId: ctx.tenantId, currentImportId: importId },
            data: { receivedNotes: { increment: batch.received }, refusedNotes: { increment: batch.refused } },
        });
        return count === 1;
    }

    /** Close the running import. False when `importId` is not the running one. */
    static async finishImport(db: PrismaTx, ctx: RequestContext, importId: string, at: Date): Promise<boolean> {
        const { count } = await db.knowledgeVault.updateMany({
            where: { tenantId: ctx.tenantId, currentImportId: importId },
            data: { currentImportId: null, importFinishedAt: at },
        });
        return count === 1;
    }

    /** Stop the running import without finishing it. */
    static async stopImport(db: PrismaTx, ctx: RequestContext, importId: string): Promise<void> {
        await db.knowledgeVault.updateMany({
            where: { tenantId: ctx.tenantId, currentImportId: importId },
            data: { currentImportId: null },
        });
    }

    /** The vault's notes among these path digests. */
    static async findByPathDigests(
        db: PrismaTx,
        ctx: RequestContext,
        vaultId: string,
        pathDigests: readonly string[],
    ): Promise<StoredNoteKey[]> {
        if (pathDigests.length === 0) return [];
        return db.knowledgeNote.findMany({
            where: { tenantId: ctx.tenantId, vaultId, pathDigest: { in: [...pathDigests] } },
            select: { id: true, pathDigest: true, contentDigest: true, importId: true, noteBytes: true, passagesLeftOut: true },
            take: pathDigests.length,
        });
    }

    /**
     * Store one batch under `importId`. A note already there keeps its row, so
     * its chunks still name it; when only the import moved, its text is not
     * written again. A changed text is no longer indexed. A path named twice in
     * one batch is stored once, the last one winning.
     */
    static async upsertNotes(
        db: PrismaTx,
        ctx: RequestContext,
        vaultId: string,
        importId: string,
        notes: readonly NoteUpsert[],
    ): Promise<{ created: number; changed: number; unchanged: number }> {
        const wanted = new Map(notes.map((n) => [n.pathDigest, n]));
        const stored = await this.findByPathDigests(db, ctx, vaultId, [...wanted.keys()]);
        const storedBy = new Map(stored.map((s) => [s.pathDigest, s]));

        const fresh: NoteUpsert[] = [];
        const changed: { id: string; note: NoteUpsert }[] = [];
        const unchanged: string[] = [];
        for (const note of wanted.values()) {
            const row = storedBy.get(note.pathDigest);
            if (!row) fresh.push(note);
            // Also when only the count moved: the note kept its words and lost a passage more or less.
            else if (row.contentDigest !== note.contentDigest || row.passagesLeftOut !== note.passagesLeftOut) changed.push({ id: row.id, note });
            else unchanged.push(row.id);
        }

        if (fresh.length > 0) {
            await db.knowledgeNote.createMany({
                data: fresh.map((n) => ({
                    tenantId: ctx.tenantId,
                    vaultId,
                    vaultNotePath: n.path,
                    vaultNoteText: n.text,
                    pathDigest: n.pathDigest,
                    contentDigest: n.contentDigest,
                    noteBytes: n.bytes,
                    passagesLeftOut: n.passagesLeftOut,
                    importId,
                })),
            });
        }
        for (const { id, note } of changed) {
            await db.knowledgeNote.updateMany({
                where: { tenantId: ctx.tenantId, id },
                data: {
                    vaultNoteText: note.text,
                    contentDigest: note.contentDigest,
                    indexedDigest: null,
                    noteBytes: note.bytes,
                    passagesLeftOut: note.passagesLeftOut,
                    importId,
                },
            });
        }
        if (unchanged.length > 0) {
            await db.knowledgeNote.updateMany({
                where: { tenantId: ctx.tenantId, id: { in: unchanged } },
                data: { importId },
            });
        }
        return { created: fresh.length, changed: changed.length, unchanged: unchanged.length };
    }

    /** What the vault holds: all of it, the notes `importId` named, or those stored before `storedBefore`. */
    static async countAndBytes(
        db: PrismaTx,
        ctx: RequestContext,
        vaultId: string,
        only: { readonly importId?: string; readonly storedBefore?: Date } = {},
    ): Promise<NotesTotal> {
        const sum = await db.knowledgeNote.aggregate({
            where: {
                tenantId: ctx.tenantId,
                vaultId,
                ...(only.importId === undefined ? {} : { importId: only.importId }),
                ...(only.storedBefore === undefined ? {} : { createdAt: { lt: only.storedBefore } }),
            },
            _count: { _all: true },
            _sum: { noteBytes: true, passagesLeftOut: true },
        });
        return { notes: sum._count._all, bytes: sum._sum.noteBytes ?? 0, passagesLeftOut: sum._sum.passagesLeftOut ?? 0 };
    }

    /**
     * Delete the notes the running import created, and their chunks, because it
     * was cancelled or another one takes its place: they were never part of a
     * finished vault. The notes held before it stay, also those it named or changed.
     */
    static async discardRunningImport(db: PrismaTx, ctx: RequestContext, vault: NotesVaultRow): Promise<number> {
        if (vault.currentImportId === null || vault.importStartedAt === null) return 0;
        const { count } = await db.knowledgeNote.deleteMany({
            where: { tenantId: ctx.tenantId, vaultId: vault.id, createdAt: { gte: vault.importStartedAt } },
        });
        await this.deleteOrphanChunks(db, ctx);
        return count;
    }

    /** Delete every note `importId` did not name, and their chunks. */
    static async deleteNotesNotInImport(
        db: PrismaTx,
        ctx: RequestContext,
        vaultId: string,
        importId: string,
    ): Promise<number> {
        const { count } = await db.knowledgeNote.deleteMany({
            where: { tenantId: ctx.tenantId, vaultId, importId: { not: importId } },
        });
        await this.deleteOrphanChunks(db, ctx);
        return count;
    }

    /** Delete the vault with every note of it, and their chunks. Returns the notes deleted; null when there was no vault. */
    static async deleteAll(db: PrismaTx, ctx: RequestContext): Promise<number | null> {
        const notes = await db.knowledgeNote.deleteMany({ where: { tenantId: ctx.tenantId } });
        const vault = await db.knowledgeVault.deleteMany({ where: { tenantId: ctx.tenantId } });
        await this.deleteOrphanChunks(db, ctx);
        return vault.count === 0 ? null : notes.count;
    }

    /**
     * Delete the chunks of notes that are gone. The index job calls it too: a
     * note deleted while the job was cutting it can leave chunks behind.
     */
    static async deleteOrphanChunks(db: PrismaTx, ctx: RequestContext): Promise<number> {
        return deleteKnowledgeOfMissingNotes(db, ctx.tenantId);
    }

    /**
     * The notes the index job has to do. Not those an open import created: they
     * join the vault when it finishes, and may never.
     */
    private static async toIndex(db: PrismaTx, ctx: RequestContext): Promise<Prisma.KnowledgeNoteWhereInput> {
        const vault = await db.knowledgeVault.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { currentImportId: true, importStartedAt: true },
        });
        const open = vault?.currentImportId ? vault.importStartedAt : null;
        return { tenantId: ctx.tenantId, indexedDigest: null, ...(open ? { createdAt: { lt: open } } : {}) };
    }

    /** One page of the notes the search index has yet to cover, in id order after `afterId`. */
    static async pageUnindexed(
        db: PrismaTx,
        ctx: RequestContext,
        page: { readonly afterId?: string; readonly take: number },
    ): Promise<{ id: string; contentDigest: string }[]> {
        return db.knowledgeNote.findMany({
            where: { ...(await this.toIndex(db, ctx)), ...(page.afterId ? { id: { gt: page.afterId } } : {}) },
            select: { id: true, contentDigest: true },
            orderBy: { id: 'asc' },
            take: Math.min(page.take, UNINDEXED_PAGE_MAX),
        });
    }

    /** How many notes the search index has yet to cover. */
    static async countUnindexed(db: PrismaTx, ctx: RequestContext): Promise<number> {
        return db.knowledgeNote.count({ where: await this.toIndex(db, ctx) });
    }

    /** How many notes the search index covers. */
    static async countIndexed(db: PrismaTx, ctx: RequestContext): Promise<number> {
        return db.knowledgeNote.count({ where: { tenantId: ctx.tenantId, indexedDigest: { not: null } } });
    }

    /**
     * Record that the index covers the note as `contentDigest`. False when the
     * note changed or went since the job read it, so it stays unindexed.
     */
    static async stampIndexed(db: PrismaTx, ctx: RequestContext, noteId: string, contentDigest: string): Promise<boolean> {
        const { count } = await db.knowledgeNote.updateMany({
            where: { tenantId: ctx.tenantId, id: noteId, contentDigest },
            data: { indexedDigest: contentDigest },
        });
        return count === 1;
    }
}
