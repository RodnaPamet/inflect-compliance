/**
 * Reading what a person typed into an ERP details form, field by field: an
 * answer, or the first field that is not right. Pure and client-safe, so a
 * form and the server decide by the same rules. A problem names the field,
 * never the value.
 */
import { hasIllegalXmlCharacter } from './saft/xml-writer';

export interface FieldProblem {
    readonly field: string;
    readonly code: 'REQUIRED' | 'TOO_LONG' | 'NOT_VALID';
    readonly max?: number;
}

export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: FieldProblem };

/** Carries a problem up to `checked`, which is the only place that sees it. */
export class Refused extends Error {
    constructor(readonly problem: FieldProblem) {
        super(problem.code);
    }
}

type Loose = Readonly<Record<string, unknown>>;

export const asRecord = (value: unknown, field: string): Loose => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refused({ field, code: 'REQUIRED' });
    return value as Loose;
};

export function line(value: unknown, field: string, max: number): string | null {
    const v = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (v === '') return null;
    if ([...v].length > max) throw new Refused({ field, code: 'TOO_LONG', max });
    if (hasIllegalXmlCharacter(v)) throw new Refused({ field, code: 'NOT_VALID' });
    return v;
}

export function required(value: unknown, field: string, max: number): string {
    const v = line(value, field, max);
    if (v === null) throw new Refused({ field, code: 'REQUIRED' });
    return v;
}

export function matching(value: string, field: string, ok: boolean): string {
    if (!ok) throw new Refused({ field, code: 'NOT_VALID' });
    return value;
}

export function checked<T>(make: () => T): Checked<T> {
    try {
        return { ok: true, value: make() };
    } catch (e) {
        if (e instanceof Refused) return { ok: false, problem: e.problem };
        throw e;
    }
}
