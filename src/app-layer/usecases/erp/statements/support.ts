/**
 * Small checks the statement usecases share (Inflect Business P18.3).
 */
import { badRequest } from '@/lib/errors/types';
import { isCalendarDay } from '@/lib/erp/books';
import { cleanTaxRef, sofiaDay } from '../tax-support';

const SHA256 = /^[0-9a-f]{64}$/;

/** A value as the database gives it back, so a hash taken before storing equals one taken after. */
export function asStored<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/** Where a signed document is kept and the fingerprint of that file. The file itself is never read. */
export function cleanEvidence(value: { readonly evidenceReference: unknown; readonly sha256: unknown }, field: string): { evidenceReference: string; sha256: string } {
    const evidenceReference = cleanTaxRef(value.evidenceReference, `${field}.evidenceReference`);
    if (typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)) {
        throw badRequest('A file fingerprint is 64 lower-case hexadecimal characters.', { reason: 'ERP_FIELD_INVALID', field: `${field}.sha256` });
    }
    return { evidenceReference, sha256: value.sha256 };
}

/** A calendar day from `earliest` to today in Sofia. */
export function cleanPastDay(value: unknown, field: string, now: Date, earliest?: string): string {
    if (typeof value !== 'string' || !isCalendarDay(value)) throw badRequest('A day is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field });
    if (value > sofiaDay(now)) throw badRequest('This day is still to come.', { reason: 'ERP_FIELD_INVALID', field });
    if (earliest !== undefined && value < earliest) throw badRequest('This day is before the statements existed.', { reason: 'ERP_FIELD_INVALID', field, earliest });
    return value;
}

