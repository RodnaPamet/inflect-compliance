/**
 * `new PrismaClient(…)` IS A PLAIN `PrismaClient`, whatever its options.
 *
 * The generated class is generic in its options, so `new PrismaClient({ adapter })`
 * has another type than the `PrismaClient` every helper asks for. The first time
 * the compiler meets both it compares the class with itself, over each model and
 * operation: 1.35 million types, 1.3 GB and 45 s of a whole-project check, more
 * with every model added. That took the check past its 14 GB on 23 December 2026
 * (`npm run typecheck`; ci.yml says to measure before raising the ceiling again).
 *
 * This gives the constructor the one type everybody uses. Everything else of the
 * package is the generated client's own, and nothing of it reaches the bundle: an
 * ambient declaration is read by the type check alone.
 */
declare module '@prisma/client' {
    import type { Prisma, PrismaClient as GeneratedClient } from '.prisma/client/default';

    export * from '.prisma/client/default';
    export type PrismaClient = GeneratedClient;

    type Options = Prisma.PrismaClientConstructorArgs<Prisma.PrismaClientOptions>;
    /** What a client that emits its queries as events adds. */
    interface QueryEvents {
        $on(eventType: 'query', callback: (event: Prisma.QueryEvent) => void): unknown;
    }

    export const PrismaClient: {
        new (options: Options & { log: [{ level: 'query'; emit: 'event' }] }): GeneratedClient & QueryEvents;
        new (options?: Options): GeneratedClient;
        readonly prototype: GeneratedClient;
    };
}
