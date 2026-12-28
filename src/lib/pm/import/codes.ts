/**
 * The codes an import answers a person with (Islestone module A39b; the
 * sentences are Islestone's `settings.import.code`, sub-phase 5.5a, same
 * licensor): why a row is refused, what a row lost, and why an import stopped.
 * The page words each (`modules.pm.import.code`); a code it does not know is
 * shown as it is.
 */
export const IMPORT_CODES = [
    'TITLE_MISSING',
    'TITLE_TOO_LONG',
    'DATE_INVALID',
    'ESTIMATE_INVALID',
    'START_AFTER_DUE',
    'VALUE_INVALID',
    'FIELD_SET_UNMET',
    'DUPLICATE_ROW',
    'ITEM_DELETED',
    'IMPORT_CSV_ROW_TOO_WIDE',
    'IMPORT_CSV_CELL_TOO_LONG',
    'PARENT_NOT_FOUND',
    'PARENT_NOT_UNIQUE',
    'PARENT_TOO_DEEP',
    'PARENT_CYCLE',
    'PARENT_REFUSED',
    'PARENT_ELSEWHERE',
    'IMPORTER_GONE',
    'IMPORTER_REFUSED',
    'FILE_GONE',
    'MAPPING_MISSING',
    'IMPORT_SCOPE_TOO_LARGE',
    'WRITE_REFUSED',
    'KEY_PREFIX_TAKEN',
    'IMPORT_PROJECT_STILL_HERE',
    'PROJECT_NOT_FOUND',
    'PROJECT_ARCHIVED',
    'PRIVATE_PROJECTS_LIMIT',
    // A tracker's: Jira's (A39d), Linear's (A40a).
    'OUTSIDE_PROJECT',
    'LINK_OUTSIDE_IMPORT',
    'LINK_END_NOT_IMPORTED',
    'LINK_END_MISSING',
    'WOULD_CYCLE',
    'RELATION_WOULD_CYCLE',
    'ITEM_NOT_IMPORTED',
    'ATTACHMENTS_OFF',
    'ATTACHMENTS_FULL',
    'TOO_MANY_ATTACHMENTS',
    'FILE_UNAVAILABLE',
    'FILE_EMPTY',
    'FILE_TOO_LARGE',
    'FILE_LIMIT_REACHED',
    'FILE_STORAGE_OFF',
    'FILE_CHECKS_UNAVAILABLE',
    'SOURCE_REFUSED',
    'SOURCE_RATE_LIMITED',
    'SOURCE_EGRESS_REFUSED',
    'SOURCE_UNREACHABLE',
    'SOURCE_NOT_FOUND',
    'SOURCE_UNREADABLE',
    'SOURCE_REMOVED',
    'CYCLE_MISSING',
    'CYCLE_ENDED',
    'CYCLE_OVERLAP',
    'MILESTONE_MISSING',
] as const;

const KNOWN: ReadonlySet<string> = new Set(IMPORT_CODES);
export const isImportCode = (code: string): code is (typeof IMPORT_CODES)[number] => KNOWN.has(code);
