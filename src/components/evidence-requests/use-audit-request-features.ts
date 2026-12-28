'use client';

/**
 * Whether this workspace's evidence-request screens offer what is the audit
 * edition's only (Infleqt Audit 4UH, owner decision 168): My Day, the firm's
 * notes, template files, tags, primary people, release dates, the
 * per-request bell and the Excel export. The request list, the request page,
 * the form and the CSV import and export are both products'.
 *
 * Asked once per screen, and never the gate: the server refuses each of these
 * outside the audit edition whatever a screen shows. Here it keeps a screen
 * from offering what would be refused, and from asking for it.
 */
import { useEdition } from '@/lib/edition/use-edition';

export function useAuditRequestFeatures(): boolean {
    return useEdition() === 'AUDIT';
}

/** The parts of a request only the audit edition's screens show. */
interface AuditOnlyParts {
    requesters: readonly { id: string; name: string | null; primary?: boolean }[];
    requestees: readonly { id: string; name: string | null; primary?: boolean }[];
    templates?: unknown;
    tags?: unknown;
    tagsEditable?: unknown;
    auditClosed?: unknown;
    noteCount?: unknown;
    notesVisible?: unknown;
    release?: unknown;
    releaseFailure?: unknown;
    clientRestrictions?: unknown;
}

/**
 * A request as both products' screens share it: without the audit edition's
 * parts. The server already leaves them out there; taking them off here too
 * means a screen has one rule to follow (the part is absent) and an answer
 * that still carries one shows nothing of it.
 */
export function sharedRequestRow<T extends AuditOnlyParts>(row: T): T {
    const shared = { ...row };
    delete shared.templates;
    delete shared.tags;
    delete shared.tagsEditable;
    delete shared.auditClosed;
    delete shared.noteCount;
    delete shared.notesVisible;
    delete shared.release;
    delete shared.releaseFailure;
    delete shared.clientRestrictions;
    const unmarked = (side: AuditOnlyParts['requesters']) => side.map(({ id, name }) => ({ id, name }));
    shared.requesters = unmarked(row.requesters) as T['requesters'];
    shared.requestees = unmarked(row.requestees) as T['requestees'];
    return shared;
}
