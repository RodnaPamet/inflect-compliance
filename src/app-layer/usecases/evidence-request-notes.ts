/**
 * The firm's notes on an evidence request (Infleqt Audit 4Ue, #6448; owner
 * decisions 116-119). The only writer of `AuditEvidenceRequestNote`.
 *
 *   - Firm only: read and written by someone doing audit fieldwork who may see
 *     audits (`assertCanUseRequestNotes`). A Client, an External auditor and a
 *     member without fieldwork never reach a note; no client read selects one.
 *   - A dated list: each note has one author, who alone edits or deletes it.
 *     The author, the request and the time written never change (trigger); an
 *     edit stamps `editedAt`.
 *   - A completed or cancelled audit's notes stay as they are: no note is
 *     added, changed or deleted there, as for the request itself.
 *   - The text is sanitised and encrypted (Epic B manifest); no audit row,
 *     bell or email carries it.
 *   - Audit edition only (decision 168): refused `NOT_IN_EDITION` elsewhere,
 *     where a note already stored stays, hidden.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { evidenceRequestLabel } from '@/lib/audit-evidence-requests/rules';
import { assertCanUseRequestNotes, assertNoteAuthor } from '../policies/audit-evidence-request.policies';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

/** The longest note, in characters, after sanitising. */
export const REQUEST_NOTE_MAX_CHARS = 4_000;
/** At most this many notes on one request. */
export const REQUEST_NOTE_CAP = 200;

export interface RequestNoteView {
    id: string;
    authorUserId: string;
    authorName: string | null;
    text: string;
    createdAt: string;
    editedAt: string | null;
    /** Whether the caller wrote it, so may edit or delete it. */
    mine: boolean;
}

export interface RequestNotesView {
    notes: RequestNoteView[];
    /** Whether notes may be added, changed or deleted (not on a completed or cancelled audit). */
    writable: boolean;
}

const noteSelect = {
    id: true,
    authorUserId: true,
    noteText: true,
    createdAt: true,
    editedAt: true,
} as const;

function cleanText(text: string): string {
    const clean = sanitizePlainText(text).trim();
    if (!clean) throw badRequest('Write something in the note.', { reason: 'NOTE_EMPTY' });
    if (clean.length > REQUEST_NOTE_MAX_CHARS) {
        throw badRequest(`A note is at most ${REQUEST_NOTE_MAX_CHARS} characters.`, { reason: 'NOTE_TOO_LONG' });
    }
    return clean;
}

/** Audit edition only (owner decision 168): asked after the caller's own permission, before any request is read. */
async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** The request, in this tenant and in an audit that still exists. */
async function readRequest(db: PrismaTx, ctx: RequestContext, requestId: string) {
    const row = await db.auditEvidenceRequest.findFirst({
        where: { id: requestId, tenantId: ctx.tenantId, audit: { deletedAt: null } },
        select: { id: true, number: true, auditId: true, audit: { select: { status: true } } },
    });
    if (!row) throw notFound('Evidence request not found');
    return row;
}

function assertWritable(status: string): void {
    if (isAuditReadOnly(status)) {
        throw new ConflictError('This audit is completed or cancelled, so its notes can no longer change.', {
            reason: 'AUDIT_READ_ONLY',
        });
    }
}

async function readNote(db: PrismaTx, ctx: RequestContext, requestId: string, noteId: string) {
    const note = await db.auditEvidenceRequestNote.findFirst({
        where: { id: noteId, requestId, tenantId: ctx.tenantId },
        select: noteSelect,
    });
    if (!note) throw notFound('Note not found');
    return note;
}

async function viewsOf(
    db: PrismaTx,
    ctx: RequestContext,
    rows: ReadonlyArray<{ id: string; authorUserId: string; noteText: string; createdAt: Date; editedAt: Date | null }>,
): Promise<RequestNoteView[]> {
    const ids = [...new Set(rows.map((r) => r.authorUserId))];
    const users = ids.length
        ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true }, take: ids.length })
        : [];
    const names = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((r) => ({
        id: r.id,
        authorUserId: r.authorUserId,
        authorName: names.get(r.authorUserId) ?? null,
        text: r.noteText,
        createdAt: r.createdAt.toISOString(),
        editedAt: r.editedAt ? r.editedAt.toISOString() : null,
        mine: r.authorUserId === ctx.userId,
    }));
}

/** A request's notes, oldest first. */
export async function listRequestNotes(ctx: RequestContext, requestId: string): Promise<RequestNotesView> {
    await assertCanUseRequestNotes(ctx, requestId);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const request = await readRequest(db, ctx, requestId);
        const rows = await db.auditEvidenceRequestNote.findMany({
            where: { tenantId: ctx.tenantId, requestId },
            select: noteSelect,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: REQUEST_NOTE_CAP,
        });
        return { notes: await viewsOf(db, ctx, rows), writable: !isAuditReadOnly(request.audit.status) };
    });
}

/** Add a note, as the caller. */
export async function addRequestNote(ctx: RequestContext, requestId: string, text: string): Promise<RequestNoteView> {
    await assertCanUseRequestNotes(ctx, requestId);
    await assertInEdition(ctx);
    const clean = cleanText(text);
    return runInTenantContext(ctx, async (db) => {
        const request = await readRequest(db, ctx, requestId);
        assertWritable(request.audit.status);
        const count = await db.auditEvidenceRequestNote.count({ where: { tenantId: ctx.tenantId, requestId } });
        if (count >= REQUEST_NOTE_CAP) {
            throw new ConflictError(`A request holds at most ${REQUEST_NOTE_CAP} notes.`, { reason: 'NOTE_CAP' });
        }
        const row = await db.auditEvidenceRequestNote.create({
            data: { tenantId: ctx.tenantId, requestId, authorUserId: ctx.userId, noteText: clean },
            select: noteSelect,
        });
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_NOTE_ADDED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Note added to evidence request ${evidenceRequestLabel(request.number)}`,
            detailsJson: { category: 'custom', event: 'evidence_request_note_added', auditId: request.auditId, noteId: row.id },
        });
        return (await viewsOf(db, ctx, [row]))[0];
    });
}

/** Change the text of one's own note. */
export async function editRequestNote(
    ctx: RequestContext,
    requestId: string,
    noteId: string,
    text: string,
): Promise<RequestNoteView> {
    await assertCanUseRequestNotes(ctx, requestId);
    await assertInEdition(ctx);
    const clean = cleanText(text);
    return runInTenantContext(ctx, async (db) => {
        const request = await readRequest(db, ctx, requestId);
        const note = await readNote(db, ctx, requestId, noteId);
        await assertNoteAuthor(ctx, requestId, note.authorUserId);
        assertWritable(request.audit.status);
        if (note.noteText === clean) return (await viewsOf(db, ctx, [note]))[0];
        const row = await db.auditEvidenceRequestNote.update({
            where: { id: note.id },
            data: { noteText: clean, editedAt: new Date() },
            select: noteSelect,
        });
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_NOTE_EDITED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Note edited on evidence request ${evidenceRequestLabel(request.number)}`,
            detailsJson: { category: 'custom', event: 'evidence_request_note_edited', auditId: request.auditId, noteId },
        });
        return (await viewsOf(db, ctx, [row]))[0];
    });
}

/** Delete one's own note. */
export async function deleteRequestNote(ctx: RequestContext, requestId: string, noteId: string): Promise<{ deleted: true }> {
    await assertCanUseRequestNotes(ctx, requestId);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const request = await readRequest(db, ctx, requestId);
        const note = await readNote(db, ctx, requestId, noteId);
        await assertNoteAuthor(ctx, requestId, note.authorUserId);
        assertWritable(request.audit.status);
        await db.auditEvidenceRequestNote.delete({ where: { id: note.id } });
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_NOTE_DELETED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Note deleted from evidence request ${evidenceRequestLabel(request.number)}`,
            detailsJson: { category: 'custom', event: 'evidence_request_note_deleted', auditId: request.auditId, noteId },
        });
        return { deleted: true };
    });
}

/**
 * How many notes each request carries, for the list (decision 119), or null
 * when the caller may not see notes. Reads only.
 */
export async function countRequestNotes(
    db: PrismaTx,
    ctx: RequestContext,
    requestIds: readonly string[],
): Promise<Map<string, number>> {
    if (requestIds.length === 0) return new Map();
    const groups = await db.auditEvidenceRequestNote.groupBy({
        by: ['requestId'],
        where: { tenantId: ctx.tenantId, requestId: { in: [...requestIds] } },
        _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.requestId, g._count._all]));
}
