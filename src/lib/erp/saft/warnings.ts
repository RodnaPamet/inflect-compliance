/** What a readiness answer warns about without stopping the file (Inflect Business P19). Client-safe. */
export const SAFT_WARNING_CODES = ['DOCUMENT_REVERSED'] as const;
export type SaftWarningCode = (typeof SAFT_WARNING_CODES)[number];
