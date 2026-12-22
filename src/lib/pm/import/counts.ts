/**
 * An import's counts (Islestone module A39a; Islestone's
 * `src/lib/import/counts.ts`, sub-phase 5.5a, same licensor; its owner
 * decision 731): by kind and outcome, numbers only. The dry run writes its
 * planned counts and the import its outcome counts in the same shape; they
 * are equal, kind by kind, never within a tolerance (`sameCounts`). Client-safe and pure.
 */

export const IMPORT_ENTITY_KINDS = [
    'PROJECT',
    'WORKFLOW_STATE',
    'WORK_ITEM_TYPE',
    'LABEL',
    'CYCLE',
    'MILESTONE',
    'CUSTOM_FIELD',
    'WORK_ITEM',
    'COMMENT',
    'RELATION',
    'WATCHER',
    'ATTACHMENT',
] as const;
export type ImportEntityKindValue = (typeof IMPORT_ENTITY_KINDS)[number];

export const IMPORT_OUTCOMES = ['CREATED', 'UPDATED', 'RESTORED', 'UNCHANGED', 'KEPT_EDITED', 'SKIPPED', 'REFUSED', 'FAILED'] as const;
export type ImportOutcomeValue = (typeof IMPORT_OUTCOMES)[number];

/** Counts by kind, then outcome; an absent key is zero. */
export type ImportCounts = Partial<Record<ImportEntityKindValue, Partial<Record<ImportOutcomeValue, number>>>>;

/** Refusal codes counted beside the outcomes (the dry run's "refused rows" by code). */
export type ImportCodeCounts = Partial<Record<string, number>>;

export function addCount(counts: ImportCounts, kind: ImportEntityKindValue, outcome: ImportOutcomeValue, n = 1): void {
    if (n === 0) return;
    const byOutcome = (counts[kind] ??= {});
    byOutcome[outcome] = (byOutcome[outcome] ?? 0) + n;
}

export function mergeCounts(into: ImportCounts, more: ImportCounts): ImportCounts {
    for (const kind of IMPORT_ENTITY_KINDS) {
        for (const outcome of IMPORT_OUTCOMES) {
            const n = more[kind]?.[outcome];
            if (n) addCount(into, kind, outcome, n);
        }
    }
    return into;
}

/** The counts with every zero removed, kinds and outcomes in their fixed order. */
export function normaliseCounts(counts: ImportCounts): ImportCounts {
    const out: ImportCounts = {};
    for (const kind of IMPORT_ENTITY_KINDS) {
        for (const outcome of IMPORT_OUTCOMES) {
            const n = counts[kind]?.[outcome];
            if (n) addCount(out, kind, outcome, n);
        }
    }
    return out;
}

/** Equal kind by kind and outcome by outcome (exactly, never within a tolerance). */
export function sameCounts(a: ImportCounts, b: ImportCounts): boolean {
    for (const kind of IMPORT_ENTITY_KINDS) {
        for (const outcome of IMPORT_OUTCOMES) {
            if ((a[kind]?.[outcome] ?? 0) !== (b[kind]?.[outcome] ?? 0)) return false;
        }
    }
    return true;
}

export function countOf(counts: ImportCounts | null | undefined, kind: ImportEntityKindValue, outcome?: ImportOutcomeValue): number {
    const byOutcome = counts?.[kind];
    if (!byOutcome) return 0;
    if (outcome) return byOutcome[outcome] ?? 0;
    return Object.values(byOutcome).reduce((s: number, n) => s + (n ?? 0), 0);
}

/** Parse stored counts back (a JSON column): anything that is not a known kind, outcome and whole number is dropped. */
export function parseCounts(raw: unknown): ImportCounts {
    const out: ImportCounts = {};
    if (!raw || typeof raw !== 'object') return out;
    const byKind = raw as Record<string, unknown>;
    for (const kind of IMPORT_ENTITY_KINDS) {
        const v = byKind[kind];
        if (!v || typeof v !== 'object') continue;
        for (const outcome of IMPORT_OUTCOMES) {
            const n = (v as Record<string, unknown>)[outcome];
            if (typeof n === 'number' && Number.isInteger(n) && n > 0) addCount(out, kind, outcome, n);
        }
    }
    return out;
}

/** The import's limits (decision 740). */
export const IMPORT_LIMITS = {
    /** Items an import, counted by the dry run (422 `IMPORT_SCOPE_TOO_LARGE`). */
    maxItems: 100_000,
    /** Imports importing at once in the deployment (each process; one worker runs them). */
    maxConcurrentInDeployment: 3,
    /** Items a chunk writes in one transaction (decision 735). */
    chunkItems: 100,
    /** A chunk stops taking items after this long, and the next one continues. */
    chunkMillis: 30_000,
    /** Staged rows the dry run writes in one statement. */
    stageBatch: 500,
    /** The staged copy is kept this long after completion or undo (decision 731). */
    stagedDays: 30,
    /** An import can be undone this long after it completed (decision 733). */
    undoDays: 30,
    /** The watchdog's threshold: an import whose cursor has not moved this long gets its next chunk again. */
    stuckMinutes: 30,
} as const;
