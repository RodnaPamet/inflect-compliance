/**
 * THE NOTES VAULT: the Markdown notes an administrator chooses to keep here, so
 * a search can find them. One vault per workspace.
 *
 *   startNotesImport   the chosen folders, and how many notes will be sent
 *   addNotesBatch      up to 25 notes, each checked on its own
 *   finishNotesImport  removes the notes this import did not name, then indexes
 *   cancelNotesImport  stops the running import and deletes the notes it brought
 *   deleteNotesVault   everything, at any time
 *   readNotesVault     what the vault holds and where the import stands
 *
 * Every act is a PERSON's holding `admin.manage`, never an API key's, an
 * agent's or a job's. The key is asked here as well as on the route, because
 * this is the module that writes.
 *
 * AN IMPORT REMOVES NOTHING UNTIL IT FINISHES, and it finishes only when every
 * note it announced has arrived and at least one was accepted. So a closed tab
 * or a lost connection takes no note away. Its new notes are not indexed before
 * the finish. A note the vault already held takes its new text at once, is not
 * found while the index still has the old one, and is indexed again right away.
 *
 * A NEW IMPORT REPLACES A RUNNING ONE and, like a cancel, deletes the notes that one brought.
 * Every write is made under the vault's lock and only while the import it names
 * is still the running one.
 *
 * Folder names, paths and note text reach no audit row, no log line and no
 * error: a folder or a file is often named after a person.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { appendAuditEntry } from '@/lib/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, ForbiddenError, ValidationError } from '@/lib/errors/types';
import {
    normaliseNotePath,
    NOTES_PER_BATCH,
    NOTES_VAULT_MAX_BYTES,
    NOTES_VAULT_MAX_FOLDERS,
    NOTES_VAULT_MAX_NOTES,
    type NoteRefusal,
} from '@/lib/knowledge/notes-vault';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { logEvent } from '../events/audit';
import { enqueueNotesIndex } from '../jobs/knowledge-index-enqueue';
import { NotesVaultRepository, type NotesTotal, type NotesVaultRow, type NoteUpsert } from '../repositories/NotesVaultRepository';
import { isPersonContext } from '../request-context-kind';
import { getKnowledgeSearchMount, searchableSources, type KnowledgeSearchMount } from '../services/knowledge-search-mount';
import { screenNotes } from '../services/note-screening';
import type { RequestContext } from '../types';

export interface NotesVaultOptions {
    /** Tests only. Production passes nothing: the process's own answer decides. */
    readonly mount?: KnowledgeSearchMount;
}

// ─── Authority ───────────────────────────────────────────────────────

async function recordDenial(ctx: RequestContext, reason: string): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity: 'KnowledgeVault',
        entityId: ctx.tenantId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
}

async function assertMayManageNotes(ctx: RequestContext): Promise<void> {
    if (!isPersonContext(ctx)) {
        await recordDenial(ctx, 'NOT_A_PERSON');
        throw new ForbiddenError('The notes vault is managed by a signed-in person, never by an API key, an agent or a scheduled job.', {
            reason: 'NOT_A_PERSON',
        });
    }
    if (ctx.appPermissions?.admin?.manage !== true) {
        await recordDenial(ctx, 'ADMIN_MANAGE_REQUIRED');
        throw new ForbiddenError('Only an administrator can manage the notes vault.', { reason: 'ADMIN_MANAGE_REQUIRED' });
    }
}

// ─── Is a stored note found by anybody? ──────────────────────────────

export type NotesNotSearchable =
    /** The installation has no document search. */
    | 'SEARCH_NOT_SET_UP'
    /** It has one, and no evaluation record covers it as it is now. */
    | 'SEARCH_NOT_MEASURED'
    /** Document search works, and no evaluation record covers notes. */
    | 'NOTES_NOT_MEASURED';

function notSearchable(mount: KnowledgeSearchMount): NotesNotSearchable | null {
    if (mount.state === 'ABSENT') return 'SEARCH_NOT_SET_UP';
    if (mount.state === 'UNMOUNTED') return 'SEARCH_NOT_MEASURED';
    return searchableSources(mount).includes('KnowledgeNote') ? null : 'NOTES_NOT_MEASURED';
}

// ─── Input ───────────────────────────────────────────────────────────

const ImportId = z.string().min(1).max(64);

const StartSchema = z
    .object({
        folders: z.array(z.string()).min(1).max(NOTES_VAULT_MAX_FOLDERS),
        expectedNotes: z.number().int().min(1).max(NOTES_VAULT_MAX_NOTES),
    })
    .strict();
export type StartNotesImportInput = z.input<typeof StartSchema>;

const BatchSchema = z
    .object({
        importId: ImportId,
        /**
         * How many notes of this import were sent before this batch. Nothing of
         * a refused note is stored, so this is what tells a batch sent twice
         * from a new one.
         */
        sentBefore: z.number().int().min(0),
        notes: z.array(z.object({ path: z.string(), text: z.string() }).strict()).min(1).max(NOTES_PER_BATCH),
    })
    .strict();
export type AddNotesBatchInput = z.input<typeof BatchSchema>;

const FinishSchema = z.object({ importId: ImportId, confirmRemoval: z.number().int().min(0).optional() }).strict();
export type FinishNotesImportInput = z.input<typeof FinishSchema>;

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    // Where, never what: a value may be a path or a note.
    throw new ValidationError('This notes import request is not valid.', { fields: parsed.error.issues.map((i) => i.path.join('.')) });
}

// ─── The running import ──────────────────────────────────────────────

function assertRunning(vault: NotesVaultRow | null, importId: string): asserts vault is NotesVaultRow {
    if (vault === null || vault.currentImportId !== importId) {
        throw new ConflictError('This import is no longer running. It was cancelled, another import has replaced it, or the vault was deleted. Start again.', {
            reason: 'IMPORT_REPLACED',
        });
    }
}

/**
 * Whether the batch was already counted. A batch comes in full or not at all, in
 * the order they are sent, so it is either new or wholly received before.
 */
function isRepeat(vault: NotesVaultRow, sentBefore: number, size: number): boolean {
    if (sentBefore === vault.receivedNotes) return false;
    if (sentBefore + size <= vault.receivedNotes) return true;
    throw new ConflictError('Notes are missing before these ones. Send them in order.', {
        reason: 'BATCH_OUT_OF_ORDER',
        received: vault.receivedNotes,
    });
}

export const pathDigestOf = (ctx: RequestContext, path: string): string =>
    keyedChangeDigest('knowledge-note-path', `${ctx.tenantId}\u0000${path}`);
/** Over path and text, so a note whose name changes is indexed again. */
export const contentDigestOf = (ctx: RequestContext, path: string, text: string): string =>
    keyedChangeDigest('knowledge-note-text', `${ctx.tenantId}\u0000${path}\u0000${text}`);

// ─── Start ───────────────────────────────────────────────────────────

/**
 * Begin an import. Refused while search does not cover notes: a workspace is
 * never asked to hand over notes that nobody could find.
 */
export async function startNotesImport(
    ctx: RequestContext,
    rawInput: StartNotesImportInput,
    options: NotesVaultOptions = {},
): Promise<{ importId: string }> {
    await assertMayManageNotes(ctx);
    const why = notSearchable(options.mount ?? getKnowledgeSearchMount());
    if (why !== null) {
        throw new ConflictError('Search does not cover notes yet, so notes cannot be imported.', { reason: 'NOTES_NOT_SEARCHABLE', why });
    }
    const input = parse(StartSchema, rawInput);
    const folders = new Set<string>();
    for (const raw of input.folders) {
        const folder = raw === '' ? '' : normaliseNotePath(raw);
        if (folder === null) throw new ValidationError('A chosen folder has a name that cannot be used.', { reason: 'FOLDER_NOT_ALLOWED' });
        folders.add(folder);
    }

    const importId = randomUUID();
    return runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.lockVault(db, ctx);
        const before = await NotesVaultRepository.findVault(db, ctx);
        const discarded = before === null ? 0 : await NotesVaultRepository.discardRunningImport(db, ctx, before);
        const vault = await NotesVaultRepository.startImport(db, ctx, {
            importId,
            folders: [...folders],
            expectedNotes: input.expectedNotes,
            importedByUserId: ctx.userId,
            at: new Date(),
        });
        await logEvent(db, ctx, {
            action: 'NOTES_IMPORT_STARTED',
            entityType: 'KnowledgeVault',
            entityId: vault.id,
            details: 'Started importing notes into the vault',
            detailsJson: {
                category: 'custom',
                event: 'notes_import_started',
                importId,
                folders: folders.size,
                expectedNotes: input.expectedNotes,
                replacedImportId: before?.currentImportId ?? null,
                discardedNotes: discarded,
            },
        });
        return { importId };
    });
}

// ─── One batch ───────────────────────────────────────────────────────

/** One note's answer, with its path as it was sent. */
export type NoteAnswer =
    /** `passagesLeftOut`: passages the injection guard flagged, which are not stored. */
    | { readonly path: string; readonly accepted: true; readonly passagesLeftOut: number }
    | { readonly path: string; readonly accepted: false; readonly reason: NoteRefusal };

export interface NotesBatchResult {
    /** In the order the notes were sent. */
    readonly notes: NoteAnswer[];
    /** Notes of this import received so far: the next batch's `sentBefore`. */
    readonly received: number;
    readonly expected: number;
}

/**
 * Check and store one batch.
 *
 * SENT TWICE, a batch answers the same and counts once. A note this import
 * already stored stays accepted, whatever a guard says the second time; one that
 * is stored only now was counted as refused, and is taken out of that count.
 *
 * The limits are asked of the notes this import named, which is the vault as the
 * finish leaves it. Until then the notes it has not named are held beside them.
 */
export async function addNotesBatch(ctx: RequestContext, rawInput: AddNotesBatchInput): Promise<NotesBatchResult> {
    await assertMayManageNotes(ctx);
    const input = parse(BatchSchema, rawInput);

    const folders = await runInTenantContext(ctx, async (db) => {
        const vault = await NotesVaultRepository.findVault(db, ctx);
        assertRunning(vault, input.importId);
        return vault.vaultFolders;
    });
    // Outside any transaction: a guard may be a network call. A new choice of
    // folders is a new import, so the check under the lock covers this one.
    const screened = await screenNotes(ctx, input.notes, folders);

    const { result, changed } = await runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.lockVault(db, ctx);
        const vault = await NotesVaultRepository.findVault(db, ctx);
        assertRunning(vault, input.importId);
        const repeat = isRepeat(vault, input.sentBefore, input.notes.length);

        const digests = screened.map((note) => {
            const path = note.ok ? note.path : normaliseNotePath(note.path);
            return path === null ? null : pathDigestOf(ctx, path);
        });
        const stored = await NotesVaultRepository.findByPathDigests(db, ctx, vault.id, [
            ...new Set(digests.filter((d): d is string => d !== null)),
        ]);
        /** What this import already holds of these paths, and its bytes. */
        const heldBefore = new Map(stored.filter((s) => s.importId === input.importId).map((s) => [s.pathDigest, s]));
        const held = new Map([...heldBefore].map(([digest, s]) => [digest, s.noteBytes]));
        const total = await NotesVaultRepository.countAndBytes(db, ctx, vault.id, { importId: input.importId });
        const used = { notes: total.notes, bytes: total.bytes };

        const accepted: NoteUpsert[] = [];
        let storedOnlyNow = 0;
        const notes = screened.map((note, i): NoteAnswer => {
            const path = input.notes[i].path;
            const digest = digests[i];
            const known = digest === null ? undefined : heldBefore.get(digest);
            if (!note.ok || digest === null) {
                if (repeat && known) return { path, accepted: true, passagesLeftOut: known.passagesLeftOut };
                return { path, accepted: false, reason: note.ok ? 'PATH_NOT_ALLOWED' : note.reason };
            }
            const already = held.get(digest);
            const more = note.bytes - (already ?? 0);
            if (used.bytes + more > NOTES_VAULT_MAX_BYTES || (already === undefined && used.notes >= NOTES_VAULT_MAX_NOTES)) {
                return { path, accepted: false, reason: 'VAULT_FULL' };
            }
            used.bytes += more;
            if (already === undefined) used.notes += 1;
            held.set(digest, note.bytes);
            if (!known) storedOnlyNow += 1;
            accepted.push({
                path: note.path,
                text: note.text,
                pathDigest: digest,
                contentDigest: contentDigestOf(ctx, note.path, note.text),
                bytes: note.bytes,
                passagesLeftOut: note.passagesLeftOut,
            });
            return { path, accepted: true, passagesLeftOut: note.passagesLeftOut };
        });

        const { changed } = await NotesVaultRepository.upsertNotes(db, ctx, vault.id, input.importId, accepted);
        const received = repeat ? 0 : notes.length;
        const refused = repeat ? -Math.min(storedOnlyNow, vault.refusedNotes) : notes.filter((n) => !n.accepted).length;
        await NotesVaultRepository.countBatch(db, ctx, input.importId, { received, refused });
        return { result: { notes, received: vault.receivedNotes + received, expected: vault.expectedNotes }, changed };
    });
    // The index no longer covers a changed note, and this import may never finish.
    if (changed > 0) await enqueueNotesIndex({ tenantId: ctx.tenantId, requestId: ctx.requestId });
    return result;
}

// ─── Finish ──────────────────────────────────────────────────────────

/** With what the vault holds now. */
export interface FinishedNotesImport extends NotesTotal {
    readonly finishedAt: Date;
    /** Notes this import refused. */
    readonly refused: number;
}

/**
 * Close the import: remove the notes it did not name, with their chunks, and
 * queue the index job.
 *
 * When that would remove more than half of the notes held before the import, the
 * caller confirms with the exact number, so a wrong ZIP file or a folder left
 * unticked does not empty the vault.
 */
export async function finishNotesImport(ctx: RequestContext, rawInput: FinishNotesImportInput): Promise<FinishedNotesImport> {
    await assertMayManageNotes(ctx);
    const input = parse(FinishSchema, rawInput);

    const result = await runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.lockVault(db, ctx);
        const vault = await NotesVaultRepository.findVault(db, ctx);
        const done = vault && (await finishedBefore(db, ctx, vault, input.importId));
        if (done) return done;
        assertRunning(vault, input.importId);

        if (vault.receivedNotes < vault.expectedNotes) {
            throw new ConflictError('Not every note of this import has arrived, so nothing was removed. Send the rest, or start again.', {
                reason: 'IMPORT_INCOMPLETE',
                received: vault.receivedNotes,
                expected: vault.expectedNotes,
            });
        }
        const kept = await NotesVaultRepository.countAndBytes(db, ctx, vault.id, { importId: input.importId });
        if (kept.notes === 0) {
            throw new ConflictError('None of the notes could be accepted, so nothing was removed.', {
                reason: 'NO_NOTE_ACCEPTED',
                refused: vault.refusedNotes,
            });
        }
        const removing = (await NotesVaultRepository.countAndBytes(db, ctx, vault.id)).notes - kept.notes;
        const { notes: held } = await heldBeforeImport(db, ctx, vault);
        if (removing * 2 > held && input.confirmRemoval !== removing) {
            throw new ConflictError(`This import would remove ${removing} of the ${held} notes the vault held before. Confirm that number, or start again.`, {
                reason: 'NOTES_WOULD_BE_LOST',
                removing,
                staying: Math.max(0, held - removing),
            });
        }

        const finishedAt = new Date();
        const removed = await NotesVaultRepository.deleteNotesNotInImport(db, ctx, vault.id, input.importId);
        await NotesVaultRepository.finishImport(db, ctx, input.importId, finishedAt);
        await logEvent(db, ctx, {
            action: 'NOTES_IMPORT_FINISHED',
            entityType: 'KnowledgeVault',
            entityId: vault.id,
            details: 'Finished importing notes into the vault',
            detailsJson: {
                category: 'custom',
                event: 'notes_import_finished',
                importId: input.importId,
                notes: kept.notes,
                refused: vault.refusedNotes,
                passagesLeftOut: kept.passagesLeftOut,
                removed,
            },
        });
        return { finishedAt, ...kept, refused: vault.refusedNotes };
    });
    // Also for a finish sent again: the first may have stopped before this line.
    await enqueueNotesIndex({ tenantId: ctx.tenantId, requestId: ctx.requestId });
    return result;
}

/** The answer of a finish that already succeeded, or null. After one, every note there is carries its import's id. */
async function finishedBefore(
    db: PrismaTx,
    ctx: RequestContext,
    vault: NotesVaultRow,
    importId: string,
): Promise<FinishedNotesImport | null> {
    if (vault.currentImportId !== null || vault.importFinishedAt === null) return null;
    const kept = await NotesVaultRepository.countAndBytes(db, ctx, vault.id, { importId });
    return kept.notes === 0 ? null : { finishedAt: vault.importFinishedAt, ...kept, refused: vault.refusedNotes };
}

/** The vault as its last finished import left it, whatever a running one has stored. */
function heldBeforeImport(db: PrismaTx, ctx: RequestContext, vault: NotesVaultRow): Promise<NotesTotal> {
    const storedBefore = vault.currentImportId === null ? undefined : (vault.importStartedAt ?? undefined);
    return NotesVaultRepository.countAndBytes(db, ctx, vault.id, { storedBefore });
}

// ─── Cancel ──────────────────────────────────────────────────────────

const CancelSchema = z.object({ importId: ImportId }).strict();
export type CancelNotesImportInput = z.input<typeof CancelSchema>;

/**
 * Stop the running import and delete the notes it brought. The vault stays as it
 * was, except that a note it already held may have its new text. A first import
 * leaves nothing behind, so its vault goes too.
 */
export async function cancelNotesImport(ctx: RequestContext, rawInput: CancelNotesImportInput): Promise<{ deleted: number }> {
    await assertMayManageNotes(ctx);
    const { importId } = parse(CancelSchema, rawInput);
    return runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.lockVault(db, ctx);
        const vault = await NotesVaultRepository.findVault(db, ctx);
        assertRunning(vault, importId);
        const deleted = await NotesVaultRepository.discardRunningImport(db, ctx, vault);
        if (vault.importFinishedAt === null) await NotesVaultRepository.deleteAll(db, ctx);
        else await NotesVaultRepository.stopImport(db, ctx, importId);
        await logEvent(db, ctx, {
            action: 'NOTES_IMPORT_CANCELLED',
            entityType: 'KnowledgeVault',
            entityId: vault.id,
            details: 'Cancelled a notes import',
            detailsJson: { category: 'custom', event: 'notes_import_cancelled', importId, discardedNotes: deleted },
        });
        return { deleted };
    });
}

// ─── Delete ──────────────────────────────────────────────────────────

/** Delete the vault with every note and its chunks. Works whether or not search covers notes. */
export async function deleteNotesVault(ctx: RequestContext): Promise<{ deleted: number }> {
    await assertMayManageNotes(ctx);
    const deleted = await runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.lockVault(db, ctx);
        const vault = await NotesVaultRepository.findVault(db, ctx);
        if (vault === null) return null;
        const count = (await NotesVaultRepository.deleteAll(db, ctx)) ?? 0;
        await logEvent(db, ctx, {
            action: 'NOTES_VAULT_DELETED',
            entityType: 'KnowledgeVault',
            entityId: vault.id,
            details: 'Deleted the notes vault',
            detailsJson: {
                category: 'data_lifecycle',
                entityName: 'KnowledgeVault',
                operation: 'deleted',
                before: { vaultId: vault.id, notes: count },
            },
        });
        return count;
    });
    // An index run that was cutting a note can leave its chunks behind; the job removes them.
    if (deleted !== null) await enqueueNotesIndex({ tenantId: ctx.tenantId, requestId: ctx.requestId });
    return { deleted: deleted ?? 0 };
}

// ─── Read ────────────────────────────────────────────────────────────

/** Who asked for an import, and what it was asked to take. */
export interface NotesImportChoice {
    /** `""` is the vault's top folder, with everything in it. */
    readonly folders: string[];
    /** Who started it. `name` is null for a member without one. */
    readonly importedBy: { readonly member: boolean; readonly name: string | null };
    readonly refused: number;
}

export interface NotesVaultView {
    readonly search: { readonly searchable: true } | { readonly searchable: false; readonly why: NotesNotSearchable };
    /**
     * Null when the workspace has no vault. The totals are those of the last
     * finished import: what a running one has stored so far is in `openImport`.
     */
    readonly vault:
        | (NotesTotal & {
              /** How many of `notes` the search index covers. */
              readonly indexed: number;
              /** Null when no import has finished. Its `choice` is null once a later import was started. */
              readonly lastImport: { readonly finishedAt: Date; readonly choice: NotesImportChoice | null } | null;
              /** The import that has not finished, or null. */
              readonly openImport:
                  | (NotesImportChoice & {
                        readonly importId: string;
                        readonly startedAt: Date | null;
                        readonly received: number;
                        readonly expected: number;
                        /** New notes it has stored, which no search finds. */
                        readonly stored: number;
                    })
                  | null;
          })
        | null;
}

export async function readNotesVault(ctx: RequestContext, options: NotesVaultOptions = {}): Promise<NotesVaultView> {
    await assertMayManageNotes(ctx);
    const why = notSearchable(options.mount ?? getKnowledgeSearchMount());
    const search = why === null ? ({ searchable: true } as const) : ({ searchable: false, why } as const);
    return runInTenantContext(ctx, async (db) => {
        const vault = await NotesVaultRepository.findVault(db, ctx);
        if (vault === null) return { search, vault: null };
        const held = await heldBeforeImport(db, ctx, vault);
        const member =
            vault.importedByUserId === null
                ? null
                : await db.tenantMembership.findFirst({
                      where: { tenantId: ctx.tenantId, userId: vault.importedByUserId },
                      select: { user: { select: { name: true } } },
                  });
        const choice: NotesImportChoice = {
            folders: vault.vaultFolders,
            importedBy: { member: member !== null, name: member?.user?.name?.trim() || null },
            refused: vault.refusedNotes,
        };
        const { currentImportId, importStartedAt, importFinishedAt } = vault;
        // The row keeps the choice of the import STARTED last, which a cancelled one leaves behind.
        const finishedLast = currentImportId === null && importFinishedAt !== null && (importStartedAt === null || importStartedAt <= importFinishedAt);
        return {
            search,
            vault: {
                ...held,
                indexed: await NotesVaultRepository.countIndexed(db, ctx),
                lastImport: importFinishedAt === null ? null : { finishedAt: importFinishedAt, choice: finishedLast ? choice : null },
                openImport:
                    currentImportId === null
                        ? null
                        : {
                              importId: currentImportId,
                              startedAt: importStartedAt,
                              received: vault.receivedNotes,
                              expected: vault.expectedNotes,
                              stored: (await NotesVaultRepository.countAndBytes(db, ctx, vault.id)).notes - held.notes,
                              ...choice,
                          },
            },
        };
    });
}
