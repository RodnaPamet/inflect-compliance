/**
 * How a module's owner export writes a stored row (Islestone module 8.3a, shared with ERP's
 * by #6956): the values as text another program reads back without loss.
 *
 *   - an instant is ISO text, and a date without a time is `YYYY-MM-DD`;
 *   - a decimal and a big whole number are text, so no reader rounds them;
 *   - a document stored as JSON text is that document;
 *   - an encrypted column is readable text: the database client opens it as it reads.
 */
import { Prisma } from '@prisma/client';

export interface RowColumns {
    /** The columns that hold a date without a time, by name. */
    readonly dateOnly: ReadonlySet<string>;
    /** Of those names, where it is an instant after all: `relation.column`. */
    readonly instants?: ReadonlySet<string>;
    /** Text columns that hold a JSON document, beside every `…Json`. */
    readonly documents?: ReadonlySet<string>;
}

/** A stored document's text as the document. Text that is no document stays text: an export refuses nothing it can hand over. */
function documentOf(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return text;
    }
}

export function rowWriter({ dateOnly, instants, documents }: RowColumns): (row: Record<string, unknown>) => Record<string, unknown> {
    const isDocument = (key: string) => key.endsWith('Json') || documents?.has(key) === true;
    const plainValue = (key: string, value: unknown, within: string): unknown => {
        if (value === null || value === undefined) return null;
        if (value instanceof Date) {
            const isDay = dateOnly.has(key) && instants?.has(`${within}.${key}`) !== true;
            return isDay ? value.toISOString().slice(0, 10) : value.toISOString();
        }
        if (typeof value === 'bigint') return value.toString();
        if (typeof value === 'string') return isDocument(key) ? documentOf(value) : value;
        if (Prisma.Decimal.isDecimal(value)) return value.toString();
        // A JSON column is a document already, and its own keys are the module's text.
        if (isDocument(key)) return value;
        if (Array.isArray(value)) return value.map((v) => (typeof v === 'object' && v !== null && !(v instanceof Date) ? plainRow(v as Record<string, unknown>, key) : plainValue('', v, key)));
        if (typeof value === 'object') return plainRow(value as Record<string, unknown>, key);
        return value;
    };
    const plainRow = (row: Record<string, unknown>, within: string): Record<string, unknown> =>
        Object.fromEntries(Object.entries(row).map(([key, value]) => [key, plainValue(key, value, within)]));
    return (row) => plainRow(row, '');
}
