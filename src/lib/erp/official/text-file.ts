/**
 * Writes a record of НАП's comma separated files from its pinned field table
 * (Inflect Business P32). Pure.
 *
 * Nothing is cut to fit. A value the document does not allow is reported by
 * its field, and no file is made while one is.
 */
import { encodeCp1251, unencodable } from '@/lib/erp/vat/cp1251';
import type { TableField } from './nap-tables';

export interface FieldProblem {
    /** The declaration's field, and the record it is in, counted from 1. */
    readonly record: number;
    readonly item: string;
    readonly code: 'TOO_LONG' | 'WRONG_LENGTH' | 'NEGATIVE' | 'NOT_A_NUMBER' | 'LETTERS_NOT_ALLOWED' | 'MISSING';
}
/** A value by field number. Money and percentages come as whole hundredths. */
export type FieldValue = string | number | { readonly hundredths: number } | null;
export type RecordValues = Readonly<Record<number, FieldValue>>;

const sizeOf = (size: string): { readonly exact: readonly number[] | null; readonly max: number; readonly decimals: number } => {
    if (size.startsWith('=')) return { exact: size.slice(1).split('|').map(Number), max: 0, decimals: 0 };
    const [max, decimals = '0'] = size.slice(2).split('.');
    return { exact: null, max: Number(max), decimals: Number(decimals) };
};

/** Capital letters, and no mark that would end a field. */
const clean = (text: string): string => text.normalize('NFC').toUpperCase().replace(/[",\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();

type Written = { readonly text: string } | { readonly problem: FieldProblem['code'] };
const written = (text: string): Written => ({ text });
const problem = (code: FieldProblem['code']): Written => ({ problem: code });

/** What an empty field is written as. The two documents differ. */
export interface EmptyFields {
    readonly number: '0' | '';
    readonly text: '""' | '';
    /** Fields that may be empty although the document gives them an exact length. */
    readonly optional: readonly number[];
    /** Fields the document wants in Cyrillic letters. */
    readonly cyrillic?: readonly number[];
}

function fieldText(f: TableField, value: FieldValue, empty: EmptyFields): Written {
    if (f.kind === 'DATE') {
        if (value === null) return written('');
        return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? written(value.split('-').reverse().join('/')) : problem('NOT_A_NUMBER');
    }
    const { exact, max, decimals } = sizeOf(f.size);
    const fits = (text: string, out: string = text): Written => {
        if (exact) return exact.includes(text.length) ? written(out) : problem('WRONG_LENGTH');
        return text.length <= max ? written(out) : problem('TOO_LONG');
    };
    if (f.kind === 'TEXT') {
        const text = value === null ? '' : clean(String(value));
        if (unencodable(text).length > 0 || (empty.cyrillic?.includes(f.no) && /(?!\p{Script=Cyrillic})\p{L}/u.test(text))) return problem('LETTERS_NOT_ALLOWED');
        if (text === '') return exact && !empty.optional.includes(f.no) ? problem('MISSING') : written(empty.text);
        return fits(text, `"${text}"`);
    }
    if (value === null) return written(empty.number);
    if (typeof value === 'object') {
        if (!Number.isSafeInteger(value.hundredths) || decimals !== 2) return problem('NOT_A_NUMBER');
        if (value.hundredths < 0) return problem('NEGATIVE');
        return fits(`${Math.floor(value.hundredths / 100)}.${String(value.hundredths % 100).padStart(2, '0')}`);
    }
    const text = String(value);
    if (text.startsWith('-')) return problem('NEGATIVE');
    return /^\d+$/.test(text) ? fits(text) : problem('NOT_A_NUMBER');
}

export type WrittenFile = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly problems: readonly FieldProblem[] };

/** Every record on its own line, and the end mark the document asks for. */
export function writeTextFile(table: readonly TableField[], records: readonly RecordValues[], empty: EmptyFields): WrittenFile {
    const problems: FieldProblem[] = [];
    const lines = records.map((values, r) => table.map((f) => {
        const field = fieldText(f, values[f.no] ?? null, empty);
        if ('text' in field) return field.text;
        problems.push({ record: r + 1, item: f.item, code: field.problem });
        return '';
    }).join(','));
    if (problems.length > 0) return { ok: false, problems };
    const body = encodeCp1251(lines.map((l) => `${l}\r\n`).join(''));
    const bytes = new Uint8Array(body.length + 1);
    bytes.set(body);
    bytes[body.length] = 0x1a;
    return { ok: true, bytes };
}
