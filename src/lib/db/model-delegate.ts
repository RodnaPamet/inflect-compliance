/**
 * A Prisma model's delegate, looked up by the model's name, for the few
 * callers that walk models by name (the soft-delete and retention sweeps, the
 * one-person export). `D` is the caller's own narrow view of the delegate:
 * only the methods it calls, with the argument and result shapes it relies on.
 * Undefined when the client has no such model.
 */
export function modelDelegate<D>(db: object, model: string): D | undefined {
    const key = model.charAt(0).toLowerCase() + model.slice(1);
    return (db as unknown as Readonly<Record<string, D | undefined>>)[key];
}
