/**
 * The canonical forms a record's hashes are taken over (Islestone module A33b;
 * Islestone's `src/lib/checklists/canonical.ts`, sub-phase 4.5b, same licensor; its
 * owner decision 472). Pure and client-safe; the hash itself is SHA-256 on the
 * server.
 *
 * As a checklist version's (`content.ts`): arrays in a fixed field order with a
 * domain line in front, so a field added later changes the domain and never the
 * meaning of an old hash. Rows are sorted by their check's key (a result), by a
 * removed result's id, by a section's key (a sign-off) and by a file's SHA-256, so
 * the order rows were read in never changes a hash.
 *
 * - A **section's results** (`resultsHash`, what a signer vouches for): each check
 *   of the section, by key, with its result's value, recorder, time, the SHA-256 of
 *   its remark, its item and its evidence files' SHA-256s.
 * - A **record** (`contentHash`, set at completion): the version, every live result
 *   as above, every result a move removed with the version it was removed in, every
 *   live sign-off with its `resultsHash`.
 *
 * A remark enters as its own SHA-256 (the caller's), so the canonical text holds no
 * free text.
 */
import type { CheckResultValueName } from './record-types';

export const RECORD_RESULTS_HASH_DOMAIN = 'pm-checklist-section-results/1';
export const RECORD_HASH_DOMAIN = 'pm-checklist-record/1';

export interface CanonicalResult {
    checkKey: string;
    value: CheckResultValueName;
    recordedByUserId: string;
    /** ISO 8601. */
    recordedAt: string;
    /** SHA-256 (hex) of the remark, `null` without one. */
    remarkHash: string | null;
    workItemId: string | null;
    workItemOpenedHere: boolean;
    /** SHA-256 (hex) of each available evidence file. */
    evidenceHashes: readonly string[];
}

type ResultTuple = [string, CheckResultValueName, string, string, string | null, string | null, boolean, string[]];

function resultTuple(r: CanonicalResult): ResultTuple {
    return [r.checkKey, r.value, r.recordedByUserId, r.recordedAt, r.remarkHash, r.workItemId, r.workItemOpenedHere, [...r.evidenceHashes].sort()];
}

function byFirst<T extends readonly [string, ...unknown[]]>(rows: T[]): T[] {
    return rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/** The text a section's `resultsHash` is taken over. */
export function canonicalSectionResults(sectionKey: string, sectionContentHash: string, results: readonly CanonicalResult[]): string {
    return `${RECORD_RESULTS_HASH_DOMAIN}\n${JSON.stringify([sectionKey, sectionContentHash, byFirst(results.map(resultTuple))])}`;
}

export interface CanonicalChecklistRecord {
    versionId: string;
    versionContentHash: string;
    results: readonly CanonicalResult[];
    removed: ReadonlyArray<{ resultId: string; removedInVersionNumber: number; result: CanonicalResult }>;
    signOffs: ReadonlyArray<{ sectionKey: string; signedByUserId: string; signedAt: string; resultsHash: string }>;
}

/** The text a record's `contentHash` is taken over. */
export function canonicalChecklistRecord(w: CanonicalChecklistRecord): string {
    const removed = byFirst(w.removed.map((r) => [r.resultId, r.removedInVersionNumber, resultTuple(r.result)] as [string, number, ResultTuple]));
    const signOffs = byFirst(w.signOffs.map((s) => [s.sectionKey, s.signedByUserId, s.signedAt, s.resultsHash] as [string, string, string, string]));
    return `${RECORD_HASH_DOMAIN}\n${JSON.stringify([w.versionId, w.versionContentHash, byFirst(w.results.map(resultTuple)), removed, signOffs])}`;
}
