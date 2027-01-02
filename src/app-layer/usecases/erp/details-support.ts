/** What the saved details of a company or a party share: cleaning, checking and reading back an encrypted revision. */
import { badRequest, ConflictError } from '@/lib/errors/types';
import type { Checked } from '@/lib/erp/field-checks';
import { sanitizePlainText } from '@/lib/security/sanitize';

/** Markup out of every text before it is checked, so what is checked is what is stored. */
export function cleaned(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return sanitizePlainText(value.slice(0, 1_000));
    if (typeof value !== 'object' || value === null || depth > 4) return typeof value === 'object' ? null : value;
    if (Array.isArray(value)) return value.slice(0, 200).map((v) => cleaned(v, depth + 1));
    return Object.fromEntries(Object.entries(value).slice(0, 50).map(([k, v]) => [k, cleaned(v, depth + 1)]));
}

export function valueOf<T>(checked: Checked<T>): T {
    if (checked.ok) return checked.value;
    const { field, code, max } = checked.problem;
    if (code === 'REQUIRED') throw badRequest('This detail is required.', { reason: 'ERP_FIELD_INVALID', field, code });
    if (code === 'TOO_LONG') throw badRequest('This detail is too long for the file.', { reason: 'ERP_FIELD_INVALID', field, code, max });
    throw badRequest('This detail is not valid.', { reason: 'ERP_FIELD_INVALID', field, code });
}

export const staleDetails = (revision: number) => new ConflictError('The details changed since they were read. Read them again and repeat the change.', { reason: 'ERP_STALE_VERSION', revision });

/** What was stored, or null when it is not even JSON: a row this build cannot read must not stop the page that repairs it. */
export function parsed(json: string): unknown {
    try {
        return JSON.parse(json);
    } catch {
        return null;
    }
}
