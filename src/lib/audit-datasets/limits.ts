/**
 * The sizes of a dataset import (Infleqt Audit 6a). Pure.
 */

/** Lines in one transaction. PART OF THE HASH'S VERSION: another number is version 2. */
export const DATASET_BATCH_ROWS = 2_500;

/** Refused lines listed; the count beside them stays exact. */
export const DATASET_REFUSALS_LISTED = 10_000;
export const DATASET_CELL_TEXT_MAX = 200;

/** Kinds of mistake shown above the list, and movement types named under one. */
export const REFUSAL_GROUPS_SHOWN = 100;
export const REFUSED_TYPES_SHOWN = 100;

/** Lines deleted in one transaction. */
export const DATASET_CLEAR_STEP = 10_000;

/** How long a run holds its dataset without a sign of life, and how often a check gives one. */
export const DATASET_LEASE_MS = 120_000;
export const DATASET_LEASE_RENEW_MS = 30_000;
/** How often a run that only reads says how far it is. It finds then that it was cancelled, too. */
export const DATASET_PROGRESS_MS = 5_000;
/** How long a file store may say nothing while it is asked for a file's next bytes. Less than a lease. */
export const DATASET_STORE_SILENT_MS = 60_000;

/**
 * THE PACE: a batch starts no sooner than this after the one before it started,
 * so 10,000 lines a second. Faster, other people's writes waited for a second
 * and more (measured). Nothing is made up for: after a slow batch the next one
 * waits as long as after a quick one.
 */
export const DATASET_BATCH_EVERY_MS = 250;
/** About how long storing these lines takes at that pace, for a page to say. */
export const minutesToStore = (lines: number) => Math.max(1, Math.ceil(((lines / DATASET_BATCH_ROWS) * DATASET_BATCH_EVERY_MS) / 60_000));

/** A summary is one transaction over every line: about a minute at three million. The limit is each statement's too. */
export const DATASET_SUMMARY_TIMEOUT_MS = 10 * 60_000;
/** Past this many different items in different months, that table would be as large as the lines, and is left out. */
export const DATASET_ITEM_MONTHS_MAX = 1_500_000;
/** Runs that fail, before the summary is left as failed until a person asks again. */
export const DATASET_SUMMARY_TRIES = 3;
/** Runs that were cut off, as by a deploy, before it is. They say nothing about the data. */
export const DATASET_SUMMARY_CUT_OFFS = 10;

/** The seal reads every line once: seconds at three million. */
export const DATASET_SEAL_TIMEOUT_MS = 60_000;

export const DATASET_LINES_PAGE = 50;
export const DATASET_LIST_PAGE = 50;

/**
 * Data lines in a file, those left out included. The large limit stands on a
 * measurement of the worker's memory (the note of 6c). To take it back, write
 * 100_000 here twice: nothing else holds the numbers.
 */
export const DATASET_MAX_ROWS = { csv: 3_000_000, xlsx: 200_000 } as const;
/** Lines stored in one workspace, those of ended or removed data included until they are gone. */
export const WORKSPACE_LINES_MAX = 10_000_000;
/** The disk one line takes for good: itself, its summaries, the nightly copy, and the restore drill's. */
export const DATASET_DISK_BYTES_PER_LINE = 1_500;
/** A workbook is copied to disk and its shared text held in memory while it is read. */
export const DATASET_XLSX_MAX_BYTES = 50 * 1024 ** 2;
export const DATASET_XLSX_SHARED_TEXT_MAX_BYTES = 48 * 1024 ** 2;

/** Attempts included. */
export const DATASETS_PER_AUDIT = 50;
/** Waiting or running in one workspace. */
export const DATASET_IMPORTS_AT_ONCE = 3;

/** How long an import waits before it asks for its turn again, and how much longer for each one that waits. */
export const DATASET_ASK_AGAIN_MS = 30_000;
export const DATASET_ASK_AGAIN_PER_WAITING_MS = 10_000;
/** Runs in a row that ended without storing one batch more. */
export const DATASET_RESTARTS_MAX = 10;

/** How much of a CSV file a preview reads, how many lines it shows, and from how many it proposes how to read them. */
export const PREVIEW_CSV_BYTES = 4 * 1024 ** 2;
export const PREVIEW_LINES = 50;
export const PREVIEW_SAMPLE_LINES = 1_000;
export const PREVIEW_SAMPLE_CELLS = 100_000;
/** Sheets looked at for the first that is a table, and for others with its column names. */
export const PREVIEW_SHEETS_TRIED = 12;
/** Longer than the longest text a field takes, so a cell that is too long still reads as one. */
export const PREVIEW_CELL_MAX = 320;

/** Files offered for import in one audit. */
export const DATASET_SOURCES_SHOWN = 200;

/** Mappings remembered in a workspace. */
export const DATASET_MAPPINGS_KEPT = 50;
