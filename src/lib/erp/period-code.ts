/** Apart from `books.ts`, which hashes with `node:crypto`, so client code may read it. */
export const PERIOD_CODE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Whether a string is a `YYYY-MM` period code. */
export function isPeriodCode(value: unknown): value is string {
    return typeof value === 'string' && PERIOD_CODE.test(value);
}
