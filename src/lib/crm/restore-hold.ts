/**
 * CRM's restore manifest and the checks that release a restore hold
 * (Inflect Business P13.2). Pure: no database, no clock.
 *
 * After a database restore, the restored rows are older than the providers
 * CRM talks to. The operator writes down, from sources the restore did not
 * touch, what changed in the lost timeline: the records deleted since the
 * restore point (an erasure register, the provider's own deletions) and the
 * contact points suppressed since (the mailbox's and the sink's suppression
 * lists). The manifest carries record ids and keyed lookup hashes only,
 * never an address, a number or a name.
 *
 * A hold is released only when every one of the four checks passes, and the
 * four are always all run: a release never rests on part of them.
 */

export const CRM_RESTORE_MANIFEST_CONTRACT = 'crm-restore-manifest/1' as const;

/** Entries one list of a manifest may carry. */
export const CRM_RESTORE_MANIFEST_LIST_MAX = 5_000;

export const CRM_RESTORE_CHANNELS = ['EMAIL', 'PHONE'] as const;
export type CrmRestoreChannel = (typeof CRM_RESTORE_CHANNELS)[number];

export interface CrmRestoreManifest {
    contract: typeof CRM_RESTORE_MANIFEST_CONTRACT;
    deleted: { accounts: string[]; people: string[]; leads: string[] };
    suppressed: Array<{ channel: CrmRestoreChannel; contactHash: string }>;
}

/** The four checks, in the order they are run and shown. */
export const CRM_RESTORE_CHECK_KINDS = ['DELETIONS', 'SUPPRESSIONS', 'PROVIDER_RECORDS', 'OBJECTS'] as const;
export type CrmRestoreCheckKind = (typeof CRM_RESTORE_CHECK_KINDS)[number];

/** Why a check did not pass. */
export const CRM_RESTORE_CHECK_CODES = [
    /** A record the manifest says was deleted is in the restored database. */
    'DELETED_RECORD_PRESENT',
    /** A contact point the manifest says was suppressed may be written to. */
    'SUPPRESSION_MISSING',
    /** A reply the restore made uncertain has not been resolved by a person. */
    'REPLY_UNRESOLVED',
    /** An invoice attempt may have reached a book and nobody has said whether it did. */
    'INVOICE_ATTEMPT_UNRESOLVED',
    /** A book CRM issues through could not be read in full. */
    'BOOK_UNREADABLE',
    /** A book holds an invoice CRM tagged that the restored database does not know. */
    'BOOK_TAG_UNRECORDED',
    /** A stored document's object is gone. */
    'OBJECT_MISSING',
    /** A stored document's object no longer matches what was stored. */
    'OBJECT_ALTERED',
    /** More objects than one check reads: the rest were not checked. */
    'OBJECTS_TRUNCATED',
] as const;
export type CrmRestoreCheckCode = (typeof CRM_RESTORE_CHECK_CODES)[number];

export interface CrmRestoreCheck {
    kind: CrmRestoreCheckKind;
    passed: boolean;
    codes: CrmRestoreCheckCode[];
    /** What the check counted. Counts only, never a person's details. */
    counts: Record<string, number>;
    /** Opaque ids an operator follows up, at most 20. */
    ids?: string[];
}

export class CrmRestoreManifestError extends Error {
    constructor(readonly code: string) {
        super(`The restore manifest is not valid (${code}).`);
        this.name = 'CrmRestoreManifestError';
    }
}

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const HASH = /^[0-9a-f]{64}$/;

function idList(value: unknown, code: string): string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > CRM_RESTORE_MANIFEST_LIST_MAX) throw new CrmRestoreManifestError(code);
    const out = new Set<string>();
    for (const id of value) {
        if (typeof id !== 'string' || !RECORD_ID.test(id)) throw new CrmRestoreManifestError(code);
        out.add(id);
    }
    return [...out].sort();
}

/** Parse a manifest strictly: an unknown member, a bad id or hash, or a list too long is refused. */
export function parseCrmRestoreManifest(value: unknown): CrmRestoreManifest {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CrmRestoreManifestError('SHAPE');
    const v = value as Record<string, unknown>;
    for (const key of Object.keys(v)) {
        if (!['contract', 'deleted', 'suppressed'].includes(key)) throw new CrmRestoreManifestError('UNKNOWN_MEMBER');
    }
    if (v.contract !== CRM_RESTORE_MANIFEST_CONTRACT) throw new CrmRestoreManifestError('CONTRACT');
    const deleted = (v.deleted ?? {}) as Record<string, unknown>;
    if (typeof deleted !== 'object' || Array.isArray(deleted)) throw new CrmRestoreManifestError('DELETED');
    for (const key of Object.keys(deleted)) {
        if (!['accounts', 'people', 'leads'].includes(key)) throw new CrmRestoreManifestError('UNKNOWN_MEMBER');
    }
    const suppressedIn = v.suppressed ?? [];
    if (!Array.isArray(suppressedIn) || suppressedIn.length > CRM_RESTORE_MANIFEST_LIST_MAX) {
        throw new CrmRestoreManifestError('SUPPRESSED');
    }
    const seen = new Set<string>();
    const suppressed: CrmRestoreManifest['suppressed'] = [];
    for (const entry of suppressedIn) {
        const e = entry as Record<string, unknown> | null;
        if (!e || typeof e !== 'object' || Object.keys(e).some((k) => k !== 'channel' && k !== 'contactHash')) {
            throw new CrmRestoreManifestError('SUPPRESSED');
        }
        if (!(CRM_RESTORE_CHANNELS as readonly unknown[]).includes(e.channel) || typeof e.contactHash !== 'string' || !HASH.test(e.contactHash)) {
            throw new CrmRestoreManifestError('SUPPRESSED');
        }
        const key = `${e.channel}:${e.contactHash}`;
        if (seen.has(key)) continue;
        seen.add(key);
        suppressed.push({ channel: e.channel as CrmRestoreChannel, contactHash: e.contactHash });
    }
    suppressed.sort((a, b) => (a.channel + a.contactHash).localeCompare(b.channel + b.contactHash));
    return {
        contract: CRM_RESTORE_MANIFEST_CONTRACT,
        deleted: {
            accounts: idList(deleted.accounts, 'DELETED'),
            people: idList(deleted.people, 'DELETED'),
            leads: idList(deleted.leads, 'DELETED'),
        },
        suppressed,
    };
}

/** What a manifest names, counted, for the hold's view. */
export function manifestCounts(manifest: CrmRestoreManifest): Record<string, number> {
    return {
        deletedAccounts: manifest.deleted.accounts.length,
        deletedPeople: manifest.deleted.people.length,
        deletedLeads: manifest.deleted.leads.length,
        suppressed: manifest.suppressed.length,
    };
}

/**
 * Whether a set of checks releases a hold: every kind present exactly once,
 * and every one passed. A missing kind is never read as a pass.
 */
export function restoreChecksPass(checks: readonly CrmRestoreCheck[]): boolean {
    if (checks.length !== CRM_RESTORE_CHECK_KINDS.length) return false;
    return CRM_RESTORE_CHECK_KINDS.every((kind) => {
        const of = checks.filter((c) => c.kind === kind);
        return of.length === 1 && of[0].passed && of[0].codes.length === 0;
    });
}

/** A check from what it found: passed only with no code. */
export function restoreCheck(
    kind: CrmRestoreCheckKind,
    codes: readonly CrmRestoreCheckCode[],
    counts: Record<string, number>,
    ids: readonly string[] = [],
): CrmRestoreCheck {
    const unique = [...new Set(codes)];
    return {
        kind,
        passed: unique.length === 0,
        codes: unique,
        counts,
        ...(ids.length > 0 ? { ids: ids.slice(0, 20) } : {}),
    };
}
