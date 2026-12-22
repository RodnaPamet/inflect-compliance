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
    'PARENT_TOO_DEEP',
    'PARENT_CYCLE',
    'PARENT_REFUSED',
    'IMPORTER_GONE',
    'IMPORTER_REFUSED',
    'FILE_GONE',
    'MAPPING_MISSING',
    'IMPORT_SCOPE_TOO_LARGE',
    'WRITE_REFUSED',
    'PROJECT_NOT_FOUND',
    'PROJECT_ARCHIVED',
] as const;

const KNOWN: ReadonlySet<string> = new Set(IMPORT_CODES);
export const isImportCode = (code: string): code is (typeof IMPORT_CODES)[number] => KNOWN.has(code);
