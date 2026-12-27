/**
 * The sizes of a dataset import (Infleqt Audit 6a). Pure.
 */

/** Lines in one transaction. PART OF THE HASH'S VERSION: another number is version 2. */
export const DATASET_BATCH_ROWS = 2_500;

/** Refused lines listed; the count beside them stays exact. */
export const DATASET_REFUSALS_LISTED = 10_000;
export const DATASET_CELL_TEXT_MAX = 200;

/** Lines deleted in one transaction. */
export const DATASET_CLEAR_STEP = 10_000;

/** How long a run holds its dataset without a sign of life, and how often a check gives one. */
export const DATASET_LEASE_MS = 120_000;
export const DATASET_LEASE_RENEW_MS = 30_000;

/** The seal reads every line once: seconds at three million. */
export const DATASET_SEAL_TIMEOUT_MS = 60_000;

export const DATASET_LINES_PAGE = 50;
export const DATASET_LIST_PAGE = 50;
