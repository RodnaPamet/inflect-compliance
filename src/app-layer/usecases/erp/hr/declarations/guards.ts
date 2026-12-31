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
import { dateAsDay } from '@/lib/erp/books';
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

interface StoredRecord { readonly employmentId: string; readonly recordCode: string; readonly recordPayload: string; readonly recordHash: string }
interface StoredColumn { readonly columnCode: string; readonly paymentCode: string; readonly columnMonth: string; readonly columnDay: Date; readonly columnPayload: string; readonly columnHash: string }

/**
 * Whether stored rows still say what was prepared. The database freezes them,
 * except for a new key's ciphertext, which it cannot read. So the hash is
 * worked out again wherever somebody acts on what is stored.
 */
export function assertStoredContent(counts: { readonly recordCount: number; readonly columnCount: number }, records: readonly StoredRecord[], columns: readonly StoredColumn[]): void {
    const same = records.length === counts.recordCount && columns.length === counts.columnCount && records.every((r) => declarationDigest('record', { employmentId: r.employmentId, recordCode: r.recordCode, record: storedJson(r.recordPayload) }) === r.recordHash)
        && columns.every((c) => c.columnHash === declarationDigest('column', {
            columnCode: c.columnCode, paymentCode: c.paymentCode, columnMonth: c.columnMonth, columnDay: dateAsDay(c.columnDay), amounts: storedJson(c.columnPayload),
        }));
    if (!same) throw new ConflictError('This declaration no longer matches what was prepared. Nothing may be filed from it.', { reason: 'ERP_DECLARATION_CONTENT_ALTERED' });
}

function storedJson(text: string): unknown {
    try { return JSON.parse(text); } catch { return null; }
}

export function cleanSha256(value: string | null | undefined, field: string): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (!/^[0-9a-f]{64}$/.test(value)) throw badRequest('A document\'s hash is 64 hexadecimal characters.', invalidField(field));
    return value;
}
