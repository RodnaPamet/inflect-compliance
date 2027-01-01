/**
 * Two rules for what the costing reads take out of the database (Inflect
 * Business P26): a read is whole or it is refused, never cut in silence, and
 * a JSON column is read through the shape it was written in.
 *
 * @module usecases/erp/costing/stored-reads
 */
import type { z } from 'zod';
import { ConflictError, InternalError } from '@/lib/errors/types';

/** A book's own set-up: its policies, months and warehouses. */
export const BOOK_ROWS_MAX = 10_000;
/** What one page of lines may need: the pools, layers and transfers behind it. */
export const FACT_ROWS_MAX = 200_000;

/** The rows, when there are no more than `max`. Ask the database for `max + 1`. */
export function readWhole<T>(rows: T[], max: number): T[] {
    if (rows.length > max) {
        throw new ConflictError('These books hold too many stock records to read in one step. Nothing was changed.', { reason: 'ERP_COST_TOO_MANY_ROWS', max });
    }
    return rows;
}

/** A stored value in the shape it was written in. Any other is a fault of ours, not of the caller. */
export function storedAs<T>(schema: z.ZodType<T>, value: unknown): T {
    const read = schema.safeParse(value);
    if (!read.success) throw new InternalError('A stored stock costing record is not in the shape it was written in.');
    return read.data;
}
