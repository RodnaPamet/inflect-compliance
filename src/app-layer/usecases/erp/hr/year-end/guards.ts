/**
 * What the year-end usecases share (Inflect Business P32.3): the database's
 * refusals read as the API's, the keyed hashes, and the answers more than one
 * of them gives. The guards of the migration hold each rule a second time.
 */
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, isAppError } from '@/lib/errors/types';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { yearRulesOf, type YearRules } from '@/lib/erp/hr/year-end/rules';
import { isUnique } from '../../bank-accounts';
import { invalidField } from '../payroll/setup';

const REFUSAL = /ERP_YEAR_[A-Z_]+(?=:)/;

export async function asYearRefusal<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await write();
    } catch (err) {
        if (isAppError(err)) throw err;
        const reason = err instanceof Error ? REFUSAL.exec(err.message)?.[0] : undefined;
        if (reason === undefined && !isUnique(err)) throw err;
        throw new ConflictError('The year changed meanwhile. Read it again and repeat the change.', { reason: reason ?? 'ERP_YEAR_CHANGED' });
    }
}

/** Keyed, because a plain hash could be guessed from a salary. */
export const yearDigest = (domain: 'source' | 'settlement' | 'statement', value: unknown): string => keyedChangeDigest(`erp-year:${domain}`, canonicalJson(value));

export function requireYear(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 2026 || value > 2100) throw badRequest('Write a year from 2026 on.', invalidField('taxYear'));
    return value;
}

/** The amounts of a year come from its law. A year whose law is not in Inflect settles nothing. */
export function rulesOrRefuse(taxYear: number): YearRules {
    const rules = yearRulesOf(taxYear);
    if (rules === null) throw new ConflictError('The yearly amounts for that year are not in Inflect yet.', { reason: 'ERP_YEAR_RULES_MISSING', taxYear });
    return rules;
}

/** A paper follows a published form. Where none is published for the year, no paper is made. */
export function assertFormPublished(taxYear: number): void {
    if (rulesOrRefuse(taxYear).form === null) {
        throw new ConflictError('НАП has not published the forms for that year yet, so no paper is made from it.', { reason: 'ERP_YEAR_FORM_NOT_PUBLISHED', taxYear });
    }
}

export const yearStep = () => new ConflictError('This record of the year is not at that step.', { reason: 'ERP_YEAR_STEP' });
export const yearAltered = () => new ConflictError('This record of the year no longer matches what was prepared. Nothing may be made from it.', { reason: 'ERP_YEAR_CONTENT_ALTERED' });
export const yearSourceChanged = () => new ConflictError('The payroll or a person\'s details changed since this was prepared. Put it aside and prepare it again.', { reason: 'ERP_YEAR_SOURCE_CHANGED' });
export const wrongContent = () => new ConflictError('These are not the figures you were shown. Read them again.', { reason: 'ERP_YEAR_CONTENT_HASH' });

/** Every warning accepted by its code, no more and no less. */
export function requireAccepted(asked: readonly string[], warnings: readonly string[]): string[] {
    const accepted = [...new Set(asked)].sort();
    if (canonicalJson(accepted) !== canonicalJson([...warnings].sort())) throw new ConflictError('Accept each warning by name first.', { reason: 'ERP_YEAR_WARNINGS_NOT_ACCEPTED', warnings: [...warnings] });
    return accepted;
}

/** Stored text as it was written, or a refusal when the row is not what was prepared. */
export function storedJson<T>(text: string): T {
    try { return JSON.parse(text) as T; } catch { throw yearAltered(); }
}
