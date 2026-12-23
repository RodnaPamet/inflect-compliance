/**
 * The database's or Prisma's code for a failure, or the error's name. Never its
 * message: a constraint's refusal quotes the values of the row it refused.
 *
 * A raw statement's failure is Prisma's own `P2010`, with the database's
 * SQLSTATE inside it, so the SQLSTATE is read first.
 */
export function failureCode(err: unknown): string {
    const e = err as {
        name?: unknown;
        code?: unknown;
        meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } };
    } | null;
    const code = e?.meta?.driverAdapterError?.cause?.originalCode ?? e?.meta?.code ?? e?.code ?? e?.name;
    return typeof code === 'string' ? code : 'unknown';
}
