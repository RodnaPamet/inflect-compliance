/**
 * What the declaration usecases share (Inflect Business P24): the database's
 * refusals read as the API's, and the keyed hashes.
 *
 * The guards of the migration hold every rule that must not depend on a
 * usecase being right. A usecase asks first, so a person reads a sentence;
 * when somebody else got there in between, the trigger refuses and the same
 * kind of 409 comes back, never a 500.
 */
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, isAppError } from '@/lib/errors/types';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { isUnique } from '../../bank-accounts';
import { invalidField } from '../payroll/setup';

const REFUSAL = /ERP_(?:DECLARATION|BENEFIT)_[A-Z_]+(?=:)/;

export async function asDeclarationRefusal<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await write();
    } catch (err) {
        if (isAppError(err)) throw err;
        const reason = err instanceof Error ? REFUSAL.exec(err.message)?.[0] : undefined;
        if (reason === undefined && !isUnique(err)) throw err;
        throw new ConflictError('This filing changed meanwhile. Read it again and repeat the change.', { reason: reason ?? 'ERP_DECLARATION_CHANGED' });
    }
}

/** The hash of what a declaration says. Keyed, because a plain one could be guessed from a salary. */
export function declarationDigest(domain: 'record' | 'record-key' | 'column' | 'content' | 'source' | 'detail', value: unknown): string {
    return keyedChangeDigest(`erp-declaration:${domain}`, canonicalJson(value));
}

export function cleanSha256(value: string | null | undefined, field: string): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (!/^[0-9a-f]{64}$/.test(value)) throw badRequest('A document\'s hash is 64 hexadecimal characters.', invalidField(field));
    return value;
}
