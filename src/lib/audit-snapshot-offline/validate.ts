/**
 * AN OFFLINE CHECK OF A CLIENT DATA SNAPSHOT, on FICTIONAL data only
 * (reasoning roadmap F3.1; owner decision, 25 December 2026).
 *
 * This is not a feature. It computes on made-up fixtures inside the test suite,
 * no page, route, job, tool or permission reaches it, and nothing it says is
 * tax, audit or accounting advice. The product has since got its own import of
 * client data (`src/lib/audit-datasets/`) and its own test count
 * (`src/lib/audit-inventory/`), so the half of this folder that compared a count
 * with the book is gone. What stays is what neither of them asks: whether the
 * client RELEASED the data, as one revision, with totals of its own. The guard
 * `tests/guards/audit-snapshot-offline-is-unreachable.test.ts` fails the day a
 * product file imports it: at that point it needs an owner and a review, not an
 * import.
 *
 * It asks one question: may a review stand on this evidence set? Every reason
 * it may not is named, all of them at once, and with any reason there is no
 * snapshot to compute on. The caller's objects are read and never changed.
 *
 *   - The ENGAGEMENT is the product's `AuditCycle`: it must be under way.
 *   - The MANIFEST is what the product does not have yet: a released list of
 *     the snapshot's files with their hashes and totals, for one engagement,
 *     client, period and revision.
 *   - The FILES are the bytes themselves. Lines are read out of them only after
 *     the hash agrees, so a replaced file is refused, never compared.
 */
import { createHash } from 'node:crypto';

/** The one manifest version this check knows. */
export const OFFLINE_SNAPSHOT_CONTRACT = 'audit-snapshot-offline/1';

/** An audit cycle a review may stand on: planned ones have not started, complete ones are closed. */
const ACTIVE_ENGAGEMENT = new Set(['IN_PROGRESS', 'READY']);

export interface OfflineEngagement {
    id: string;
    clientId: string;
    /** `AuditCycleStatus`. */
    status: 'PLANNING' | 'IN_PROGRESS' | 'READY' | 'COMPLETE';
    /** Calendar days, `YYYY-MM-DD`, both included. */
    periodStart: string;
    periodEnd: string;
}

export interface OfflineManifest {
    contract: string;
    snapshotId: string;
    /** The snapshot's own revision: a corrected export is a new one. */
    revision: number;
    status: 'DRAFT' | 'RELEASED' | 'WITHDRAWN';
    engagementId: string;
    clientId: string;
    periodStart: string;
    periodEnd: string;
    files: readonly { name: string; sha256: string }[];
    /** What every file's lines add up to: whole units, and the book value in cents, as text. */
    totals: { lines: number; units: string; valueCents: string };
}

/** One document behind a count or a price. */
export interface OfflineEvidence {
    id: string;
    revision: number;
    status: 'ACCEPTED' | 'WITHDRAWN';
}

export interface OfflineEvidenceSet {
    engagement: OfflineEngagement;
    /** Every manifest handed over for the engagement. Exactly one may be released. */
    manifests: readonly OfflineManifest[];
    /** The files as they are now, by name. */
    files: Readonly<Record<string, string>>;
    /** The documents the review's sample lines rest on. At most one revision of each may be accepted. */
    evidence: readonly OfflineEvidence[];
}

/** One line of the client's book. */
export interface OfflineBookLine {
    lineId: string;
    itemCode: string;
    units: bigint;
    unitCostCents: bigint;
    /** What the book says the line is worth, which need not be units times cost. */
    valueCents: bigint;
}

/** A snapshot every check passed, with the revisions it was read at. */
export interface ValidatedSnapshot {
    snapshotId: string;
    revision: number;
    engagementId: string;
    lines: ReadonlyMap<string, OfflineBookLine>;
    evidence: ReadonlyMap<string, OfflineEvidence>;
}

/** Why a review may not stand on the set. A closed list: a new reason is added here and tested. */
export const OFFLINE_REFUSAL_CODES = [
    'ENGAGEMENT_NOT_ACTIVE',
    'NO_RELEASED_MANIFEST',
    'TWO_SNAPSHOT_REVISIONS',
    'UNKNOWN_CONTRACT',
    'WRONG_ENGAGEMENT',
    'WRONG_CLIENT',
    'WRONG_PERIOD',
    'FILE_MISSING',
    'FILE_NOT_IN_MANIFEST',
    'FILE_CHANGED',
    'LINE_UNREADABLE',
    'LINE_TWICE',
    'NO_LINES',
    'TOTALS_DIFFER',
    'EVIDENCE_WITHDRAWN',
    'TWO_EVIDENCE_REVISIONS',
] as const;
export type OfflineRefusalCode = (typeof OFFLINE_REFUSAL_CODES)[number];

export interface OfflineRefusal {
    code: OfflineRefusalCode;
    /** The record it is about: a file name, a line, a revision, a document id. */
    subject: string;
}

export type OfflineValidation = { ok: true; snapshot: ValidatedSnapshot } | { ok: false; refusals: OfflineRefusal[] };

export const sha256OfFile = (content: string): string => createHash('sha256').update(content, 'utf8').digest('hex');

/** A whole number written in digits, optionally negative, that no float ever touched. */
const WHOLE = /^-?\d{1,18}$/;
export function wholeNumber(text: string): bigint | null {
    return WHOLE.test(text) ? BigInt(text) : null;
}

export const OFFLINE_FILE_HEADER = 'line_id,item_code,units,unit_cost_cents,value_cents';

/** One row of a file, or null when a cell is empty or a figure is not a whole number. */
function lineOf(row: string): OfflineBookLine | null {
    const cells = row.split(',');
    if (cells.length !== 5) return null;
    const [lineId, itemCode] = cells;
    const [units, unitCostCents, valueCents] = cells.slice(2).map(wholeNumber);
    if (!lineId || !itemCode || units === null || unitCostCents === null || valueCents === null) return null;
    return { lineId, itemCode, units, unitCostCents, valueCents };
}

/** The lines of every file, with what could not be read. */
function readLines(files: readonly { name: string; content: string }[]) {
    const lines = new Map<string, OfflineBookLine>();
    const refusals: OfflineRefusal[] = [];
    for (const { name, content } of files) {
        // Numbered before the blank lines go, so a refusal names the line a person sees in the file.
        const [header, ...rows] = content
            .split('\n')
            .map((text, i) => ({ row: text.trim(), at: i + 1 }))
            .filter(({ row }) => row !== '');
        if (header?.row !== OFFLINE_FILE_HEADER) {
            refusals.push({ code: 'LINE_UNREADABLE', subject: `${name}:${header?.at ?? 1}` });
            continue;
        }
        rows.forEach(({ row, at }) => {
            const line = lineOf(row);
            if (!line) refusals.push({ code: 'LINE_UNREADABLE', subject: `${name}:${at}` });
            else if (lines.has(line.lineId)) refusals.push({ code: 'LINE_TWICE', subject: line.lineId });
            else lines.set(line.lineId, line);
        });
    }
    return { lines, refusals };
}

/** Everything a manifest says about whose snapshot it is, against the engagement. */
function scopeRefusals(manifest: OfflineManifest, engagement: OfflineEngagement): OfflineRefusal[] {
    const subject = `${manifest.snapshotId}@${manifest.revision}`;
    const checks: [boolean, OfflineRefusalCode][] = [
        [manifest.contract === OFFLINE_SNAPSHOT_CONTRACT, 'UNKNOWN_CONTRACT'],
        [manifest.engagementId === engagement.id, 'WRONG_ENGAGEMENT'],
        [manifest.clientId === engagement.clientId, 'WRONG_CLIENT'],
        [manifest.periodStart === engagement.periodStart && manifest.periodEnd === engagement.periodEnd, 'WRONG_PERIOD'],
    ];
    return checks.filter(([holds]) => !holds).map(([, code]) => ({ code, subject }));
}

/** Whether a review may stand on the set: the validated snapshot, or every reason it may not. */
export function validateOfflineSnapshot(set: OfflineEvidenceSet): OfflineValidation {
    const refusals: OfflineRefusal[] = [];
    if (!ACTIVE_ENGAGEMENT.has(set.engagement.status)) {
        refusals.push({ code: 'ENGAGEMENT_NOT_ACTIVE', subject: set.engagement.status });
    }
    for (const e of set.evidence) {
        if (e.status === 'WITHDRAWN') refusals.push({ code: 'EVIDENCE_WITHDRAWN', subject: `${e.id}@${e.revision}` });
    }
    const accepted = Map.groupBy(set.evidence.filter((e) => e.status === 'ACCEPTED'), (e) => e.id);
    for (const revisions of accepted.values()) {
        // As with the snapshot itself: which one the review stood on is a person's to say.
        if (revisions.length > 1) {
            refusals.push({ code: 'TWO_EVIDENCE_REVISIONS', subject: revisions.map((e) => `${e.id}@${e.revision}`).join(', ') });
        }
    }
    const released = set.manifests.filter((m) => m.status === 'RELEASED');
    if (released.length === 0) {
        return { ok: false, refusals: [...refusals, { code: 'NO_RELEASED_MANIFEST', subject: set.engagement.id }] };
    }
    if (released.length > 1) {
        // Which one was meant is a person's to say: choosing the newest would be a guess.
        const revisions = released.map((m) => `${m.snapshotId}@${m.revision}`).join(', ');
        return { ok: false, refusals: [...refusals, { code: 'TWO_SNAPSHOT_REVISIONS', subject: revisions }] };
    }
    const [manifest] = released;
    refusals.push(...scopeRefusals(manifest, set.engagement));

    const listed = new Set(manifest.files.map((f) => f.name));
    for (const name of Object.keys(set.files)) {
        if (!listed.has(name)) refusals.push({ code: 'FILE_NOT_IN_MANIFEST', subject: name });
    }
    const intact: { name: string; content: string }[] = [];
    for (const { name, sha256 } of manifest.files) {
        const content = set.files[name];
        if (content === undefined) refusals.push({ code: 'FILE_MISSING', subject: name });
        else if (sha256OfFile(content) !== sha256) refusals.push({ code: 'FILE_CHANGED', subject: name });
        else intact.push({ name, content });
    }

    const read = readLines(intact);
    refusals.push(...read.refusals);
    // Totals say something only about files that are all there and all readable.
    if (intact.length === manifest.files.length && read.refusals.length === 0) {
        const lines = [...read.lines.values()];
        const total = (of: (l: OfflineBookLine) => bigint) => lines.reduce((sum, l) => sum + of(l), BigInt(0)).toString();
        const { totals } = manifest;
        if (lines.length === 0) refusals.push({ code: 'NO_LINES', subject: manifest.snapshotId });
        if (lines.length !== totals.lines) refusals.push({ code: 'TOTALS_DIFFER', subject: 'lines' });
        if (total((l) => l.units) !== totals.units) refusals.push({ code: 'TOTALS_DIFFER', subject: 'units' });
        if (total((l) => l.valueCents) !== totals.valueCents) refusals.push({ code: 'TOTALS_DIFFER', subject: 'value' });
    }
    if (refusals.length > 0) return { ok: false, refusals };
    return {
        ok: true,
        snapshot: {
            snapshotId: manifest.snapshotId,
            revision: manifest.revision,
            engagementId: manifest.engagementId,
            lines: read.lines,
            evidence: new Map(set.evidence.map((e) => [e.id, e])),
        },
    };
}
