/**
 * Why an import of client data stops, by code (Infleqt Audit 6a). `REFUSED` is
 * the file's fault and nothing was stored; `FAILED` is not. The words are the
 * page's. A part that adds a way to stop adds its code here.
 *
 * Pure.
 */

/** What is wrong with one line of the file. */
export type RowRefusalCode =
    | 'VALUE_MISSING'
    | 'NOT_A_NUMBER'
    | 'NUMBER_TOO_LARGE'
    | 'NOT_A_DATE'
    | 'TEXT_TOO_LONG'
    | 'TEXT_HAS_CONTROL_CHARACTERS'
    | 'MOVEMENT_TYPE_UNKNOWN';

export type DatasetRefusedCode = 'NO_ROWS' | 'HAS_REFUSED_ROWS' | 'SAME_AS_EXISTING';

export type DatasetFailedCode =
    | 'SOURCE_CHANGED'
    | 'DOES_NOT_ADD_UP'
    | 'AUDIT_CLOSED'
    /** The same data was sealed by another import while this one was loading. */
    | 'SAME_AS_EXISTING';

/** Said on a complete dataset for good. `ZERO_COLUMN` names its field after a colon. */
export type DatasetWarning =
    | 'AMOUNTS_WORKED_OUT'
    | 'VALUES_MISSING'
    | 'VALUES_ROUNDED'
    | 'ROWS_LEFT_OUT'
    | 'LEV_AFTER_CHANGEOVER'
    | 'SAME_FILE_ALREADY_IMPORTED'
    | `ZERO_COLUMN:${string}`;
