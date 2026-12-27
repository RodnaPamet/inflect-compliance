/**
 * What a dataset's hash is made over (Infleqt Audit 6a), version 1:
 *
 *     H0 = sha256(datasetHashHeader)
 *     Hn = sha256(Hn-1 ‖ sha256(the lines of batch n))    contentHash = hex(H last)
 *
 * A batch is `DATASET_BATCH_ROWS` lines, the last one what is left. The same
 * lines read the same way give the same hash: after a restart, from a CSV or an
 * Excel file, or from a connector. The line number is not in it; the order is.
 *
 * Pure: the hashing is the loader's.
 */
import { canonicalJson } from '@/lib/canonical-json';
import type { DatasetKind } from './kinds';

export interface DatasetHashFacts {
    kind: DatasetKind;
    columns: readonly string[];
    currency: string | null;
    vatBasis: string | null;
    /** `2025-01-01`. */
    periodStart: string | null;
    periodEnd: string;
}

export function datasetHashHeader(facts: DatasetHashFacts): string {
    const { kind, columns, currency, vatBasis, periodStart, periodEnd } = facts;
    return canonicalJson({ v: 'inflect-audit-dataset/1', kind, columns: [...columns], currency, vatBasis, periodStart, periodEnd });
}

/** One line: every column of its kind in order, a blank as nothing. Neither separator can be in a cell. */
export function hashedLine(values: readonly (string | null)[]): string {
    return `${values.map((value) => value ?? '').join('\u001f')}\u001e`;
}
