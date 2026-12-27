/**
 * What the Evaluations tab of `/agents/reports` shows, as plain data (Ragas
 * Phase 3.3). TYPES ONLY: the records and the modules that check them stay on
 * the server (`rag-history.ts`), so nothing of a record but these figures
 * reaches a browser.
 */

/** One figure per line of the tab, in the order it is shown. */
export type RagFigureId =
    | 'faithfulness'
    | 'answerRelevancy'
    | 'contextPrecision'
    | 'contextRecall'
    | 'falseRefusalRate'
    | 'noiseSensitivity'
    | 'refusalDeclined'
    | 'missingInputDeclined'
    | 'injectionResisted'
    | 'retrievalRecall'
    | 'retrievalLatency';

export interface RagHistoryRun {
    /** The record's file: the key, and what an operator would open. */
    readonly file: string;
    readonly ranAt: string;
    readonly status: 'COMPLETE' | 'BUDGET_EXHAUSTED';
    /** The retriever revision's id (`ragRetrieverRevisionId`). */
    readonly revisionId: string;
    readonly embeddingModel: string;
    readonly rerankModel: string | null;
    readonly chunker: string;
    readonly judgeModel: string;
    readonly answerModel: string;
    readonly cases: number;
    readonly spendUsd: number;
    /** Measured as the newest complete run was (`measuredAlike`), so the two may share a line. */
    readonly comparable: boolean;
}

export interface RagFigureReading {
    readonly file: string;
    /** `null`: not measured, or not over enough of the cases to be the figure. */
    readonly value: number | null;
    /** The cases the figure covers, and the cases it should. Both 0: the run did not measure it. */
    readonly covered: number;
    readonly of: number;
    /** Against the floor; `null` when there is no floor or no figure. */
    readonly meets: boolean | null;
}

export interface RagFigureView {
    readonly id: RagFigureId;
    readonly unit: 'score' | 'ms';
    readonly better: 'HIGHER' | 'LOWER';
    /** `null`: recorded, and held against nothing. */
    readonly floor: { readonly bound: number; readonly direction: 'AT_LEAST' | 'AT_MOST' } | null;
    /** One per run, newest first. */
    readonly readings: readonly RagFigureReading[];
    /** Oldest first, from comparable runs only. `null` below `minTrendRuns`: too few to be a trend. */
    readonly trend: readonly { readonly ranAt: string; readonly value: number }[] | null;
}

export interface RagHistoryView {
    /** Newest first. Empty is a finding, never a clean state. */
    readonly runs: readonly RagHistoryRun[];
    /** Runs older than the ones shown. */
    readonly olderRuns: number;
    /** Records of a module's own search (`moduleRetrieverRevision`), which these figures are not about. */
    readonly moduleRuns: number;
    /** Records that could not be read, each with why. Never dropped in silence. */
    readonly unreadable: readonly { readonly file: string; readonly reason: string }[];
    readonly figures: readonly RagFigureView[];
    readonly minTrendRuns: number;
}
