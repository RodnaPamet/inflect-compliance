/** A person's statutory record while it is being typed (Inflect Business P22.1). Pure. */
import { isValidIban, isValidPersonalIdentifier, normalizeIban, normalizePersonalIdentifier } from '@/lib/erp/hr/identifiers';
import type { IdentifierKind, StatutoryInput } from '@/lib/erp/hr/wire';

export interface StatutoryDraft {
    statutoryName: string;
    identifierKind: IdentifierKind;
    personalIdentifier: string;
    bankIban: string;
}

export const EMPTY_STATUTORY: StatutoryDraft = { statutoryName: '', identifierKind: 'EGN', personalIdentifier: '', bankIban: '' };

export const IDENTIFIER_KINDS = ['EGN', 'LNCH', 'NAP_SERVICE_NUMBER'] as const satisfies readonly IdentifierKind[];

export type StatutoryProblem = 'statutoryName' | 'personalIdentifier' | 'bankIban';

/** Nothing was typed, so there is no record to save yet. */
export function isBlankStatutory(d: StatutoryDraft): boolean {
    return !d.statutoryName.trim() && !d.personalIdentifier.trim() && !d.bankIban.trim();
}

/**
 * What to save, or the first thing wrong. The account is named only by
 * somebody who may read it: for anybody else the stored one is left alone.
 */
export function statutoryOf(d: StatutoryDraft, mayWriteBank: boolean): { input: StatutoryInput } | { problem: StatutoryProblem } {
    const personalIdentifier = normalizePersonalIdentifier(d.personalIdentifier);
    const iban = normalizeIban(d.bankIban);
    if (!d.statutoryName.trim()) return { problem: 'statutoryName' };
    if (!isValidPersonalIdentifier(d.identifierKind, personalIdentifier)) return { problem: 'personalIdentifier' };
    if (mayWriteBank && iban !== '' && !isValidIban(iban)) return { problem: 'bankIban' };
    return {
        input: {
            statutoryName: d.statutoryName.trim(),
            identifierKind: d.identifierKind,
            personalIdentifier,
            ...(mayWriteBank ? { bankIban: iban === '' ? null : iban } : {}),
        },
    };
}
